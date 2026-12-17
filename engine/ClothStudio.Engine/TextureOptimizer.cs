using System.Xml;
using CodeWalker.GameFiles;
using CodeWalker.Utils;

namespace ClothStudio.Engine;

/// <summary>
/// Оптимизация .ytd при сборке: тяжёлые текстуры (без сжатия или больше предела) → DXT1/DXT5 с mip-уровнями,
/// как у Rockstar. Уже сжатые текстуры нормального размера не трогаются (без повторной потери качества).
/// Альфа у текстур одежды часто несёт данные — если она не сплошная, используется DXT5 (альфа сохраняется).
/// </summary>
public static class TextureOptimizer
{
    public sealed class Stats
    {
        public int Files, Textures;
        public long Before, After;
    }

    private static readonly HashSet<TextureFormat> Uncompressed =
    [
        TextureFormat.D3DFMT_A8R8G8B8, TextureFormat.D3DFMT_X8R8G8B8, TextureFormat.D3DFMT_A8B8G8R8,
        TextureFormat.D3DFMT_A1R5G5B5
    ];

    /// <summary>raw — ресурс .ytd с заголовком RSC7. Возвращает новый ресурс или исходный, если оптимизировать нечего.</summary>
    public static byte[] Optimize(byte[] raw, int maxSize, Stats stats)
    {
        try
        {
            var data = (byte[])raw.Clone();
            var entry = RpfFile.CreateResourceFileEntry(ref data, 0);
            var ytd = new YtdFile();
            ytd.Load(ResourceBuilder.Decompress(data), entry);
            var textures = ytd.TextureDict?.Textures?.data_items;
            if (textures == null || textures.Length == 0) return raw;
            bool Needs(Texture t) => t.Width >= 4 && t.Height >= 4 && (Uncompressed.Contains(t.Format) || t.Width > maxSize || t.Height > maxSize);
            if (!textures.Any(Needs)) return raw;

            var tmp = Path.Combine(Path.GetTempPath(), "clothstudio_opt_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tmp);
            try
            {
                var doc = new XmlDocument();
                doc.LoadXml(YtdXml.GetXml(ytd, tmp));
                var changed = 0;
                foreach (XmlElement item in doc.DocumentElement!.SelectNodes("Item")!)
                {
                    var name = item["Name"]?.InnerText;
                    var tex = textures.FirstOrDefault(t => t.Name == name);
                    if (tex == null || !Needs(tex)) continue;
                    var fileNameEarly = item["FileName"]?.InnerText ?? name + ".dds";
                    // уже сжатая, но слишком большая: берём готовые меньшие mip-уровни автора — без пересжатия
                    if (!Uncompressed.Contains(tex.Format) && StripMips(tex, maxSize) is { } strip)
                    {
                        File.WriteAllBytes(Path.Combine(tmp, fileNameEarly), strip.dds);
                        item["Width"]?.SetAttribute("value", strip.w.ToString());
                        item["Height"]?.SetAttribute("value", strip.h.ToString());
                        item["MipLevels"]?.SetAttribute("value", strip.levels.ToString());
                        changed++;
                        continue;
                    }
                    if (!Uncompressed.Contains(tex.Format)) continue; // неизвестный сжатый формат — не трогаем
                    var px = DDSIO.GetPixels(tex, 0);
                    if (px == null || px.Length < tex.Width * tex.Height * 4) continue;
                    Png.SwapRB(px); // → RGBA
                    int w = tex.Width, h = tex.Height;
                    while ((w > maxSize || h > maxSize) && w >= 8 && h >= 8)
                    {
                        px = Half(px, w, h);
                        w /= 2;
                        h /= 2;
                    }
                    var alpha = false;
                    for (var i = 3; i < px.Length; i += 4) if (px[i] < 250) { alpha = true; break; }
                    var fileName = item["FileName"]?.InnerText ?? name + ".dds";
                    // запобежник качества: сжатие, заметное на глаз (< MinPsnr), не применяем
                    var mip0 = Encode(px, w, h, alpha);
                    if (Psnr(px, Decode(mip0, w, h, alpha), w, h, alpha) < MinPsnr)
                    {
                        if (w == tex.Width && h == tex.Height) continue; // и размер прежний — оставляем как есть
                        var mipsRaw = Dds.MipCount(w, h);
                        File.WriteAllBytes(Path.Combine(tmp, fileName), Dds.FromRgba(px, w, h, mipsRaw)); // уменьшили, без сжатия
                        item["Width"]?.SetAttribute("value", w.ToString());
                        item["Height"]?.SetAttribute("value", h.ToString());
                        item["MipLevels"]?.SetAttribute("value", mipsRaw.ToString());
                        if (item["Format"] is { } fr) fr.InnerText = "D3DFMT_A8R8G8B8";
                        changed++;
                        continue;
                    }
                    var dds = BuildDds(px, w, h, alpha, out var mips, mip0);
                    File.WriteAllBytes(Path.Combine(tmp, fileName), dds);
                    item["Width"]?.SetAttribute("value", w.ToString());
                    item["Height"]?.SetAttribute("value", h.ToString());
                    item["MipLevels"]?.SetAttribute("value", mips.ToString());
                    if (item["Format"] is { } f) f.InnerText = alpha ? "D3DFMT_DXT5" : "D3DFMT_DXT1";
                    changed++;
                }
                if (changed == 0) return raw;
                var built = XmlYtd.GetYtd(doc, tmp) ?? throw new InvalidOperationException("ytd не собрался");
                var res = built.Save();
                // проверка: результат читается
                var chk = (byte[])res.Clone();
                var ce = RpfFile.CreateResourceFileEntry(ref chk, 0);
                var back = new YtdFile();
                back.Load(ResourceBuilder.Decompress(chk), ce);
                if ((back.TextureDict?.Textures?.data_items?.Length ?? 0) != textures.Length) return raw;
                if (res.Length >= raw.Length) return raw; // не выиграли — оставляем оригинал
                lock (stats)
                {
                    stats.Files++;
                    stats.Textures += changed;
                    stats.Before += raw.Length;
                    stats.After += res.Length;
                }
                return res;
            }
            finally
            {
                try { Directory.Delete(tmp, true); } catch { /* не критично */ }
            }
        }
        catch (Exception e)
        {
            Console.Error.WriteLine($"optimize: {e.Message}");
            return raw; // при любой проблеме — оригинал, пак не портим
        }
    }

    private static byte[] Half(byte[] src, int w, int h)
    {
        int nw = w / 2, nh = h / 2;
        var dst = new byte[nw * nh * 4];
        for (var y = 0; y < nh; y++)
            for (var x = 0; x < nw; x++)
                for (var c = 0; c < 4; c++)
                {
                    var i0 = ((y * 2) * w + x * 2) * 4 + c;
                    var i1 = i0 + 4;
                    var i2 = i0 + w * 4;
                    var i3 = i2 + 4;
                    dst[(y * nw + x) * 4 + c] = (byte)((src[i0] + src[i1] + src[i2] + src[i3] + 2) / 4);
                }
        return dst;
    }

    /// <summary>DDS с DXT1/DXT5 и mip-уровнями до 4×4</summary>
    /// <summary>
    /// Сжатая текстура больше предела: отбрасываем верхние mip-уровни и используем готовые нижние (те же блоки DXT).
    /// </summary>
    private static (byte[] dds, int w, int h, int levels)? StripMips(Texture tex, int maxSize)
    {
        uint fourcc; int blockBytes;
        switch (tex.Format)
        {
            case TextureFormat.D3DFMT_DXT1: fourcc = 0x31545844; blockBytes = 8; break;
            case TextureFormat.D3DFMT_DXT3: fourcc = 0x33545844; blockBytes = 16; break;
            case TextureFormat.D3DFMT_DXT5: fourcc = 0x35545844; blockBytes = 16; break;
            case TextureFormat.D3DFMT_ATI1: fourcc = 0x31495441; blockBytes = 8; break;
            case TextureFormat.D3DFMT_ATI2: fourcc = 0x32495441; blockBytes = 16; break;
            default: return null;
        }
        var data = tex.Data?.FullData;
        if (data == null) return null;
        int Size(int lw, int lh) => Math.Max(1, (lw + 3) / 4) * Math.Max(1, (lh + 3) / 4) * blockBytes;
        int w = tex.Width, h = tex.Height, skip = 0, offset = 0;
        while ((w > maxSize || h > maxSize) && skip < tex.Levels - 1)
        {
            offset += Size(w, h);
            w = Math.Max(1, w / 2);
            h = Math.Max(1, h / 2);
            skip++;
        }
        if (skip == 0 || w > maxSize || h > maxSize) return null;
        var levels = tex.Levels - skip;
        var total = 0;
        { int lw = w, lh = h; for (var l = 0; l < levels; l++) { total += Size(lw, lh); lw = Math.Max(1, lw / 2); lh = Math.Max(1, lh / 2); } }
        if (offset + total > data.Length) return null;
        using var ms = new MemoryStream();
        using var bw = new BinaryWriter(ms);
        bw.Write(0x20534444u);
        bw.Write(124u);
        bw.Write(0x1u | 0x2u | 0x4u | 0x1000u | 0x80000u | 0x20000u);
        bw.Write((uint)h);
        bw.Write((uint)w);
        bw.Write((uint)Size(w, h));
        bw.Write(0u);
        bw.Write((uint)levels);
        for (var i = 0; i < 11; i++) bw.Write(0u);
        bw.Write(32u);
        bw.Write(0x4u);
        bw.Write(fourcc);
        bw.Write(0u); bw.Write(0u); bw.Write(0u); bw.Write(0u); bw.Write(0u);
        bw.Write(0x1000u | 0x400008u);
        bw.Write(0u); bw.Write(0u); bw.Write(0u); bw.Write(0u);
        bw.Write(data, offset, total);
        bw.Flush();
        return (ms.ToArray(), w, h, levels);
    }

    /// <summary>Порог качества (PSNR, дБ): ниже — на глаз видны артефакты сжатия</summary>
    private const double MinPsnr = 34;

    private static byte[] BuildDds(byte[] rgba, int w, int h, bool alpha, out int mips, byte[]? first = null)
    {
        var levels = new List<byte[]>();
        var cur = rgba;
        int cw = w, ch = h;
        while (true)
        {
            levels.Add(levels.Count == 0 && first != null ? first : Encode(cur, cw, ch, alpha));
            if (cw < 8 || ch < 8) break;
            cur = Half(cur, cw, ch);
            cw /= 2;
            ch /= 2;
        }
        mips = levels.Count;
        using var ms = new MemoryStream();
        using var bw = new BinaryWriter(ms);
        bw.Write(0x20534444u);
        bw.Write(124u);
        bw.Write(0x1u | 0x2u | 0x4u | 0x1000u | 0x80000u | 0x20000u); // CAPS|HEIGHT|WIDTH|PIXELFORMAT|LINEARSIZE|MIPMAPCOUNT
        bw.Write((uint)h);
        bw.Write((uint)w);
        bw.Write((uint)levels[0].Length);
        bw.Write(0u);
        bw.Write((uint)mips);
        for (var i = 0; i < 11; i++) bw.Write(0u);
        bw.Write(32u);
        bw.Write(0x4u); // FOURCC
        bw.Write(alpha ? 0x35545844u : 0x31545844u); // 'DXT5' / 'DXT1'
        bw.Write(0u); bw.Write(0u); bw.Write(0u); bw.Write(0u); bw.Write(0u);
        bw.Write(0x1000u | 0x400008u);
        bw.Write(0u); bw.Write(0u); bw.Write(0u); bw.Write(0u);
        foreach (var l in levels) bw.Write(l);
        bw.Flush();
        return ms.ToArray();
    }

    // ---------------- BC1 / BC3 ----------------

    private static byte[] Encode(byte[] rgba, int w, int h, bool alpha)
    {
        int bw = (w + 3) / 4, bh = (h + 3) / 4;
        var blockBytes = alpha ? 16 : 8;
        var outp = new byte[bw * bh * blockBytes];
        var block = new byte[64];
        Parallel.For(0, bh, by =>
        {
            var blk = new byte[64];
            for (var bx = 0; bx < bw; bx++)
            {
                for (var y = 0; y < 4; y++)
                    for (var x = 0; x < 4; x++)
                    {
                        var sx = Math.Min(w - 1, bx * 4 + x);
                        var sy = Math.Min(h - 1, by * 4 + y);
                        Buffer.BlockCopy(rgba, (sy * w + sx) * 4, blk, (y * 4 + x) * 4, 4);
                    }
                var o = (by * bw + bx) * blockBytes;
                if (alpha)
                {
                    EncodeAlpha(blk, outp, o);
                    EncodeColor(blk, outp, o + 8);
                }
                else EncodeColor(blk, outp, o);
            }
        });
        _ = block;
        return outp;
    }

    private static void EncodeAlpha(byte[] blk, byte[] outp, int o)
    {
        int mn = 255, mx = 0;
        for (var i = 0; i < 16; i++) { var a = blk[i * 4 + 3]; if (a < mn) mn = a; if (a > mx) mx = a; }
        outp[o] = (byte)mx;
        outp[o + 1] = (byte)mn;
        ulong bits = 0;
        if (mx > mn)
        {
            // 8 значений: a0, a1, 6 промежуточных (код 0 = max, 1 = min, 2..7 — от max к min)
            var pal = new int[8];
            pal[0] = mx; pal[1] = mn;
            for (var k = 1; k <= 6; k++) pal[k + 1] = ((7 - k) * mx + k * mn) / 7;
            for (var i = 0; i < 16; i++)
            {
                var a = blk[i * 4 + 3];
                int best = 0, bd = int.MaxValue;
                for (var k = 0; k < 8; k++) { var d = Math.Abs(pal[k] - a); if (d < bd) { bd = d; best = k; } }
                bits |= (ulong)best << (3 * i);
            }
        }
        for (var k = 0; k < 6; k++) outp[o + 2 + k] = (byte)(bits >> (8 * k));
    }

    private static (int r, int g, int b)[] Palette(ushort c0, ushort c1)
    {
        var p0 = From565(c0);
        var p1 = From565(c1);
        return
        [
            p0, p1,
            ((2 * p0.r + p1.r) / 3, (2 * p0.g + p1.g) / 3, (2 * p0.b + p1.b) / 3),
            ((p0.r + 2 * p1.r) / 3, (p0.g + 2 * p1.g) / 3, (p0.b + 2 * p1.b) / 3)
        ];
    }

    private static uint Indices(byte[] blk, ushort c0, ushort c1)
    {
        var pal = Palette(c0, c1);
        uint idx = 0;
        for (var i = 0; i < 16; i++)
        {
            int r = blk[i * 4], g = blk[i * 4 + 1], b = blk[i * 4 + 2];
            int best = 0, bd = int.MaxValue;
            for (var k = 0; k < 4; k++)
            {
                int dr = r - pal[k].r, dg = g - pal[k].g, db = b - pal[k].b;
                var d = dr * dr * 3 + dg * dg * 4 + db * db * 2;
                if (d < bd) { bd = d; best = k; }
            }
            idx |= (uint)best << (2 * i);
        }
        return idx;
    }

    private static long BlockError(byte[] blk, ushort c0, ushort c1, uint idx)
    {
        var pal = Palette(c0, c1);
        long e = 0;
        for (var i = 0; i < 16; i++)
        {
            var p = pal[(idx >> (2 * i)) & 3];
            int dr = blk[i * 4] - p.r, dg = blk[i * 4 + 1] - p.g, db = blk[i * 4 + 2] - p.b;
            e += dr * dr * 3 + dg * dg * 4 + db * db * 2;
        }
        return e;
    }

    /// <summary>Распаковка BC1/BC3 — для проверки качества сжатия</summary>
    private static byte[] Decode(byte[] data, int w, int h, bool alpha)
    {
        var outp = new byte[w * h * 4];
        int bw = (w + 3) / 4, bh = (h + 3) / 4, bb = alpha ? 16 : 8;
        var ap = new int[8];
        for (var by = 0; by < bh; by++)
            for (var bx = 0; bx < bw; bx++)
            {
                var o = (by * bw + bx) * bb;
                var co = alpha ? o + 8 : o;
                var c0 = (ushort)(data[co] | (data[co + 1] << 8));
                var c1 = (ushort)(data[co + 2] | (data[co + 3] << 8));
                var idx = (uint)(data[co + 4] | (data[co + 5] << 8) | (data[co + 6] << 16) | (data[co + 7] << 24));
                var pal = Palette(c0, c1);
                ulong abits = 0;
                if (alpha)
                {
                    int a0 = data[o], a1 = data[o + 1];
                    ap[0] = a0; ap[1] = a1;
                    if (a0 > a1) for (var k = 1; k <= 6; k++) ap[k + 1] = ((7 - k) * a0 + k * a1) / 7;
                    else { for (var k = 1; k <= 4; k++) ap[k + 1] = ((5 - k) * a0 + k * a1) / 5; ap[6] = 0; ap[7] = 255; }
                    for (var k = 0; k < 6; k++) abits |= (ulong)data[o + 2 + k] << (8 * k);
                }
                for (var i = 0; i < 16; i++)
                {
                    int x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
                    if (x >= w || y >= h) continue;
                    var p = pal[(idx >> (2 * i)) & 3];
                    var t = (y * w + x) * 4;
                    outp[t] = (byte)p.r; outp[t + 1] = (byte)p.g; outp[t + 2] = (byte)p.b;
                    outp[t + 3] = alpha ? (byte)ap[(int)((abits >> (3 * i)) & 7)] : (byte)255;
                }
            }
        return outp;
    }

    private static double Psnr(byte[] a, byte[] b, int w, int h, bool alpha)
    {
        double se = 0;
        long n = 0;
        var ch = alpha ? 4 : 3;
        for (var i = 0; i < w * h * 4; i += 4)
            for (var c = 0; c < ch; c++) { double d = a[i + c] - b[i + c]; se += d * d; n++; }
        var mse = se / Math.Max(1, n);
        return mse < 1e-9 ? 99 : 10 * Math.Log10(255 * 255 / mse);
    }

    private static ushort To565(float r, float g, float b) =>
        (ushort)((Math.Clamp((int)(r * 31 / 255f + 0.5f), 0, 31) << 11) | (Math.Clamp((int)(g * 63 / 255f + 0.5f), 0, 63) << 5) | Math.Clamp((int)(b * 31 / 255f + 0.5f), 0, 31));

    private static (int r, int g, int b) From565(ushort c)
    {
        int r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
        return ((r << 3) | (r >> 2), (g << 2) | (g >> 4), (b << 3) | (b >> 2));
    }

    /// <summary>Цветовой блок BC1 (4-цветный режим): концы по главной оси цветов блока</summary>
    private static void EncodeColor(byte[] blk, byte[] outp, int o)
    {
        float mr = 0, mg = 0, mb = 0;
        for (var i = 0; i < 16; i++) { mr += blk[i * 4]; mg += blk[i * 4 + 1]; mb += blk[i * 4 + 2]; }
        mr /= 16; mg /= 16; mb /= 16;
        float crr = 0, cgg = 0, cbb = 0, crg = 0, crb = 0, cgb = 0;
        for (var i = 0; i < 16; i++)
        {
            float r = blk[i * 4] - mr, g = blk[i * 4 + 1] - mg, b = blk[i * 4 + 2] - mb;
            crr += r * r; cgg += g * g; cbb += b * b; crg += r * g; crb += r * b; cgb += g * b;
        }
        // главная ось — степенной итерацией
        float vr = 1, vg = 1, vb = 1;
        for (var it = 0; it < 6; it++)
        {
            float nr = crr * vr + crg * vg + crb * vb;
            float ng = crg * vr + cgg * vg + cgb * vb;
            float nb = crb * vr + cgb * vg + cbb * vb;
            var len = MathF.Sqrt(nr * nr + ng * ng + nb * nb);
            if (len < 1e-6f) { vr = 0; vg = 0; vb = 0; break; }
            vr = nr / len; vg = ng / len; vb = nb / len;
        }
        float tmin = float.MaxValue, tmax = float.MinValue;
        for (var i = 0; i < 16; i++)
        {
            var t = (blk[i * 4] - mr) * vr + (blk[i * 4 + 1] - mg) * vg + (blk[i * 4 + 2] - mb) * vb;
            if (t < tmin) tmin = t;
            if (t > tmax) tmax = t;
        }
        if (tmin == float.MaxValue) { tmin = 0; tmax = 0; }
        var c0 = To565(mr + vr * tmax, mg + vg * tmax, mb + vb * tmax);
        var c1 = To565(mr + vr * tmin, mg + vg * tmin, mb + vb * tmin);
        if (c0 < c1) (c0, c1) = (c1, c0);
        uint idx = 0;
        if (c0 == c1)
        {
            // однотонный блок: все индексы 0
        }
        else
        {
            var p0 = From565(c0);
            var p1 = From565(c1);
            var pal = new (int r, int g, int b)[]
            {
                p0, p1,
                ((2 * p0.r + p1.r) / 3, (2 * p0.g + p1.g) / 3, (2 * p0.b + p1.b) / 3),
                ((p0.r + 2 * p1.r) / 3, (p0.g + 2 * p1.g) / 3, (p0.b + 2 * p1.b) / 3)
            };
            for (var i = 0; i < 16; i++)
            {
                int r = blk[i * 4], g = blk[i * 4 + 1], b = blk[i * 4 + 2];
                int best = 0, bd = int.MaxValue;
                for (var k = 0; k < 4; k++)
                {
                    int dr = r - pal[k].r, dg = g - pal[k].g, db = b - pal[k].b;
                    var d = dr * dr * 3 + dg * dg * 4 + db * db * 2; // вес по восприятию
                    if (d < bd) { bd = d; best = k; }
                }
                idx |= (uint)best << (2 * i);
            }
        }
        // уточнение концов методом наименьших квадратов — берём, если ошибка блока меньше
        if (c0 != c1)
        {
            var err0 = BlockError(blk, c0, c1, idx);
            float a2 = 0, b2 = 0, ab = 0, ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
            for (var i = 0; i < 16; i++)
            {
                var k = (int)((idx >> (2 * i)) & 3);
                var t = k switch { 0 => 1f, 1 => 0f, 2 => 2f / 3, _ => 1f / 3 }; // вес c0
                var u = 1 - t;
                a2 += t * t; b2 += u * u; ab += t * u;
                ax += t * blk[i * 4]; ay += t * blk[i * 4 + 1]; az += t * blk[i * 4 + 2];
                bx += u * blk[i * 4]; by += u * blk[i * 4 + 1]; bz += u * blk[i * 4 + 2];
            }
            var det = a2 * b2 - ab * ab;
            if (MathF.Abs(det) > 1e-4f)
            {
                var n0 = To565((ax * b2 - bx * ab) / det, (ay * b2 - by * ab) / det, (az * b2 - bz * ab) / det);
                var n1 = To565((bx * a2 - ax * ab) / det, (by * a2 - ay * ab) / det, (bz * a2 - az * ab) / det);
                if (n0 < n1) (n0, n1) = (n1, n0);
                if (n0 != n1)
                {
                    var nidx = Indices(blk, n0, n1);
                    if (BlockError(blk, n0, n1, nidx) < err0) { c0 = n0; c1 = n1; idx = nidx; }
                }
            }
        }
        outp[o] = (byte)c0; outp[o + 1] = (byte)(c0 >> 8);
        outp[o + 2] = (byte)c1; outp[o + 3] = (byte)(c1 >> 8);
        outp[o + 4] = (byte)idx; outp[o + 5] = (byte)(idx >> 8); outp[o + 6] = (byte)(idx >> 16); outp[o + 7] = (byte)(idx >> 24);
    }
}
