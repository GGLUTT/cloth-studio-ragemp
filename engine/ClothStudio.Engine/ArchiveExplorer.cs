using System.Security.Cryptography;
using CodeWalker.GameFiles;

namespace ClothStudio.Engine;

// Зеркало ArchiveNode / ArchiveEntry / ArchiveScanResult / ArchiveExportRequest в src/shared/types.ts

public sealed class ArchiveNode
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string DiskPath { get; init; }
    public string InnerPath { get; init; } = "";
    public long SizeBytes { get; init; }
    public string Encryption { get; init; } = "unknown";
    public int Version { get; init; }
    public int Files { get; init; }
    public int Dirs { get; init; }
    public List<ArchiveNode> Children { get; init; } = [];
    public string? Error { get; init; }
}

public sealed record ArchiveEntry(string Path, string Name, long SizeBytes, string Kind, bool Encrypted);

public sealed record ArchiveScanResult(List<string> Roots, List<ArchiveNode> Archives, int Total, long SizeBytes, List<string> Warnings, long ElapsedMs);

public sealed record ArchiveExportItem(string DiskPath, string InnerPath, string? SaveAs);

public sealed record ArchiveExportParams(string JobId, List<ArchiveExportItem> Items, string OutputDir, bool VerifyHash = true);

public sealed record ArchiveExportResult(string OutputDir, int Written, int Skipped, long SizeBytes, List<string> Warnings);

/// <summary>
/// Файловый менеджер RPF: поиск архивов на диске, структура (вложенные .rpf, файлы) и выгрузка
/// через .partial с проверкой. Журнал — через делегат log (нотификация job.log в main-процесс).
/// </summary>
public sealed class ArchiveExplorer(ProgressSink progress, Action<string, string, string, string?> log)
{
    // кэш открытых корневых архивов: повторные entries/export не перечитывают структуру
    private readonly Dictionary<string, RpfFile> cache = new(StringComparer.OrdinalIgnoreCase);
    private readonly object cacheLock = new();

    private void Log(string level, string source, string text, string? jobId = null) => log(level, source, text, jobId);

    // ---------- сканирование ----------

    public ArchiveScanResult Scan(List<string> roots, string? jobId)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        var warnings = new List<string>();
        var files = new List<string>();
        foreach (var r in roots)
        {
            if (File.Exists(r))
            {
                if (r.EndsWith(".rpf", StringComparison.OrdinalIgnoreCase)) files.Add(Path.GetFullPath(r));
            }
            else if (Directory.Exists(r))
            {
                try { files.AddRange(Directory.EnumerateFiles(r, "*.rpf", SearchOption.AllDirectories).Select(Path.GetFullPath)); }
                catch (Exception e) { warnings.Add($"{r}: {e.Message}"); }
            }
            else warnings.Add($"{r}: не найдено");
        }
        files = files.Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(f => f, StringComparer.OrdinalIgnoreCase).ToList();
        Log("info", "archive.scan", $"Корней: {roots.Count}, файлов .rpf на диске: {files.Count}", jobId);

        GameKeys.Ensure(); // NG-архивы игры без ключей читаются только по заголовку
        var nodes = new List<ArchiveNode>();
        long total = 0;
        var count = 0;
        for (var i = 0; i < files.Count; i++)
        {
            var f = files[i];
            if (jobId != null) progress.Report(jobId, (double)i / Math.Max(1, files.Count), $"чтение {Path.GetFileName(f)}");
            var node = Open(f, warnings, jobId);
            nodes.Add(node);
            total += node.SizeBytes;
            count += Count(node);
        }
        if (jobId != null) progress.Report(jobId, 1, "Готово");
        Log("info", "archive.scan", $"Найдено RPF: {count} (на диске {files.Count}, вложенных {count - files.Count}) · {total / 1024} KiB · {sw.ElapsedMilliseconds} мс", jobId);
        return new ArchiveScanResult(roots, nodes, count, total, warnings, sw.ElapsedMilliseconds);
    }

    private static int Count(ArchiveNode n) => 1 + n.Children.Sum(Count);

    private RpfFile OpenRoot(string diskPath)
    {
        lock (cacheLock)
        {
            if (cache.TryGetValue(diskPath, out var c)) return c;
        }
        var rpf = new RpfFile(diskPath, Path.GetFileName(diskPath));
        var errors = new List<string>();
        rpf.ScanStructure(null, e => errors.Add(e));
        if (rpf.AllEntries == null) throw new IOException(errors.FirstOrDefault() ?? rpf.LastError ?? "не удалось прочитать структуру");
        lock (cacheLock) cache[diskPath] = rpf;
        return rpf;
    }

    private ArchiveNode Open(string diskPath, List<string> warnings, string? jobId)
    {
        var size = new FileInfo(diskPath).Length;
        try
        {
            var rpf = OpenRoot(diskPath);
            return ToNode(rpf, diskPath, "", size);
        }
        catch (Exception e)
        {
            var msg = e.Message.Split('\n')[0].Trim();
            warnings.Add($"{Path.GetFileName(diskPath)}: {msg}");
            Log("warn", "archive.scan", $"{diskPath}: {msg}", jobId);
            return new ArchiveNode
            {
                Id = diskPath, Name = Path.GetFileName(diskPath), DiskPath = diskPath, SizeBytes = size,
                Encryption = HeaderEncryption(diskPath), Version = 7, Files = -1, Error = msg
            };
        }
    }

    private static ArchiveNode ToNode(RpfFile rpf, string diskPath, string innerPath, long size)
    {
        var entries = rpf.AllEntries ?? [];
        var children = (rpf.Children ?? []).Select(c => ToNode(c, diskPath, Inner(c.Path), c.FileSize)).ToList();
        return new ArchiveNode
        {
            Id = innerPath.Length == 0 ? diskPath : diskPath + "::" + innerPath,
            Name = rpf.Name,
            DiskPath = diskPath,
            InnerPath = innerPath,
            SizeBytes = size,
            Encryption = Enc(rpf.Encryption),
            Version = (int)rpf.Version,
            Files = entries.OfType<RpfFileEntry>().Count(e => !e.NameLower.EndsWith(".rpf")),
            Dirs = Math.Max(0, entries.OfType<RpfDirectoryEntry>().Count() - 1), // без корня
            Children = children,
            Error = string.IsNullOrEmpty(rpf.LastError) ? null : rpf.LastError.Split('\n')[0].Trim()
        };
    }

    private static string Enc(RpfEncryption e) => e switch
    {
        RpfEncryption.NONE => "none",
        RpfEncryption.OPEN => "open",
        RpfEncryption.AES => "aes",
        RpfEncryption.NG => "ng",
        _ => "unknown"
    };

    private static string HeaderEncryption(string file)
    {
        try
        {
            using var fs = File.OpenRead(file);
            var b = new byte[16];
            if (fs.Read(b, 0, 16) < 16) return "unknown";
            return Enc((RpfEncryption)BitConverter.ToUInt32(b, 12));
        }
        catch { return "unknown"; }
    }

    /// <summary>«dlc.rpf\x64\models\pack.rpf» → «x64/models/pack.rpf» (путь без имени корневого архива)</summary>
    private static string Inner(string entryPath)
    {
        var p = entryPath.Replace('\\', '/');
        var i = p.IndexOf('/');
        return i >= 0 ? p[(i + 1)..] : "";
    }

    // ---------- содержимое ----------

    /// <summary>Архив по диск-пути и пути вложенного .rpf (пусто — корневой)</summary>
    private RpfFile Resolve(string diskPath, string innerPath)
    {
        var root = OpenRoot(diskPath);
        if (string.IsNullOrEmpty(innerPath)) return root;
        var target = innerPath.Replace('\\', '/').ToLowerInvariant();
        RpfFile? Find(RpfFile f)
        {
            foreach (var c in f.Children ?? [])
            {
                if (Inner(c.Path).ToLowerInvariant() == target) return c;
                var d = Find(c);
                if (d != null) return d;
            }
            return null;
        }
        return Find(root) ?? throw new FileNotFoundException($"Вложенный архив не найден: {innerPath}");
    }

    public List<ArchiveEntry> Entries(string diskPath, string innerPath)
    {
        var rpf = Resolve(diskPath, innerPath);
        var prefix = string.IsNullOrEmpty(innerPath) ? "" : innerPath + "/";
        var list = new List<ArchiveEntry>();
        foreach (var e in (rpf.AllEntries ?? []).OfType<RpfFileEntry>())
        {
            var rel = Inner(e.Path);
            if (prefix.Length > 0 && rel.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) rel = rel[prefix.Length..];
            var kind = e.NameLower.EndsWith(".rpf") ? "rpf" : e is RpfResourceFileEntry ? "resource" : "binary";
            list.Add(new ArchiveEntry(rel, e.Name, e.GetFileSize(), kind, e.IsEncrypted));
        }
        return list.OrderBy(x => x.Path, StringComparer.OrdinalIgnoreCase).ToList();
    }

    // ---------- выгрузка ----------

    public ArchiveExportResult Export(ArchiveExportParams req)
    {
        Directory.CreateDirectory(req.OutputDir);
        var warnings = new List<string>();
        var written = 0;
        var skipped = 0;
        long bytes = 0;
        var sw = System.Diagnostics.Stopwatch.StartNew();
        Log("info", "archive.export", $"Выгрузка: элементов {req.Items.Count} → {req.OutputDir}", req.JobId);

        for (var i = 0; i < req.Items.Count; i++)
        {
            var it = req.Items[i];
            double p0 = (double)i / req.Items.Count, span = 1.0 / req.Items.Count;
            var label = string.IsNullOrEmpty(it.InnerPath) ? Path.GetFileName(it.DiskPath) : it.InnerPath;
            void Report(double f, string d) => progress.Report(req.JobId, p0 + span * f, $"{label}: {d}");
            try
            {
                var dst = Path.Combine(req.OutputDir, Safe(it.SaveAs ?? DefaultName(it)));
                Report(0, "чтение");
                long size;
                if (string.IsNullOrEmpty(it.InnerPath))
                    size = CopyDisk(it.DiskPath, dst, req.VerifyHash, Report, req.JobId);
                else
                    size = ExtractInner(it.DiskPath, it.InnerPath, dst, req.VerifyHash, Report, req.JobId);
                bytes += size;
                written++;
                Log("info", "archive.export", $"{label} → {dst} · {size / 1024} KiB · проверен", req.JobId);
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception e)
            {
                skipped++;
                warnings.Add($"{label}: {e.Message}");
                Log("error", "archive.export", $"{label}: {e.Message}", req.JobId);
            }
        }
        progress.Report(req.JobId, 1, "Готово");
        Log("info", "archive.export", $"Готово: записано {written}, пропущено {skipped}, {bytes / 1024} KiB, {sw.Elapsed.TotalSeconds:0.#} с", req.JobId);
        return new ArchiveExportResult(req.OutputDir, written, skipped, bytes, warnings);
    }

    private static string DefaultName(ArchiveExportItem it)
    {
        if (string.IsNullOrEmpty(it.InnerPath)) return Path.GetFileName(it.DiskPath);
        // вложенный: <архив>__<путь_через_подчёркивания>
        var outer = Path.GetFileNameWithoutExtension(it.DiskPath);
        return outer + "__" + it.InnerPath.Replace('/', '_').Replace('\\', '_');
    }

    private static string Safe(string name)
    {
        var bad = Path.GetInvalidFileNameChars();
        return string.Concat(name.Select(c => bad.Contains(c) ? '_' : c));
    }

    /// <summary>Архив с диска целиком: поток → .partial, размер и sha256, заголовок, переименование.</summary>
    private long CopyDisk(string src, string dst, bool verify, Action<double, string> report, string jobId)
    {
        var partial = dst + ".partial";
        var total = new FileInfo(src).Length;
        try
        {
            byte[]? expectHash = null;
            using (var ins = File.OpenRead(src))
            using (var outs = File.Create(partial))
            using (var sha = verify ? SHA256.Create() : null)
            {
                var buf = new byte[4 * 1024 * 1024];
                long done = 0;
                int n;
                while ((n = ins.Read(buf, 0, buf.Length)) > 0)
                {
                    progress.Check(jobId);
                    outs.Write(buf, 0, n);
                    sha?.TransformBlock(buf, 0, n, null, 0);
                    done += n;
                    report(0.8 * done / Math.Max(1, total), $"копирование {done * 100 / Math.Max(1, total)}%");
                }
                if (sha != null)
                {
                    sha.TransformFinalBlock([], 0, 0);
                    expectHash = sha.Hash;
                }
                outs.Flush(true);
            }
            var wrote = new FileInfo(partial).Length;
            if (wrote != total) throw new IOException($"размер не совпал: {wrote} из {total}");
            if (expectHash != null)
            {
                report(0.85, "проверка sha256");
                var back = HashFile(partial, jobId);
                if (!back.AsSpan().SequenceEqual(expectHash)) throw new IOException("sha256 записанного файла не совпал с источником");
            }
            report(0.95, "проверка структуры");
            VerifyRpf(partial, expectedFiles: null);
            File.Move(partial, dst, true);
            return wrote;
        }
        catch
        {
            TryDelete(partial);
            throw;
        }
    }

    /// <summary>Вложенный .rpf или файл внутри архива: байты «как в архиве» → .partial → проверка → переименование.</summary>
    private long ExtractInner(string diskPath, string innerPath, string dst, bool verify, Action<double, string> report, string jobId)
    {
        var root = OpenRoot(diskPath);
        var target = innerPath.Replace('\\', '/').ToLowerInvariant();
        RpfFileEntry? entry = null;
        foreach (var e in AllFiles(root))
        {
            if (Inner(e.Path).ToLowerInvariant() == target) { entry = e; break; }
        }
        if (entry == null) throw new FileNotFoundException($"Не найдено в архиве: {innerPath}");

        progress.Check(jobId);
        report(0.2, "извлечение");
        var data = entry.File.ExtractFile(entry) ?? throw new IOException($"Не удалось прочитать {entry.Path}: {entry.File.LastError}");
        // ресурсы (ydd/ytd/…) сохраняем с заголовком RSC7 — как их хранит OpenIV/CodeWalker на диске
        if (entry is RpfResourceFileEntry re) data = ResourceBuilder.AddResourceHeader(re, ResourceBuilder.Compress(data));

        var partial = dst + ".partial";
        try
        {
            report(0.6, "запись");
            File.WriteAllBytes(partial, data);
            var wrote = new FileInfo(partial).Length;
            if (wrote != data.Length) throw new IOException($"размер не совпал: {wrote} из {data.Length}");
            if (verify)
            {
                report(0.8, "проверка sha256");
                var expect = SHA256.HashData(data);
                if (!HashFile(partial, jobId).AsSpan().SequenceEqual(expect)) throw new IOException("sha256 не совпал");
            }
            if (entry.NameLower.EndsWith(".rpf"))
            {
                report(0.9, "проверка структуры");
                var expected = (entry.File.Children ?? []).FirstOrDefault(c => c.ParentFileEntry == entry);
                VerifyRpf(partial, expected?.AllEntries?.OfType<RpfFileEntry>().Count());
            }
            File.Move(partial, dst, true);
            return wrote;
        }
        catch
        {
            TryDelete(partial);
            throw;
        }
    }

    private static IEnumerable<RpfFileEntry> AllFiles(RpfFile f)
    {
        foreach (var e in (f.AllEntries ?? []).OfType<RpfFileEntry>()) yield return e;
        foreach (var c in f.Children ?? [])
            foreach (var e in AllFiles(c)) yield return e;
    }

    /// <summary>Повторное открытие записанного архива: таблица записей читается, число файлов совпадает.</summary>
    private static void VerifyRpf(string path, int? expectedFiles)
    {
        var chk = new RpfFile(path, Path.GetFileName(path));
        var errors = new List<string>();
        chk.ScanStructure(null, e => errors.Add(e));
        if (chk.AllEntries == null) throw new IOException("записанный архив не открывается: " + (errors.FirstOrDefault() ?? chk.LastError));
        if (expectedFiles is { } n)
        {
            var got = chk.AllEntries.OfType<RpfFileEntry>().Count();
            if (got != n) throw new IOException($"в записанном архиве {got} файлов, ожидалось {n}");
        }
    }

    private byte[] HashFile(string path, string jobId)
    {
        using var fs = File.OpenRead(path);
        using var sha = SHA256.Create();
        var buf = new byte[4 * 1024 * 1024];
        int n;
        while ((n = fs.Read(buf, 0, buf.Length)) > 0)
        {
            progress.Check(jobId);
            sha.TransformBlock(buf, 0, n, null, 0);
        }
        sha.TransformFinalBlock([], 0, 0);
        return sha.Hash!;
    }

    private static void TryDelete(string p)
    {
        try { if (File.Exists(p)) File.Delete(p); } catch { /* пусто */ }
    }

    /// <summary>Сбросить кэш (после изменения папок или перед повторным сканированием).</summary>
    public void Reset()
    {
        lock (cacheLock) cache.Clear();
    }
}
