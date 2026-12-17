using System.Globalization;
using System.Text;
using System.Xml;
using System.Xml.Linq;
using CodeWalker.GameFiles;

namespace ClothStudio.Engine;

public sealed record HandlingField(string Name, float Value);
public sealed record HandlingInfo(string VehicleId, string HandlingName, string PackFolder, List<HandlingField> Fields);
public sealed record HandlingParams(string JobId, string VehicleId, string OutputDir, Dictionary<string, float> Values);
public sealed record HandlingResult(string OutputPath, long SizeBytes, string PackFolder, string HandlingName, int Changed, List<string> Warnings);

/// <summary>
/// Редактор управляемости: читает CHandlingData машины из handling.meta её пака (по handlingId из vehicles.meta)
/// и собирает копию dlc.rpf, в которой изменены только выбранные значения handling.meta.
/// </summary>
public sealed class HandlingEditor(ProgressSink progress)
{
    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    /// <summary>Поля, которые показываем в редакторе (простые числа value="…")</summary>
    public static readonly string[] Editable =
    [
        "fMass", "fInitialDragCoeff", "fDriveBiasFront", "nInitialDriveGears", "fInitialDriveForce", "fDriveInertia",
        "fClutchChangeRateScaleUpShift", "fClutchChangeRateScaleDownShift", "fInitialDriveMaxFlatVel",
        "fBrakeForce", "fBrakeBiasFront", "fHandBrakeForce", "fSteeringLock",
        "fTractionCurveMax", "fTractionCurveMin", "fTractionCurveLateral", "fTractionSpringDeltaMax",
        "fLowSpeedTractionLossMult", "fCamberStiffnesss", "fTractionBiasFront", "fTractionLossMult",
        "fSuspensionForce", "fSuspensionCompDamp", "fSuspensionReboundDamp", "fSuspensionUpperLimit", "fSuspensionLowerLimit",
        "fSuspensionRaise", "fSuspensionBiasFront", "fAntiRollBarForce", "fAntiRollBarBiasFront",
        "fRollCentreHeightFront", "fRollCentreHeightRear",
        "fCollisionDamageMult", "fWeaponDamageMult", "fDeformationDamageMult", "fEngineDamageMult",
        "fPetrolTankVolume", "fOilVolume"
    ];

    private sealed record Located(RpfFile Root, List<RpfFileEntry> Entries, RpfFileEntry Handling, XDocument Doc, XElement Item, string HandlingName, string PackFolder);

    private static Located Locate(VehicleItem veh)
    {
        if (veh.Source is not RpfDirSource src) throw new InvalidOperationException("Машина не из dlc.rpf — редактор управляемости работает с паками dlc.rpf");
        var root = src.Dir.File;
        while (root.Parent != null) root = root.Parent;
        var entries = All(root).OfType<RpfFileEntry>().ToList();
        var packFolder = new DirectoryInfo(Path.GetDirectoryName(root.GetPhysicalFilePath())!).Name;

        // handlingId из vehicles.meta (у моделей пака может быть общий handling)
        var handlingName = veh.SpawnName;
        foreach (var vm in entries.Where(e => e.NameLower == "vehicles.meta"))
        {
            var d = XDocument.Load(new MemoryStream(vm.File.ExtractFile(vm)));
            var it = d.Descendants("Item").FirstOrDefault(i => string.Equals(i.Element("modelName")?.Value.Trim(), veh.SpawnName, StringComparison.OrdinalIgnoreCase));
            var hid = it?.Element("handlingId")?.Value.Trim();
            if (!string.IsNullOrEmpty(hid)) { handlingName = hid; break; }
        }
        foreach (var hm in entries.Where(e => e.NameLower == "handling.meta"))
        {
            var doc = XDocument.Load(new MemoryStream(hm.File.ExtractFile(hm)), LoadOptions.PreserveWhitespace);
            var item = doc.Descendants("Item").FirstOrDefault(i => string.Equals(i.Element("handlingName")?.Value.Trim(), handlingName, StringComparison.OrdinalIgnoreCase));
            if (item != null) return new Located(root, entries, hm, doc, item, handlingName, packFolder);
        }
        throw new InvalidOperationException($"В паке нет handling.meta с «{handlingName}» — управляемость этой машины задаётся не в её паке");
    }

    public static HandlingInfo Get(VehicleItem veh)
    {
        var l = Locate(veh);
        var fields = new List<HandlingField>();
        foreach (var name in Editable)
            if (l.Item.Element(name)?.Attribute("value")?.Value is { } v && float.TryParse(v, NumberStyles.Float, Inv, out var f))
                fields.Add(new HandlingField(name, f));
        return new HandlingInfo(veh.Id, l.HandlingName, l.PackFolder, fields);
    }

    public HandlingResult Build(HandlingParams req, VehicleItem veh)
    {
        var warnings = new List<string>();
        progress.Report(req.JobId, 0.05, "Чтение handling.meta");
        var l = Locate(veh);
        var changed = 0;
        foreach (var (name, value) in req.Values)
        {
            if (!Editable.Contains(name)) { warnings.Add($"Поле {name} не редактируется — пропущено"); continue; }
            var el = l.Item.Element(name);
            if (el == null) { warnings.Add($"В handling «{l.HandlingName}» нет поля {name}"); continue; }
            if (!float.IsFinite(value)) continue;
            var text = name.StartsWith("n") ? ((int)MathF.Round(value)).ToString(Inv) : value.ToString("0.######", Inv);
            if (el.Attribute("value")?.Value != text) { el.SetAttributeValue("value", text); changed++; }
        }
        if (changed == 0) throw new InvalidOperationException("Значения не изменились — сохранять нечего");

        byte[] xml;
        using (var ms = new MemoryStream())
        {
            using (var w = XmlWriter.Create(ms, new XmlWriterSettings { Encoding = new UTF8Encoding(false), Indent = false }))
                l.Doc.Save(w);
            xml = ms.ToArray();
        }

        progress.Report(req.JobId, 0.2, "Копирование пака");
        var rootPrefix = l.Root.Name.ToLowerInvariant() + "\\";
        var files = new Dictionary<string, byte[]>();
        var list = l.Entries.Where(e => !e.NameLower.EndsWith(".rpf")).ToList();
        for (var i = 0; i < list.Count; i++)
        {
            var e = list[i];
            var rel = Rel(e.Path, rootPrefix);
            files[rel] = e == l.Handling ? xml : Raw(e);
            if (i % 10 == 0) progress.Report(req.JobId, 0.2 + 0.6 * i / list.Count, $"Копирование {e.Name}");
        }
        progress.Report(req.JobId, 0.85, "Упаковка dlc.rpf");
        var outDir = Path.Combine(req.OutputDir, "dlcpacks", l.PackFolder);
        Directory.CreateDirectory(outDir);
        var outRpf = Path.Combine(outDir, "dlc.rpf");
        RpfPacker.Pack(outRpf, files, (p, d) => progress.Report(req.JobId, 0.85 + 0.12 * p, d));

        // проверка: handling.meta читается и значения на месте
        var check = new RpfFile(outRpf, "dlc.rpf");
        check.ScanStructure(null, null);
        var back = All(check).OfType<RpfFileEntry>().FirstOrDefault(e => e.NameLower == "handling.meta")
                   ?? throw new InvalidOperationException("Проверка не пройдена: нет handling.meta в собранном паке");
        var bdoc = XDocument.Load(new MemoryStream(back.File.ExtractFile(back)));
        var bitem = bdoc.Descendants("Item").First(i => string.Equals(i.Element("handlingName")?.Value.Trim(), l.HandlingName, StringComparison.OrdinalIgnoreCase));
        foreach (var (name, value) in req.Values)
            if (Editable.Contains(name) && bitem.Element(name)?.Attribute("value")?.Value is { } v && float.TryParse(v, NumberStyles.Float, Inv, out var f) && MathF.Abs(f - value) > 0.01f + MathF.Abs(value) * 1e-4f)
                throw new InvalidOperationException($"Проверка не пройдена: {name} = {v}, ожидалось {value}");

        File.WriteAllText(Path.Combine(req.OutputDir, "УСТАНОВКА.txt"), string.Join("\r\n",
            $"Cloth Studio — управляемость {veh.SpawnName} (handling «{l.HandlingName}»), изменено значений: {changed}", "",
            $"1. Выключи сервер. Замени папку пака {l.PackFolder} в dlcpacks на dlcpacks/{l.PackFolder} отсюда (сделай копию оригинала).",
            "2. Удали кэш сервера в RAGEMP/client_resources и запусти сервер.",
            "3. Если handling общий для нескольких машин пака — изменения применятся ко всем им.", ""), new UTF8Encoding(true));
        progress.Report(req.JobId, 1, "Готово");
        return new HandlingResult(req.OutputDir, new FileInfo(outRpf).Length, l.PackFolder, l.HandlingName, changed, warnings);
    }

    private static IEnumerable<RpfEntry> All(RpfFile f)
    {
        foreach (var e in f.AllEntries ?? []) yield return e;
        foreach (var c in f.Children ?? [])
            foreach (var e in All(c)) yield return e;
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
}
