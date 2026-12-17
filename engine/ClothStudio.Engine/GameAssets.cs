using CodeWalker.GameFiles;

namespace ClothStudio.Engine;

/// <summary>
/// Базовые файлы игры: модель freemode-педа (скелет + тело) — для проигрывания анимаций
/// и как манекен. Читается из x64*.rpf установленной GTA V (нужны ключи).
/// </summary>
public static class GameAssets
{
    private static readonly object Lock = new();
    private static readonly Dictionary<string, Ped> Cache = [];
    private static List<RpfFile>? _archives;
    private static Dictionary<string, (IFileSource src, string file)>? _models;
    private static Dictionary<string, (IFileSource src, string file)>? _txds;

    /// <summary>Модели и словари текстур базовой игры (для объектов карт, которых нет в DLC).</summary>
    public static (Dictionary<string, (IFileSource src, string file)> models, Dictionary<string, (IFileSource src, string file)> txds)? Index()
    {
        lock (Lock)
        {
            if (_models != null) return (_models, _txds!);
            if (!GameKeys.Ensure() || GameKeys.GtaDir == null) return null;
            _archives ??= OpenArchives(GameKeys.GtaDir);
            _models = new(StringComparer.OrdinalIgnoreCase);
            _txds = new(StringComparer.OrdinalIgnoreCase);
            var srcs = new Dictionary<RpfDirectoryEntry, RpfDirSource>();
            foreach (var rpf in _archives)
                foreach (var e in All(rpf))
                {
                    if (e is not RpfFileEntry f || f.Parent == null) continue;
                    var ext = Path.GetExtension(f.NameLower);
                    if (ext is not (".ydr" or ".ydd" or ".yft" or ".ytd")) continue;
                    if (!srcs.TryGetValue(f.Parent, out var src)) srcs[f.Parent] = src = new RpfDirSource(f.Parent);
                    var bare = Path.GetFileNameWithoutExtension(f.NameLower);
                    JenkIndex.Ensure(bare); // чтобы хэши архетипов в ymap разворачивались в имена
                    if (ext == ".ytd") _txds.TryAdd(bare, (src, f.Name));
                    else if (!bare.EndsWith("_hi")) _models.TryAdd(bare, (src, f.Name));
                }
            return (_models, _txds);
        }
    }

    private static List<TextureDictionary>? _vehShare;

    /// <summary>Общие текстуры машин игры (vehshare*.ytd): шины, фары, детали — их используют почти все машины.</summary>
    public static List<TextureDictionary> VehicleShared()
    {
        lock (Lock)
        {
            if (_vehShare != null) return _vehShare;
        }
        var idx = Index();
        var res = new List<TextureDictionary>();
        if (idx != null)
            foreach (var name in new[] { "vehshare", "vehshare_worn", "vehshare_truck", "vehshare_army" })
                if (idx.Value.txds.TryGetValue(name, out var t))
                    try { if (t.src.Load<YtdFile>(t.file).TextureDict is { } d) res.Add(d); } catch { }
        lock (Lock) _vehShare = res;
        return res;
    }

    public sealed record Part(DrawableBase Drawable, Texture? Diffuse, string Slot = "");
    public sealed record Ped(Skeleton Skeleton, List<Part> Parts);

    private static readonly string[] BodySlots = ["head", "hair", "uppr", "lowr", "feet", "hand"];

    public static Ped LoadPed(string gender)
    {
        var pedName = gender == "female" ? "mp_f_freemode_01" : "mp_m_freemode_01";
        lock (Lock)
        {
            if (Cache.TryGetValue(pedName, out var cached)) return cached;
            if (!GameKeys.Ensure() || GameKeys.GtaDir == null)
                throw new InvalidOperationException("Для 3D-персонажа нужна папка GTA V (укажите в «Настройках»)");

            _archives ??= OpenArchives(GameKeys.GtaDir);
            RpfFileEntry? yftEntry = null;
            RpfDirectoryEntry? compDir = null;
            foreach (var rpf in _archives)
            {
                foreach (var e in All(rpf))
                {
                    if (yftEntry == null && e is RpfFileEntry fe && fe.NameLower == pedName + ".yft") yftEntry = fe;
                    if (compDir == null && e is RpfDirectoryEntry de && de.NameLower == pedName) compDir = de;
                }
                if (yftEntry != null && compDir != null) break;
            }
            if (yftEntry == null) throw new FileNotFoundException($"{pedName}.yft не найден в архивах игры");

            var yft = RpfFile.GetFile<YftFile>(yftEntry);
            var skel = yft.Fragment?.Drawable?.Skeleton ?? throw new InvalidDataException("У педа нет скелета");
            if (skel.BonesMap == null) skel.BuildBonesMap();

            var parts = new List<Part>();
            if (compDir != null)
            {
                foreach (var slot in BodySlots)
                {
                    var model = compDir.Files.FirstOrDefault(f => f.NameLower.StartsWith(slot + "_000_") && f.NameLower.EndsWith(".ydd"));
                    if (model == null) continue;
                    if (slot == "hand") continue; // hand = сумки/парашют, на манекене не нужен
                    var ydd = RpfFile.GetFile<YddFile>(model);
                    var d = ydd?.Drawables?.FirstOrDefault();
                    if (d == null) continue;
                    var texEntry = compDir.Files.FirstOrDefault(f => f.NameLower.StartsWith(slot + "_diff_000_a") && f.NameLower.EndsWith(".ytd"));
                    Texture? tex = null;
                    if (texEntry != null) tex = RpfFile.GetFile<YtdFile>(texEntry)?.TextureDict?.Textures?.data_items?.FirstOrDefault();
                    parts.Add(new Part(d, tex, slot));
                }
            }
            var ped = new Ped(skel, parts);
            Cache[pedName] = ped;
            return ped;
        }
    }

    private static List<RpfFile> OpenArchives(string gtaDir)
    {
        var res = new List<RpfFile>();
        // x64v… — педы; остальные x64*.rpf — карта и объекты
        var names = new[] { "x64v.rpf", "x64w.rpf", "x64u.rpf", "x64g.rpf", "x64e.rpf" }
            .Concat(Directory.EnumerateFiles(gtaDir, "x64*.rpf").Select(Path.GetFileName).OfType<string>().OrderBy(x => x))
            .Distinct(StringComparer.OrdinalIgnoreCase);
        foreach (var name in names)
        {
            var path = Path.Combine(gtaDir, name);
            if (!File.Exists(path)) continue;
            try
            {
                var rpf = new RpfFile(path, name);
                rpf.ScanStructure(null, null);
                res.Add(rpf);
            }
            catch (Exception e)
            {
                Console.Error.WriteLine($"{name}: {e.Message}");
            }
        }
        return res;
    }

    private static IEnumerable<RpfEntry> All(RpfFile f)
    {
        foreach (var e in f.AllEntries ?? []) yield return e;
        foreach (var c in f.Children ?? [])
            foreach (var e in All(c)) yield return e;
    }
}
