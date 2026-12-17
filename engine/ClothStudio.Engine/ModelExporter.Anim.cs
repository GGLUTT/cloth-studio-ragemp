using CodeWalker.GameFiles;
using SharpDX;

namespace ClothStudio.Engine;

/// <summary>Анимация (ycd) → GLB: скиннутый freemode-пед из игры + запечённые треки костей.</summary>
public sealed partial class ModelExporter
{
    private const float AnimFps = 30f;

    public byte[] ExportAnimation(AnimDictItem dict, string clipName, string gender, out string note)
    {
        var ycd = dict.Source.Load<YcdFile>(dict.File);
        var cme = ycd.ClipMapEntries?.FirstOrDefault(c => c.Clip != null &&
                    (c.Clip.ShortName.Equals(clipName, StringComparison.OrdinalIgnoreCase) || c.Hash.ToString() == clipName))
                  ?? throw new KeyNotFoundException($"Клип {clipName} не найден");
        var (anim, duration) = CatalogScanner.ClipAnim(cme.Clip);
        if (anim?.BoneIds?.data_items == null || anim.Sequences?.data_items == null)
            throw new InvalidDataException("В клипе нет анимации костей");
        var start = cme.Clip is ClipAnimation ca ? ca.StartTime : 0f;
        var rate = cme.Clip is ClipAnimation ca2 && ca2.Rate > 0 ? ca2.Rate : 1f;
        if (duration <= 0) duration = anim.Duration;

        var ped = GameAssets.LoadPed(gender);
        var skel = ped.Skeleton;
        var bones = skel.Bones.Items;
        var indexByTag = new Dictionary<ushort, int>();
        for (var i = 0; i < bones.Length; i++) indexByTag.TryAdd(bones[i].Tag, i);

        var ctx = new Ctx(1024) { Skinned = true };
        var skin = new GlbSkin();
        var inv = skel.TransformationsInverted;
        for (var i = 0; i < bones.Length; i++)
        {
            var b = bones[i];
            var m = inv != null && i < inv.Length ? inv[i] : Matrix.Identity;
            m.Column4 = new Vector4(0, 0, 0, 1); // в данных GTA 4-й столбец мусорный (M44 = 0)
            skin.Joints.Add(new GlbJoint
            {
                Name = string.IsNullOrEmpty(b.Name) ? $"bone_{b.Tag}" : b.Name,
                Parent = b.ParentIndex,
                T = [b.Translation.X, b.Translation.Y, b.Translation.Z],
                R = [b.Rotation.X, b.Rotation.Y, b.Rotation.Z, b.Rotation.W],
                S = [b.Scale.X == 0 ? 1 : b.Scale.X, b.Scale.Y == 0 ? 1 : b.Scale.Y, b.Scale.Z == 0 ? 1 : b.Scale.Z],
                // SharpDX (row-vector) построчно == glTF column-major
                InverseBind = [m.M11, m.M12, m.M13, m.M14, m.M21, m.M22, m.M23, m.M24, m.M31, m.M32, m.M33, m.M34, m.M41, m.M42, m.M43, m.M44]
            });
        }
        ctx.Glb.Skin = skin;

        // тело: компоненты педа, их кости переводим в общий скелет по тегам
        foreach (var part in ped.Parts)
        {
            var cb = part.Drawable.Skeleton?.Bones?.Items;
            ctx.JointRemap = cb?.Select(x => indexByTag.TryGetValue(x.Tag, out var gi) ? gi : 0).ToArray();
            ctx.ForcedDiffuse = part.Diffuse;
            foreach (var model in part.Drawable.DrawableModels?.High ?? [])
                AddModel(ctx, part.Drawable, model, Matrix.Identity);
        }
        ctx.JointRemap = null;
        ctx.ForcedDiffuse = null;

        // запекаем треки
        var frames = Math.Max(2, (int)MathF.Ceiling(duration * AnimFps) + 1);
        var times = Enumerable.Range(0, frames).Select(k => Math.Min(duration, k / AnimFps)).ToArray();
        var glAnim = new GlbAnimation { Name = clipName };
        var matched = new HashSet<int>();
        var ids = anim.BoneIds.data_items;
        for (var i = 0; i < ids.Length; i++)
        {
            var id = ids[i];
            if (id.Track is not (0 or 1)) continue;
            if (!indexByTag.TryGetValue(id.BoneId, out var joint)) continue;
            var comps = id.Track == 1 ? 4 : 3;
            var values = new float[frames * comps];
            var ok = true;
            for (var k = 0; k < frames; k++)
            {
                try
                {
                    var t = Math.Min(anim.Duration, start + times[k] * rate);
                    var fp = anim.GetFramePosition(t);
                    if (id.Track == 1)
                    {
                        var q = anim.EvaluateQuaternion(fp, i, true);
                        q.Normalize();
                        values[k * 4] = q.X; values[k * 4 + 1] = q.Y; values[k * 4 + 2] = q.Z; values[k * 4 + 3] = q.W;
                    }
                    else
                    {
                        var v = anim.EvaluateVector4(fp, i, true);
                        values[k * 3] = v.X; values[k * 3 + 1] = v.Y; values[k * 3 + 2] = v.Z;
                    }
                }
                catch
                {
                    ok = false;
                    break;
                }
            }
            if (!ok || values.Any(x => !float.IsFinite(x))) continue;
            glAnim.Channels.Add(new GlbChannel(joint, id.Track == 1 ? "rotation" : "translation", times, values));
            matched.Add(joint);
        }
        if (matched.Count < 3)
            throw new InvalidDataException("Анимация не для персонажа: кости педа не найдены (это анимация объекта/машины/камеры)");
        ctx.Glb.Animations.Add(glAnim);

        note = $"{matched.Count} костей · {duration:0.##} с · {anim.Frames} кадров";
        return ctx.Glb.Build();
    }
}
