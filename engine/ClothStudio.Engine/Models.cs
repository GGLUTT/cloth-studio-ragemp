using System.Text.Json.Serialization;

namespace ClothStudio.Engine;

// Зеркало src/shared/types.ts (сериализация в camelCase).

public sealed record TextureVariant(int Index, string File);

public sealed class ClothingItem
{
    public required string Id { get; init; }
    public required string Gender { get; init; }          // male | female
    public required string Slot { get; init; }            // jbib, lowr, p_head ...
    public int DrawableIndex { get; init; }
    public required string Title { get; init; }
    public required string ModelFile { get; init; }
    public required string SourcePack { get; init; }
    public List<TextureVariant> Textures { get; init; } = [];
    public long SizeBytes { get; init; }

    /// <summary>Откуда читать файлы (папка на диске или каталог внутри RPF).</summary>
    [JsonIgnore] public IFileSource Source { get; init; } = null!;

    /// <summary>Папка коллекции (mp_m_freemode_01_mp_m_pack или …_p_…) — по ней находим исходный .ymt</summary>
    [JsonIgnore] public string CollectionDir { get; init; } = "";
}

public sealed record VehicleModOption(int Index, string ModelName, string Label);
public sealed record VehicleModGroup(string Type, string Label, List<VehicleModOption> Options);

public sealed class VehicleItem
{
    public required string Id { get; init; }
    public required string SpawnName { get; init; }
    public required string Title { get; init; }
    public required string Brand { get; init; }
    public required string VehicleClass { get; init; }
    public required string SourcePack { get; init; }
    public int TuningCount { get; init; }
    public List<VehicleModGroup> Mods { get; init; } = [];
    public int LiveryCount { get; init; }
    /// <summary>Заводские цвета (индексы палитры): основной, вторичный, перламутр, диски</summary>
    public int[] Colors { get; init; } = [];
    /// <summary>Те же цвета в HEX для интерфейса</summary>
    public string[] ColorHex { get; init; } = [];

    [JsonIgnore] public IFileSource Source { get; init; } = null!;
    /// <summary>Детали тюнинга: modelName → turnOffBones</summary>
    [JsonIgnore] public Dictionary<string, List<string>> ModBones { get; init; } = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>Где лежит yft каждой детали тюнинга</summary>
    [JsonIgnore] public Dictionary<string, IFileSource> ModSources { get; init; } = new(StringComparer.OrdinalIgnoreCase);
    /// <summary>Есть ли &lt;model&gt;_hi.yft</summary>
    [JsonIgnore] public bool HasHi { get; init; }
}

/// <summary>Диск из DLC (yft колеса) — можно примерить на любую машину</summary>
public sealed class WheelItem
{
    public required string Id { get; init; }
    public required string ModelName { get; init; }
    public required string Label { get; init; }
    public required string SourcePack { get; init; }
    /// <summary>dlc — отдельная модель диска; vehicle — штатные диски другой машины</summary>
    public string Kind { get; init; } = "dlc";
    [JsonIgnore] public IFileSource Source { get; init; } = null!;
}

public sealed record CatalogSnapshot(
    List<ClothingItem> Clothing, List<VehicleItem> Vehicles, List<WheelItem> Wheels,
    List<MapItem> Maps, List<InteriorItem> Interiors, List<ArchetypeItem> Props, List<AnimDictItem> Anims,
    int Packs, List<string> Warnings);

/// <summary>OptimizeTextures — тяжёлые текстуры (без сжатия / больше MaxTextureSize) → DXT1/DXT5 с mip-уровнями</summary>
public sealed record BuildParams(string JobId, string PackName, List<string> ItemIds, string OutputDir, bool OptimizeTextures = false, int MaxTextureSize = 2048);

public sealed record BuildResult(string OutputPath, long SizeBytes, bool RpfPacked, List<string> Warnings);

public sealed record ExportParams(string ItemId, int TextureIndex, Dictionary<string, int>? Mods, string OutPath, int MaxTexture = 1024, string? Wheel = null);

// ---------- карты, интерьеры, объекты ----------

public sealed class MapItem
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string SourcePack { get; init; }
    public required string File { get; init; }
    public int Entities { get; init; }
    public int MloInstances { get; init; }
    public int CarGenerators { get; init; }
    /// <summary>Сколько объектов карты найдено среди моделей подключённых DLC</summary>
    public int Resolved { get; init; }
    public float[] Size { get; init; } = [0, 0, 0];
    [JsonIgnore] public IFileSource Source { get; init; } = null!;
}

public sealed record RoomInfo(string Name, int Entities);

public sealed class InteriorItem
{
    public required string Id { get; init; }
    public required string Name { get; set; }
    /// <summary>Имя/хэш архетипа MLO в ytyp (для поиска при экспорте)</summary>
    [JsonIgnore] public string Archetype { get; init; } = "";
    [JsonIgnore] public uint Hash { get; init; }
    public required string SourcePack { get; init; }
    public required string File { get; init; }
    public List<RoomInfo> Rooms { get; init; } = [];
    public int Portals { get; init; }
    public int Entities { get; init; }
    public int EntitySets { get; init; }
    public int Resolved { get; init; }
    [JsonIgnore] public IFileSource Source { get; init; } = null!;
}

public sealed class ArchetypeItem
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string SourcePack { get; init; }
    public required string File { get; init; }
    public string Txd { get; init; } = "";
    public float LodDist { get; init; }
    public float[] Size { get; init; } = [0, 0, 0];
    [JsonIgnore] public IFileSource Source { get; init; } = null!;
}

// ---------- анимации ----------

public sealed record ClipInfo(string Name, float Duration, int Frames, int Bones, string Kind);

public sealed class AnimDictItem
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string SourcePack { get; init; }
    public required string File { get; init; }
    public List<ClipInfo> Clips { get; init; } = [];
    [JsonIgnore] public IFileSource Source { get; init; } = null!;
}

public sealed record AnimExportParams(string DictId, string Clip, string Gender, string OutPath);
