using System.Xml;
using CodeWalker.Utils;
using CodeWalker.GameFiles;

namespace ClothStudio.Engine;

/// <summary>
/// Свои расцветки одежды (из фото). Каждая — копия .ytd исходной расцветки вещи, где заменены пиксели текстуры
/// (тот же размер, A8R8G8B8 без сжатия + mip-уровни). Форма, складки и тени — от модели и карт нормалей вещи.
/// В каталоге такая расцветка — TextureVariant с файлом «custom:<путь к .ytd>»; в пак она идёт как обычная.
/// </summary>
public static class CustomTex
{
    public const string Prefix = "custom:";

    public static bool Is(string file) => file.StartsWith(Prefix, StringComparison.Ordinal);
    private static string PathOf(string file) => file[Prefix.Length..];

    public static bool Exists(ClothingItem item, string file) => Is(file) ? File.Exists(PathOf(file)) : item.Source.Exists(file);

    public static YtdFile LoadYtd(ClothingItem item, string file)
    {
        if (!Is(file)) return item.Source.Load<YtdFile>(file);
        var p = PathOf(file);
        return new LooseDirSource(Path.GetDirectoryName(p)!).Load<YtdFile>(Path.GetFileName(p));
    }

    /// <summary>Сырые байты ресурса (с заголовком RSC7) — для упаковки в dlc.rpf</summary>
    public static byte[] ReadRaw(ClothingItem item, string file) => Is(file) ? File.ReadAllBytes(PathOf(file)) : item.Source.ReadRaw(file);

    /// <summary>Текстура расцветки (первая в .ytd — её игра ставит диффузной) в RGBA.</summary>
    public static (byte[] rgba, int w, int h, int fullW, int fullH) Diffuse(ClothingItem item, int textureIndex, int maxSize)
    {
        var tv = item.Textures.ElementAtOrDefault(textureIndex) ?? throw new ArgumentException($"У вещи нет расцветки {textureIndex}");
        var tex = LoadYtd(item, tv.File).TextureDict?.Textures?.data_items?.FirstOrDefault()
                  ?? throw new InvalidDataException("В .ytd нет текстур");
        var mip = 0;
        while (mip < tex.Levels - 1 && (tex.Width >> mip) > maxSize) mip++;
        var px = DDSIO.GetPixels(tex, mip) ?? throw new InvalidDataException("Не удалось прочитать пиксели текстуры");
        var w = Math.Max(1, tex.Width >> mip);
        var h = Math.Max(1, tex.Height >> mip);
        Png.SwapRB(px); // DDSIO отдаёт BGRA
        return (px, w, h, tex.Width, tex.Height);
    }

    /// <summary>
    /// Новая расцветка: копия .ytd базовой расцветки с заменёнными пикселями (rgba — ровно размера исходной текстуры).
    /// </summary>
    public static void Create(ClothingItem item, int baseTexture, byte[] rgba, int w, int h, string outPath)
    {
        var tv = item.Textures.ElementAtOrDefault(baseTexture) ?? throw new ArgumentException($"У вещи нет расцветки {baseTexture}");
        var ytd = LoadYtd(item, tv.File);
        var tmp = Path.Combine(Path.GetTempPath(), "clothstudio_tex_" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(tmp);
        try
        {
            var doc = new XmlDocument();
            doc.LoadXml(YtdXml.GetXml(ytd, tmp));
            var first = doc.DocumentElement?.SelectSingleNode("Item") as XmlElement
                        ?? throw new InvalidDataException("В .ytd нет текстур");
            int Val(string n) => int.TryParse((first[n]?.GetAttribute("value")), out var v) ? v : 0;
            var tw = Val("Width");
            var th = Val("Height");
            if (tw != w || th != h) throw new ArgumentException($"Картинка {w}×{h}, а текстура вещи {tw}×{th}");
            if (rgba.Length < w * h * 4) throw new ArgumentException("Повреждены пиксели");
            var fileName = first["FileName"]?.InnerText ?? (first["Name"]!.InnerText + ".dds");
            var mips = Dds.MipCount(w, h);
            File.WriteAllBytes(Path.Combine(tmp, fileName), Dds.FromRgba(rgba, w, h, mips));
            if (first["Format"] is { } fmt) fmt.InnerText = "D3DFMT_A8R8G8B8";
            first["MipLevels"]?.SetAttribute("value", mips.ToString());
            var built = XmlYtd.GetYtd(doc, tmp) ?? throw new InvalidOperationException("Не удалось собрать .ytd");
            var data = built.Save();
            Directory.CreateDirectory(Path.GetDirectoryName(outPath)!);
            File.WriteAllBytes(outPath, data);
        }
        finally
        {
            try { Directory.Delete(tmp, true); } catch { /* не критично */ }
        }
    }

    /// <summary>Подключить свои расцветки к вещи каталога (после сканирования)</summary>
    public static void Attach(ClothingItem item, IEnumerable<string> files)
    {
        foreach (var f in files)
        {
            var key = Prefix + f;
            if (!File.Exists(f) || item.Textures.Any(t => t.File == key)) continue;
            item.Textures.Add(new TextureVariant(item.Textures.Count, key));
        }
    }
}
