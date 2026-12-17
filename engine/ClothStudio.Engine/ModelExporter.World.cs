using CodeWalker.GameFiles;
using SharpDX;

namespace ClothStudio.Engine;

/// <summary>Карты (ymap), интерьеры (MLO) и отдельные объекты (ydr/ydd/yft) → GLB.</summary>
public sealed partial class ModelExporter
{
    private const int MaxEntities = 4000;
    private const long MaxVertices = 4_000_000;

    private sealed record Placement(string Archetype, Vector3 Position, Quaternion Rotation, Vector3 Scale);

    private CatalogScanner Scanner => _scanner ?? throw new InvalidOperationException("Нет индекса моделей");

    /// <summary>Один объект (архетип) по имени.</summary>
    public byte[] ExportArchetype(ArchetypeItem a, int maxTex)
    {
        var ctx = new Ctx(maxTex);
        var cache = new Dictionary<string, DrawableBase?>(StringComparer.OrdinalIgnoreCase);
        var d = LoadArchetypeDrawable(ctx, a.Name, cache) ?? throw new InvalidDataException($"Модель {a.Name} не найдена");
        foreach (var model in d.DrawableModels?.High ?? [])
            AddModel(ctx, d, model, Matrix.Identity);
        return ctx.Glb.Build();
    }

    /// <summary>Карта целиком: все HD-объекты, модели которых есть в подключённых DLC.</summary>
    public byte[] ExportMap(MapItem m, int maxTex, List<InteriorItem> interiors, out string note)
    {
        GameAssets.Index(); // имена моделей игры — до чтения ymap
        var ymap = m.Source.Load<YmapFile>(m.File);
        var list = new List<Placement>();
        var all = ymap.AllEntities ?? [];
        // берём детальные (HD) объекты; если в ymap только LOD — показываем их
        var hdOnly = all.Any(e => e._CEntityDef.lodLevel is rage__eLodType.LODTYPES_DEPTH_HD or rage__eLodType.LODTYPES_DEPTH_ORPHANHD);
        foreach (var e in all)
        {
            var lod = e._CEntityDef.lodLevel;
            if (hdOnly && lod is not (rage__eLodType.LODTYPES_DEPTH_HD or rage__eLodType.LODTYPES_DEPTH_ORPHANHD)) continue;
            var name = e._CEntityDef.archetypeName.ToString();
            if (e.IsMlo)
            {
                // интерьер, размещённый на карте: раскрываем его объекты
                var mlo = interiors.FirstOrDefault(i => i.Hash == e._CEntityDef.archetypeName.Hash);
                if (mlo != null) list.AddRange(MloPlacements(mlo, e.Position, e.Orientation));
                continue;
            }
            list.Add(new Placement(name, e.Position, e.Orientation, e.Scale));
        }
        return Assemble(list, maxTex, out note);
    }

    /// <summary>Интерьер (MLO) в собственных координатах.</summary>
    public byte[] ExportInterior(InteriorItem it, int maxTex, out string note)
        => Assemble(MloPlacements(it, Vector3.Zero, Quaternion.Identity), maxTex, out note);

    private static List<Placement> MloPlacements(InteriorItem it, Vector3 parentPos, Quaternion parentRot)
    {
        GameAssets.Index();
        var ytyp = it.Source.Load<YtypFile>(it.File);
        var mlo = ytyp.AllArchetypes?.OfType<MloArchetype>().FirstOrDefault(a => a.Hash.Hash == it.Hash);
        var res = new List<Placement>();
        foreach (var ent in mlo?.entities ?? [])
        {
            var d = ent._Data;
            var rot = new Quaternion(d.rotation);
            if (rot != Quaternion.Identity) rot = Quaternion.Invert(rot);
            res.Add(new Placement(
                d.archetypeName.ToString(),
                parentPos + Vector3.Transform(d.position, parentRot),
                Quaternion.Multiply(parentRot, rot),
                new Vector3(d.scaleXY, d.scaleXY, d.scaleZ)));
        }
        return res;
    }

    private byte[] Assemble(List<Placement> list, int maxTex, out string note)
    {
        var ctx = new Ctx(maxTex);
        var cache = new Dictionary<string, DrawableBase?>(StringComparer.OrdinalIgnoreCase);
        var game = GameAssets.Index();
        var found = list.Where(p => Scanner.ModelIndex.ContainsKey(p.Archetype) || (game?.models.ContainsKey(p.Archetype) ?? false)).ToList();
        var fromGame = found.Count(p => !Scanner.ModelIndex.ContainsKey(p.Archetype));
        if (found.Count == 0)
        {
            note = $"Объектов: {list.Count}, модели не найдены ни в DLC, ни в игре" + (game == null ? " (укажите папку GTA V)" : "");
            throw new InvalidDataException(note);
        }

        // центрируем — у карт мировые координаты в тысячах метров
        var center = Vector3.Zero;
        foreach (var p in found) center += p.Position;
        center /= found.Count;

        long verts = 0;
        var placed = 0;
        foreach (var p in found)
        {
            if (placed >= MaxEntities || verts >= MaxVertices) break;
            var d = LoadArchetypeDrawable(ctx, p.Archetype, cache);
            if (d == null) continue;
            var scale = p.Scale.X == 0 ? Vector3.One : p.Scale;
            var m = Matrix.Scaling(scale) * Matrix.RotationQuaternion(p.Rotation) * Matrix.Translation(p.Position - center);
            foreach (var model in d.DrawableModels?.High ?? [])
            {
                AddModel(ctx, d, model, m);
                verts += model.Geometries?.Sum(g => (long)(g.VertexData?.VertexCount ?? 0)) ?? 0;
            }
            placed++;
        }
        note = $"Показано {placed} из {list.Count} объектов" +
               (fromGame > 0 ? $" · {fromGame} — модели из игры" : "") +
               (found.Count < list.Count ? $" · {list.Count - found.Count} не найдено" : "") +
               (placed < found.Count ? " · превышен лимит сцены" : "");
        return ctx.Glb.Build();
    }

    /// <summary>Модель архетипа из индекса DLC + её словарь текстур (из ytyp или одноимённый).</summary>
    private DrawableBase? LoadArchetypeDrawable(Ctx ctx, string name, Dictionary<string, DrawableBase?> cache)
    {
        if (cache.TryGetValue(name, out var cached)) return cached;
        DrawableBase? d = null;
        var game = GameAssets.Index();
        if (Scanner.ModelIndex.TryGetValue(name, out var loc) || (game != null && game.Value.models.TryGetValue(name, out loc)))
        {
            try
            {
                var ext = Path.GetExtension(loc.file).ToLowerInvariant();
                d = ext switch
                {
                    ".ydr" => loc.src.Load<YdrFile>(loc.file).Drawable,
                    ".yft" => loc.src.Load<YftFile>(loc.file).Fragment?.Drawable,
                    ".ydd" => loc.src.Load<YddFile>(loc.file).Drawables?.FirstOrDefault(),
                    _ => null
                };
            }
            catch (Exception e)
            {
                Console.Error.WriteLine($"archetype {name}: {e.Message}");
            }
        }
        if (d != null)
        {
            AddDict(ctx, d.ShaderGroup?.TextureDictionary);
            var txd = Scanner.ArchTxd.GetValueOrDefault(name) ?? name;
            if (!ctx.LoadedTxd.Contains(txd) && (Scanner.TxdIndex.TryGetValue(txd, out var t) || (game != null && game.Value.txds.TryGetValue(txd, out t))))
            {
                ctx.LoadedTxd.Add(txd);
                try { AddDict(ctx, t.src.Load<YtdFile>(t.file).TextureDict); } catch { }
            }
        }
        cache[name] = d;
        return d;
    }
}
