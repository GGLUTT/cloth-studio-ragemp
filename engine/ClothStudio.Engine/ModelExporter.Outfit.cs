using CodeWalker.GameFiles;
using SharpDX;

namespace ClothStudio.Engine;

public sealed record OutfitPart(string ItemId, int TextureIndex);
public sealed record OutfitParams(string Gender, List<OutfitPart> Items, string OutPath, int MaxTexture = 1024);

public sealed partial class ModelExporter
{
    /// <summary>Кость крепления пропов: голова (шапки, очки, уши, рот) и кисти (часы, браслеты)</summary>
    private static ushort PropBone(string slot) => slot switch
    {
        "p_lwrist" or "p_lhand" => 18905, // SKEL_L_Hand
        "p_rwrist" or "p_rhand" => 57005, // SKEL_R_Hand
        "p_hip" => 11816,                 // SKEL_Pelvis
        "p_lfoot" => 14201,               // SKEL_L_Foot
        "p_rfoot" => 52301,               // SKEL_R_Foot
        _ => 31086                        // SKEL_Head
    };

    /// <summary>
    /// Образ на персонаже: тело freemode (голова, руки, ноги, стопы) + выбранные вещи. Часть тела, которую
    /// закрывает вещь того же слота, не рисуется. Пропсы ставятся на кость своего якоря. Поза — привязочная (как в игре без анимации).
    /// </summary>
    public byte[] ExportOutfit(string gender, List<(ClothingItem item, int tex)> items, int maxTex)
    {
        var ped = GameAssets.LoadPed(gender);
        var ctx = new Ctx(maxTex);
        var covered = items.Select(i => i.item.Slot).ToHashSet(StringComparer.OrdinalIgnoreCase);

        foreach (var part in ped.Parts)
        {
            if (covered.Contains(part.Slot)) continue; // заменено вещью этого слота
            ctx.ForcedDiffuse = part.Diffuse;
            foreach (var model in part.Drawable.DrawableModels?.High ?? [])
                AddModel(ctx, part.Drawable, model, Matrix.Identity);
        }
        ctx.ForcedDiffuse = null;

        var pose = Pose(ped.Skeleton, null);
        var bones = ped.Skeleton.Bones?.Items ?? [];
        Matrix BoneWorld(ushort tag)
        {
            for (var i = 0; i < bones.Length && i < pose.Length; i++) if (bones[i].Tag == tag) return pose[i];
            return Matrix.Identity;
        }

        foreach (var (item, texIndex) in items)
        {
            var ydd = item.Source.Load<YddFile>(item.ModelFile);
            var drawable = ydd.Drawables?.FirstOrDefault();
            if (drawable == null) continue;
            if (drawable.ShaderGroup?.TextureDictionary != null) ctx.Dicts.Add(drawable.ShaderGroup.TextureDictionary);
            var tv = item.Textures.ElementAtOrDefault(texIndex) ?? item.Textures.FirstOrDefault();
            ctx.ForcedDiffuse = null;
            if (tv != null && CustomTex.Exists(item, tv.File))
            {
                var ytd = CustomTex.LoadYtd(item, tv.File);
                if (ytd.TextureDict != null)
                {
                    ctx.Dicts.Add(ytd.TextureDict);
                    ctx.ForcedDiffuse = ytd.TextureDict.Textures?.data_items?.FirstOrDefault();
                }
            }
            var transform = Naming.IsProp(item.Slot) ? BoneWorld(PropBone(item.Slot)) : Matrix.Identity;
            foreach (var model in drawable.DrawableModels?.High ?? [])
                AddModel(ctx, drawable, model, transform);
            ctx.ForcedDiffuse = null;
        }
        return ctx.Glb.Build();
    }
}
