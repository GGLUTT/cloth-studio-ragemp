using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using CodeWalker.GameFiles;

namespace ClothStudio.Engine;

public sealed record RepackParams(string JobId, string InputDir, string OutputDir);

public sealed record RepackPack(string Name, long SourceBytes, int Archives, bool Split, string? Note);

public sealed record RepackResult(string OutputPath, long SizeBytes, List<RepackPack> Packs, List<string> Warnings);

/// <summary>
/// Перепаковка уже собранных паков одежды без пересборки: содержимое, имена коллекций и .ymt не меняются
/// (номера вещей в игре те же), только большой dlc.rpf раскладывается на основной + части ≤ PartLimit —
/// как у Majestic/GTA5RP. Основной пак: setup2/content/.meta/.ymt; части: модели и текстуры в cdimages/<имя>_partNNNN.rpf.
/// </summary>
public sealed class RepackBuilder(ProgressSink progress)
{
    // вещь целиком (модель + все расцветки) — в одной части: jbib_000_u.ydd, jbib_diff_000_a_uni.ytd, p_head_000.ydd …
    private static readonly Regex ItemKey = new(@"^(p_)?([a-z]+)_(?:diff_)?(\d{3})", RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public RepackResult Build(RepackParams req)
    {
        var packDirs = FindPacks(req.InputDir);
        if (packDirs.Count == 0) throw new InvalidOperationException("В папке нет dlc.rpf — выбери папку пака или папку dlcpacks с паками");
        GameKeys.Ensure(); // для зашифрованных (NG) исходников
        var outRoot = Path.Combine(req.OutputDir, "dlcpacks");
        Directory.CreateDirectory(outRoot);
        var warnings = new List<string>();
        var result = new List<RepackPack>();
        long written = 0;

        for (var pi = 0; pi < packDirs.Count; pi++)
        {
            var dir = packDirs[pi];
            var folder = Path.GetFileName(dir);
            var rpfPath = Path.Combine(dir, "dlc.rpf");
            var srcBytes = new FileInfo(rpfPath).Length;
            double p0 = (double)pi / packDirs.Count, span = 1.0 / packDirs.Count;
            void Report(double f, string d) => progress.Report(req.JobId, p0 + span * f, $"{folder}: {d}");

            if (srcBytes <= DlcBuilder.PartLimit)
            {
                // копируем как есть — папка результата должна быть полной заменой dlcpacks (иначе пак пропадёт с сервера)
                Report(0.5, "меньше предела — копирую без изменений");
                var dst = Path.Combine(outRoot, folder);
                Directory.CreateDirectory(dst);
                foreach (var f in Directory.GetFiles(dir)) File.Copy(f, Path.Combine(dst, Path.GetFileName(f)), true);
                written += srcBytes;
                result.Add(new RepackPack(folder, srcBytes, 1, false, "меньше 145 МБ — скопирован без изменений"));
                continue;
            }

            Report(0, "чтение архива");
            var rpf = new RpfFile(rpfPath, "dlc.rpf");
            rpf.ScanStructure(null, null);
            var entries = All(rpf).OfType<RpfFileEntry>().Where(e => !e.NameLower.EndsWith(".rpf")).ToList();
            var setupE = entries.FirstOrDefault(e => e.Parent?.File == rpf && e.NameLower == "setup2.xml");
            var contentE = entries.FirstOrDefault(e => e.Parent?.File == rpf && e.NameLower == "content.xml");
            if (setupE == null || contentE == null)
            {
                warnings.Add($"{folder}: нет setup2.xml/content.xml — пропущен");
                continue;
            }
            var setup = XDocument.Load(new MemoryStream(setupE.File.ExtractFile(setupE)));
            var name = setup.Root?.Element("nameHash")?.Value.Trim();
            var device = setup.Root?.Element("deviceName")?.Value.Trim();
            if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(device))
            {
                warnings.Add($"{folder}: в setup2.xml нет nameHash/deviceName — пропущен");
                continue;
            }

            // все файлы с путями внутри dlc.rpf
            var files = new Dictionary<string, byte[]>();
            var groups = new Dictionary<string, List<string>>(); // вещь → её файлы
            for (var i = 0; i < entries.Count; i++)
            {
                var e = entries[i];
                var rel = Rel(e.Path);
                files[rel] = Raw(e);
                if (IsModel(rel))
                {
                    var fileName = rel[(rel.LastIndexOf('/') + 1)..];
                    var m = ItemKey.Match(fileName);
                    // ключ без «diff_»: p_head_000.ydd и p_head_diff_000_a.ytd — одна вещь
                    var key = rel[..(rel.LastIndexOf('/') + 1)] +
                              (m.Success ? $"{m.Groups[1].Value}{m.Groups[2].Value}_{m.Groups[3].Value}".ToLowerInvariant() : fileName);
                    if (!groups.TryGetValue(key, out var l)) groups[key] = l = new List<string>();
                    l.Add(rel);
                }
                if (i % 50 == 0) Report(0.6 * i / entries.Count, $"чтение {e.Name}");
            }
            if (groups.Count == 0)
            {
                warnings.Add($"{folder}: не похоже на пак одежды (нет моделей в cdimages) — пропущен");
                continue;
            }

            // основной пак: всё, кроме моделей; из content.xml убираем архивы, которые теперь пустые
            var modelKeys = groups.Values.SelectMany(x => x).ToHashSet();
            var main = files.Where(f => !modelKeys.Contains(f.Key)).ToDictionary();
            var mainRpfs = main.Keys.Where(k => k.StartsWith("x64/models/cdimages/") && k.Split('/').Length > 4)
                .Select(k => k.Split('/')[3].ToLowerInvariant()).ToHashSet();
            main["content.xml"] = FilterContent(files["content.xml"], mainRpfs);

            var archives = new List<(string name, Dictionary<string, byte[]> files)> { (folder, main) };
            Dictionary<string, byte[]>? cur = null;
            long curBytes = 0;
            foreach (var keys in groups.Values)
            {
                var itemBytes = keys.Sum(k => (long)files[k].Length);
                if (cur == null || (curBytes > 0 && curBytes + itemBytes > DlcBuilder.PartLimit))
                {
                    cur = new Dictionary<string, byte[]>();
                    archives.Add(($"{name}_part{archives.Count:0000}", cur));
                    curBytes = 0;
                }
                // свои имена cdimages-архивов в каждой части (одинаковые имена из разных dlc.rpf → ERR_SYS_FILELOAD)
                var partTag = $"_part{archives.Count - 1:0000}";
                foreach (var k in keys) cur[DlcBuilder.PartPath(k, partTag)] = files[k];
                curBytes += itemBytes;
            }
            // основной пак (.ymt) — строго после частей с моделями: order частей < order основного
            var srcOrder = int.TryParse(setup.Root?.Element("order")?.Attribute("value")?.Value, out var so) ? so : DlcBuilder.PartOrder;
            var partOrder = Math.Max(srcOrder, DlcBuilder.PartOrder);
            setup.Root!.Element("order")?.Remove();
            setup.Root.Add(new XElement("order", new XAttribute("value", partOrder + 1)));
            using (var sm = new MemoryStream())
            {
                using (var w = System.Xml.XmlWriter.Create(sm, new System.Xml.XmlWriterSettings { Encoding = new UTF8Encoding(false), Indent = true }))
                    setup.Save(w);
                main["setup2.xml"] = sm.ToArray();
            }
            foreach (var (partName, part) in archives.Skip(1))
            {
                var rpfs = part.Keys.Select(k => k.Split('/')[3]).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(x => x)
                    .Select(r => ($"dlc_{partName}:/%PLATFORM%/models/cdimages/{r}", "RPF_FILE", true)).ToList();
                part["content.xml"] = DlcBuilder.Utf8(DlcBuilder.ContentXml(partName, rpfs));
                part["setup2.xml"] = DlcBuilder.Utf8(DlcBuilder.Setup2Xml(partName, partOrder));
            }

            // упаковка; старые части этого пака в папке вывода — убираем
            foreach (var d in Directory.GetDirectories(outRoot, name + "_part*")) DlcBuilder.TryDelete(d);
            var paths = new List<string>();
            for (var a = 0; a < archives.Count; a++)
            {
                var (an, af) = archives[a];
                var path = Path.Combine(outRoot, an, "dlc.rpf");
                double q0 = 0.6 + 0.35 * a / archives.Count, qs = 0.35 / archives.Count;
                RpfPacker.Pack(path, af, (pp, d) => Report(q0 + qs * pp, $"{an}: {d}"));
                paths.Add(path);
            }

            // проверка: все файлы на месте
            Report(0.97, "проверка");
            var count = 0;
            foreach (var path in paths)
            {
                var chk = new RpfFile(path, "dlc.rpf");
                chk.ScanStructure(null, null);
                count += All(chk).OfType<RpfFileEntry>().Count(e => !e.NameLower.EndsWith(".rpf"));
            }
            var expected = archives.Sum(a => a.files.Count);
            if (count < expected) throw new InvalidOperationException($"{folder}: проверка не пройдена — в архивах {count} файлов из {expected}");
            written += paths.Sum(x => new FileInfo(x).Length);
            result.Add(new RepackPack(folder, srcBytes, archives.Count, true, null));
        }

        File.WriteAllText(Path.Combine(req.OutputDir, "УСТАНОВКА.txt"), string.Join("\r\n", new[]
        {
            "Cloth Studio — перепаковка готовых паков (содержимое и номера вещей не менялись)", "",
            "1. Выключи сервер.",
            "2. Папка dlcpacks отсюда — полная замена: в ней все паки (перепакованные и скопированные без изменений).",
            "   Перепакованы:",
        }.Concat(result.Where(r => r.Split).Select(r => "     " + r.Name)).Concat(new[]
        {
            "3. Замени содержимое <сервер>/client_packages/game_resources/dlcpacks содержимым этой папки dlcpacks.",
            "4. Удали кэш сервера в RAGEMP/client_resources и запусти сервер.", ""
        })), new UTF8Encoding(true));

        progress.Report(req.JobId, 1, "Готово");
        return new RepackResult(req.OutputDir, written, result, warnings);
    }

    /// <summary>Папка пака (с dlc.rpf) или папка с паками (dlcpacks)</summary>
    private static List<string> FindPacks(string input)
    {
        if (File.Exists(Path.Combine(input, "dlc.rpf"))) return [input];
        var root = Directory.Exists(Path.Combine(input, "dlcpacks")) ? Path.Combine(input, "dlcpacks") : input;
        return Directory.GetDirectories(root).Where(d => File.Exists(Path.Combine(d, "dlc.rpf"))).OrderBy(d => d).ToList();
    }

    private static bool IsModel(string rel)
    {
        var parts = rel.Split('/');
        if (parts.Length < 5 || !rel.StartsWith("x64/models/cdimages/") || !parts[3].EndsWith(".rpf")) return false;
        var ext = Path.GetExtension(rel).ToLowerInvariant();
        return ext is ".ydd" or ".ytd" or ".yld" or ".ydr" or ".yft";
    }

    /// <summary>content.xml основного пака: убираем подключение архивов cdimages, в которых не осталось файлов</summary>
    private static byte[] FilterContent(byte[] src, HashSet<string> keepRpfs)
    {
        var doc = XDocument.Load(new MemoryStream(src));
        bool Gone(string file)
        {
            var f = file.Trim().Replace('\\', '/');
            if (!f.Contains("/models/cdimages/", StringComparison.OrdinalIgnoreCase) || !f.EndsWith(".rpf", StringComparison.OrdinalIgnoreCase)) return false;
            return !keepRpfs.Contains(f[(f.LastIndexOf('/') + 1)..].ToLowerInvariant());
        }
        doc.Descendants("dataFiles").Elements("Item").Where(i => Gone(i.Element("filename")?.Value ?? "")).ToList().ForEach(i => i.Remove());
        doc.Descendants("filesToEnable").Elements("Item").Where(i => Gone(i.Value)).ToList().ForEach(i => i.Remove());
        using var ms = new MemoryStream();
        using (var w = System.Xml.XmlWriter.Create(ms, new System.Xml.XmlWriterSettings { Encoding = new UTF8Encoding(false), Indent = true }))
            doc.Save(w);
        return ms.ToArray();
    }

    private static IEnumerable<RpfEntry> All(RpfFile f)
    {
        foreach (var e in f.AllEntries ?? []) yield return e;
        foreach (var c in f.Children ?? [])
            foreach (var e in All(c)) yield return e;
    }

    private static string Rel(string path)
    {
        var p = path.Replace('\\', '/');
        var i = p.IndexOf('/');
        return i >= 0 ? p[(i + 1)..] : p; // без «dlc.rpf/»
    }

    private static byte[] Raw(RpfFileEntry e)
    {
        var data = e.File.ExtractFile(e) ?? throw new IOException($"Не удалось прочитать {e.Path}: {e.File.LastError}");
        return e is RpfResourceFileEntry re ? ResourceBuilder.AddResourceHeader(re, ResourceBuilder.Compress(data)) : data;
    }
}
