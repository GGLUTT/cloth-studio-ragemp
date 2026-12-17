using System.Text.Json;
using System.Text.Json.Nodes;
using ClothStudio.Engine;

// NDJSON JSON-RPC по stdio. Всё, что не протокол, пишем ТОЛЬКО в stderr.
Console.InputEncoding = System.Text.Encoding.UTF8;
var stdout = new StreamWriter(Console.OpenStandardOutput(), new System.Text.UTF8Encoding(false)) { AutoFlush = true };
var writeLock = new object();
var json = new JsonSerializerOptions(JsonSerializerDefaults.Web)
{
    Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
};

void Send(object msg)
{
    var line = JsonSerializer.Serialize(msg, json);
    lock (writeLock) stdout.WriteLine(line);
}

var progress = new ProgressSink((jobId, p, detail) =>
    Send(new { method = "job.progress", @params = new { jobId, progress = p, detail } }));
// журнал операций → main-процесс (LogBus): {"method":"job.log","params":{level,source,text,jobId}}
var archives = new ArchiveExplorer(progress, (level, source, text, jobId) =>
    Send(new { method = "job.log", @params = new { level, source, text, jobId } }));

var scanner = new CatalogScanner();
var exporter = new ModelExporter(scanner);
var builder = new DlcBuilder(progress) { SourceYmt = scanner.SourceYmt, SourceCreature = scanner.SourceCreature };
var mapBuilder = new MapDlcBuilder(progress);
var vinylBuilder = new VinylBuilder(progress, scanner);
var repackBuilder = new RepackBuilder(progress);
var handlingEditor = new HandlingEditor(progress);
CatalogSnapshot? snapshot = null;
var scanLock = new SemaphoreSlim(1, 1);

T Param<T>(JsonNode? p, string name, T fallback) => p?[name] is { } n ? n.Deserialize<T>(json) ?? fallback : fallback;

async Task<object?> Handle(string method, JsonNode? p)
{
    switch (method)
    {
        case "job.cancel":
        {
            var jobId = Param<string>(p, "jobId", "");
            progress.Cancel(jobId);
            return new { cancelled = true };
        }

        case "ping":
            return new { version = typeof(Program).Assembly.GetName().Version?.ToString(3) ?? "0.0.0" };

        case "keys.load":
        {
            var ok = await Task.Run(() => GameKeys.TryLoad(Param<string?>(p, "gtaDir", null)));
            return new { loaded = ok, error = GameKeys.Error };
        }

        case "catalog.scan":
        {
            var dirs = Param<List<string>>(p, "dlcDirs", []);
            var gtaDir = Param<string?>(p, "gtaDir", null);
            await scanLock.WaitAsync();
            try { snapshot = await Task.Run(() => scanner.Scan(dirs, gtaDir)); }
            finally { scanLock.Release(); }
            return snapshot;
        }

        case "model.export":
        {
            var req = p.Deserialize<ExportParams>(json) ?? throw new ArgumentException("Нет параметров");
            if (snapshot == null) throw new InvalidOperationException("Каталог не загружен");
            var snap = snapshot;
            return await Task.Run(() =>
            {
                byte[] glb;
                var note = "";
                var id = req.ItemId;
                if (id.StartsWith("veh:"))
                {
                    var veh = snap.Vehicles.FirstOrDefault(v => v.Id == id) ?? throw new KeyNotFoundException($"Нет в каталоге: {id}");
                    var wheel = req.Wheel != null ? snap.Wheels.FirstOrDefault(w => w.Id == req.Wheel) : null;
                    glb = exporter.ExportVehicle(veh, req.Mods, req.MaxTexture, wheel);
                }
                else if (id.StartsWith("wheel:"))
                {
                    var w = snap.Wheels.FirstOrDefault(x => x.Id == id) ?? throw new KeyNotFoundException(id);
                    glb = exporter.ExportArchetype(new ArchetypeItem { Id = id, Name = w.ModelName, SourcePack = w.SourcePack, File = w.ModelName + ".yft", Source = w.Source }, req.MaxTexture);
                }
                else if (id.StartsWith("game:"))
                {
                    // проп из файлов игры (конструктор маппинга)
                    var name = id[5..];
                    glb = exporter.ExportArchetype(new ArchetypeItem { Id = id, Name = name, SourcePack = "GTA V", File = name }, req.MaxTexture);
                }
                else if (id.StartsWith("arch:"))
                {
                    var a = snap.Props.FirstOrDefault(x => x.Id == id) ?? throw new KeyNotFoundException(id);
                    glb = exporter.ExportArchetype(a, req.MaxTexture);
                }
                else if (id.StartsWith("map:"))
                {
                    var m = snap.Maps.FirstOrDefault(x => x.Id == id) ?? throw new KeyNotFoundException(id);
                    glb = exporter.ExportMap(m, req.MaxTexture, snap.Interiors, out note);
                }
                else if (id.StartsWith("mlo:"))
                {
                    var it = snap.Interiors.FirstOrDefault(x => x.Id == id) ?? throw new KeyNotFoundException(id);
                    glb = exporter.ExportInterior(it, req.MaxTexture, out note);
                }
                else
                {
                    var cloth = snap.Clothing.FirstOrDefault(c => c.Id == id) ?? throw new KeyNotFoundException($"Нет в каталоге: {id}");
                    glb = exporter.ExportClothing(cloth, req.TextureIndex, req.MaxTexture);
                }
                return new { path = Save(req.OutPath, glb), size = glb.Length, note };
            });
        }

        case "game.props":
        {
            // поиск пропов игры по имени (для конструктора)
            var q = Param<string>(p, "query", "").Trim().ToLowerInvariant();
            var limit = Param<int>(p, "limit", 200);
            return await Task.Run(() =>
            {
                var idx = GameAssets.Index() ?? throw new InvalidOperationException("Нужна папка GTA V (Настройки), чтобы искать пропы игры");
                return idx.models
                    .Where(kv => kv.Value.file.EndsWith(".ydr", StringComparison.OrdinalIgnoreCase) && (q.Length == 0 || kv.Key.Contains(q)))
                    .Select(kv => kv.Key)
                    .OrderBy(n => n.StartsWith("prop_") ? 0 : 1).ThenBy(n => n.Length).ThenBy(n => n)
                    .Take(limit)
                    .ToList();
            });
        }

        case "vinyl.build":
        {
            var req = p.Deserialize<VinylParams>(json) ?? throw new ArgumentException("Нет параметров");
            if (snapshot == null) throw new InvalidOperationException("Каталог не загружен");
            var veh = snapshot.Vehicles.FirstOrDefault(v => v.Id == req.VehicleId) ?? throw new KeyNotFoundException(req.VehicleId);
            return await Task.Run(() => vinylBuilder.Build(req, veh, snapshot.Vehicles));
        }

        case "map.build":
        {
            var req = p.Deserialize<MapBuildParams>(json) ?? throw new ArgumentException("Нет параметров");
            return await Task.Run(() => mapBuilder.Build(req));
        }

        case "anim.export":
        {
            var req = p.Deserialize<AnimExportParams>(json) ?? throw new ArgumentException("Нет параметров");
            if (snapshot == null) throw new InvalidOperationException("Каталог не загружен");
            var dict = snapshot.Anims.FirstOrDefault(a => a.Id == req.DictId) ?? throw new KeyNotFoundException(req.DictId);
            return await Task.Run(() =>
            {
                var glb = exporter.ExportAnimation(dict, req.Clip, req.Gender, out var note);
                return new { path = Save(req.OutPath, glb), size = glb.Length, note };
            });
        }

        case "handling.get":
        {
            if (snapshot == null) throw new InvalidOperationException("Каталог не загружен");
            var vid = Param<string>(p, "vehicleId", "");
            var veh = snapshot.Vehicles.FirstOrDefault(v => v.Id == vid) ?? throw new KeyNotFoundException(vid);
            return await Task.Run(() => HandlingEditor.Get(veh));
        }

        case "handling.build":
        {
            if (snapshot == null) throw new InvalidOperationException("Каталог не загружен");
            var req = p.Deserialize<HandlingParams>(json) ?? throw new ArgumentException("Нет параметров");
            var veh = snapshot.Vehicles.FirstOrDefault(v => v.Id == req.VehicleId) ?? throw new KeyNotFoundException(req.VehicleId);
            return await Task.Run(() => handlingEditor.Build(req, veh));
        }

        case "outfit.export":
        {
            // образ: тело персонажа + несколько вещей сразу
            if (snapshot == null) throw new InvalidOperationException("Каталог не загружен");
            var req = p.Deserialize<OutfitParams>(json) ?? throw new ArgumentException("Нет параметров");
            var byId = snapshot.Clothing.ToDictionary(c => c.Id);
            var parts = req.Items.Where(i => byId.ContainsKey(i.ItemId)).Select(i => (byId[i.ItemId], i.TextureIndex)).ToList();
            return await Task.Run(() =>
            {
                var glb = exporter.ExportOutfit(req.Gender, parts, req.MaxTexture);
                return new { path = Save(req.OutPath, glb), size = glb.Length, items = parts.Count };
            });
        }

        case "texture.diffuse":
        {
            // текстура расцветки как PNG — фон редактора «своя расцветка»
            if (snapshot == null) throw new InvalidOperationException("Каталог не загружен");
            var itemId = Param<string>(p, "itemId", "");
            var item = snapshot.Clothing.FirstOrDefault(c => c.Id == itemId) ?? throw new KeyNotFoundException(itemId);
            var tex = Param<int>(p, "textureIndex", 0);
            var outPath = Param<string>(p, "outPath", "");
            return await Task.Run(() =>
            {
                var (rgba, w, h, fw, fh) = CustomTex.Diffuse(item, tex, Param<int>(p, "maxSize", 2048));
                return new { path = Save(outPath, Png.Encode(rgba, w, h)), width = w, height = h, fullWidth = fw, fullHeight = fh };
            });
        }

        case "texture.custom":
        {
            // новая расцветка вещи из картинки (RGBA ровно размера текстуры вещи)
            if (snapshot == null) throw new InvalidOperationException("Каталог не загружен");
            var itemId = Param<string>(p, "itemId", "");
            var item = snapshot.Clothing.FirstOrDefault(c => c.Id == itemId) ?? throw new KeyNotFoundException(itemId);
            var baseTex = Param<int>(p, "baseTexture", 0);
            var w = Param<int>(p, "width", 0);
            var h = Param<int>(p, "height", 0);
            var rgbaPath = Param<string>(p, "rgbaPath", "");
            var outPath = Param<string>(p, "outPath", "");
            return await Task.Run(() =>
            {
                if (item.Textures.Count >= 26) throw new InvalidOperationException("У вещи уже 26 расцветок — больше игра не поддерживает");
                CustomTex.Create(item, baseTex, File.ReadAllBytes(rgbaPath), w, h, outPath);
                CustomTex.Attach(item, [outPath]);
                return new { textureIndex = item.Textures.Count - 1, textures = item.Textures };
            });
        }

        case "custom.apply":
        {
            // свои расцветки из рабочей папки → к вещам каталога (после сканирования)
            if (snapshot == null) throw new InvalidOperationException("Каталог не загружен");
            var map = Param<Dictionary<string, List<string>>>(p, "items", []);
            var byId = snapshot.Clothing.ToDictionary(c => c.Id);
            var applied = 0;
            foreach (var (id, files) in map)
                if (byId.TryGetValue(id, out var it)) { CustomTex.Attach(it, files); applied++; }
            return new { applied };
        }

        case "archive.scan":
        {
            // файловый менеджер RPF: все .rpf в папках (рекурсивно) + вложенные архивы
            var roots = Param<List<string>>(p, "roots", []);
            var jobId = Param<string?>(p, "jobId", null);
            archives.Reset();
            return await Task.Run(() => archives.Scan(roots, jobId));
        }

        case "archive.entries":
        {
            var diskPath = Param<string>(p, "diskPath", "");
            var innerPath = Param<string>(p, "innerPath", "");
            return await Task.Run(() => archives.Entries(diskPath, innerPath));
        }

        case "archive.export":
        {
            // выгрузка на диск через .partial с проверкой (размер, sha256, повторное открытие RPF)
            var req = p.Deserialize<ArchiveExportParams>(json) ?? throw new ArgumentException("Нет параметров");
            if (req.Items.Count == 0) throw new ArgumentException("Нечего выгружать");
            return await Task.Run(() => archives.Export(req));
        }

        case "dlc.repack":
        {
            // перепаковка готовых паков на части (без пересборки, номера вещей не меняются)
            var req = p.Deserialize<RepackParams>(json) ?? throw new ArgumentException("Нет параметров");
            return await Task.Run(() => repackBuilder.Build(req));
        }

        case "dlc.build":
        {
            if (snapshot == null) throw new InvalidOperationException("Каталог не загружен — сначала подключите DLC");
            var req = p.Deserialize<BuildParams>(json) ?? throw new ArgumentException("Нет параметров сборки");
            var byId = snapshot.Clothing.ToDictionary(c => c.Id);
            var items = req.ItemIds.Where(byId.ContainsKey).Select(id => byId[id]).ToList();
            return await Task.Run(() => builder.Build(req, items));
        }

        default:
            throw new NotSupportedException($"Неизвестный метод: {method}");
    }
}

static string Save(string path, byte[] data)
{
    Directory.CreateDirectory(Path.GetDirectoryName(path)!);
    var tmp = path + ".tmp";
    File.WriteAllBytes(tmp, data);
    File.Move(tmp, path, true);
    return path;
}

string? line;
while ((line = await Console.In.ReadLineAsync()) != null)
{
    if (string.IsNullOrWhiteSpace(line)) continue;
    JsonNode? req;
    try { req = JsonNode.Parse(line); }
    catch (Exception e) { Console.Error.WriteLine($"bad json: {e.Message}"); continue; }

    var id = req?["id"]?.GetValue<int>();
    var method = req?["method"]?.GetValue<string>() ?? "";
    var prm = req?["params"];

    // Каждый запрос — в своей задаче: долгая сборка не блокирует экспорт моделей.
    _ = Task.Run(async () =>
    {
        try { Send(new { id, result = await Handle(method, prm) }); }
        catch (Exception e)
        {
            Console.Error.WriteLine(e);
            Send(new { id, error = new { message = e.Message } });
        }
    });
}

namespace ClothStudio.Engine
{
    public sealed class ProgressSink(Action<string, double, string> send)
    {
        private readonly System.Collections.Concurrent.ConcurrentDictionary<string, byte> cancelled = new();

        /// <summary>Пометить задачу остановленной: следующий шаг прогресса прервёт её.</summary>
        public void Cancel(string jobId)
        {
            if (!string.IsNullOrEmpty(jobId)) cancelled[jobId] = 0;
        }

        public bool IsCancelled(string jobId) => cancelled.ContainsKey(jobId);

        /// <summary>Бросает OperationCanceledException, если задачу остановили.</summary>
        public void Check(string jobId)
        {
            if (cancelled.ContainsKey(jobId)) throw new OperationCanceledException("Остановлено пользователем");
        }

        public void Report(string jobId, double progress, string detail)
        {
            Check(jobId);
            send(jobId, progress, detail);
        }
    }
}
