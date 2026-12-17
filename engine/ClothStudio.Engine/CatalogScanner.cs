using System.Text.RegularExpressions;
using System.Xml.Linq;
using CodeWalker.GameFiles;

namespace ClothStudio.Engine;

/// <summary>
/// Сканер каталога. Понимает:
///  • dlc.rpf (OPEN — моды/серверные паки, NG — паки самой игры, нужны ключи из GTA5.exe);
///  • распакованные папки mp_m_freemode_01_* / mp_f_freemode_01_*.
/// Достаёт: одежду, машины (+тюнинг, цвета), диски, карты (ymap), интерьеры (MLO), объекты (ytyp), анимации (ycd).
/// </summary>
public sealed partial class CatalogScanner
{
    [GeneratedRegex(@"^(?<slot>berd|hair|uppr|lowr|hand|feet|teef|accs|task|decl|jbib)_(?<n>\d{3})_(?<suf>[a-z]+)\.ydd$", RegexOptions.IgnoreCase)]
    private static partial Regex ComponentRe();

    [GeneratedRegex(@"^(?<slot>p_(?:head|eyes|ears|mouth|lhand|rhand|lwrist|rwrist|hip|lfoot|rfoot))_(?<n>\d{3})\.ydd$", RegexOptions.IgnoreCase)]
    private static partial Regex PropRe();

    [GeneratedRegex(@"^mp_(?<g>[mf])_freemode_01(?:_(?<pack>.+))?$", RegexOptions.IgnoreCase)]
    private static partial Regex PedDirRe();

    [GeneratedRegex(@"(^|_)(wheels?|rims?|disks?|discs?|wh)(_|\d|$)", RegexOptions.IgnoreCase)]
    private static partial Regex WheelRe();

    /// <summary>Открытые архивы держим в памяти — из них потом читаем модели для 3D и сборки.</summary>
    private readonly List<RpfFile> _open = [];
    private readonly Dictionary<uint, string> _mloPlacedIn = [];

    /// <summary>Индексы по всем подключённым DLC: имя модели / словаря текстур → где лежит.</summary>
    public Dictionary<string, (IFileSource src, string file)> ModelIndex { get; private set; } = new(StringComparer.OrdinalIgnoreCase);
    public Dictionary<string, (IFileSource src, string file)> TxdIndex { get; private set; } = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>.ymt коллекций одежды: имя без расширения → где лежит (у больших паков — в основном dlc.rpf, а модели в частях)</summary>
    public Dictionary<string, (IFileSource src, string file)> YmtIndex { get; private set; } = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, System.Xml.Linq.XDocument?> _ymtCache = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>архетип → словарь текстур (из ytyp)</summary>
    public Dictionary<string, string> ArchTxd { get; private set; } = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>txdRelationships из vehicles.meta: словарь текстур → родительский (общие текстуры салона и деталей)</summary>
    public static Dictionary<string, string> TxdParents { get; } = new(StringComparer.OrdinalIgnoreCase);

    // характерные кости педа — по ним понимаем, что анимация для персонажа
    private static readonly HashSet<ushort> PedBoneTags = [11816, 31086, 24818, 57005, 18905, 39317, 23553];

    private sealed class Result
    {
        public readonly List<ClothingItem> Clothing = [];
        public readonly List<VehicleItem> Vehicles = [];
        public readonly List<WheelItem> Wheels = [];
        public readonly List<MapItem> Maps = [];
        public readonly List<InteriorItem> Interiors = [];
        public readonly List<ArchetypeItem> Props = [];
        public readonly List<AnimDictItem> Anims = [];
        public readonly List<string> Warnings = [];
        public readonly HashSet<string> Packs = new(StringComparer.OrdinalIgnoreCase);
        public readonly HashSet<string> Seen = [];
        public readonly List<(RpfFileEntry e, RpfDirSource src, string pack)> Ymaps = [];
        public readonly List<(RpfFileEntry e, RpfDirSource src, string pack)> Ytyps = [];
    }

    public CatalogSnapshot Scan(IEnumerable<string> roots, string? gtaDir)
    {
        if (!string.IsNullOrWhiteSpace(gtaDir)) GameKeys.HintDir = gtaDir;
        _open.Clear();
        _mloPlacedIn.Clear();
        ModelIndex = new(StringComparer.OrdinalIgnoreCase);
        TxdIndex = new(StringComparer.OrdinalIgnoreCase);
        YmtIndex = new(StringComparer.OrdinalIgnoreCase);
        lock (_ymtCache) _ymtCache.Clear();
        ArchTxd = new(StringComparer.OrdinalIgnoreCase);
        var r = new Result();

        foreach (var root in roots)
        {
            if (!Directory.Exists(root) && !File.Exists(root))
            {
                r.Warnings.Add($"Папка не найдена: {root}");
                continue;
            }
            foreach (var rpfPath in FindRpfs(root))
            {
                try { ScanRpf(rpfPath, gtaDir, r); }
                catch (Exception e) { r.Warnings.Add($"{rpfPath}: {e.Message}"); }
            }
            if (Directory.Exists(root)) ScanLoose(root, r.Clothing, r.Packs, r.Seen);
        }

        // второй проход: ytyp и ymap — когда известны модели всех DLC
        foreach (var (e, src, pack) in r.Ytyps)
        {
            try { ScanYtyp(e, src, pack, r); }
            catch (Exception ex) { r.Warnings.Add($"{pack}/{e.Name}: {ex.Message}"); }
        }
        foreach (var (e, src, pack) in r.Ymaps)
        {
            try { ScanYmap(e, src, pack, r); }
            catch (Exception ex) { r.Warnings.Add($"{pack}/{e.Name}: {ex.Message}"); }
        }

        // интерьеры без известного имени (в ytyp только хэш): берём имя ymap, где он размещён, иначе — имя ytyp
        var counter = new Dictionary<string, int>();
        foreach (var it in r.Interiors)
        {
            if (!uint.TryParse(it.Name, out _)) continue;
            if (_mloPlacedIn.TryGetValue(it.Hash, out var ymapName)) { it.Name = ymapName; continue; }
            var baseName = Path.GetFileNameWithoutExtension(it.File);
            counter[baseName] = counter.GetValueOrDefault(baseName) + 1;
            it.Name = $"{baseName} · интерьер {counter[baseName]}";
        }

        return new CatalogSnapshot(r.Clothing, r.Vehicles, r.Wheels, r.Maps, r.Interiors, r.Props, r.Anims, r.Packs.Count, r.Warnings);
    }

    /// <summary>dlc.rpf до 4 уровней вложенности (папка паков / папка пака / dlc.rpf) + любые .rpf в самой папке.</summary>
    private static IEnumerable<string> FindRpfs(string root)
    {
        if (File.Exists(root))
        {
            if (root.EndsWith(".rpf", StringComparison.OrdinalIgnoreCase)) yield return root;
            yield break;
        }
        foreach (var f in Directory.EnumerateFiles(root, "*.rpf")) yield return f;

        var queue = new Queue<(string dir, int depth)>();
        foreach (var d in SafeDirs(root)) queue.Enqueue((d, 1));
        while (queue.Count > 0)
        {
            var (dir, depth) = queue.Dequeue();
            var dlc = Path.Combine(dir, "dlc.rpf");
            if (File.Exists(dlc)) { yield return dlc; continue; }
            if (depth < 4) foreach (var d in SafeDirs(dir)) queue.Enqueue((d, depth + 1));
        }
    }

    private static IEnumerable<string> SafeDirs(string dir)
    {
        try { return Directory.GetDirectories(dir); }
        catch { return []; }
    }

    private static string PackName(string rpfPath)
    {
        // dlc.rpf / dlc1.rpf … — имя пака = имя папки
        var file = Path.GetFileNameWithoutExtension(rpfPath);
        var name = Regex.IsMatch(file, @"^dlc\d*$", RegexOptions.IgnoreCase)
            ? new DirectoryInfo(Path.GetDirectoryName(rpfPath)!).Name
            : file;
        return name.ToUpperInvariant();
    }

    private static IEnumerable<RpfDirectoryEntry> AllDirs(RpfDirectoryEntry d)
    {
        yield return d;
        foreach (var c in d.Directories)
            foreach (var x in AllDirs(c)) yield return x;
    }

    private static IEnumerable<RpfFile> AllRpfs(RpfFile f)
    {
        yield return f;
        if (f.Children != null)
            foreach (var c in f.Children)
                foreach (var x in AllRpfs(c)) yield return x;
    }

    private void ScanRpf(string path, string? gtaDir, Result r)
    {
        // Зашифрованный (NG/AES) архив без ключей не читается — сначала смотрим заголовок
        var enc = ReadEncryption(path);
        if (enc is not (0u or 0x4E45504F) && !GameKeys.TryLoad(gtaDir)) // 0 = NONE, 'OPEN'
        {
            r.Warnings.Add($"{PackName(path)}: архив зашифрован (NG). Укажите папку GTA V в «Настройках». {GameKeys.Error}");
            return;
        }

        var rpf = new RpfFile(path, Path.GetFileName(path));
        var errors = new List<string>();
        rpf.ScanStructure(null, e => errors.Add(e));
        if (rpf.Root == null) throw new IOException(errors.FirstOrDefault() ?? "не удалось открыть архив");
        _open.Add(rpf);

        var pack = PackName(path);
        var dirs = AllRpfs(rpf).Where(x => x.Root != null).SelectMany(x => AllDirs(x.Root)).ToList();
        int Count() => r.Clothing.Count + r.Vehicles.Count + r.Ymaps.Count + r.Ytyps.Count + r.Anims.Count + r.Wheels.Count;
        var before = Count();

        // ---- индекс моделей/текстур; имена — в JenkIndex, чтобы хэши архетипов разворачивались в имена ----
        foreach (var dir in dirs)
        {
            RpfDirSource? src = null;
            foreach (var f in dir.Files)
            {
                var ext = Path.GetExtension(f.NameLower);
                if (ext == ".ymt")
                {
                    src ??= new RpfDirSource(dir);
                    YmtIndex.TryAdd(Path.GetFileNameWithoutExtension(f.NameLower), (src, f.Name));
                    continue;
                }
                if (ext is not (".ydr" or ".ydd" or ".yft" or ".ytd" or ".ymap" or ".ytyp" or ".ycd")) continue;
                var bare = Path.GetFileNameWithoutExtension(f.NameLower);
                JenkIndex.Ensure(bare);
                src ??= new RpfDirSource(dir);
                switch (ext)
                {
                    case ".ydr" or ".ydd" or ".yft":
                        if (!bare.EndsWith("_hi")) ModelIndex.TryAdd(bare, (src, f.Name));
                        break;
                    case ".ytd": TxdIndex.TryAdd(bare, (src, f.Name)); break;
                    case ".ymap": r.Ymaps.Add((f, src, pack)); break;
                    case ".ytyp": r.Ytyps.Add((f, src, pack)); break;
                    case ".ycd":
                        try { ScanYcd(f, src, pack, r); }
                        catch (Exception ex) { r.Warnings.Add($"{pack}/{f.Name}: {ex.Message}"); }
                        break;
                }
            }
        }

        // ---- одежда ----
        foreach (var dir in dirs)
        {
            var ped = PedDirRe().Match(dir.Name);
            if (!ped.Success) continue;
            var gender = ped.Groups["g"].Value.Equals("m", StringComparison.OrdinalIgnoreCase) ? "male" : "female";
            AddClothing(dir.Files.Select(f => f.Name), new RpfDirSource(dir), gender, pack, r.Clothing, r.Seen,
                name => (long)(dir.Files.FirstOrDefault(f => f.Name == name)?.GetFileSize() ?? 0), dir.Name);
        }

        ScanVehicles(dirs, pack, r);

        if (Count() > before) r.Packs.Add(pack);
    }

    // ---------- машины и диски ----------

    private static void ScanVehicles(List<RpfDirectoryEntry> dirs, string pack, Result r)
    {
        var yfts = new Dictionary<string, RpfDirSource>(StringComparer.OrdinalIgnoreCase);
        foreach (var dir in dirs)
            foreach (var f in dir.Files)
                if (f.NameLower.EndsWith(".yft")) yfts.TryAdd(Path.GetFileNameWithoutExtension(f.NameLower), new RpfDirSource(dir));
        if (yfts.Count == 0) return;

        var metas = dirs.SelectMany(d => d.Files).Where(f => f.NameLower.EndsWith(".meta")).ToList();
        var variations = ReadVariations(metas.Where(f => f.NameLower == "carvariations.meta"));
        var carcols = metas.Where(f => f.NameLower == "carcols.meta").ToList();
        var kits = ReadKits(carcols);
        var vehicleModels = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var modModels = new HashSet<string>(kits.SelectMany(k => k.mods.Select(m => m.modelName)), StringComparer.OrdinalIgnoreCase);

        foreach (var vm in metas.Where(f => f.NameLower == "vehicles.meta"))
        {
            var vmDoc = LoadXml(vm);
            foreach (var rel in vmDoc?.Descendants("txdRelationships").Elements("Item") ?? [])
            {
                var parent = rel.Element("parent")?.Value.Trim();
                var child = rel.Element("child")?.Value.Trim();
                if (!string.IsNullOrEmpty(parent) && !string.IsNullOrEmpty(child)) TxdParents[child] = parent;
            }
            foreach (var item in vmDoc?.Descendants("InitDatas").Elements("Item") ?? [])
            {
                var model = item.Element("modelName")?.Value.Trim().ToLowerInvariant();
                if (string.IsNullOrEmpty(model) || !yfts.TryGetValue(model, out var src)) continue;
                vehicleModels.Add(model);
                var id = $"veh:{model}";
                if (!r.Seen.Add(id)) continue;

                // тюнинг: киты из carvariations, иначе — по префиксу имени модели
                var variation = variations.GetValueOrDefault(model);
                var kitNames = variation.kits ?? [];
                var mods = new List<(string type, string modelName, string label, List<string> bones)>();
                foreach (var (kitName, kitMods) in kits)
                {
                    var belongs = kitNames.Contains(kitName, StringComparer.OrdinalIgnoreCase)
                                  || (kitNames.Count == 0 && kitMods.Any(m => m.modelName.StartsWith(model + "_", StringComparison.OrdinalIgnoreCase)));
                    if (!belongs) continue;
                    mods.AddRange(kitMods.Where(m => yfts.ContainsKey(m.modelName)));
                }

                var groups = mods
                    .GroupBy(m => m.type)
                    .Select(g => new VehicleModGroup(g.Key, ModTypes.Label(g.Key),
                        g.DistinctBy(m => m.modelName.ToLowerInvariant())
                         .Select((m, i) => new VehicleModOption(i, m.modelName.ToLowerInvariant(), m.label)).ToList()))
                    .OrderBy(g => ModTypes.Order(g.Type))
                    .ToList();

                var colors = variation.colors ?? [];
                var veh = new VehicleItem
                {
                    Id = id,
                    SpawnName = model,
                    Title = Clean(item.Element("gameName")?.Value) ?? model,
                    Brand = Clean(item.Element("vehicleMakeName")?.Value) ?? "",
                    VehicleClass = MapClass(item.Element("vehicleClass")?.Value),
                    SourcePack = pack,
                    Mods = groups,
                    TuningCount = groups.Sum(g => g.Options.Count),
                    LiveryCount = groups.FirstOrDefault(g => g.Type == "VMT_LIVERY_MOD")?.Options.Count ?? 0,
                    Source = src,
                    HasHi = yfts.ContainsKey(model + "_hi"),
                    Colors = colors,
                    ColorHex = colors.Select(VehiclePalette.Hex).ToArray()
                };
                foreach (var m in mods)
                {
                    veh.ModBones[m.modelName] = m.bones;
                    veh.ModSources[m.modelName] = yfts[m.modelName];
                }
                r.Vehicles.Add(veh);
                if (r.Seen.Add($"vwheel:{model}"))
                    r.Wheels.Add(new WheelItem
                    {
                        Id = $"vwheel:{model}",
                        ModelName = model,
                        Label = $"Штатные · {veh.Title}",
                        SourcePack = pack,
                        Kind = "vehicle",
                        Source = src
                    });
            }
        }

        // диски: <Wheels> в carcols.meta + отдельные yft колёс
        var wheelNames = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var cc in carcols)
            foreach (var w in LoadXml(cc)?.Descendants("wheelName") ?? [])
            {
                var name = w.Value.Trim();
                var label = w.Parent?.Element("modShopLabel")?.Value.Trim();
                if (name.Length > 0) wheelNames.TryAdd(name, string.IsNullOrEmpty(label) ? name : label);
            }
        foreach (var (name, src) in yfts)
        {
            if (vehicleModels.Contains(name) || modModels.Contains(name) || name.EndsWith("_hi")) continue;
            if (!wheelNames.ContainsKey(name) && !WheelRe().IsMatch(name)) continue;
            var id = $"wheel:{name}";
            if (!r.Seen.Add(id)) continue;
            r.Wheels.Add(new WheelItem { Id = id, ModelName = name, Label = wheelNames.GetValueOrDefault(name) ?? name, SourcePack = pack, Source = src });
        }
    }

    // ---------- карты / интерьеры / объекты ----------

    private void ScanYtyp(RpfFileEntry e, RpfDirSource src, string pack, Result r)
    {
        var ytyp = RpfFile.GetFile<YtypFile>(e);
        foreach (var a in ytyp?.AllArchetypes ?? [])
        {
            var name = a.Name;
            var txd = a.TextureDict.Hash != 0 ? a.TextureDict.ToString() : "";
            if (txd.Length > 0) ArchTxd.TryAdd(name, txd);

            if (a is MloArchetype mlo)
            {
                var id = $"mlo:{pack}:{name}";
                if (!r.Seen.Add(id)) continue;
                var ents = mlo.entities ?? [];
                r.Interiors.Add(new InteriorItem
                {
                    Id = id,
                    Name = name,
                    Archetype = name,
                    Hash = a.Hash.Hash,
                    SourcePack = pack,
                    File = e.Name,
                    Rooms = (mlo.rooms ?? []).Select(rm => new RoomInfo(rm.RoomName ?? "room", rm.AttachedObjects?.Length ?? 0)).ToList(),
                    Portals = mlo.portals?.Length ?? 0,
                    Entities = ents.Length,
                    EntitySets = mlo.entitySets?.Length ?? 0,
                    Resolved = ents.Count(x => ModelIndex.ContainsKey(x._Data.archetypeName.ToString())),
                    Source = src
                });
            }
            else if (ModelIndex.TryGetValue(name, out var model))
            {
                var id = $"arch:{name.ToLowerInvariant()}";
                if (!r.Seen.Add(id)) continue;
                var size = a.BBMax - a.BBMin;
                r.Props.Add(new ArchetypeItem
                {
                    Id = id,
                    Name = name,
                    SourcePack = pack,
                    File = model.file,
                    Txd = txd,
                    LodDist = a.LodDist,
                    Size = [MathF.Abs(size.X), MathF.Abs(size.Y), MathF.Abs(size.Z)],
                    Source = model.src
                });
            }
        }
        // модели без ytyp (часто встречается в модах) тоже показываем как объекты
    }

    private void ScanYmap(RpfFileEntry e, RpfDirSource src, string pack, Result r)
    {
        var ymap = RpfFile.GetFile<YmapFile>(e);
        if (ymap == null) return;
        var name = Path.GetFileNameWithoutExtension(e.Name);
        var id = $"map:{pack}:{name}";
        if (!r.Seen.Add(id)) return;
        var ents = ymap.AllEntities ?? [];
        if (ents.Length == 0) return; // пустые ymap (только зоны/окклюдеры) не показываем
        foreach (var mloEnt in ents.Where(x => x.IsMlo)) _mloPlacedIn.TryAdd(mloEnt._CEntityDef.archetypeName.Hash, name);
        var md = ymap._CMapData;
        var size = md.entitiesExtentsMax - md.entitiesExtentsMin;
        r.Maps.Add(new MapItem
        {
            Id = id,
            Name = name,
            SourcePack = pack,
            File = e.Name,
            Entities = ents.Length,
            MloInstances = ents.Count(x => x.IsMlo),
            CarGenerators = ymap.CarGenerators?.Length ?? 0,
            Resolved = ents.Count(x => ModelIndex.ContainsKey(x._CEntityDef.archetypeName.ToString())),
            Size = [MathF.Abs(size.X), MathF.Abs(size.Y), MathF.Abs(size.Z)],
            Source = src
        });
    }

    // ---------- анимации ----------

    private static void ScanYcd(RpfFileEntry e, RpfDirSource src, string pack, Result r)
    {
        var ycd = RpfFile.GetFile<YcdFile>(e);
        if (ycd?.ClipMapEntries == null) return;
        var name = Path.GetFileNameWithoutExtension(e.Name);
        var id = $"anim:{pack}:{name}";
        if (!r.Seen.Add(id)) return;

        var clips = new List<ClipInfo>();
        foreach (var cme in ycd.ClipMapEntries)
        {
            var clip = cme.Clip;
            if (clip == null) continue;
            var (anim, duration) = ClipAnim(clip);
            var bones = anim?.BoneIds?.data_items ?? [];
            var isPed = bones.Any(b => PedBoneTags.Contains(b.BoneId));
            var clipName = string.IsNullOrEmpty(clip.ShortName) ? cme.Hash.ToString() : clip.ShortName;
            clips.Add(new ClipInfo(clipName, duration, anim?.Frames ?? 0,
                bones.Select(b => b.BoneId).Distinct().Count(),
                isPed ? "ped" : bones.Length > 0 ? "object" : "other"));
        }
        if (clips.Count == 0) return;
        r.Anims.Add(new AnimDictItem
        {
            Id = id,
            Name = name,
            SourcePack = pack,
            File = e.Name,
            Clips = clips.OrderBy(c => c.Name, StringComparer.OrdinalIgnoreCase).ToList(),
            Source = src
        });
    }

    /// <summary>Анимация клипа и длительность (с учётом start/end/rate).</summary>
    public static (Animation? anim, float duration) ClipAnim(ClipBase clip)
    {
        switch (clip)
        {
            case ClipAnimation ca:
                var rate = ca.Rate <= 0 ? 1 : ca.Rate;
                var d = ca.EndTime > ca.StartTime ? (ca.EndTime - ca.StartTime) / rate : ca.Animation?.Duration ?? 0;
                return (ca.Animation, d);
            case ClipAnimationList cal:
                var first = cal.Animations?.Data?.FirstOrDefault();
                return (first?.Animation, cal.Duration > 0 ? cal.Duration : first?.Animation?.Duration ?? 0);
            default:
                return (null, 0);
        }
    }

    // ---------- общее ----------

    private static uint ReadEncryption(string path)
    {
        using var f = File.OpenRead(path);
        var buf = new byte[16];
        if (f.Read(buf, 0, 16) < 16 || BitConverter.ToUInt32(buf, 0) != 0x52504637) throw new InvalidDataException("не RPF7-архив");
        return BitConverter.ToUInt32(buf, 12);
    }

    private static string? Clean(string? s)
    {
        s = s?.Trim();
        return string.IsNullOrEmpty(s) || s.Equals("null", StringComparison.OrdinalIgnoreCase) ? null : s;
    }

    private static XDocument? LoadXml(RpfFileEntry e)
    {
        try
        {
            var data = e.File.ExtractFile(e);
            if (data == null) return null;
            using var ms = new MemoryStream(data);
            return XDocument.Load(ms);
        }
        catch { return null; }
    }

    private static readonly char[] Ws = [' ', '\n', '\r', '\t'];

    private static Dictionary<string, (List<string> kits, int[] colors)> ReadVariations(IEnumerable<RpfFileEntry> files)
    {
        var res = new Dictionary<string, (List<string>, int[])>(StringComparer.OrdinalIgnoreCase);
        foreach (var f in files)
            foreach (var item in LoadXml(f)?.Descendants("variationData").Elements("Item") ?? [])
            {
                var model = item.Element("modelName")?.Value.Trim();
                if (string.IsNullOrEmpty(model)) continue;
                var kits = item.Element("kits")?.Elements("Item").Select(k => k.Value.Trim()).Where(k => k.Length > 0).ToList() ?? [];
                var idx = item.Element("colors")?.Elements("Item").FirstOrDefault()?.Element("indices")?.Value
                    .Split(Ws, StringSplitOptions.RemoveEmptyEntries)
                    .Select(x => int.TryParse(x, out var v) ? v : 0).ToArray() ?? [];
                res[model] = (kits, idx);
            }
        return res;
    }

    private static List<(string kitName, List<(string type, string modelName, string label, List<string> bones)> mods)> ReadKits(IEnumerable<RpfFileEntry> files)
    {
        var res = new List<(string, List<(string, string, string, List<string>)>)>();
        foreach (var f in files)
            foreach (var kit in LoadXml(f)?.Descendants("Kits").Elements("Item") ?? [])
            {
                var kitName = kit.Element("kitName")?.Value.Trim() ?? "";
                var mods = new List<(string, string, string, List<string>)>();
                foreach (var m in kit.Element("visibleMods")?.Elements("Item") ?? [])
                {
                    var modelName = m.Element("modelName")?.Value.Trim();
                    if (string.IsNullOrEmpty(modelName)) continue;
                    var type = m.Element("type")?.Value.Trim() ?? "VMT_CHASSIS";
                    var label = m.Element("modShopLabel")?.Value.Trim();
                    var bones = m.Element("turnOffBones")?.Elements("Item").Select(b => b.Value.Trim()).Where(b => b.Length > 0).ToList() ?? [];
                    mods.Add((type, modelName, string.IsNullOrEmpty(label) ? modelName : label, bones));
                }
                res.Add((kitName, mods));
            }
        return res;
    }

    private static string MapClass(string? vc) => vc?.Trim().ToUpperInvariant() switch
    {
        "VC_COMPACT" => "compact",
        "VC_SEDAN" => "sedan",
        "VC_SUV" => "suv",
        "VC_COUPE" => "coupe",
        "VC_MUSCLE" => "muscle",
        "VC_SPORT_CLASSIC" or "VC_SPORT" => "sports",
        "VC_SUPER" => "super",
        "VC_MOTORCYCLE" or "VC_CYCLE" => "motorcycle",
        "VC_OFF_ROAD" => "offroad",
        "VC_INDUSTRIAL" or "VC_UTILITY" or "VC_VAN" or "VC_COMMERCIAL" => "commercial",
        _ => "other"
    };

    // ---------- одежда ----------

    private static void AddClothing(IEnumerable<string> fileNames, IFileSource src, string gender, string pack,
        List<ClothingItem> clothing, HashSet<string> seen, Func<string, long> sizeOf, string collectionDir)
    {
        var files = fileNames.ToList();
        foreach (var name in files)
        {
            var m = ComponentRe().Match(name);
            if (!m.Success) m = PropRe().Match(name);
            if (!m.Success) continue;

            var slot = m.Groups["slot"].Value.ToLowerInvariant();
            var n = int.Parse(m.Groups["n"].Value);
            var id = $"{gender}:{pack}:{slot}:{n}";
            if (!seen.Add(id)) continue;

            var prefix = $"{slot}_diff_{n:000}_";
            var textures = files
                .Where(f => f.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && f.EndsWith(".ytd", StringComparison.OrdinalIgnoreCase))
                .OrderBy(f => f, StringComparer.OrdinalIgnoreCase)
                .Select((f, i) => new TextureVariant(i, f))
                .ToList();
            if (textures.Count == 0) continue; // без расцветок вещь в игре невидима

            clothing.Add(new ClothingItem
            {
                Id = id,
                Gender = gender,
                Slot = slot,
                DrawableIndex = n,
                Title = $"{Naming.SlotTitle(slot)} {n}",
                ModelFile = name,
                SourcePack = pack,
                Textures = textures,
                SizeBytes = sizeOf(name) + textures.Sum(t => sizeOf(t.File)),
                Source = src,
                CollectionDir = collectionDir
            });
        }
    }

    /// <summary>
    /// Исходный .ymt коллекции вещи (XML CodeWalker) — чтобы при объединении паков перенести данные вещи как есть
    /// (propMask, ткань, флаги, звук, параметры пропов), а не придумывать их. null — если .ymt не найден.
    /// </summary>
    public System.Xml.Linq.XDocument? SourceYmt(ClothingItem item)
    {
        // папка пропов: mp_m_freemode_01_p_mp_m_pack → .ymt без «p_»: mp_m_freemode_01_mp_m_pack
        var name = System.Text.RegularExpressions.Regex.Replace(item.CollectionDir, @"^(mp_[mf]_freemode_01)_p_", "$1_",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        return YmtByName(name);
    }

    /// <summary>
    /// creaturemetadata коллекции вещи (каблуки, сжатие волос под шапкой): mp_m_freemode_01_mp_m_pack → mp_creaturemetadata_m_pack
    /// </summary>
    public System.Xml.Linq.XDocument? SourceCreature(ClothingItem item)
    {
        var m = System.Text.RegularExpressions.Regex.Match(item.CollectionDir, @"^mp_([mf])_freemode_01_(?:p_)?mp_[mf]_(.+)$",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        return m.Success ? YmtByName($"mp_creaturemetadata_{m.Groups[1].Value.ToLowerInvariant()}_{m.Groups[2].Value}") : null;
    }

    private System.Xml.Linq.XDocument? YmtByName(string name)
    {
        lock (_ymtCache)
        {
            if (_ymtCache.TryGetValue(name, out var cached)) return cached;
            System.Xml.Linq.XDocument? doc = null;
            try
            {
                byte[]? data = null;
                RpfFileEntry? entry = null;
                if (YmtIndex.TryGetValue(name, out var hit) && hit.src is RpfDirSource rs)
                {
                    entry = rs.Entry(hit.file);
                    data = entry.File.ExtractFile(entry);
                }
                if (data != null)
                {
                    var xml = MetaXml.GetXml(entry!, data, out _, null);
                    doc = System.Xml.Linq.XDocument.Parse(xml);
                }
            }
            catch (Exception e)
            {
                Console.Error.WriteLine($"ymt {name}: {e.Message}");
            }
            _ymtCache[name] = doc;
            return doc;
        }
    }

    private static void ScanLoose(string root, List<ClothingItem> clothing, HashSet<string> packs, HashSet<string> seen)
    {
        IEnumerable<string> dirs;
        try { dirs = Directory.EnumerateDirectories(root, "mp_?_freemode_01*", new EnumerationOptions { RecurseSubdirectories = true, MaxRecursionDepth = 5, IgnoreInaccessible = true }).Prepend(root); }
        catch { return; }

        foreach (var dir in dirs)
        {
            var ped = PedDirRe().Match(Path.GetFileName(dir));
            if (!ped.Success) continue;
            var gender = ped.Groups["g"].Value.Equals("m", StringComparison.OrdinalIgnoreCase) ? "male" : "female";
            var pack = (ped.Groups["pack"].Success ? ped.Groups["pack"].Value : new DirectoryInfo(root).Name).ToUpperInvariant();
            var src = new LooseDirSource(dir);
            var before = clothing.Count;
            AddClothing(src.Files, src, gender, pack, clothing, seen, f => new FileInfo(Path.Combine(dir, f)).Length, Path.GetFileName(dir));
            if (clothing.Count > before) packs.Add(pack);
        }
    }
}

public static class ModTypes
{
    private static readonly (string type, string label)[] List =
    [
        ("VMT_LIVERY_MOD", "Ливрея"), ("VMT_PLAQUE", "Эмблемы и таблички"), ("VMT_CHASSIS2", "Эмблемы"),
        ("VMT_BUMPER_F", "Передний бампер"), ("VMT_BUMPER_R", "Задний бампер"), ("VMT_SKIRT", "Пороги"),
        ("VMT_SPOILER", "Спойлер"), ("VMT_BONNET", "Капот"), ("VMT_GRILL", "Решётка"), ("VMT_ROOF", "Крыша"),
        ("VMT_WING_L", "Крыло (левое)"), ("VMT_WING_R", "Крыло (правое)"), ("VMT_EXHAUST", "Выхлоп"),
        ("VMT_CHASSIS", "Каркас / обвес"), ("VMT_CHASSIS3", "Обвес 2"), ("VMT_CHASSIS4", "Обвес 3"), ("VMT_CHASSIS5", "Обвес 4"),
        ("VMT_DOOR_L", "Двери"), ("VMT_DOOR_R", "Двери (правые)"), ("VMT_TRUNK", "Багажник"), ("VMT_ENGINEBAY1", "Подкапотное 1"),
        ("VMT_ENGINEBAY2", "Подкапотное 2"), ("VMT_ENGINEBAY3", "Подкапотное 3"), ("VMT_INTERIOR1", "Салон 1"),
        ("VMT_INTERIOR2", "Салон 2"), ("VMT_INTERIOR3", "Салон 3"), ("VMT_INTERIOR4", "Салон 4"), ("VMT_INTERIOR5", "Салон 5"),
        ("VMT_SEATS", "Сиденья"), ("VMT_STEERING", "Руль"), ("VMT_KNOB", "Ручка КПП"), ("VMT_ICE", "Аудиосистема"),
        ("VMT_PLTHOLDER", "Рамка номера"), ("VMT_PLTVANITY", "Номер (декор)"), ("VMT_HYDRO", "Гидравлика"), ("VMT_WHEELS", "Диски"),
        ("VMT_ENGINE", "Двигатель")
    ];

    public static string Label(string type) => List.FirstOrDefault(x => x.type == type).label ?? type.Replace("VMT_", "");
    public static int Order(string type)
    {
        var i = Array.FindIndex(List, x => x.type == type);
        return i < 0 ? 999 : i;
    }
}
