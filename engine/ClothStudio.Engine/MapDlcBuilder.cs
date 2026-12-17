using System.Globalization;
using System.Security;
using System.Text;
using System.Text.Json;
using System.Xml;
using CodeWalker.GameFiles;
using SharpDX;

namespace ClothStudio.Engine;

// ---------- проект конструктора (приходит из интерфейса) ----------

/// <summary>Объект сцены: проп (из игры/DLC) или фото. Координаты и поворот — уже в системе GTA (Z вверх).</summary>
public sealed record MapObject(string Kind, string Name, float[] Position, float[] Rotation, float Scale, string? PhotoId);

/// <summary>Фото → плоский проп с текстурой. Пиксели: RGBA8 в файле RawPath (Width×Height).</summary>
public sealed record MapPhoto(string Id, string Name, string RawPath, int Width, int Height, float WidthMeters, float HeightMeters, bool DoubleSided);

public sealed record MapBuildParams(string JobId, string PackName, string OutputDir, float[] Origin, List<MapObject> Objects, List<MapPhoto> Photos);

/// <summary>
/// Сборка DLC маппинга: ymap (расстановка) + ytyp (архетипы своих фото-пропов) + ydr (плоскость с фото).
///   dlc.rpf
///     content.xml, setup2.xml
///     x64/levels/gta5/&lt;pack&gt;.rpf/
///         &lt;pack&gt;.ymap, &lt;pack&gt;.ytyp, &lt;photo&gt;.ydr
/// Рядом — files/ и готовый ресурс FiveM (stream + fxmanifest.lua).
/// </summary>
public sealed class MapDlcBuilder(ProgressSink progress)
{
    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    private static string F(float v) => v.ToString("0.######", Inv);
    private static string X(string s) => SecurityElement.Escape(s);

    public BuildResult Build(MapBuildParams req)
    {
        try { return BuildCore(req); }
        catch (OperationCanceledException)
        {
            DlcBuilder.TryDelete(Path.Combine(req.OutputDir, "_tmp"));
            DlcBuilder.TryDelete(Path.Combine(req.OutputDir, "files"));
            throw;
        }
    }

    private BuildResult BuildCore(MapBuildParams req)
    {
        var pack = req.PackName.ToLowerInvariant();
        if (req.Objects.Count == 0) throw new InvalidOperationException("В сцене нет объектов");
        var warnings = new List<string>();
        var outDir = req.OutputDir;
        var filesDir = Path.Combine(outDir, "files");
        if (Directory.Exists(filesDir)) Directory.Delete(filesDir, true);
        Directory.CreateDirectory(filesDir);
        var tmp = Path.Combine(outDir, "_tmp");
        Directory.CreateDirectory(tmp);

        var levelRpf = $"x64/levels/gta5/{pack}.rpf";
        var files = new Dictionary<string, byte[]>();
        var origin = req.Origin.Length == 3 ? new Vector3(req.Origin[0], req.Origin[1], req.Origin[2]) : Vector3.Zero;

        // 1. фото → ydr
        var photoArch = new Dictionary<string, (string name, Vector3 min, Vector3 max)>();
        var usedPhotos = req.Photos.Where(p => req.Objects.Any(o => o.Kind == "photo" && o.PhotoId == p.Id)).ToList();
        for (var i = 0; i < usedPhotos.Count; i++)
        {
            var ph = usedPhotos[i];
            progress.Report(req.JobId, 0.1 + 0.4 * i / Math.Max(1, usedPhotos.Count), $"Фото-проп {ph.Name}");
            var name = SafeName($"{pack}_photo_{i + 1:00}");
            var (ydr, min, max) = PhotoYdr(name, ph, tmp);
            files[$"{levelRpf}/{name}.ydr"] = ydr;
            photoArch[ph.Id] = (name, min, max);
        }

        // 2. ytyp — только для своих фото-пропов (пропы игры/DLC уже описаны в своих ytyp)
        progress.Report(req.JobId, 0.55, "Архетипы (ytyp)");
        if (photoArch.Count > 0)
            files[$"{levelRpf}/{pack}.ytyp"] = Compile(YtypXml(pack, photoArch.Values.ToList()), $"{pack}.ytyp");

        // 3. ymap — расстановка
        progress.Report(req.JobId, 0.65, "Карта (ymap)");
        var entities = new List<(string arch, Vector3 pos, Quaternion rot, float scale)>();
        foreach (var o in req.Objects)
        {
            var arch = o.Kind == "photo" && o.PhotoId != null && photoArch.TryGetValue(o.PhotoId, out var pa) ? pa.name : o.Name;
            if (string.IsNullOrWhiteSpace(arch)) { warnings.Add("Пропущен объект без имени"); continue; }
            var pos = origin + new Vector3(o.Position[0], o.Position[1], o.Position[2]);
            var rot = o.Rotation.Length == 4 ? new Quaternion(o.Rotation[0], o.Rotation[1], o.Rotation[2], o.Rotation[3]) : Quaternion.Identity;
            entities.Add((arch, pos, rot, o.Scale <= 0 ? 1 : o.Scale));
        }
        files[$"{levelRpf}/{pack}.ymap"] = Compile(YmapXml(pack, entities), $"{pack}.ymap");

        // 4. манифесты
        var ityp = photoArch.Count > 0;
        files["content.xml"] = Encoding.UTF8.GetBytes(ContentXml(pack, ityp));
        files["setup2.xml"] = Encoding.UTF8.GetBytes(Setup2Xml(pack));

        // XML-исходники рядом (для правки в CodeWalker)
        foreach (var (rel, data) in files)
        {
            var path = Path.Combine(filesDir, rel.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllBytes(path, data);
        }

        // 5. ресурс FiveM: stream + fxmanifest
        var fivem = Path.Combine(outDir, "fivem", pack);
        var stream = Path.Combine(fivem, "stream");
        if (Directory.Exists(fivem)) Directory.Delete(fivem, true);
        Directory.CreateDirectory(stream);
        foreach (var (rel, data) in files.Where(f => f.Key.StartsWith(levelRpf + "/")))
            File.WriteAllBytes(Path.Combine(stream, Path.GetFileName(rel)), data);
        File.WriteAllText(Path.Combine(fivem, "fxmanifest.lua"),
            "fx_version 'cerulean'\ngame 'gta5'\nthis_is_a_map 'yes'\n" + (ityp ? $"data_file 'DLC_ITYP_REQUEST' 'stream/{pack}.ytyp'\n" : ""),
            new UTF8Encoding(false));

        // 6. dlc.rpf
        progress.Report(req.JobId, 0.8, "Упаковка dlc.rpf");
        var dlcDir = Path.Combine(outDir, "dlcpacks", pack);
        Directory.CreateDirectory(dlcDir);
        var rpfPath = Path.Combine(dlcDir, "dlc.rpf");
        var packed = false;
        try
        {
            RpfPacker.Pack(rpfPath, files, (p, d) => progress.Report(req.JobId, 0.8 + 0.15 * p, d));
            packed = true;
        }
        catch (OperationCanceledException) { throw; }
        catch (Exception e) { warnings.Add("dlc.rpf не собран: " + e.Message); }

        // 7. отчёт
        var report = new
        {
            packName = pack,
            builtAt = DateTime.UtcNow,
            origin = req.Origin,
            objects = entities.Select(e => new { archetype = e.arch, position = new[] { e.pos.X, e.pos.Y, e.pos.Z }, rotation = new[] { e.rot.X, e.rot.Y, e.rot.Z, e.rot.W }, e.scale }),
            photos = photoArch.Select(p => new { id = p.Key, archetype = p.Value.name }),
            warnings
        };
        File.WriteAllText(Path.Combine(outDir, "build_report.json"),
            JsonSerializer.Serialize(report, new JsonSerializerOptions { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }));
        File.WriteAllText(Path.Combine(outDir, "УСТАНОВКА.txt"), InstallText(pack, origin), new UTF8Encoding(true));
        try { Directory.Delete(tmp, true); } catch { }

        progress.Report(req.JobId, 1, "Готово");
        var size = packed ? new FileInfo(rpfPath).Length : files.Values.Sum(v => (long)v.Length);
        return new BuildResult(outDir, size, packed, warnings);
    }

    private static string SafeName(string s) => new(s.ToLowerInvariant().Select(c => char.IsLetterOrDigit(c) || c == '_' ? c : '_').ToArray());

    private static byte[] Compile(string xml, string fileName)
    {
        var doc = new XmlDocument();
        doc.LoadXml(xml);
        return XmlMeta.GetData(doc, MetaFormat.RSC, "") ?? throw new InvalidOperationException($"Не удалось собрать {fileName}");
    }

    // ---------------- фото-проп ----------------

    /// <summary>Плоскость W×H м (стоит вертикально, лицом к −Y, низ на z = 0) с фото; текстура встроена в ydr.</summary>
    private static (byte[] ydr, Vector3 min, Vector3 max) PhotoYdr(string name, MapPhoto ph, string tmpDir)
    {
        var w = Math.Max(0.05f, ph.WidthMeters) / 2;
        var h = Math.Max(0.05f, ph.HeightMeters);
        var texDir = Path.Combine(tmpDir, name);
        Directory.CreateDirectory(texDir);
        var rgba = File.ReadAllBytes(ph.RawPath);
        if (rgba.Length < ph.Width * ph.Height * 4) throw new InvalidDataException($"Повреждено фото {ph.Name}");
        File.WriteAllBytes(Path.Combine(texDir, name + ".dds"), Dds.FromRgba(rgba, ph.Width, ph.Height));

        // вершины: позиция, нормаль, цвет, UV
        var front = new[]
        {
            $"{F(-w)} 0 {F(h)}   0 -1 0   255 255 255 255   0 0",
            $"{F(-w)} 0 0   0 -1 0   255 255 255 255   0 1",
            $"{F(w)} 0 0   0 -1 0   255 255 255 255   1 1",
            $"{F(w)} 0 {F(h)}   0 -1 0   255 255 255 255   1 0"
        };
        var back = new[]
        {
            $"{F(w)} 0.002 {F(h)}   0 1 0   255 255 255 255   0 0",
            $"{F(w)} 0.002 0   0 1 0   255 255 255 255   0 1",
            $"{F(-w)} 0.002 0   0 1 0   255 255 255 255   1 1",
            $"{F(-w)} 0.002 {F(h)}   0 1 0   255 255 255 255   1 0"
        };
        var verts = ph.DoubleSided ? front.Concat(back).ToArray() : front;
        var idx = ph.DoubleSided ? "0 1 2 2 3 0 4 5 6 6 7 4" : "0 1 2 2 3 0";
        var min = new Vector3(-w, -0.01f, 0);
        var max = new Vector3(w, 0.01f, h);
        var c = (min + max) / 2;
        var r = (max - min).Length() / 2;

        var xml = $"""
            <?xml version="1.0" encoding="UTF-8"?>
            <Drawable>
             <Name>{X(name)}</Name>
             <BoundingSphereCenter x="{F(c.X)}" y="{F(c.Y)}" z="{F(c.Z)}" />
             <BoundingSphereRadius value="{F(r)}" />
             <BoundingBoxMin x="{F(min.X)}" y="{F(min.Y)}" z="{F(min.Z)}" />
             <BoundingBoxMax x="{F(max.X)}" y="{F(max.Y)}" z="{F(max.Z)}" />
             <LodDistHigh value="9998" />
             <LodDistMed value="9998" />
             <LodDistLow value="9998" />
             <LodDistVlow value="9998" />
             <FlagsHigh value="1" />
             <FlagsMed value="0" />
             <FlagsLow value="0" />
             <FlagsVlow value="0" />
             <ShaderGroup>
              <TextureDictionary>
               <Item>
                <Name>{X(name)}</Name>
                <Unk32 value="128" />
                <Usage>DIFFUSE</Usage>
                <UsageFlags>UNK24</UsageFlags>
                <ExtraFlags value="0" />
                <Width value="{ph.Width}" />
                <Height value="{ph.Height}" />
                <MipLevels value="1" />
                <Format>D3DFMT_A8R8G8B8</Format>
                <FileName>{X(name)}.dds</FileName>
               </Item>
              </TextureDictionary>
              <Shaders>
               <Item>
                <Name>default</Name>
                <FileName>default.sps</FileName>
                <RenderBucket value="0" />
                <Parameters>
                 <Item name="DiffuseSampler" type="Texture">
                  <Name>{X(name)}</Name>
                 </Item>
                 <Item name="matMaterialColorScale" type="Vector" x="1" y="0" z="0" w="1" />
                 <Item name="HardAlphaBlend" type="Vector" x="1" y="0" z="0" w="0" />
                 <Item name="useTessellation" type="Vector" x="0" y="0" z="0" w="0" />
                 <Item name="wetnessMultiplier" type="Vector" x="1" y="0" z="0" w="0" />
                 <Item name="globalAnimUV1" type="Vector" x="0" y="1" z="0" w="0" />
                 <Item name="globalAnimUV0" type="Vector" x="1" y="0" z="0" w="0" />
                </Parameters>
               </Item>
              </Shaders>
             </ShaderGroup>
             <DrawableModelsHigh>
              <Item>
               <RenderMask value="255" />
               <Flags value="0" />
               <HasSkin value="0" />
               <BoneIndex value="0" />
               <Unknown1 value="0" />
               <Geometries>
                <Item>
                 <ShaderIndex value="0" />
                 <BoundingBoxMin x="{F(min.X)}" y="{F(min.Y)}" z="{F(min.Z)}" w="0" />
                 <BoundingBoxMax x="{F(max.X)}" y="{F(max.Y)}" z="{F(max.Z)}" w="0" />
                 <VertexBuffer>
                  <Flags value="0" />
                  <Layout type="GTAV1">
                   <Position />
                   <Normal />
                   <Colour0 />
                   <TexCoord0 />
                  </Layout>
                  <Data>
            {string.Join("\n", verts)}
                  </Data>
                 </VertexBuffer>
                 <IndexBuffer>
                  <Data>{idx}</Data>
                 </IndexBuffer>
                </Item>
               </Geometries>
              </Item>
             </DrawableModelsHigh>
             <Lights />
            </Drawable>
            """;
        var doc = new XmlDocument();
        doc.LoadXml(xml);
        var data = XmlMeta.GetData(doc, MetaFormat.Ydr, texDir) ?? throw new InvalidOperationException($"Не удалось собрать {name}.ydr");
        return (data, min, max);
    }

    // ---------------- ytyp / ymap ----------------

    private static string YtypXml(string pack, List<(string name, Vector3 min, Vector3 max)> archs)
    {
        var sb = new StringBuilder();
        sb.AppendLine("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<CMapTypes>\n <extensions />\n <archetypes>");
        foreach (var (name, min, max) in archs)
        {
            var c = (min + max) / 2;
            sb.AppendLine($"""
                  <Item type="CBaseArchetypeDef">
                   <lodDist value="100" />
                   <flags value="0" />
                   <specialAttribute value="0" />
                   <bbMin x="{F(min.X)}" y="{F(min.Y)}" z="{F(min.Z)}" />
                   <bbMax x="{F(max.X)}" y="{F(max.Y)}" z="{F(max.Z)}" />
                   <bsCentre x="{F(c.X)}" y="{F(c.Y)}" z="{F(c.Z)}" />
                   <bsRadius value="{F((max - min).Length() / 2)}" />
                   <hdTextureDist value="5" />
                   <name>{X(name)}</name>
                   <textureDictionary />
                   <clipDictionary />
                   <drawableDictionary />
                   <physicsDictionary />
                   <assetType>ASSET_TYPE_DRAWABLE</assetType>
                   <assetName>{X(name)}</assetName>
                   <extensions />
                  </Item>
                """);
        }
        sb.AppendLine($" </archetypes>\n <name>{X(pack)}</name>\n <dependencies />\n <compositeEntityTypes itemType=\"CCompositeEntityType\" />\n</CMapTypes>");
        return sb.ToString();
    }

    private static string YmapXml(string pack, List<(string arch, Vector3 pos, Quaternion rot, float scale)> ents)
    {
        const float lodDist = 200;
        var min = new Vector3(float.MaxValue);
        var max = new Vector3(float.MinValue);
        foreach (var e in ents) { min = Vector3.Min(min, e.pos); max = Vector3.Max(max, e.pos); }
        var pad = new Vector3(20);
        var rnd = new Random(pack.GetHashCode());
        var sb = new StringBuilder();
        sb.AppendLine($"""
            <?xml version="1.0" encoding="UTF-8"?>
            <CMapData>
             <name>{X(pack)}</name>
             <parent />
             <flags value="0" />
             <contentFlags value="1" />
             <streamingExtentsMin x="{F(min.X - lodDist)}" y="{F(min.Y - lodDist)}" z="{F(min.Z - lodDist)}" />
             <streamingExtentsMax x="{F(max.X + lodDist)}" y="{F(max.Y + lodDist)}" z="{F(max.Z + lodDist)}" />
             <entitiesExtentsMin x="{F(min.X - pad.X)}" y="{F(min.Y - pad.Y)}" z="{F(min.Z - pad.Z)}" />
             <entitiesExtentsMax x="{F(max.X + pad.X)}" y="{F(max.Y + pad.Y)}" z="{F(max.Z + pad.Z)}" />
             <entities>
            """);
        foreach (var (arch, pos, rot, scale) in ents)
        {
            // в ymap хранится обратный поворот (так читает игра и CodeWalker)
            var q = rot == Quaternion.Identity ? rot : Quaternion.Invert(rot);
            sb.AppendLine($"""
                  <Item type="CEntityDef">
                   <archetypeName>{X(arch)}</archetypeName>
                   <flags value="1572864" />
                   <guid value="{(uint)rnd.Next()}" />
                   <position x="{F(pos.X)}" y="{F(pos.Y)}" z="{F(pos.Z)}" />
                   <rotation x="{F(q.X)}" y="{F(q.Y)}" z="{F(q.Z)}" w="{F(q.W)}" />
                   <scaleXY value="{F(scale)}" />
                   <scaleZ value="{F(scale)}" />
                   <parentIndex value="-1" />
                   <lodDist value="{F(lodDist)}" />
                   <childLodDist value="0" />
                   <lodLevel>LODTYPES_DEPTH_ORPHANHD</lodLevel>
                   <numChildren value="0" />
                   <priorityLevel>PRI_REQUIRED</priorityLevel>
                   <extensions />
                   <ambientOcclusionMultiplier value="255" />
                   <artificialAmbientOcclusion value="255" />
                   <tintValue value="0" />
                  </Item>
                """);
        }
        sb.AppendLine("""
             </entities>
             <containerLods itemType="rage__fwContainerLodDef" />
             <boxOccluders itemType="BoxOccluder" />
             <occludeModels itemType="OccludeModel" />
             <physicsDictionaries />
             <instancedData>
              <ImapLink />
              <PropInstanceList itemType="rage__fwPropInstanceListDef" />
              <GrassInstanceList itemType="rage__fwGrassInstanceListDef" />
             </instancedData>
             <timeCycleModifiers itemType="CTimeCycleModifier" />
             <carGenerators itemType="CCarGen" />
             <LODLightsSOA>
              <direction itemType="FloatXYZ" />
              <falloff />
              <falloffExponent />
              <timeAndStateFlags />
              <hash />
              <coneInnerAngle />
              <coneOuterAngleOrCapExt />
              <coronaIntensity />
             </LODLightsSOA>
             <DistantLODLightsSOA>
              <position itemType="FloatXYZ" />
              <RGBI />
              <numStreetLights value="0" />
              <category value="0" />
             </DistantLODLightsSOA>
             <block>
              <version value="0" />
              <flags value="0" />
              <name>ClothStudio</name>
              <exportedBy>ClothStudio</exportedBy>
              <owner />
              <time />
             </block>
            </CMapData>
            """);
        return sb.ToString();
    }

    private static string ContentXml(string pack, bool ityp)
    {
        var rpf = $"dlc_{pack}:/%PLATFORM%/levels/gta5/{pack}.rpf";
        var items = new List<(string file, string type)> { (rpf, "RPF_FILE") };
        if (ityp) items.Add(($"{rpf}/{pack}.ytyp", "DLC_ITYP_REQUEST"));
        var sb = new StringBuilder();
        sb.AppendLine("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<CDataFileMgr__ContentsOfDataFileXml>\n  <disabledFiles />\n  <includedXmlFiles />\n  <includedDataFiles />\n  <dataFiles>");
        foreach (var (file, type) in items)
            sb.AppendLine($"    <Item>\n      <filename>{X(file)}</filename>\n      <fileType>{type}</fileType>\n      <overlay value=\"false\" />\n      <disabled value=\"true\" />\n      <persistent value=\"{(type == "RPF_FILE" ? "true" : "false")}\" />\n    </Item>");
        sb.AppendLine($"  </dataFiles>\n  <contentChangeSets>\n    <Item>\n      <changeSetName>{X(pack.ToUpperInvariant())}_AUTOGEN</changeSetName>\n      <mapChangeSetData />\n      <filesToInvalidate />\n      <filesToDisable />\n      <filesToEnable>");
        foreach (var (file, _) in items) sb.AppendLine($"        <Item>{X(file)}</Item>");
        sb.AppendLine("      </filesToEnable>\n      <txdToLoad />\n      <txdToUnload />\n      <residentResources />\n      <unregisterResources />\n    </Item>\n  </contentChangeSets>\n  <patchFiles />\n</CDataFileMgr__ContentsOfDataFileXml>");
        return sb.ToString();
    }

    private static string Setup2Xml(string pack) => $"""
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
          <order value="1000" />
          <minorOrder value="0" />
          <isLevelPack value="false" />
          <dependencyPackHash />
          <requiredVersion />
          <subPackCount value="0" />
        </SSetupData>
        """;

    private static string InstallText(string pack, Vector3 origin) => string.Join("\r\n",
        $"Cloth Studio — маппинг «{pack}»",
        $"Точка размещения: X {origin.X:0.##}  Y {origin.Y:0.##}  Z {origin.Z:0.##}", "",
        "FiveM:",
        $"  Скопируйте папку fivem/{pack} в resources/[maps]/{pack} и добавьте в server.cfg: ensure {pack}", "",
        "RAGE MP:",
        $"  Скопируйте dlcpacks/{pack} в <сервер>/client_packages/game_resources/dlcpacks/{pack}.", "",
        "Одиночная игра (OpenIV, mods):",
        $"  dlcpacks/{pack} → mods/update/x64/dlcpacks/{pack}; в dlclist.xml добавьте <Item>dlcpacks:/{pack}/</Item>", "",
        "Пропы из других DLC появятся в игре, только если эти DLC тоже подключены на сервере.", "");
}

/// <summary>Минимальный DDS-писатель: несжатый A8R8G8B8 (BGRA в памяти).</summary>
public static class Dds
{
    /// <summary>Сколько mip-уровней строить: до стороны 4 px (как у текстур игры).</summary>
    public static int MipCount(int w, int h)
    {
        var n = 1;
        while (Math.Min(w, h) >> n >= 4) n++;
        return n;
    }

    /// <summary>A8R8G8B8 без сжатия (без потерь качества). mips > 1 — с цепочкой уменьшенных копий.</summary>
    public static byte[] FromRgba(byte[] rgba, int w, int h, int mips = 1)
    {
        mips = Math.Clamp(mips, 1, MipCount(w, h));
        using var ms = new MemoryStream();
        using var bw = new BinaryWriter(ms);
        bw.Write(0x20534444u);         // 'DDS '
        bw.Write(124u);                // размер заголовка
        bw.Write(0x1u | 0x2u | 0x4u | 0x1000u | 0x8u | (mips > 1 ? 0x20000u : 0u)); // CAPS|HEIGHT|WIDTH|PIXELFORMAT|PITCH|MIPMAPCOUNT
        bw.Write((uint)h);
        bw.Write((uint)w);
        bw.Write((uint)(w * 4));       // pitch
        bw.Write(0u);                  // depth
        bw.Write((uint)mips);          // mip
        for (var i = 0; i < 11; i++) bw.Write(0u);
        bw.Write(32u);                 // pixel format size
        bw.Write(0x41u);               // RGB | ALPHAPIXELS
        bw.Write(0u);                  // fourCC
        bw.Write(32u);                 // bit count
        bw.Write(0x00FF0000u);         // R
        bw.Write(0x0000FF00u);         // G
        bw.Write(0x000000FFu);         // B
        bw.Write(0xFF000000u);         // A
        bw.Write(0x1000u | (mips > 1 ? 0x400008u : 0u)); // caps: TEXTURE (+ MIPMAP|COMPLEX)
        bw.Write(0u); bw.Write(0u); bw.Write(0u); bw.Write(0u);

        var cur = rgba;
        int cw = w, ch = h;
        for (var level = 0; level < mips; level++)
        {
            var bgra = new byte[cw * ch * 4];
            for (var i = 0; i < bgra.Length; i += 4)
            {
                bgra[i] = cur[i + 2]; bgra[i + 1] = cur[i + 1]; bgra[i + 2] = cur[i]; bgra[i + 3] = cur[i + 3];
            }
            bw.Write(bgra);
            if (level + 1 < mips)
            {
                cur = Half(cur, cw, ch);
                cw = Math.Max(1, cw / 2);
                ch = Math.Max(1, ch / 2);
            }
        }
        bw.Flush();
        return ms.ToArray();
    }

    /// <summary>Уменьшение вдвое усреднением 2×2 (цвет взвешен по альфе — края PNG не темнеют).</summary>
    private static byte[] Half(byte[] src, int w, int h)
    {
        int nw = Math.Max(1, w / 2), nh = Math.Max(1, h / 2);
        var dst = new byte[nw * nh * 4];
        for (var y = 0; y < nh; y++)
            for (var x = 0; x < nw; x++)
            {
                float r = 0, g = 0, b = 0, wsum = 0, asum = 0;
                for (var dy = 0; dy < 2; dy++)
                    for (var dx = 0; dx < 2; dx++)
                    {
                        var sx = Math.Min(w - 1, x * 2 + dx);
                        var sy = Math.Min(h - 1, y * 2 + dy);
                        var i = (sy * w + sx) * 4;
                        var al = src[i + 3] + 1f;
                        r += src[i] * al; g += src[i + 1] * al; b += src[i + 2] * al; wsum += al;
                        asum += src[i + 3];
                    }
                var o = (y * nw + x) * 4;
                dst[o] = (byte)Math.Clamp(r / wsum + 0.5f, 0, 255);
                dst[o + 1] = (byte)Math.Clamp(g / wsum + 0.5f, 0, 255);
                dst[o + 2] = (byte)Math.Clamp(b / wsum + 0.5f, 0, 255);
                dst[o + 3] = (byte)Math.Clamp(asum / 4 + 0.5f, 0, 255);
            }
        return dst;
    }
}
