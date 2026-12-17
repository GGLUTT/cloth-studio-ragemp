using CodeWalker.GameFiles;
using SharpDX;

namespace ClothStudio.Engine;

/// <summary>
/// К какой кости кузова относится каждый кусок стикера. Стикер спроецирован на кузов в позе «всё закрыто»;
/// кусок на двери/капоте/багажнике должен быть привязан к кости этой детали — тогда в игре он двигается вместе с ней.
/// Кость берём у ближайшей вершины кузова с той же стороны поверхности (сверяем нормали).
/// </summary>
public sealed class VinylBones
{
    /// <summary>Кости, которые не двигаются относительно кузова — куски на них остаются на кости 0 (chassis), как раньше.</summary>
    private static readonly HashSet<string> Static = new(StringComparer.OrdinalIgnoreCase)
    {
        "chassis", "bodyshell", "chassis_dummy", "chassis_lowlod"
    };

    private const float Cell = 0.06f;

    private readonly Dictionary<(int, int, int), List<int>> grid = new();
    private readonly List<Vector3> pos = new();
    private readonly List<Vector3> nrm = new();
    private readonly List<int> bone = new();

    public string[] BoneNames { get; }
    public int BoneCount => BoneNames.Length;

    private VinylBones(string[] names) => BoneNames = names;

    /// <summary>
    /// Кости берём только у окрашенной геометрии кузова (vehicle_paint*): винил лежит на краске, а стёкла и фары
    /// рядом двигаются/бьются сами по себе. Если краски нет совсем — берём всю геометрию.
    /// </summary>
    public static VinylBones? From(FragType? frag) => From(frag, paintOnly: true) ?? From(frag, paintOnly: false);

    private static VinylBones? From(FragType? frag, bool paintOnly)
    {
        var d = frag?.Drawable;
        var bones = d?.Skeleton?.Bones?.Items;
        if (d == null || bones == null || bones.Length == 0) return null;
        var map = new VinylBones(bones.Select(b => b.Name ?? "").ToArray());
        var pose = ModelExporter.PoseOf(d.Skeleton, frag!.BoneTransforms);

        foreach (var model in d.DrawableModels?.High ?? [])
        {
            var skinned = model.HasSkin == 1;
            var rigid = !skinned && model.BoneIndex < pose.Length ? pose[model.BoneIndex] : Matrix.Identity;
            foreach (var g in model.Geometries ?? [])
            {
                var shaders = d.ShaderGroup?.Shaders?.data_items;
                var sh = shaders != null && g.ShaderID < shaders.Length ? shaders[g.ShaderID] : null;
                if (paintOnly && (sh == null || !ModelExporter.IsPaintShader(sh.Name.Hash))) continue;
                var vd = g.VertexData;
                if (vd?.VertexBytes == null || vd.Info == null) continue;
                var hasSkin = skinned && vd.Info.GetComponentType(1) != VertexComponentType.Nothing
                                      && vd.Info.GetComponentType(2) != VertexComponentType.Nothing;
                var ids = g.BoneIds;
                for (var i = 0; i < vd.VertexCount; i++)
                {
                    var p = ModelExporter.ReadVec3Of(vd, i, 0);
                    var n = ModelExporter.ReadVec3Of(vd, i, 3);
                    int b;
                    if (hasSkin)
                    {
                        // самая тяжёлая из 4 костей вершины (у машин вес почти всегда 255 у одной)
                        var w = vd.GetColour(i, 1);
                        var ix = vd.GetColour(i, 2);
                        byte[] ws = [w.R, w.G, w.B, w.A];
                        byte[] xs = [ix.R, ix.G, ix.B, ix.A];
                        var k = Array.IndexOf(ws, ws.Max());
                        b = xs[k];
                        if (ids != null && b < ids.Length) b = ids[b];
                    }
                    else
                    {
                        b = skinned ? 0 : model.BoneIndex;
                        p = Vector3.TransformCoordinate(p, rigid);
                        n = Vector3.TransformNormal(n, rigid);
                    }
                    if (b < 0 || b >= bones.Length || !float.IsFinite(p.X)) continue;
                    if (n.LengthSquared() > 1e-8f) n.Normalize();
                    map.Add(p, n, b);
                }
            }
        }
        return map.pos.Count > 0 ? map : null;
    }

    private static (int, int, int) Key(Vector3 p) =>
        ((int)MathF.Floor(p.X / Cell), (int)MathF.Floor(p.Y / Cell), (int)MathF.Floor(p.Z / Cell));

    private void Add(Vector3 p, Vector3 n, int b)
    {
        var k = Key(p);
        if (!grid.TryGetValue(k, out var l)) grid[k] = l = new List<int>();
        l.Add(pos.Count);
        pos.Add(p);
        nrm.Add(n);
        bone.Add(b);
    }

    /// <summary>Кость для точки на кузове. Неподвижные детали → 0 (chassis).</summary>
    public int BoneAt(Vector3 p, Vector3 n)
    {
        var c = Key(p);
        for (var r = 1; r <= 5; r++)
        {
            var best = -1;
            var bestD = float.MaxValue;
            var bestAny = -1;
            var bestAnyD = float.MaxValue;
            for (var x = -r; x <= r; x++)
                for (var y = -r; y <= r; y++)
                    for (var z = -r; z <= r; z++)
                    {
                        if (!grid.TryGetValue((c.Item1 + x, c.Item2 + y, c.Item3 + z), out var l)) continue;
                        foreach (var i in l)
                        {
                            var d = (pos[i] - p).LengthSquared();
                            if (d < bestAnyD) { bestAnyD = d; bestAny = i; }
                            // та же сторона панели: внутренняя обшивка двери не должна перехватить наружную
                            if (d < bestD && Vector3.Dot(nrm[i], n) > 0.3f) { bestD = d; best = i; }
                        }
                    }
            var pick = best >= 0 ? best : bestAny;
            if (pick >= 0) return Static.Contains(BoneNames[bone[pick]]) ? 0 : bone[pick];
        }
        return 0;
    }

    /// <summary>Кость каждого треугольника стикера (вершины стикера не общие: тройка подряд — один треугольник).</summary>
    public int[] TriangleBones(VinylSticker s)
    {
        var tris = s.Positions.Length / 9;
        var res = new int[tris];
        for (var t = 0; t < tris; t++)
        {
            var c = Vector3.Zero;
            var n = Vector3.Zero;
            for (var k = 0; k < 3; k++)
            {
                var v = (t * 3 + k) * 3;
                c += new Vector3(s.Positions[v], s.Positions[v + 1], s.Positions[v + 2]);
                n += new Vector3(s.Normals[v], s.Normals[v + 1], s.Normals[v + 2]);
            }
            c /= 3;
            if (n.LengthSquared() > 1e-8f) n.Normalize(); else n = Vector3.UnitZ;
            res[t] = BoneAt(c, n);
        }
        return res;
    }
}
