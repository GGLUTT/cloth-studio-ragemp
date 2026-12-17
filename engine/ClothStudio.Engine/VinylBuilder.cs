using System.Globalization;
using System.Security;
using System.Text;
using System.Text.Json;
using System.Xml;
using System.Xml.Linq;
using CodeWalker.GameFiles;
using SharpDX;

namespace ClothStudio.Engine;

/// <summary>Стикер, уже спроецированный на кузов: треугольники в координатах модели машины (GTA, Z вверх).</summary>
public sealed record VinylSticker(string RawPath, int Width, int Height, float[] Positions, float[] Normals, float[] Uvs);

/// <summary>Одна ливрея: название в тюнинге и её стикеры.</summary>
public sealed record VinylLivery(string Label, List<VinylSticker> Stickers);

/// <summary>
/// Liveries — все ливреи машины разом: собираются в один пак, каждая — отдельный пункт «Ливрея» в тюнинге.
/// Ливреи Cloth Studio, уже лежащие в паке (прошлые выгрузки), заменяются — так их можно править и перевыгружать.
/// Без Liveries — одна ливрея из Label/Stickers (и режим «вшить»).
/// </summary>
public sealed record VinylParams(string JobId, string VehicleId, string Label, string OutputDir, List<VinylSticker> Stickers, bool Bake = false,
    List<VinylLivery>? Liveries = null);

public sealed record VinylLiveryResult(string Label, string Part, int Index);

public sealed record VinylResult(string OutputPath, long SizeBytes, string ModelName, int LiveryIndex, string PackFolder, List<string> Warnings,
    List<VinylLiveryResult>? Liveries = null);

/// <summary>
/// Винилы → ливрея в игре. Создаётся деталь тюнинга VMT_LIVERY_MOD (yft с сеткой стикеров по форме кузова
/// и их текстурами), она добавляется в набор тюнинга машины (carcols.meta), и собирается копия dlc.rpf машины.
/// Образец детали — родная деталь тюнинга этой же машины (тот же формат вершин и скелет «chassis»).
/// </summary>
public sealed class VinylBuilder(ProgressSink progress, CatalogScanner scanner)
{
    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    private static string F(float v) => float.IsFinite(v) ? v.ToString("0.#######", Inv) : "0";
    private static readonly uint[] StickerShaders = new[] { "vehicle_badges", "vehicle_decal", "vehicle_decal2", "vehicle_licenseplate" }
        .Select(JenkHash.GenHash).ToArray();
    private static readonly uint DiffuseSampler = JenkHash.GenHash("diffusesampler");

    public VinylResult Build(VinylParams req, VehicleItem veh, IReadOnlyList<VehicleItem> allVehicles)
    {
        try { return BuildCore(req, veh, allVehicles); }
        catch (OperationCanceledException)
        {
            DlcBuilder.TryDelete(Path.Combine(req.OutputDir, "_tmp"));
            throw; // недособранный dlc.rpf удаляет сам упаковщик
        }
    }

    private VinylResult BuildCore(VinylParams req, VehicleItem veh, IReadOnlyList<VehicleItem> allVehicles)
    {
        var liveries = (req.Liveries ?? [new VinylLivery(req.Label, req.Stickers)]).Where(l => l.Stickers.Count > 0).ToList();
        if (req.Bake ? req.Stickers.Count == 0 : liveries.Count == 0) throw new InvalidOperationException("Нет поставленных стикеров");
        if (veh.Source is not RpfDirSource vehSrc) throw new InvalidOperationException("Машина не из dlc.rpf — выгрузка ливреи поддерживается только для паков dlc.rpf");
        var warnings = new List<string>();
        var model = veh.SpawnName;
        var tmp = Path.Combine(req.OutputDir, "_tmp");
        if (Directory.Exists(tmp)) Directory.Delete(tmp, true);
        Directory.CreateDirectory(tmp);

        // корневой архив пака
        var root = vehSrc.Dir.File;
        while (root.Parent != null) root = root.Parent;
        var rootPath = root.GetPhysicalFilePath();
        var packFolder = new DirectoryInfo(Path.GetDirectoryName(rootPath)!).Name;
        var allEntries = AllEntries(root).ToList();

        // 1. образец: самая маленькая деталь тюнинга этой машины со скином на 1 кость
        progress.Report(req.JobId, 0.05, "Поиск образца детали тюнинга");
        // своя деталь → деталь другой подключённой машины → деталь тюнинга из файлов игры
        // (формат деталей одинаковый у всех машин: скелет из одной кости, крепится к «chassis»)
        RpfFileEntry? template = null;
        static bool Fits(RpfFileEntry e)
        {
            try
            {
                var frag = RpfFile.GetFile<YftFile>(e)?.Fragment;
                var m = frag?.Drawable?.DrawableModels?.High;
                return m is { Length: > 0 } && (frag!.Drawable.Skeleton?.Bones?.Items?.Length ?? 0) == 1;
            }
            catch { return false; }
        }
        // свои прошлые ливреи образцом не берём — нужна родная деталь тюнинга
        IEnumerable<RpfFileEntry> ModEntries(VehicleItem v) => v.ModSources
            .Where(kv => !kv.Key.Contains("_csvinyl_", StringComparison.OrdinalIgnoreCase))
            .OrderBy(kv => kv.Key)
            .Select(kv => (kv.Value as RpfDirSource)?.Dir.Files.FirstOrDefault(f => f.NameLower == kv.Key.ToLowerInvariant() + ".yft"))
            .OfType<RpfFileEntry>();

        if (!req.Bake)
        foreach (var e in ModEntries(veh))
            if ((template == null || e.GetFileSize() < template.GetFileSize()) && Fits(e)) template = e;
        if (template == null && !req.Bake)
            foreach (var other in allVehicles.Where(v => v.Id != veh.Id))
            {
                template = ModEntries(other).OrderBy(e => e.GetFileSize()).Take(6).FirstOrDefault(Fits);
                if (template != null) { warnings.Add($"У машины нет своих деталей тюнинга — образец взят у {other.SpawnName}"); break; }
            }
        if (template == null && !req.Bake && GameAssets.Index() is { } game)
        {
            var modWords = new[] { "_spoiler", "_bumf", "_bumr", "_skirt", "_wing", "_bonnet", "_roof", "_grill", "_exh" };
            template = game.models
                .Where(kv => kv.Value.file.EndsWith(".yft", StringComparison.OrdinalIgnoreCase) && modWords.Any(w => kv.Key.Contains(w))
                             && kv.Value.src is RpfDirSource d && d.Dir.Path.Contains("vehiclemods", StringComparison.OrdinalIgnoreCase))
                .Select(kv => (kv.Value.src as RpfDirSource)?.Dir.Files.FirstOrDefault(f => f.Name.Equals(kv.Value.file, StringComparison.OrdinalIgnoreCase)))
                .OfType<RpfFileEntry>()
                .Take(40)
                .FirstOrDefault(Fits);
            if (template != null) warnings.Add($"Образец детали взят из файлов игры ({template.Name})");
        }
        if (template == null && !req.Bake)
            throw new InvalidOperationException("Не найден образец детали тюнинга: у машины нет своих деталей, а папка GTA V не указана в «Настройках»");

        // 2. шейдер наклейки — из кузова машины (vehicle_badges/decal), иначе из образца
        progress.Report(req.JobId, 0.15, "Шейдер наклейки");
        var bodyEntry = vehSrc.Dir.Files.First(f => f.NameLower == model + ".yft");
        var bodyFrag = RpfFile.GetFile<YftFile>(bodyEntry).Fragment;
        var body = bodyFrag.Drawable;
        var shader = body.ShaderGroup?.Shaders?.data_items?.FirstOrDefault(s => StickerShaders.Contains(s.Name.Hash) && HasDiffuse(s));
        if (shader == null && req.Bake)
        {
            shader = body.ShaderGroup?.Shaders?.data_items?.FirstOrDefault(HasDiffuse)
                     ?? throw new InvalidOperationException("В кузове нет шейдера с текстурой для наклейки");
            warnings.Add("В кузове нет шейдера эмблем — использован обычный шейдер кузова");
        }
        if (shader == null)
        {
            var tf = RpfFile.GetFile<YftFile>(template!).Fragment.Drawable;
            shader = tf.ShaderGroup?.Shaders?.data_items?.FirstOrDefault(HasDiffuse)
                     ?? throw new InvalidOperationException("Не найден шейдер с текстурой для наклейки");
            warnings.Add("В кузове нет шейдера эмблем — использован шейдер детали-образца (прозрачность может не работать)");
        }
        var shaderXml = new StringBuilder();
        shader.WriteXml(shaderXml, 4);
        if (req.Bake) return Bake(req, model, root, allEntries, vehSrc, packFolder, shaderXml.ToString(), warnings, tmp);
        template = template!;

        // 3. детали ливрей: по одной на ливрею, из XML образца (меняем шейдеры, текстуры и сетку)
        var map = VinylBones.From(bodyFrag);
        XmlDocument? bodyDoc = null;
        var templateXml = MetaXml.GetXml(template, template.File.ExtractFile(template), out _, tmp);
        var parts = new List<(string name, string label, byte[] yft)>();
        var movedAll = new SortedSet<string>();
        for (var k = 0; k < liveries.Count; k++)
        {
            var lv = liveries[k];
            var partName = $"{model}_csvinyl_{k + 1}";
            progress.Report(req.JobId, 0.2 + 0.3 * k / liveries.Count, $"Сборка детали {partName}.yft ({lv.Label})");
            var doc = new XmlDocument();
            doc.LoadXml(templateXml);
            var texDir = Path.Combine(tmp, partName);
            Directory.CreateDirectory(texDir);

            // куски на дверях/капоте/багажнике привязываем к их костям — иначе при открытии двери винил висит в воздухе
            var triBones = lv.Stickers.Select(st => map?.TriangleBones(st) ?? new int[st.Positions.Length / 9]).ToList();
            var boneCount = 1;
            if (map != null && triBones.Any(b => b.Any(x => x != 0)))
            {
                // деталь получает скелет кузова (кости сопоставляются с машиной по тегам) — сетка скинится на кости деталей
                if (bodyDoc == null)
                {
                    var bodyDir = Path.Combine(tmp, "_body");
                    Directory.CreateDirectory(bodyDir);
                    bodyDoc = new XmlDocument();
                    bodyDoc.LoadXml(MetaXml.GetXml(bodyEntry, bodyEntry.File.ExtractFile(bodyEntry), out _, bodyDir));
                }
                CopySkeleton(bodyDoc, doc);
                boneCount = map.BoneCount;
                foreach (var x in triBones.SelectMany(b => b).Where(x => x != 0).Distinct()) movedAll.Add(map.BoneNames[x]);
            }
            BuildPartXml(doc, partName, shaderXml.ToString(), lv.Stickers, texDir, triBones, boneCount);
            var yft = XmlMeta.GetData(doc, MetaFormat.Yft, texDir) ?? throw new InvalidOperationException($"Не удалось собрать yft ливреи «{lv.Label}»");
            parts.Add((partName, string.IsNullOrWhiteSpace(lv.Label) ? partName : lv.Label, yft));
        }
        if (movedAll.Count > 0)
            warnings.Add("Части винила на " + string.Join(", ", movedAll) + " привязаны к своим деталям — открываются вместе с ними");

        // 4. carcols / carvariations: прошлые ливреи Cloth Studio убираем, текущие добавляем по порядку
        progress.Report(req.JobId, 0.5, "Набор тюнинга (carcols.meta)");
        var carcolsE = allEntries.OfType<RpfFileEntry>().FirstOrDefault(e => e.NameLower == "carcols.meta")
                       ?? throw new InvalidOperationException("В паке нет carcols.meta");
        var carvarE = allEntries.OfType<RpfFileEntry>().FirstOrDefault(e => e.NameLower == "carvariations.meta");
        var carcols = XDocument.Load(new MemoryStream(carcolsE.File.ExtractFile(carcolsE)));
        var carvar = carvarE != null ? XDocument.Load(new MemoryStream(carvarE.File.ExtractFile(carvarE))) : null;
        var ours = model + "_csvinyl_";
        var removed = carcols.Descendants("visibleMods").Elements("Item")
            .Where(m => (m.Element("modelName")?.Value.Trim() ?? "").StartsWith(ours, StringComparison.OrdinalIgnoreCase)).ToList();
        removed.ForEach(m => m.Remove());
        if (removed.Count > 0) warnings.Add($"Прошлые ливреи Cloth Studio в паке заменены ({removed.Count} → {parts.Count})");
        var results = new List<VinylLiveryResult>();
        var carvarChanged = false;
        foreach (var (name, label, _) in parts)
        {
            var idx = AddLiveryMod(carcols, carvar, model, name, label, warnings, out var changed);
            carvarChanged |= changed;
            results.Add(new VinylLiveryResult(label, name, idx));
        }

        // 5. копия dlc.rpf с деталями ливрей (старые детали Cloth Studio не копируем)
        progress.Report(req.JobId, 0.6, "Копирование пака");
        var rootPrefix = root.Name.ToLowerInvariant() + "\\";
        var files = new Dictionary<string, byte[]>();
        var list = allEntries.OfType<RpfFileEntry>()
            .Where(e => !e.NameLower.EndsWith(".rpf") && !(e.NameLower.StartsWith(ours) && e.NameLower.EndsWith(".yft"))).ToList();
        for (var i = 0; i < list.Count; i++)
        {
            var e = list[i];
            var rel = Rel(e.Path, rootPrefix);
            if (e == carcolsE) files[rel] = Xml(carcols);
            else if (e == carvarE && carvarChanged && carvar != null) files[rel] = Xml(carvar);
            else files[rel] = Raw(e);
            if (i % 10 == 0) progress.Report(req.JobId, 0.6 + 0.2 * i / list.Count, $"Копирование {e.Name}");
        }
        var bodyRel = Rel(bodyEntry.Path, rootPrefix);
        var partDir = bodyRel[..(bodyRel.LastIndexOf('/') + 1)];
        foreach (var (name, _, yft) in parts) files[partDir + name + ".yft"] = yft;

        progress.Report(req.JobId, 0.85, "Упаковка dlc.rpf");
        var outDir = Path.Combine(req.OutputDir, "dlcpacks", packFolder);
        Directory.CreateDirectory(outDir);
        var outRpf = Path.Combine(outDir, "dlc.rpf");
        RpfPacker.Pack(outRpf, files, (p, d) => progress.Report(req.JobId, 0.85 + 0.12 * p, d));

        // проверка: каждая деталь открывается
        var check = new RpfFile(outRpf, "dlc.rpf");
        check.ScanStructure(null, null);
        var checkEntries = AllEntries(check).OfType<RpfFileEntry>().ToList();
        foreach (var (name, _, _) in parts)
        {
            var back = checkEntries.FirstOrDefault(e => e.NameLower == name + ".yft");
            if (back == null || RpfFile.GetFile<YftFile>(back)?.Fragment?.Drawable == null)
                throw new InvalidOperationException($"Проверка не пройдена: {name}.yft не читается из собранного архива");
        }

        File.WriteAllText(Path.Combine(req.OutputDir, "УСТАНОВКА.txt"), string.Join("\r\n", new[]
        {
            $"Cloth Studio — ливреи для {model}: {parts.Count}", "",
            $"1. Замените оригинальную папку пака {packFolder} на dlcpacks/{packFolder} отсюда (сделайте копию оригинала).",
            "2. В игре ливреи — детали тюнинга «Ливрея» (VMT_LIVERY_MOD). Скриптом: SetVehicleModKit(veh, 0); SetVehicleMod(veh, 48, номер, false)",
        }.Concat(results.Select(r => $"   {r.Index} — «{r.Label}» ({r.Part}.yft)")).Concat(new[]
        {
            "3. Повторная выгрузка заменяет все ливреи Cloth Studio на текущий список из редактора.", ""
        })), new UTF8Encoding(true));
        File.WriteAllText(Path.Combine(req.OutputDir, "build_report.json"), JsonSerializer.Serialize(new
        {
            vehicle = model, pack = packFolder, liveries = results, template = template.Name, shader = shader.Name.ToString(), warnings
        }, new JsonSerializerOptions { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
        try { Directory.Delete(tmp, true); } catch { }

        progress.Report(req.JobId, 1, "Готово");
        return new VinylResult(req.OutputDir, new FileInfo(outRpf).Length, string.Join(", ", parts.Select(x => x.name)),
            results[0].Index, packFolder, warnings, results);
    }

    // ---------------- «вшить в кузов навсегда» ----------------

    /// <summary>Стикеры добавляются сеткой прямо в модель кузова (model.yft и model_hi.yft) — видны всегда, без тюнинга.</summary>
    private VinylResult Bake(VinylParams req, string model, RpfFile root, List<RpfEntry> allEntries, RpfDirSource vehSrc,
        string packFolder, string shaderInner, List<string> warnings, string tmp)
    {
        var targets = vehSrc.Dir.Files.Where(f => f.NameLower == model + ".yft" || f.NameLower == model + "_hi.yft").ToList();
        var rootPrefix = root.Name.ToLowerInvariant() + "\\";
        var replaced = new Dictionary<string, byte[]>();
        var stamp = DateTime.Now.ToString("HHmmss");
        for (var t = 0; t < targets.Count; t++)
        {
            var e = targets[t];
            progress.Report(req.JobId, 0.2 + 0.35 * t / targets.Count, $"Вшиваю стикеры в {e.Name}");
            var dir = Path.Combine(tmp, Path.GetFileNameWithoutExtension(e.Name));
            Directory.CreateDirectory(dir);
            var doc = new XmlDocument();
            doc.LoadXml(MetaXml.GetXml(e, e.File.ExtractFile(e), out _, dir));
            var drawable = doc.DocumentElement!["Drawable"] ?? throw new InvalidDataException($"{e.Name}: нет Drawable");
            var sg = drawable["ShaderGroup"] ?? throw new InvalidDataException($"{e.Name}: нет шейдеров");
            var shaders = sg["Shaders"] ?? throw new InvalidDataException($"{e.Name}: нет шейдеров");
            var txd = sg["TextureDictionary"];
            if (txd == null) sg.PrependChild(txd = doc.CreateElement("TextureDictionary"));
            // модель со скином: в ней сетка может принадлежать разным костям (двери, капот…)
            var models = drawable["DrawableModelsHigh"]?.SelectNodes("Item")?.OfType<XmlElement>().ToList() ?? [];
            var skinnedModel = models.FirstOrDefault(m => m["HasSkin"]?.GetAttribute("value") == "1");
            var high = (skinnedModel ?? models.FirstOrDefault())?["Geometries"]
                       ?? throw new InvalidDataException($"{e.Name}: нет моделей");
            var baseIndex = shaders.SelectNodes("Item")!.Count;
            var map = skinnedModel != null ? VinylBones.From(RpfFile.GetFile<YftFile>(e).Fragment) : null;
            if (map == null && t == 0) warnings.Add("У кузова нет скина — винил на дверях не будет открываться вместе с ними");
            var boneCount = map?.BoneCount ?? 1;
            var moved = new HashSet<string>();

            for (var i = 0; i < req.Stickers.Count; i++)
            {
                var s = req.Stickers[i];
                var tex = $"{model}_csv{stamp}_{i + 1}";
                var mips = Dds.MipCount(s.Width, s.Height);
                File.WriteAllBytes(Path.Combine(dir, tex + ".dds"), Dds.FromRgba(File.ReadAllBytes(s.RawPath), s.Width, s.Height, mips));
                Append(txd, TextureItemXml(tex, s.Width, s.Height, mips));
                Append(shaders, ShaderItemXml(shaderInner, tex));
                var tb = map?.TriangleBones(s) ?? new int[s.Positions.Length / 9];
                foreach (var b in tb) if (b != 0) moved.Add(map!.BoneNames[b]);
                foreach (var (part, ptb) in Chunks(s, tb))
                    Append(high, GeometryItemXml(part, baseIndex + i, ptb, boneCount, out _, out _));
            }
            if (moved.Count > 0 && t == 0)
                warnings.Add("Части винила на " + string.Join(", ", moved.OrderBy(x => x)) + " привязаны к своим деталям — открываются вместе с ними");
            var data = XmlMeta.GetData(doc, MetaFormat.Yft, dir) ?? throw new InvalidOperationException($"Не удалось пересобрать {e.Name}");
            replaced[Rel(e.Path, rootPrefix)] = data;
        }

        // копия пака с изменёнными моделями кузова
        progress.Report(req.JobId, 0.6, "Копирование пака");
        var files = new Dictionary<string, byte[]>();
        var list = allEntries.OfType<RpfFileEntry>().Where(x => !x.NameLower.EndsWith(".rpf")).ToList();
        for (var i = 0; i < list.Count; i++)
        {
            var rel = Rel(list[i].Path, rootPrefix);
            files[rel] = replaced.TryGetValue(rel, out var d) ? d : Raw(list[i]);
        }
        progress.Report(req.JobId, 0.85, "Упаковка dlc.rpf");
        var outDir = Path.Combine(req.OutputDir, "dlcpacks", packFolder);
        Directory.CreateDirectory(outDir);
        var outRpf = Path.Combine(outDir, "dlc.rpf");
        RpfPacker.Pack(outRpf, files, (p, d) => progress.Report(req.JobId, 0.85 + 0.12 * p, d));

        var check = new RpfFile(outRpf, "dlc.rpf");
        check.ScanStructure(null, null);
        foreach (var name in targets.Select(x => x.NameLower))
        {
            var back = AllEntries(check).OfType<RpfFileEntry>().FirstOrDefault(x => x.NameLower == name);
            if (back == null || RpfFile.GetFile<YftFile>(back)?.Fragment?.Drawable == null)
                throw new InvalidOperationException($"Проверка не пройдена: {name} не читается из собранного архива");
        }
        File.WriteAllText(Path.Combine(req.OutputDir, "УСТАНОВКА.txt"), string.Join("\r\n",
            $"Cloth Studio — винил вшит в кузов {model}", "",
            $"1. Замените оригинальную папку пака {packFolder} на dlcpacks/{packFolder} отсюда (сделайте копию оригинала).",
            "2. Винил виден всегда — снять или переключить его в тюнинге нельзя.",
            "3. Чтобы убрать — верните оригинальный пак.", ""), new UTF8Encoding(true));
        try { Directory.Delete(tmp, true); } catch { }
        progress.Report(req.JobId, 1, "Готово");
        return new VinylResult(req.OutputDir, new FileInfo(outRpf).Length, string.Join(", ", targets.Select(x => x.Name)), -1, packFolder, warnings);
    }

    private static void Append(XmlElement parent, string xml)
    {
        var f = parent.OwnerDocument.CreateDocumentFragment();
        f.InnerXml = xml;
        parent.AppendChild(f);
    }

    private static string TextureItemXml(string tex, int w, int h, int mips = 1) =>
        $"<Item><Name>{tex}</Name><Unk32 value=\"128\" /><Usage>DIFFUSE</Usage><UsageFlags>UNK24</UsageFlags><ExtraFlags value=\"0\" />" +
        $"<Width value=\"{w}\" /><Height value=\"{h}\" /><MipLevels value=\"{mips}\" /><Format>D3DFMT_A8R8G8B8</Format><FileName>{tex}.dds</FileName></Item>";

    /// <summary>
    /// Геометрия GTA — не больше 65535 вершин (16-битные индексы). Плёнка на весь кузов больше —
    /// режем на куски по целым треугольникам, все с тем же шейдером.
    /// </summary>
    private static IEnumerable<(VinylSticker part, int[] triBones)> Chunks(VinylSticker s, int[] triBones)
    {
        const int MaxVerts = 60000; // кратно 3
        var n = s.Positions.Length / 3;
        if (n <= MaxVerts) { yield return (s, triBones); yield break; }
        for (var start = 0; start < n; start += MaxVerts)
        {
            var count = Math.Min(MaxVerts, n - start);
            yield return (s with
            {
                Positions = s.Positions[(start * 3)..((start + count) * 3)],
                Normals = s.Normals[(start * 3)..((start + count) * 3)],
                Uvs = s.Uvs[(start * 2)..((start + count) * 2)]
            }, triBones.Skip(start / 3).Take(count / 3).ToArray());
        }
    }

    private static string ShaderItemXml(string shaderInner, string tex)
    {
        var sh = new XmlDocument();
        sh.LoadXml("<Item>" + shaderInner + "</Item>");
        foreach (XmlElement p in sh.DocumentElement!.SelectNodes("Parameters/Item")!)
            if (p.GetAttribute("name").Equals("DiffuseSampler", StringComparison.OrdinalIgnoreCase) && p["Name"] is { } nm) nm.InnerText = tex;
        return sh.DocumentElement.OuterXml;
    }

    /// <summary>
    /// Геометрия стикера: формат вершин кузова (GTAV1 со скином). Каждый треугольник — на кости своей детали
    /// (triBones; 0 = chassis). BoneIDs — тождественный список костей скелета, индекс в вершине = номер кости.
    /// </summary>
    private static string GeometryItemXml(VinylSticker s, int shaderIndex, int[] triBones, int boneCount, out Vector3 gmin, out Vector3 gmax)
    {
        var n = s.Positions.Length / 3;
        gmin = new Vector3(float.MaxValue);
        gmax = new Vector3(float.MinValue);
        var data = new StringBuilder();
        for (var v = 0; v < n; v++)
        {
            var p = new Vector3(s.Positions[v * 3], s.Positions[v * 3 + 1], s.Positions[v * 3 + 2]);
            var nn = new Vector3(s.Normals[v * 3], s.Normals[v * 3 + 1], s.Normals[v * 3 + 2]);
            if (nn.LengthSquared() < 1e-6f) nn = Vector3.UnitZ; else nn.Normalize();
            p += nn * 0.003f;
            gmin = Vector3.Min(gmin, p);
            gmax = Vector3.Max(gmax, p);
            var t = Vector3.Cross(MathF.Abs(nn.Z) < 0.9f ? Vector3.UnitZ : Vector3.UnitX, nn);
            t.Normalize();
            var b = v / 3 < triBones.Length ? Math.Clamp(triBones[v / 3], 0, Math.Max(0, boneCount - 1)) : 0;
            data.Append($"{F(p.X)} {F(p.Y)} {F(p.Z)}   0 0 255 0   0 0 {b} 0   {F(nn.X)} {F(nn.Y)} {F(nn.Z)}   255 255 255 255   " +
                        $"{F(s.Uvs[v * 2])} {F(s.Uvs[v * 2 + 1])}   0 0   {F(t.X)} {F(t.Y)} {F(t.Z)} 1\n");
        }
        var boneIds = boneCount > 1 ? string.Join(", ", Enumerable.Range(0, Math.Min(boneCount, 255))) : "0";
        return $"""
            <Item>
             <ShaderIndex value="{shaderIndex}" />
             <BoundingBoxMin x="{F(gmin.X)}" y="{F(gmin.Y)}" z="{F(gmin.Z)}" w="0" />
             <BoundingBoxMax x="{F(gmax.X)}" y="{F(gmax.Y)}" z="{F(gmax.Z)}" w="0" />
             <BoneIDs>{boneIds}</BoneIDs>
             <VertexBuffer>
              <Flags value="0" />
              <Layout type="GTAV1"><Position /><BlendWeights /><BlendIndices /><Normal /><Colour0 /><TexCoord0 /><TexCoord1 /><Tangent /></Layout>
              <Data>
            {data}  </Data>
             </VertexBuffer>
             <IndexBuffer><Data>{string.Join(' ', Enumerable.Range(0, n))}</Data></IndexBuffer>
            </Item>
            """;
    }

    private static bool HasDiffuse(ShaderFX s)
    {
        var h = s.ParametersList?.Hashes;
        var p = s.ParametersList?.Parameters;
        if (h == null || p == null) return false;
        for (var i = 0; i < h.Length && i < p.Length; i++)
            if ((uint)h[i] == DiffuseSampler && p[i].DataType == 0) return true;
        return false;
    }

    private static IEnumerable<RpfEntry> AllEntries(RpfFile f)
    {
        foreach (var e in f.AllEntries ?? []) yield return e;
        foreach (var c in f.Children ?? [])
            foreach (var e in AllEntries(c)) yield return e;
    }

    private static string Rel(string path, string rootPrefix)
    {
        var p = path.Replace('/', '\\');
        if (p.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase)) p = p[rootPrefix.Length..];
        return p.Replace('\\', '/');
    }

    private static byte[] Raw(RpfFileEntry e)
    {
        var data = e.File.ExtractFile(e) ?? throw new IOException($"Не удалось прочитать {e.Path}");
        return e is RpfResourceFileEntry re ? ResourceBuilder.AddResourceHeader(re, ResourceBuilder.Compress(data)) : data;
    }

    private static byte[] Xml(XDocument d)
    {
        using var ms = new MemoryStream();
        using (var w = XmlWriter.Create(ms, new XmlWriterSettings { Encoding = new UTF8Encoding(false), Indent = true }))
            d.Save(w);
        return ms.ToArray();
    }

    // ---------------- деталь (XML фрагмента) ----------------

    private static void BuildPartXml(XmlDocument doc, string partName, string shaderInner, List<VinylSticker> stickers, string texDir,
        List<int[]> triBones, int boneCount)
    {
        var frag = doc.DocumentElement!;
        SetText(frag, "Name", $"pack:/{partName}");
        var drawable = frag["Drawable"] ?? throw new InvalidDataException("В образце нет Drawable");
        foreach (var n in new[] { "DrawableModelsMedium", "DrawableModelsLow", "DrawableModelsVeryLow" })
            if (drawable[n] is { } x) drawable.RemoveChild(x);

        // шейдеры + встроенные текстуры
        var sg = new StringBuilder("<ShaderGroup>\n<TextureDictionary>\n");
        var shaders = new StringBuilder("<Shaders>\n");
        for (var i = 0; i < stickers.Count; i++)
        {
            var s = stickers[i];
            var tex = $"{partName}_{i + 1}";
            var rgba = File.ReadAllBytes(s.RawPath);
            var mips = Dds.MipCount(s.Width, s.Height);
            File.WriteAllBytes(Path.Combine(texDir, tex + ".dds"), Dds.FromRgba(rgba, s.Width, s.Height, mips));
            sg.Append(TextureItemXml(tex, s.Width, s.Height, mips)).Append('\n');
            var sh = new XmlDocument();
            sh.LoadXml("<Item>" + shaderInner + "</Item>");
            foreach (XmlElement p in sh.DocumentElement!.SelectNodes("Parameters/Item")!)
                if (p.GetAttribute("name").Equals("DiffuseSampler", StringComparison.OrdinalIgnoreCase) && p["Name"] is { } nm) nm.InnerText = tex;
            shaders.Append(sh.DocumentElement.OuterXml).Append('\n');
        }
        sg.Append("</TextureDictionary>\n").Append(shaders).Append("</Shaders>\n</ShaderGroup>");
        Replace(drawable, "ShaderGroup", sg.ToString());

        // сетка: по геометрии на стикер; формат вершин — как у образца (GTAV1 со скином)
        var min = new Vector3(float.MaxValue);
        var max = new Vector3(float.MinValue);
        var geoms = new StringBuilder();
        for (var i = 0; i < stickers.Count; i++)
        {
            foreach (var (part, ptb) in Chunks(stickers[i], triBones[i]))
            {
                geoms.Append(GeometryItemXml(part, i, ptb, boneCount, out var gmin, out var gmax)).Append('\n');
                min = Vector3.Min(min, gmin);
                max = Vector3.Max(max, gmax);
            }
        }
        Replace(drawable, "DrawableModelsHigh", $"""
            <DrawableModelsHigh>
             <Item>
              <RenderMask value="255" />
              <Flags value="1" />
              <HasSkin value="1" />
              <BoneIndex value="0" />
              <Unknown1 value="{boneCount}" />
              <Geometries>
            {geoms}
              </Geometries>
             </Item>
            </DrawableModelsHigh>
            """);

        // габариты
        var c = (min + max) / 2;
        var r = (max - min).Length() / 2;
        foreach (var el in new[] { frag, drawable })
        {
            SetVec(el, "BoundingSphereCenter", c);
            if (el["BoundingSphereRadius"] is { } br) br.SetAttribute("value", F(r));
        }
        SetVec(drawable, "BoundingBoxMin", min);
        SetVec(drawable, "BoundingBoxMax", max);
    }

    /// <summary>Скелет кузова (кости, суставы, поза фрагмента) — в деталь-ливрею вместо её одной кости.</summary>
    private static void CopySkeleton(XmlDocument from, XmlDocument to)
    {
        var src = from.DocumentElement!;
        var dst = to.DocumentElement!;
        var sd = src["Drawable"] ?? throw new InvalidDataException("В кузове нет Drawable");
        var dd = dst["Drawable"] ?? throw new InvalidDataException("В образце нет Drawable");
        var skel = sd["Skeleton"] ?? throw new InvalidDataException("В кузове нет скелета");

        var newSkel = (XmlElement)to.ImportNode(skel, true);
        if (dd["Skeleton"] is { } old) dd.ReplaceChild(newSkel, old);
        else dd.InsertBefore(newSkel, dd["DrawableModelsHigh"]);

        if (dd["Joints"] is { } oj) dd.RemoveChild(oj);
        if (sd["Joints"] is { } j) dd.InsertAfter(to.ImportNode(j, true), newSkel);

        if (src["BoneTransforms"] is { } bt)
        {
            var nb = to.ImportNode(bt, true);
            if (dst["BoneTransforms"] is { } ob) dst.ReplaceChild(nb, ob);
            else dst.InsertAfter(nb, dd);
        }
    }

    private static void Replace(XmlElement parent, string name, string xml)
    {
        var frag = parent.OwnerDocument.CreateDocumentFragment();
        frag.InnerXml = xml;
        if (parent[name] is { } old) parent.ReplaceChild(frag, old);
        else parent.AppendChild(frag);
    }

    private static void SetText(XmlElement parent, string name, string text)
    {
        if (parent[name] is { } e) e.InnerText = text;
    }

    private static void SetVec(XmlElement parent, string name, Vector3 v)
    {
        if (parent[name] is not { } e) return;
        e.SetAttribute("x", F(v.X));
        e.SetAttribute("y", F(v.Y));
        e.SetAttribute("z", F(v.Z));
    }

    // ---------------- carcols ----------------

    /// <summary>Добавляет ливрею в набор тюнинга машины. Возвращает индекс ливреи (для SetVehicleMod 48).</summary>
    private static int AddLiveryMod(XDocument carcols, XDocument? carvar, string model, string partName, string label, List<string> warnings, out bool carvarChanged)
    {
        carvarChanged = false;
        var kits = carcols.Root!.Element("Kits");
        if (kits == null) carcols.Root.Add(kits = new XElement("Kits"));

        var variation = carvar?.Descendants("variationData").Elements("Item")
            .FirstOrDefault(i => string.Equals(i.Element("modelName")?.Value.Trim(), model, StringComparison.OrdinalIgnoreCase));
        var kitNames = variation?.Element("kits")?.Elements("Item").Select(k => k.Value.Trim()).ToList() ?? [];
        var kit = kits.Elements("Item").FirstOrDefault(k => kitNames.Contains(k.Element("kitName")?.Value.Trim() ?? "", StringComparer.OrdinalIgnoreCase))
                  ?? kits.Elements("Item").FirstOrDefault(k => k.Element("visibleMods")?.Elements("Item")
                      .Any(m => (m.Element("modelName")?.Value.Trim() ?? "").StartsWith(model + "_", StringComparison.OrdinalIgnoreCase)) == true);
        if (kit == null)
        {
            var ids = kits.Descendants("id").Select(x => int.TryParse(x.Attribute("value")?.Value, out var v) ? v : 0).ToHashSet();
            var id = 3000;
            while (ids.Contains(id)) id++;
            var name = $"{id}_{model}_csmodkit";
            kit = new XElement("Item",
                new XElement("kitName", name), new XElement("id", new XAttribute("value", id)), new XElement("kitType", "MKT_SPECIAL"),
                new XElement("visibleMods"), new XElement("linkMods"), new XElement("statMods"), new XElement("slotNames"),
                new XElement("liveryNames"), new XElement("livery2Names"));
            kits.Add(kit);
            if (variation != null)
            {
                var k = variation.Element("kits");
                if (k == null) variation.Add(k = new XElement("kits"));
                k.Add(new XElement("Item", name));
                carvarChanged = true;
            }
            else warnings.Add("Машины нет в carvariations.meta — создан набор тюнинга, но его надо привязать вручную");
        }

        var visible = kit.Element("visibleMods");
        if (visible == null) kit.Add(visible = new XElement("visibleMods"));
        var liveryIndex = visible.Elements("Item").Count(m => m.Element("type")?.Value.Trim() == "VMT_LIVERY_MOD");
        visible.Add(new XElement("Item",
            new XElement("modelName", partName),
            new XElement("modShopLabel", string.IsNullOrWhiteSpace(label) ? partName : label),
            new XElement("linkedModels"),
            new XElement("turnOffBones"),
            new XElement("type", "VMT_LIVERY_MOD"),
            new XElement("bone", "chassis"),
            new XElement("collisionBone", "chassis"),
            new XElement("cameraPos", "VMCP_DEFAULT"),
            new XElement("audioApply", new XAttribute("value", "1.000000")),
            new XElement("weight", new XAttribute("value", "0")),
            new XElement("turnOffExtra", new XAttribute("value", "false")),
            new XElement("disableBonnetCamera", new XAttribute("value", "false")),
            new XElement("allowBonnetSlide", new XAttribute("value", "true"))));
        return liveryIndex;
    }
}
