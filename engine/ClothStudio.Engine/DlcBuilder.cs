using System.Security;
using System.Text;
using System.Text.Json;
using System.Xml;
using System.Xml.Linq;
using CodeWalker.GameFiles;

namespace ClothStudio.Engine;

/// <summary>
/// Сборка DLC одежды по образцу паков Rockstar:
///   dlc.rpf
///     content.xml, setup2.xml
///     common/data/mp_m_freemode_01_&lt;pack&gt;.meta          (ShopPedApparel)
///     x64/models/cdimages/&lt;pack&gt;_male.rpf
///         mp_m_freemode_01_mp_m_&lt;pack&gt;.ymt              (CPedVariationInfo, бинарный RSC)
///         mp_m_freemode_01_mp_m_&lt;pack&gt;/jbib_000_u.ydd …
///     x64/models/cdimages/&lt;pack&gt;_male_p.rpf             (пропсы)
/// Рядом: files/ (то же самое распакованным), previews/, build_report.json, УСТАНОВКА.txt
/// </summary>
public sealed class DlcBuilder(ProgressSink progress)
{
    /// <summary>
    /// Исходный .ymt вещи (из сканера). Данные вещи (propMask, ткань, флаги, звук, параметры пропов) переносятся
    /// из него как есть — меняется только номер. Без этого объединённые паки отличаются от рабочих оригиналов.
    /// </summary>
    public Func<ClothingItem, XDocument?>? SourceYmt { get; init; }

    /// <summary>creaturemetadata исходной коллекции (выражения: каблуки обуви, сжатие волос под шапкой)</summary>
    public Func<ClothingItem, XDocument?>? SourceCreature { get; init; }

    private static readonly string[] Genders = ["male", "female"];
    private static string Ped(string g) => g == "male" ? "mp_m_freemode_01" : "mp_f_freemode_01";
    private static string DlcName(string g, string pack) => (g == "male" ? "mp_m_" : "mp_f_") + pack;

    private static readonly Dictionary<string, (int id, string anchor)> PropAnchors = new()
    {
        ["p_head"] = (0, "ANCHOR_HEAD"), ["p_eyes"] = (1, "ANCHOR_EYES"), ["p_ears"] = (2, "ANCHOR_EARS"),
        ["p_mouth"] = (3, "ANCHOR_MOUTH"), ["p_lhand"] = (4, "ANCHOR_LEFT_HAND"), ["p_rhand"] = (5, "ANCHOR_RIGHT_HAND"),
        ["p_lwrist"] = (6, "ANCHOR_LEFT_WRIST"), ["p_rwrist"] = (7, "ANCHOR_RIGHT_WRIST"), ["p_hip"] = (8, "ANCHOR_HIP"),
        ["p_lfoot"] = (9, "ANCHOR_LEFT_FOOT"), ["p_rfoot"] = (10, "ANCHOR_RIGHT_FOOT")
    };

    private static readonly string[] Races = ["uni", "whi", "bla", "chi", "lat", "ara", "bal", "jam", "kor", "ita", "pak"];

    /// <summary>Индекс вещи в .ymt — байт: в одну коллекцию помещается не больше 255 вещей на слот.</summary>
    /// <summary>
    /// Вещей одного слота в одной коллекции. 128 — безопасный предел для RAGE MP и старых клиентов
    /// (Durty Cloth Tool: «One YMT can hold 128 cloth items per drawable type»; grzyClothTool по умолчанию 128).
    /// </summary>
    private const int PerCollection = 128;
    /// <summary>Расцветки обозначаются буквами a…z — не больше 26 на вещь.</summary>
    private const int MaxTextures = 26;

    /// <param name="Collection">номер коллекции (0, 1, 2…): большие паки делятся на mp_m_pack, mp_m_pack_2, …</param>
    private sealed record Entry(ClothingItem Item, int NewIndex, string NewModel, List<string> NewTextures, string Suffix, int Collection, List<TextureVariant> Textures);

    private static string Sfx(int k) => k == 0 ? "" : $"_{k + 1}";
    private static string ColName(string g, string pack, int k) => DlcName(g, pack) + Sfx(k);

    /// <summary>Предел одного dlc.rpf — как у частей паков больших серверов (~150 МБ)</summary>
    internal const long PartLimit = 145L * 1024 * 1024;
    /// <summary>Порог предупреждения о размере пака</summary>
    private const long BigPack = 1024L * 1024 * 1024;

    public BuildResult Build(BuildParams req, List<ClothingItem> items)
    {
        try { return BuildCore(req, items); }
        catch (OperationCanceledException)
        {
            // остановили: убираем недособранные файлы (недособранный dlc.rpf удаляет упаковщик, прошлая сборка не трогается)
            TryDelete(Path.Combine(req.OutputDir, "files"));
            throw;
        }
    }

    internal static void TryDelete(string path)
    {
        try
        {
            if (File.Exists(path)) File.Delete(path);
            else if (Directory.Exists(path)) Directory.Delete(path, true);
        }
        catch { /* занято — не критично */ }
    }

    private BuildResult BuildCore(BuildParams req, List<ClothingItem> items)
    {
        var opt = new TextureOptimizer.Stats();
        var maxTex = Math.Clamp(req.MaxTextureSize, 256, 4096);
        if (items.Count == 0) throw new InvalidOperationException("Пак пуст");
        var pack = req.PackName.ToLowerInvariant();
        var outDir = req.OutputDir;
        var warnings = new List<string>();

        var filesDir = Path.Combine(outDir, "files");
        if (Directory.Exists(filesDir)) Directory.Delete(filesDir, true);
        Directory.CreateDirectory(filesDir);
        Directory.CreateDirectory(Path.Combine(outDir, "previews"));
        var dlcDir = Path.Combine(outDir, "dlcpacks", pack);
        Directory.CreateDirectory(dlcDir);

        // 1. Перенумерация (пол + слот, в порядке выбора)
        var counters = new Dictionary<string, int>();
        var entries = new List<Entry>();
        foreach (var item in items)
        {
            var key = $"{item.Gender}:{item.Slot}";
            var global = counters.GetValueOrDefault(key);
            counters[key] = global + 1;
            var col = global / PerCollection;          // больше 255 вещей в слоте → следующая коллекция
            var idx = global % PerCollection;
            var suffix = Naming.ModelSuffix(item.ModelFile);
            var textures = item.Textures.Take(MaxTextures).ToList();
            if (item.Textures.Count > MaxTextures)
                warnings.Add($"{item.Title} ({item.ModelFile}): {item.Textures.Count} расцветок, в игре максимум {MaxTextures} — лишние пропущены");
            entries.Add(new Entry(item, idx,
                Naming.ModelName(item.Slot, idx, suffix),
                textures.Select((t, i) => Naming.TextureName(item.Slot, idx, i, suffix)).ToList(),
                suffix, col, textures));
        }
        var collections = entries.Max(e => e.Collection) + 1;
        void OptReport()
        {
            if (opt.Files > 0)
                warnings.Add($"Оптимизация текстур: {opt.Textures} текстур в {opt.Files} файлах сжато в DXT, {opt.Before / 1048576} МБ → {opt.After / 1048576} МБ");
            else if (req.OptimizeTextures)
                warnings.Add("Оптимизация текстур: все текстуры уже сжаты и нормального размера — без изменений");
        }
        // бюджет .ymt: у игры (b3258, RAGE MP Legacy) свободно лишь ~8 коллекций на пол на ВСЕ паки сервера вместе
        foreach (var gg in entries.GroupBy(e => e.Item.Gender))
        {
            var n = gg.Select(e => e.Collection).Distinct().Count();
            if (n >= 3)
                warnings.Add($"{(gg.Key == "male" ? "Мужской" : "Женский")} пол: пак добавляет {n} коллекций (.ymt). У игры всего ~8 свободных на пол на все паки сервера — больше вызывает вылет при загрузке персонажа");
        }
        if (collections > 1)
            warnings.Add($"В одном слоте больше {PerCollection} вещей — пак разбит на {collections} коллекции внутри одного dlc.rpf");

        // 2. Чтение файлов из исходных DLC (с оптимизацией текстур, если включена)
        var totalFiles = entries.Sum(e => 1 + e.Textures.Count);
        var done = 0;
        var files = new Dictionary<string, byte[]>(); // относительный путь внутри dlc.rpf → данные (RSC7)
        var itemFiles = new List<List<string>>();      // модели/текстуры каждой вещи — для раскладки по частям
        long total = 0;
        foreach (var e in entries)
        {
            var g = e.Item.Gender;
            var isProp = Naming.IsProp(e.Item.Slot);
            var sfx = Sfx(e.Collection);
            var col = ColName(g, pack, e.Collection);
            var rpfName = isProp ? $"{pack}_{g}_p{sfx}.rpf" : $"{pack}_{g}{sfx}.rpf";
            var folder = isProp ? $"{Ped(g)}_p_{col}" : $"{Ped(g)}_{col}";
            var basePath = $"x64/models/cdimages/{rpfName}/{folder}/";

            var mine = new List<string>();
            itemFiles.Add(mine);
            void Take(string from, string to)
            {
                var data = CustomTex.ReadRaw(e.Item, from); // в т.ч. свои расцветки из фото
                if (req.OptimizeTextures && to.EndsWith(".ytd", StringComparison.OrdinalIgnoreCase))
                    data = TextureOptimizer.Optimize(data, maxTex, opt);
                files[basePath + to] = data;
                mine.Add(basePath + to);
                total += data.Length;
                progress.Report(req.JobId, 0.6 * ++done / totalFiles, $"Чтение {e.Item.SourcePack}/{from}");
            }
            Take(e.Item.ModelFile, e.NewModel);
            // физика ткани (сумки, ремешки): .yld рядом с моделью — переносим под новым именем
            var yld = Path.ChangeExtension(e.Item.ModelFile, ".yld");
            if (!isProp && e.Item.Source.Exists(yld)) Take(yld, Path.ChangeExtension(e.NewModel, ".yld"));
            for (var t = 0; t < e.Textures.Count; t++) Take(e.Textures[t].File, e.NewTextures[t]);
        }

        OptReport();
        // 3. Манифесты: по коллекции на (пол, номер) — свой .ymt, .meta и rpf
        progress.Report(req.JobId, 0.65, "Генерация манифестов");
        var groups = entries
            .GroupBy(e => (g: e.Item.Gender, k: e.Collection))
            .OrderBy(x => Array.IndexOf(Genders, x.Key.g)).ThenBy(x => x.Key.k)
            .ToList();
        var contentFiles = new List<(string file, string type, bool persistent)>();
        foreach (var grp in groups)
        {
            var (g, k) = grp.Key;
            var sfx = Sfx(k);
            var col = ColName(g, pack, k);
            var list = grp.ToList();

            // выражения (каблуки, волосы под шапкой) — из creaturemetadata исходных коллекций, под новыми номерами;
            // у вещей без записи выражения обнуляются, чтобы игра не искала несуществующие данные
            var (creatureXml, withExpr) = CreatureXml(list, SourceCreature);
            var creatureName = $"mp_creaturemetadata_{g[0]}_{col[5..]}"; // mp_m_pack → mp_creaturemetadata_m_pack
            if (creatureXml != null)
            {
                var cdoc = new XmlDocument();
                cdoc.LoadXml(creatureXml);
                var cymt = XmlMeta.GetData(cdoc, MetaFormat.RSC, "") ?? throw new InvalidOperationException($"Не удалось собрать {creatureName}.ymt");
                files[$"common/data/creature_meta_data.rpf/{creatureName}.ymt"] = cymt;
                files[$"common/data/creature_meta_data.rpf/{creatureName}.ymt.xml"] = Utf8(creatureXml);
            }

            var metaPath = $"common/data/{Ped(g)}_{pack}{sfx}.meta";
            files[metaPath] = Utf8(ShopMeta(col, g, creatureXml != null ? creatureName : null));
            contentFiles.Add(($"dlc_{pack}:/{metaPath}", "SHOP_PED_APPAREL_META_FILE", false));

            // .ymt всегда лежит в rpf компонентов — этот rpf подключаем даже если в коллекции только пропсы
            var compRpf = $"{pack}_{g}{sfx}.rpf";
            var xml = YmtXml(col, list, SourceYmt, files.Keys.Where(k => k.EndsWith(".yld")).Select(k => k[(k.LastIndexOf('/') + 1)..]).ToHashSet(StringComparer.OrdinalIgnoreCase), warnings, withExpr);
            var ymtName = $"{Ped(g)}_{col}.ymt";
            files[$"x64/models/cdimages/{compRpf}/{ymtName}.xml"] = Utf8(xml);
            var doc = new XmlDocument();
            doc.LoadXml(xml);
            var ymt = XmlMeta.GetData(doc, MetaFormat.RSC, "") ?? throw new InvalidOperationException($"Не удалось собрать {ymtName}");
            files[$"x64/models/cdimages/{compRpf}/{ymtName}"] = ymt;
            contentFiles.Add(($"dlc_{pack}:/%PLATFORM%/models/cdimages/{compRpf}", "RPF_FILE", true));
            if (list.Any(e => Naming.IsProp(e.Item.Slot)))
                contentFiles.Add(($"dlc_{pack}:/%PLATFORM%/models/cdimages/{pack}_{g}_p{sfx}.rpf", "RPF_FILE", true));
        }
        if (files.Keys.Any(k => k.StartsWith("common/data/creature_meta_data.rpf/")))
            contentFiles.Add(($"dlc_{pack}:/common/data/creature_meta_data.rpf", "RPF_FILE", true));
        // метаданные — раньше архивов
        contentFiles = contentFiles.OrderBy(f => f.type == "RPF_FILE").ToList();
        files["content.xml"] = Utf8(ContentXml(pack, contentFiles));
        files["setup2.xml"] = Utf8(Setup2Xml(pack));

        // 4. Распакованная копия (files/): бинарный .ymt и его XML для правки в CodeWalker/OpenIV
        foreach (var (rel, data) in files)
        {
            progress.Check(req.JobId);
            var path = Path.Combine(filesDir, rel.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllBytes(path, data);
        }

        // 5. Упаковка — всегда ОДИН dlc.rpf. Раскладка «основной (.ymt) + части _partNNNN (модели)» в RAGE MP
        // падает с ERR_SYS_FILELOAD (проверено в игре 13.11.2026): модели коллекции должны лежать рядом с её .ymt.
        // Тот же пак 345 МБ одним архивом грузится нормально.
        var packFiles = files.Where(f => !f.Key.EndsWith(".ymt.xml")).ToDictionary();
        var archives = new List<(string name, Dictionary<string, byte[]> files)> { (pack, packFiles) };
        var packBytes = packFiles.Values.Sum(v => (long)v.Length);
        if (packBytes > BigPack)
            warnings.Add($"Пак {packBytes / 1048576} МБ — очень большой: игроки будут долго его скачивать. Лучше разделить вещи на несколько паков");

        // старые части прошлой сборки этого пака — убираем, чтобы не подключились лишние
        var dlcRoot = Path.Combine(outDir, "dlcpacks");
        foreach (var d in Directory.GetDirectories(dlcRoot, pack + "_part*"))
            if (archives.All(a => !string.Equals(a.name, Path.GetFileName(d), StringComparison.OrdinalIgnoreCase)))
                TryDelete(d);

        progress.Report(req.JobId, 0.75, "Упаковка dlc.rpf");
        var rpfPath = Path.Combine(dlcDir, "dlc.rpf");
        var packed = false;
        var packedPaths = new List<string>();
        try
        {
            for (var i = 0; i < archives.Count; i++)
            {
                var (name, part) = archives[i];
                var path = Path.Combine(dlcRoot, name, "dlc.rpf");
                double a = 0.75 + 0.2 * i / archives.Count, b = 0.2 / archives.Count;
                RpfPacker.Pack(path, part, (pp, d) => progress.Report(req.JobId, a + b * pp, archives.Count > 1 ? $"{name}: {d}" : d));
                packedPaths.Add(path);
            }
            packed = true;
        }
        catch (OperationCanceledException) { throw; }
        catch (Exception ex)
        {
            warnings.Add("dlc.rpf не собран: " + ex.Message);
        }

        // 6. Проверка: открываем собранные архивы и считаем файлы
        progress.Report(req.JobId, 0.97, "Проверка");
        if (packed)
        {
            var count = 0;
            foreach (var path in packedPaths)
            {
                var check = new RpfFile(path, "dlc.rpf");
                check.ScanStructure(null, null);
                count += Count(check);
            }
            var expected = archives.Sum(a => a.files.Count);
            if (count < expected) warnings.Add($"Проверка: в архивах {count} файлов из {expected}");
        }

        var report = new
        {
            packName = pack,
            engine = "ClothStudio.Engine",
            builtAt = DateTime.UtcNow,
            sizeBytes = total,
            rpfPacked = packed,
            dlcRpf = packed ? rpfPath : null,
            parts = archives.Select(a => a.name),
            warnings,
            items = entries.Select(e => new
            {
                itemId = e.Item.Id, title = e.Item.Title, gender = e.Item.Gender, slot = e.Item.Slot,
                from = new { pack = e.Item.SourcePack, model = e.Item.ModelFile, textures = e.Item.Textures.Select(t => t.File) },
                to = new { collection = ColName(e.Item.Gender, pack, e.Collection), drawable = e.NewIndex, model = e.NewModel, textures = e.NewTextures }
            })
        };
        File.WriteAllText(Path.Combine(outDir, "build_report.json"),
            JsonSerializer.Serialize(report, new JsonSerializerOptions
            {
                WriteIndented = true,
                Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
            }), new UTF8Encoding(false));
        File.WriteAllText(Path.Combine(outDir, "УСТАНОВКА.txt"), InstallText(pack), new UTF8Encoding(true));
        File.WriteAllText(Path.Combine(outDir, "id_map.csv"), IdMapCsv(pack, entries), new UTF8Encoding(true));

        progress.Report(req.JobId, 1, "Готово");
        var size = packed ? packedPaths.Sum(x => new FileInfo(x).Length) : total;
        return new BuildResult(outDir, size, packed, warnings);
    }

    /// <summary>x64/models/cdimages/pack_male.rpf/… → x64/models/cdimages/pack_male_part0001.rpf/…</summary>
    internal static string PartPath(string key, string partTag)
    {
        var seg = key.Split('/');
        if (seg.Length > 4 && seg[3].EndsWith(".rpf", StringComparison.OrdinalIgnoreCase))
            seg[3] = seg[3][..^4] + partTag + ".rpf";
        return string.Join('/', seg);
    }

    private static int Count(RpfFile f)
    {
        var n = f.AllEntries?.OfType<RpfFileEntry>().Count(e => !e.NameLower.EndsWith(".rpf")) ?? 0;
        foreach (var c in f.Children ?? []) n += Count(c);
        return n;
    }

    internal static byte[] Utf8(string s) => new UTF8Encoding(false).GetBytes(s);
    private static string X(string s) => SecurityElement.Escape(s);

    // ---------------- манифесты ----------------

    internal static string ContentXml(string pack, List<(string file, string type, bool persistent)> dataFiles)
    {

        var sb = new StringBuilder();
        sb.AppendLine("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
        sb.AppendLine("<CDataFileMgr__ContentsOfDataFileXml>");
        sb.AppendLine("  <disabledFiles />\n  <includedXmlFiles />\n  <includedDataFiles />\n  <dataFiles>");
        foreach (var (file, type, persistent) in dataFiles)
        {
            sb.AppendLine($"    <Item>\n      <filename>{X(file)}</filename>\n      <fileType>{type}</fileType>");
            sb.AppendLine($"      <overlay value=\"false\" />\n      <disabled value=\"true\" />\n      <persistent value=\"{(persistent ? "true" : "false")}\" />\n    </Item>");
        }
        sb.AppendLine("  </dataFiles>\n  <contentChangeSets>\n    <Item>");
        sb.AppendLine($"      <changeSetName>{X(pack.ToUpperInvariant())}_AUTOGEN</changeSetName>");
        sb.AppendLine("      <mapChangeSetData />\n      <filesToInvalidate />\n      <filesToDisable />\n      <filesToEnable>");
        foreach (var (file, _, _) in dataFiles) sb.AppendLine($"        <Item>{X(file)}</Item>");
        sb.AppendLine("      </filesToEnable>\n      <txdToLoad />\n      <txdToUnload />\n      <residentResources />\n      <unregisterResources />");
        sb.AppendLine("    </Item>\n  </contentChangeSets>\n  <patchFiles />\n</CDataFileMgr__ContentsOfDataFileXml>");
        return sb.ToString();
    }

    internal const int PartOrder = 1000;

    internal static string Setup2Xml(string pack, int order = PartOrder) => $"""
        <?xml version="1.0" encoding="UTF-8"?>
        <SSetupData>
          <deviceName>dlc_{X(pack)}</deviceName>
          <datFile>content.xml</datFile>
          <timeStamp>{DateTime.Now:dd/MM/yyyy HH:mm:ss}</timeStamp>
          <nameHash>{X(pack)}</nameHash>
          <contentChangeSets />
          <contentChangeSetGroups>
            <Item>
              <NameHash>GROUP_STARTUP</NameHash>
              <ContentChangeSets>
                <Item>{X(pack.ToUpperInvariant())}_AUTOGEN</Item>
              </ContentChangeSets>
            </Item>
          </contentChangeSetGroups>
          <startupScript />
          <scriptCallstackSize value="0" />
          <type>EXTRACONTENT_COMPAT_PACK</type>
          <order value="{order}" />
          <minorOrder value="0" />
          <isLevelPack value="false" />
          <dependencyPackHash />
          <requiredVersion />
          <subPackCount value="0" />
        </SSetupData>
        """;

    private static string ShopMeta(string col, string g, string? creature = null) => $"""
        <?xml version="1.0" encoding="UTF-8"?>
        <ShopPedApparel>
          <pedName>{Ped(g)}</pedName>
          <dlcName>{X(col)}</dlcName>
          <fullDlcName>{Ped(g)}_{X(col)}</fullDlcName>
          <eCharacter>{(g == "male" ? "SCR_CHAR_MULTIPLAYER" : "SCR_CHAR_MULTIPLAYER_F")}</eCharacter>
          {(creature != null ? $"<creatureMetaData>{X(creature)}</creatureMetaData>" : "<creatureMetaData />")}
          <pedOutfits />
          <pedComponents />
          <pedProps />
        </ShopPedApparel>
        """;

    private static int TexId(string file)
    {
        var name = Path.GetFileNameWithoutExtension(file).ToLowerInvariant();
        var race = name[(name.LastIndexOf('_') + 1)..];
        var i = Array.IndexOf(Races, race);
        return i < 0 ? 0 : i;
    }

    /// <summary>CPedVariationInfo в XML-формате CodeWalker (сверено с паками Rockstar).</summary>
    // ---------- creaturemetadata ----------

    /// <summary>
    /// Записи выражений для вещей коллекции, перенесённые из creaturemetadata исходных коллекций с новыми номерами.
    /// Возвращает XML CCreatureMetaData (null — если выражений нет) и набор вещей, у которых они есть.
    /// </summary>
    private static (string? xml, HashSet<Entry> withExpr) CreatureXml(List<Entry> entries, Func<ClothingItem, XDocument?>? sourceCreature)
    {
        var withExpr = new HashSet<Entry>();
        var comps = new List<XElement>();
        var props = new List<XElement>();
        var compHeaders = new Dictionary<int, XElement>();
        var propHeaders = new Dictionary<int, XElement>();
        if (sourceCreature == null) return (null, withExpr);
        foreach (var e in entries.OrderBy(x => x.NewIndex))
        {
            var doc = sourceCreature(e.Item);
            var root = doc?.Root;
            if (root == null) continue;
            var isProp = Naming.IsProp(e.Item.Slot);
            int id = isProp ? PropAnchors[e.Item.Slot].id : Naming.ComponentId[e.Item.Slot];
            var list = isProp ? root.Element("pedPropExpressions") : root.Element("pedCompExpressions");
            string idName = isProp ? "pedPropID" : "pedCompID", varName = isProp ? "pedPropVarIndex" : "pedCompVarIndex";
            var found = false;
            foreach (var it in list?.Elements("Item") ?? [])
            {
                if (IntAttr(it, idName) != id) continue;
                var v = IntAttr(it, varName, -2);
                var heads = isProp ? propHeaders : compHeaders;
                if (v == -1) { heads.TryAdd(id, new XElement(it)); continue; } // общая запись слота
                if (v != e.Item.DrawableIndex) continue;
                var c = new XElement(it);
                SetValue(c, varName, e.NewIndex);
                (isProp ? props : comps).Add(c);
                found = true;
            }
            if (found) withExpr.Add(e);
        }
        if (comps.Count == 0 && props.Count == 0) return (null, withExpr);
        // общая запись слота нужна только если у слота есть вещи с выражениями
        var usedComp = comps.Select(c => IntAttr(c, "pedCompID")).ToHashSet();
        var usedProp = props.Select(c => IntAttr(c, "pedPropID")).ToHashSet();
        var sb = new StringBuilder();
        sb.AppendLine("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
        sb.AppendLine("<CCreatureMetaData>");
        sb.AppendLine(" <shaderVariableComponents itemType=\"CShaderVariableComponent\" />");
        void List(string name, string itemType, Dictionary<int, XElement> heads, HashSet<int> used, List<XElement> items)
        {
            var all = heads.Where(h => used.Contains(h.Key)).Select(h => h.Value).Concat(items).ToList();
            if (all.Count == 0) { sb.AppendLine($" <{name} itemType=\"{itemType}\" />"); return; }
            sb.AppendLine($" <{name} itemType=\"{itemType}\">");
            foreach (var x in all) sb.AppendLine("  " + x.ToString());
            sb.AppendLine($" </{name}>");
        }
        List("pedPropExpressions", "CPedPropExpressionData", propHeaders, usedProp, props);
        List("pedCompExpressions", "CPedCompExpressionData", compHeaders, usedComp, comps);
        sb.AppendLine("</CCreatureMetaData>");
        return (sb.ToString(), withExpr);
    }

    // ---------- данные вещи из исходного .ymt ----------

    private static int IntAttr(XElement? e, string name, int fallback = -1) =>
        int.TryParse(e?.Element(name)?.Attribute("value")?.Value, out var v) ? v : fallback;

    private static XElement? SrcDrawable(XDocument? doc, int compId, int drawable)
    {
        var root = doc?.Root;
        var avail = root?.Element("availComp")?.Value.Split(' ', '\n', '\r', '\t').Where(x => x.Length > 0).Select(int.Parse).ToArray();
        if (avail == null || compId >= avail.Length || avail[compId] == 255) return null;
        return root!.Element("aComponentData3")?.Elements("Item").ElementAtOrDefault(avail[compId])
            ?.Element("aDrawblData3")?.Elements("Item").ElementAtOrDefault(drawable);
    }

    private static XElement? SrcCompInfo(XDocument? doc, int compId, int drawable) =>
        doc?.Root?.Element("compInfos")?.Elements("Item")
            .FirstOrDefault(i => IntAttr(i, "pedXml_compIdx") == compId && IntAttr(i, "pedXml_drawblIdx") == drawable);

    private static XElement? SrcProp(XDocument? doc, int anchorId, int prop) =>
        doc?.Root?.Element("propInfo")?.Element("aPropMetaData")?.Elements("Item")
            .FirstOrDefault(i => IntAttr(i, "anchorId") == anchorId && IntAttr(i, "propId") == prop);

    private static void SetValue(XElement e, string name, object v)
    {
        var x = e.Element(name);
        if (x == null) e.Add(x = new XElement(name));
        x.SetAttributeValue("value", v.ToString());
    }

    private static string YmtXml(string col, List<Entry> entries, Func<ClothingItem, XDocument?>? sourceYmt, HashSet<string> ylds, List<string> warnings,
        HashSet<Entry> withExpr)
    {
        XDocument? Src(Entry e) => sourceYmt?.Invoke(e.Item);
        int fromSource = 0, total = 0;
        var comps = entries.Where(e => !Naming.IsProp(e.Item.Slot))
            .GroupBy(e => Naming.ComponentId[e.Item.Slot])
            .OrderBy(x => x.Key)
            .ToList();
        var avail = Enumerable.Repeat("255", 12).ToArray();
        for (var i = 0; i < comps.Count; i++) avail[comps[i].Key] = i.ToString();

        var sb = new StringBuilder();
        sb.AppendLine("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
        sb.AppendLine($"<CPedVariationInfo name=\"{X(col)}\">");
        sb.AppendLine(" <bHasTexVariations value=\"false\" />\n <bHasDrawblVariations value=\"false\" />");
        sb.AppendLine(" <bHasLowLODs value=\"false\" />\n <bIsSuperLOD value=\"false\" />");
        sb.AppendLine($" <availComp>{string.Join(' ', avail)}</availComp>");
        sb.AppendLine(" <aComponentData3 itemType=\"CPVComponentData\">");
        foreach (var comp in comps)
        {
            var list = comp.OrderBy(e => e.NewIndex).ToList();
            sb.AppendLine($"  <Item>\n   <numAvailTex value=\"{list.Sum(e => e.NewTextures.Count) % 256}\" />\n   <aDrawblData3 itemType=\"CPVDrawblData\">");
            foreach (var e in list)
            {
                total++;
                var src = SrcDrawable(Src(e), comp.Key, e.Item.DrawableIndex);
                if (src != null) fromSource++;
                var propMask = src != null ? IntAttr(src, "propMask", e.Suffix == "r" ? 17 : 1) : (e.Suffix == "r" ? 17 : 1);
                var srcTex = src?.Element("aTexData")?.Elements("Item").ToList();
                // ткань — только если её .yld действительно перенесён
                var owns = src?.Element("clothData")?.Element("ownsCloth")?.Attribute("value")?.Value == "true"
                           && ylds.Contains(Path.ChangeExtension(e.NewModel, ".yld"));
                // альтернативные модели ссылаются на номера исходной коллекции — после перенумерации их нет
                sb.AppendLine($"    <Item>\n     <propMask value=\"{propMask}\" />\n     <numAlternatives value=\"0\" />\n     <aTexData itemType=\"CPVTextureData\">");
                for (var t = 0; t < e.NewTextures.Count; t++)
                {
                    var st = srcTex != null && t < srcTex.Count ? srcTex[t] : null;
                    var texId = st != null ? IntAttr(st, "texId", TexId(e.NewTextures[t])) : TexId(e.NewTextures[t]);
                    var dist = st != null ? IntAttr(st, "distribution", 255) : 255;
                    sb.AppendLine($"      <Item>\n       <texId value=\"{texId}\" />\n       <distribution value=\"{dist}\" />\n      </Item>");
                }
                sb.AppendLine($"     </aTexData>\n     <clothData>\n      <ownsCloth value=\"{(owns ? "true" : "false")}\" />\n     </clothData>\n    </Item>");
            }
            sb.AppendLine("   </aDrawblData3>\n  </Item>");
        }
        sb.AppendLine(" </aComponentData3>");
        sb.AppendLine(" <aSelectionSets itemType=\"CPedSelectionSet\" />");
        sb.AppendLine(" <compInfos itemType=\"CComponentInfo\">");
        foreach (var comp in comps)
            foreach (var e in comp.OrderBy(e => e.NewIndex))
            {
                var src = SrcCompInfo(Src(e), comp.Key, e.Item.DrawableIndex);
                if (src != null)
                {
                    var c = new XElement(src);
                    if (!withExpr.Contains(e) && c.Element("pedXml_expressionMods") is { } em) em.Value = "0 0 0 0 0";
                    SetValue(c, "pedXml_compIdx", comp.Key);
                    SetValue(c, "pedXml_drawblIdx", e.NewIndex);
                    sb.AppendLine("  " + c.ToString());
                }
                else
                    sb.AppendLine($"  <Item>\n   <pedXml_audioID>none</pedXml_audioID>\n   <pedXml_audioID2>none</pedXml_audioID2>\n   <pedXml_expressionMods>0 0 0 0 0</pedXml_expressionMods>\n   <flags value=\"0\" />\n   <inclusions>0</inclusions>\n   <exclusions>0</exclusions>\n   <pedXml_vfxComps>PV_COMP_HEAD</pedXml_vfxComps>\n   <pedXml_flags value=\"0\" />\n   <pedXml_compIdx value=\"{comp.Key}\" />\n   <pedXml_drawblIdx value=\"{e.NewIndex}\" />\n  </Item>");
            }
        sb.AppendLine(" </compInfos>");

        // пропсы
        var props = entries.Where(e => Naming.IsProp(e.Item.Slot)).OrderBy(e => PropAnchors[e.Item.Slot].id).ThenBy(e => e.NewIndex).ToList();
        sb.AppendLine($" <propInfo>\n  <numAvailProps value=\"{props.Count}\" />");
        if (props.Count == 0) sb.AppendLine("  <aPropMetaData itemType=\"CPedPropMetaData\" />");
        else
        {
            sb.AppendLine("  <aPropMetaData itemType=\"CPedPropMetaData\">");
            foreach (var e in props)
            {
                total++;
                var anchorId = PropAnchors[e.Item.Slot].id;
                var src = SrcProp(Src(e), anchorId, e.Item.DrawableIndex);
                if (src != null)
                {
                    fromSource++;
                    var c = new XElement(src);
                    if (!withExpr.Contains(e) && c.Element("expressionMods") is { } em) em.Value = "0 0 0 0 0";
                    SetValue(c, "anchorId", anchorId);
                    SetValue(c, "propId", e.NewIndex);
                    // текстуры — ровно столько, сколько перенесено; недостающие дописываем
                    var td = c.Element("texData");
                    if (td == null) c.Add(td = new XElement("texData", new XAttribute("itemType", "CPedPropTexData")));
                    var items = td.Elements("Item").ToList();
                    foreach (var extra in items.Skip(e.NewTextures.Count)) extra.Remove();
                    for (var t = items.Count; t < e.NewTextures.Count; t++)
                        td.Add(XElement.Parse($"<Item><inclusions>0</inclusions><exclusions>0</exclusions><texId value=\"{t}\" /><inclusionId value=\"0\" /><exclusionId value=\"0\" /><distribution value=\"255\" /></Item>"));
                    sb.AppendLine("   " + c.ToString());
                    continue;
                }
                sb.AppendLine("   <Item>\n    <audioId>none</audioId>\n    <expressionMods>0 0 0 0 0</expressionMods>\n    <texData itemType=\"CPedPropTexData\">");
                for (var t = 0; t < e.NewTextures.Count; t++)
                    sb.AppendLine($"     <Item>\n      <inclusions>0</inclusions>\n      <exclusions>0</exclusions>\n      <texId value=\"{t}\" />\n      <inclusionId value=\"0\" />\n      <exclusionId value=\"0\" />\n      <distribution value=\"255\" />\n     </Item>");
                sb.AppendLine($"    </texData>\n    <renderFlags />\n    <propFlags value=\"0\" />\n    <flags value=\"0\" />\n    <anchorId value=\"{PropAnchors[e.Item.Slot].id}\" />\n    <propId value=\"{e.NewIndex}\" />\n    <stickyness value=\"0\" />\n   </Item>");
            }
            sb.AppendLine("  </aPropMetaData>");
        }
        var anchors = props.GroupBy(e => PropAnchors[e.Item.Slot]).ToList();
        if (anchors.Count == 0) sb.AppendLine("  <aAnchors itemType=\"CAnchorProps\" />");
        else
        {
            sb.AppendLine("  <aAnchors itemType=\"CAnchorProps\">");
            foreach (var a in anchors)
            {
                var counts = a.OrderBy(e => e.NewIndex).Select(e => e.NewTextures.Count.ToString());
                sb.AppendLine($"   <Item>\n    <props>{string.Join(' ', counts)}</props>\n    <anchor>{a.Key.anchor}</anchor>\n   </Item>");
            }
            sb.AppendLine("  </aAnchors>");
        }
        sb.AppendLine(" </propInfo>");
        sb.AppendLine($" <dlcName>{X(col)}</dlcName>\n</CPedVariationInfo>");
        if (total > 0 && fromSource < total)
            warnings.Add($"{col}: данные из исходного .ymt найдены для {fromSource} из {total} вещей, для остальных — значения по умолчанию");
        return sb.ToString();
    }

    private static string InstallText(string pack) => string.Join("\r\n",
        $"Cloth Studio — пак «{pack}»", "",
        "RAGE MP:",
        $"  Скопируйте ВСЕ папки из dlcpacks ({pack} и {pack}_partXXXX, если есть) в <сервер>/client_packages/game_resources/dlcpacks/.",
        "  Сервер при этом должен быть выключен; после замены паков удалите кэш сервера в RAGEMP/client_resources.", "",
        "FiveM:",
        $"  1. Создайте ресурс resources/[clothes]/{pack} с fxmanifest.lua (fx_version 'cerulean', game 'gta5').",
        $"  2. Содержимое files/x64/models/cdimages/*.rpf/* положите в папку stream, а .ymt и .meta — рядом:",
        "     data_file 'SHOP_PED_APPAREL_META_FILE' '*.meta'",
        $"  3. Добавьте в server.cfg: ensure {pack}", "",
        "Одиночная игра (OpenIV, папка mods):",
        $"  1. Скопируйте все папки из dlcpacks в mods/update/x64/dlcpacks/.",
        $"  2. В mods/update/update.rpf/common/data/dlclist.xml добавьте по строке на каждую папку: <Item>dlcpacks:/{pack}/</Item>", "",
        "Старые и новые ID вещей — в id_map.csv (открывается в Excel) и build_report.json.",
        "Игровой номер вещи = (сколько вещей этого слота загружено ДО пака) + «номер в паке».",
        "Чтобы номера других паков не сдвинулись — подключайте этот пак последним.", "");

    /// <summary>
    /// Таблица соответствия: откуда взята вещь → какой номер получила.
    /// «Номер в паке» сквозной по коллекциям (как игра считает внутри DLC): прибавьте к нему
    /// число вещей этого слота, загруженных до пака (GetNumberOfPedDrawableVariations до подключения пака).
    /// </summary>
    private static string IdMapCsv(string pack, List<Entry> entries)
    {
        var sb = new StringBuilder();
        sb.AppendLine("Пол;Слот;Компонент;Проп;Название;Исходный пак;Исходная модель;Исходный drawable;Коллекция;Номер в коллекции;Номер в паке;Новая модель;Расцветок");
        var running = new Dictionary<string, int>();
        foreach (var e in entries.OrderBy(e => e.Item.Gender).ThenBy(e => e.Item.Slot).ThenBy(e => e.Collection).ThenBy(e => e.NewIndex))
        {
            var key = $"{e.Item.Gender}:{e.Item.Slot}";
            var inPack = running.GetValueOrDefault(key);
            running[key] = inPack + 1;
            var isProp = Naming.IsProp(e.Item.Slot);
            var compId = isProp ? PropAnchors[e.Item.Slot].id : Naming.ComponentId[e.Item.Slot];
            string Q(string v) => "\"" + v.Replace("\"", "\"\"") + "\"";
            sb.AppendLine(string.Join(';',
                e.Item.Gender == "male" ? "Муж" : "Жен", e.Item.Slot, compId, isProp ? "да" : "нет", Q(e.Item.Title),
                Q(e.Item.SourcePack), Q(e.Item.ModelFile), e.Item.DrawableIndex,
                Q(ColName(e.Item.Gender, pack, e.Collection)), e.NewIndex, inPack, Q(e.NewModel), e.Textures.Count));
        }
        return sb.ToString();
    }
}

/// <summary>Упаковка набора файлов в dlc.rpf (OPEN — как у модов OpenIV и серверных паков RAGE MP).</summary>
public static class RpfPacker
{
    public static void Pack(string rpfPath, Dictionary<string, byte[]> files, Action<double, string> progress)
    {
        // как у Rockstar: content.xml/setup2.xml/.meta — несжатыми (сжатые дают ERR_GEN_ZLIB_2 / вылет на загрузке)
        RpfFile.CompressBinaryFiles = false;
        if (File.Exists(rpfPath)) File.Delete(rpfPath);
        var dir = Path.GetDirectoryName(rpfPath)!;
        Directory.CreateDirectory(dir);
        var root = RpfFile.CreateNew(dir, Path.GetFileName(rpfPath), RpfEncryption.OPEN);

        var dirs = new Dictionary<string, RpfDirectoryEntry>(StringComparer.OrdinalIgnoreCase) { [""] = root.Root };

        RpfDirectoryEntry Dir(string path)
        {
            if (dirs.TryGetValue(path, out var d)) return d;
            var slash = path.LastIndexOf('/');
            var parent = Dir(slash < 0 ? "" : path[..slash]);
            var name = slash < 0 ? path : path[(slash + 1)..];
            RpfDirectoryEntry created;
            if (name.EndsWith(".rpf", StringComparison.OrdinalIgnoreCase))
                created = RpfFile.CreateNew(parent, name, RpfEncryption.OPEN).Root; // вложенный архив
            else
                created = RpfFile.CreateDirectory(parent, name);
            dirs[path] = created;
            return created;
        }

        // сначала верхние уровни: вложенные rpf создаются до их содержимого
        var ordered = files.OrderBy(f => f.Key.Count(c => c == '/')).ThenBy(f => f.Key, StringComparer.Ordinal).ToList();
        try
        {
            for (var i = 0; i < ordered.Count; i++)
            {
                var (rel, data) = ordered[i];
                var slash = rel.LastIndexOf('/');
                var parent = Dir(slash < 0 ? "" : rel[..slash]);
                RpfFile.CreateFile(parent, slash < 0 ? rel : rel[(slash + 1)..], data);
                progress((i + 1.0) / ordered.Count, $"Упаковка {rel}");
            }
        }
        catch (OperationCanceledException)
        {
            // недособранный архив игре подсовывать нельзя
            try { File.Delete(rpfPath); } catch { }
            throw;
        }
    }
}
