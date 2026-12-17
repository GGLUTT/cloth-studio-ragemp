using CodeWalker.GameFiles;

namespace ClothStudio.Engine;

/// <summary>Каталог с файлами: папка на диске или директория внутри .rpf.</summary>
public interface IFileSource
{
    string Describe { get; }
    bool Exists(string name);
    /// <summary>Распакованные данные (для загрузки YDD/YFT/YTD).</summary>
    byte[] Read(string name);
    /// <summary>Файл «как на диске» — ресурс с заголовком RSC7 (для копирования в новый RPF).</summary>
    byte[] ReadRaw(string name);
    IEnumerable<string> Files { get; }
}

public sealed class LooseDirSource(string dir) : IFileSource
{
    public string Describe => dir;
    public bool Exists(string name) => File.Exists(Path.Combine(dir, name));
    public byte[] Read(string name)
    {
        // ресурсы с диска содержат заголовок RSC7 + deflate; обычные файлы (.meta) — как есть
        var raw = ReadRaw(name);
        var comp = StripHeader(raw, out var entry);
        return entry == null ? raw : ResourceBuilder.Decompress(comp);
    }
    public byte[] ReadRaw(string name) => File.ReadAllBytes(Path.Combine(dir, name));
    public IEnumerable<string> Files => Directory.EnumerateFiles(dir).Select(Path.GetFileName).OfType<string>();

    /// <summary>RSC7-файл → (сжатые данные, entry с флагами)</summary>
    public static byte[] StripHeader(byte[] raw, out RpfResourceFileEntry? entry)
    {
        entry = null;
        if (raw.Length < 16 || BitConverter.ToUInt32(raw, 0) != 0x37435352) return raw;
        entry = new RpfResourceFileEntry
        {
            SystemFlags = BitConverter.ToUInt32(raw, 8),
            GraphicsFlags = BitConverter.ToUInt32(raw, 12)
        };
        return raw[16..];
    }

    /// <summary>Загрузка ресурса с диска в объект CodeWalker.</summary>
    public T Load<T>(string name) where T : class, PackedFile, new()
    {
        var raw = ReadRaw(name);
        var comp = StripHeader(raw, out var entry);
        entry ??= new RpfResourceFileEntry();
        entry.Name = name;
        entry.NameLower = name.ToLowerInvariant();
        var f = new T();
        f.Load(ResourceBuilder.Decompress(comp), entry);
        return f;
    }
}

public sealed class RpfDirSource(RpfDirectoryEntry dir) : IFileSource
{
    public RpfDirectoryEntry Dir => dir;
    public string Describe => dir.Path;

    private RpfFileEntry? Find(string name)
    {
        var lower = name.ToLowerInvariant();
        return dir.Files.FirstOrDefault(f => f.NameLower == lower);
    }

    public bool Exists(string name) => Find(name) != null;

    public byte[] Read(string name)
    {
        var e = Find(name) ?? throw new FileNotFoundException($"{name} не найден в {dir.Path}");
        return e.File.ExtractFile(e) ?? throw new IOException($"Не удалось прочитать {e.Path}: {e.File.LastError}");
    }

    public byte[] ReadRaw(string name)
    {
        var e = Find(name) ?? throw new FileNotFoundException(name);
        var data = Read(name);
        return e is RpfResourceFileEntry re
            ? ResourceBuilder.AddResourceHeader(re, ResourceBuilder.Compress(data))
            : data;
    }

    public RpfFileEntry Entry(string name) => Find(name) ?? throw new FileNotFoundException(name);

    public IEnumerable<string> Files => dir.Files.Select(f => f.Name);
}

public static class SourceExt
{
    public static T Load<T>(this IFileSource src, string name) where T : class, PackedFile, new()
    {
        switch (src)
        {
            case RpfDirSource r:
                return RpfFile.GetFile<T>(r.Entry(name)) ?? throw new IOException($"Не удалось загрузить {name}");
            case LooseDirSource l:
                return l.Load<T>(name);
            default:
                throw new NotSupportedException();
        }
    }
}

/// <summary>Ключи GTA V (AES/NG) — нужны только для NG-шифрованных архивов (паки самой игры).</summary>
public static class GameKeys
{
    public static bool Loaded { get; private set; }
    /// <summary>Папка игры, для которой загружены ключи (нужна для базовых моделей педа)</summary>
    public static string? GtaDir { get; private set; }
    /// <summary>Папка игры из настроек — ключи грузим лениво, когда понадобятся файлы игры</summary>
    public static string? HintDir { get; set; }

    public static bool Ensure() => Loaded || TryLoad(HintDir);
    public static string? Error { get; private set; }
    private static readonly object Lock = new();

    public static bool TryLoad(string? gtaDir)
    {
        lock (Lock)
        {
            if (Loaded) return true;
            if (string.IsNullOrWhiteSpace(gtaDir) || !File.Exists(Path.Combine(gtaDir, "GTA5.exe")))
            {
                Error = "Не найден GTA5.exe — зашифрованные (NG) архивы читать не получится";
                return false;
            }
            try
            {
                GTA5Keys.LoadFromPath(gtaDir);
                Loaded = true;
                GtaDir = gtaDir;
                Error = null;
            }
            catch (Exception e)
            {
                Error = "Ошибка загрузки ключей: " + e.Message;
            }
            return Loaded;
        }
    }
}
