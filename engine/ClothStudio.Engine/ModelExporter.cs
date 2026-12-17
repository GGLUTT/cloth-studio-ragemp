using CodeWalker.GameFiles;
using CodeWalker.Utils;
using SharpDX;

namespace ClothStudio.Engine;

/// <summary>
/// YDD (одежда) / YFT (машины) → GLB для 3D-просмотра и рендера превью.
/// Координаты переводятся из Z-up (GTA) в Y-up (glTF). Берётся только High-LOD.
/// </summary>
public sealed partial class ModelExporter
{
    // ---------- классификация шейдеров ----------
    private static readonly HashSet<uint> PaintShaders = Hashes(
        "vehicle_paint1", "vehicle_paint1_enveff", "vehicle_paint2", "vehicle_paint2_enveff", "vehicle_paint3",
        "vehicle_paint3_enveff", "vehicle_paint3_lvr", "vehicle_paint4", "vehicle_paint4_emissive", "vehicle_paint4_enveff",
        "vehicle_paint5_enveff", "vehicle_paint6", "vehicle_paint6_enveff", "vehicle_paint7", "vehicle_paint7_enveff",
        "vehicle_paint8", "vehicle_paint9");
    private static readonly HashSet<uint> SecondaryPaint = Hashes("vehicle_paint2", "vehicle_paint2_enveff");
    private static readonly HashSet<uint> GlassShaders = Hashes("vehicle_vehglass", "vehicle_vehglass_inner");
    private static readonly HashSet<uint> TireShaders = Hashes("vehicle_tire", "vehicle_tire_emissive");
    private static readonly HashSet<uint> LightShaders = Hashes("vehicle_lightsemissive", "vehicle_lights", "vehicle_dash_emissive", "vehicle_dash_emissive_opaque");
    private static readonly HashSet<uint> DecalShaders = Hashes(
        "vehicle_decal", "vehicle_decal2", "vehicle_badges", "vehicle_licenseplate", "vehicle_detail2",
        "ped_decal", "ped_decal_decoration", "ped_decal_expensive", "ped_decal_nodiff", "ped_decal_exp");
    private static readonly HashSet<uint> CutoutShaders = Hashes(
        "vehicle_cutout", "vehicle_mesh2_enveff", "ped_alpha", "ped_cutout", "ped_default_cutout", "ped_hair_cutout",
        "ped_hair_spiked", "ped_cloth", "ped_fur", "ped_default_cloth");
    private static readonly uint DiffuseSampler = JenkHash.GenHash("diffusesampler");
    private static readonly uint DiffuseSampler2 = JenkHash.GenHash("diffusesampler2");
    private static readonly uint BumpSampler = JenkHash.GenHash("bumpsampler");

    private static HashSet<uint> Hashes(params string[] names) => names.Select(JenkHash.GenHash).ToHashSet();

    // Колёса: теги костей
    private static readonly HashSet<ushort> FrontWheels = [27922, 26418];
    private static readonly HashSet<ushort> RearWheels = [29921, 29922, 29923, 27902, 5857, 5858, 5859, 26398];
    private static readonly HashSet<ushort> RightWheels = [26418, 5857, 5858, 5859, 26398];

    private sealed class Ctx(int maxTex)
    {
        public readonly GlbWriter Glb = new();
        public readonly Dictionary<string, int> MatIndex = [];
        public readonly Dictionary<uint, (byte[] png, bool alpha)?> PngCache = [];
        public readonly List<TextureDictionary> Dicts = [];
        public int MaxTex { get; } = maxTex;
        public Texture? ForcedDiffuse;
        public bool Vehicle;
        /// <summary>Сейчас добавляем колесо — краска колеса отдельно (цвет дисков)</summary>
        public bool InWheel;
        /// <summary>Заводские цвета: основной, вторичный, диски (индексы палитры, -1 — нет)</summary>
        public int Primary = -1, Secondary = -1, WheelColor = -1;
        /// <summary>Скиннинг (персонаж для анимаций): вершины в координатах GTA + веса костей</summary>
        public bool Skinned;
        /// <summary>индекс кости в скелете компонента → индекс в общем скелете педа</summary>
        public int[]? JointRemap;
        /// <summary>Шейдеры основной модели фрагмента: дочерние части (колёса, двери) своих шейдеров не имеют</summary>
        public ShaderGroup? ParentShaders;
        public readonly HashSet<string> LoadedTxd = new(StringComparer.OrdinalIgnoreCase);
        public readonly Dictionary<uint, byte[]?> NormalCache = [];
    }

    private readonly CatalogScanner? _scanner;
    public ModelExporter(CatalogScanner? scanner = null) => _scanner = scanner;

    // ===================== одежда =====================

    public byte[] ExportClothing(ClothingItem item, int textureIndex, int maxTex)
    {
        var ydd = item.Source.Load<YddFile>(item.ModelFile);
        var drawable = ydd.Drawables?.FirstOrDefault() ?? throw new InvalidDataException("В ydd нет моделей");

        var ctx = new Ctx(maxTex);
        if (drawable.ShaderGroup?.TextureDictionary != null) ctx.Dicts.Add(drawable.ShaderGroup.TextureDictionary);

        var tex = item.Textures.ElementAtOrDefault(textureIndex) ?? item.Textures.FirstOrDefault();
        // (расцветка → единственная текстура ytd становится диффузной для всей вещи)
        if (tex != null && CustomTex.Exists(item, tex.File))
        {
            var ytd = CustomTex.LoadYtd(item, tex.File); // своя расцветка — .ytd в рабочей папке
            if (ytd.TextureDict != null)
            {
                ctx.Dicts.Add(ytd.TextureDict);
                ctx.ForcedDiffuse = ytd.TextureDict.Textures?.data_items?.FirstOrDefault();
            }
        }

        // пропсы головы смоделированы в пространстве кости головы (ось X — вверх) — ставим «на голову»
        var fix = item.Slot is "p_head" or "p_eyes" or "p_ears" or "p_mouth"
            ? Matrix.RotationY(-MathF.PI / 2)
            : Matrix.Identity;
        foreach (var model in drawable.DrawableModels?.High ?? [])
            AddModel(ctx, drawable, model, fix);

        return ctx.Glb.Build();
    }

    // ===================== машины =====================

    public byte[] ExportVehicle(VehicleItem v, Dictionary<string, int>? mods, int maxTex, WheelItem? wheel = null)
    {
        var name = v.HasHi ? v.SpawnName + "_hi.yft" : v.SpawnName + ".yft";
        var yft = v.Source.Load<YftFile>(name);
        var frag = yft.Fragment ?? throw new InvalidDataException("Пустой yft");

        var ctx = new Ctx(maxTex)
        {
            Vehicle = true,
            Primary = v.Colors.ElementAtOrDefault(0),
            Secondary = v.Colors.Length > 1 ? v.Colors[1] : v.Colors.ElementAtOrDefault(0),
            WheelColor = v.Colors.Length > 3 ? v.Colors[3] : 156
        };
        if (v.Colors.Length == 0) { ctx.Primary = 4; ctx.Secondary = 4; } // нет carvariations — серебристый

        // другой диск из DLC: модель колеса + масштаб под радиус штатного
        FragDrawable? wheelOverride = null;
        ShaderGroup? wheelOverrideShaders = null;
        if (wheel != null)
        {
            var wf = wheel.Source.Load<YftFile>(wheel.ModelName + ".yft").Fragment;
            if (wheel.Kind == "vehicle")
            {
                // штатное колесо другой машины — дочерняя часть её фрагмента
                var kids = wf?.PhysicsLODGroup?.PhysicsLOD1?.Children?.data_items ?? [];
                wheelOverrideShaders = wf?.Drawable?.ShaderGroup;
                wheelOverride = kids.FirstOrDefault(c => FrontWheels.Contains(c.BoneTag) && HasModels(c.Drawable1))?.Drawable1
                                ?? kids.FirstOrDefault(c => RearWheels.Contains(c.BoneTag) && HasModels(c.Drawable1))?.Drawable1;
                AddDict(ctx, wf?.Drawable?.ShaderGroup?.TextureDictionary);
            }
            else wheelOverride = wf?.Drawable;
            AddDict(ctx, wheelOverride?.ShaderGroup?.TextureDictionary);
            foreach (var t in new[] { wheel.ModelName + ".ytd", wheel.ModelName + "+hi.ytd" })
                if (wheel.Source.Exists(t))
                    try { AddDict(ctx, wheel.Source.Load<YtdFile>(t).TextureDict); } catch { }
        }
        // текстуры: встроенные в yft (+ в обычном yft, если грузили _hi), затем <model>.ytd / <model>+hi.ytd
        AddDict(ctx, frag.Drawable?.ShaderGroup?.TextureDictionary);
        if (v.HasHi && v.Source.Exists(v.SpawnName + ".yft"))
        {
            try { AddDict(ctx, v.Source.Load<YftFile>(v.SpawnName + ".yft").Fragment?.Drawable?.ShaderGroup?.TextureDictionary); } catch { }
        }
        foreach (var t in new[] { v.SpawnName + "+hi.ytd", v.SpawnName + ".ytd" })
            if (v.Source.Exists(t))
                try { AddDict(ctx, v.Source.Load<YtdFile>(t).TextureDict); } catch { }
        // родительские словари (txdRelationships): общие текстуры салона и деталей — из DLC или из игры
        var txd = v.SpawnName;
        var game = GameAssets.Index();
        for (var depth = 0; depth < 6 && CatalogScanner.TxdParents.TryGetValue(txd, out var parent); depth++)
        {
            txd = parent;
            if (parent.StartsWith("vehshare", StringComparison.OrdinalIgnoreCase)) continue; // ниже — общий vehshare
            if ((_scanner?.TxdIndex.TryGetValue(parent, out var loc) ?? false) || (game != null && game.Value.txds.TryGetValue(parent, out loc)))
                try { AddDict(ctx, loc.src.Load<YtdFile>(loc.file).TextureDict); } catch { }
        }
        // общие текстуры машин из игры — без них шины, фары и мелкие детали серые
        foreach (var d in GameAssets.VehicleShared()) AddDict(ctx, d);

        // выбранный тюнинг
        var chosen = new List<string>();
        foreach (var (type, idx) in mods ?? [])
        {
            var opt = v.Mods.FirstOrDefault(g => g.Type == type)?.Options.ElementAtOrDefault(idx);
            if (opt != null) chosen.Add(opt.ModelName);
        }
        var hiddenBones = new HashSet<string>(chosen.SelectMany(m => v.ModBones.GetValueOrDefault(m) ?? []), StringComparer.OrdinalIgnoreCase);

        // кузов
        var drawable = frag.Drawable;
        var pose = Pose(drawable?.Skeleton, frag.BoneTransforms);
        var hidden = HiddenBoneIndices(drawable?.Skeleton, hiddenBones);
        if (drawable != null)
            foreach (var model in drawable.DrawableModels?.High ?? [])
            {
                if (hidden.Contains(model.BoneIndex)) continue;
                AddModel(ctx, drawable, model, ModelTransform(model, pose));
            }

        // колёса и прочие дочерние части фрагмента
        var pl1 = frag.PhysicsLODGroup?.PhysicsLOD1;
        ctx.ParentShaders = frag.Drawable?.ShaderGroup;
        var children = pl1?.Children?.data_items;
        var fragTransforms = pl1?.FragTransforms?.Matrices;
        if (children != null)
        {
            FragDrawable? wheelF = null, wheelR = null;
            foreach (var ch in children)
            {
                if (!HasModels(ch.Drawable1)) continue;
                if (FrontWheels.Contains(ch.BoneTag)) wheelF = ch.Drawable1;
                else if (RearWheels.Contains(ch.BoneTag)) wheelR = ch.Drawable1;
            }
            for (var i = 0; i < children.Length; i++)
            {
                var ch = children[i];
                FragDrawable? d = ch.Drawable1;
                var isWheel = FrontWheels.Contains(ch.BoneTag) || RearWheels.Contains(ch.BoneTag);
                if (isWheel)
                    d = FrontWheels.Contains(ch.BoneTag) ? (wheelF ?? wheelR) : (wheelR ?? wheelF);
                if (!HasModels(d)) continue;

                // положение детали: матрица фрагмента, иначе — поза кости с тем же тегом
                Matrix m;
                if (fragTransforms != null && i < fragTransforms.Length)
                {
                    m = fragTransforms[i];
                    m.Row4 += new Vector4(pl1!.PositionOffset, 0);
                }
                else if (drawable?.Skeleton != null && BoneIndexByTag(drawable.Skeleton, ch.BoneTag) is int boneIdx && boneIdx < pose.Length)
                    m = pose[boneIdx];
                else continue;
                if (RightWheels.Contains(ch.BoneTag))
                {
                    m.M11 = -1; m.M12 = 0; m.M13 = 0;
                    m.M21 = 0; m.M22 = 1; m.M23 = 0;
                    m.M31 = 0; m.M32 = 0; m.M33 = -1;
                }
                if (!isWheel && hidden.Count > 0 && drawable?.Skeleton != null && BoneIndexByTag(drawable.Skeleton, ch.BoneTag) is int bi && hidden.Contains(bi))
                    continue;
                if (isWheel && wheelOverride != null && HasModels(wheelOverride))
                {
                    var stock = WheelRadius(d!);
                    var custom = WheelRadius(wheelOverride);
                    var s = stock > 0.05f && custom > 0.05f ? stock / custom : 1f;
                    m = Matrix.Scaling(s) * m;
                    d = wheelOverride;
                    if (wheelOverrideShaders != null) ctx.ParentShaders = wheelOverrideShaders;
                }
                AddDict(ctx, d!.ShaderGroup?.TextureDictionary);
                AddDict(ctx, ctx.ParentShaders?.TextureDictionary);
                ctx.InWheel = isWheel;
                foreach (var model in d.DrawableModels?.High ?? [])
                    AddModel(ctx, d, model, m);
                ctx.InWheel = false;
                ctx.ParentShaders = frag.Drawable?.ShaderGroup;
            }
        }

        // детали тюнинга
        foreach (var modName in chosen)
        {
            try
            {
                var src = v.ModSources.GetValueOrDefault(modName) ?? v.Source;
                var modFrag = src.Load<YftFile>(modName + ".yft").Fragment;
                var md = modFrag?.Drawable;
                if (md == null) continue;
                AddDict(ctx, md.ShaderGroup?.TextureDictionary);
                var modPose = Pose(md.Skeleton, modFrag!.BoneTransforms);
                foreach (var model in md.DrawableModels?.High ?? [])
                    AddModel(ctx, md, model, ModelTransform(model, modPose));
            }
            catch (Exception e)
            {
                Console.Error.WriteLine($"mod {modName}: {e.Message}");
            }
        }

        return ctx.Glb.Build();
    }

    private static bool HasModels(DrawableBase? d) => (d?.DrawableModels?.High?.Length ?? 0) > 0;

    /// <summary>Радиус колеса: максимальное удаление вершин от оси X.</summary>
    private static float WheelRadius(DrawableBase d)
    {
        var r = 0f;
        foreach (var model in d.DrawableModels?.High ?? [])
            foreach (var g in model.Geometries ?? [])
            {
                var vd = g.VertexData;
                if (vd?.VertexBytes == null || vd.Info == null) continue;
                for (var i = 0; i < vd.VertexCount; i += 3)
                {
                    var p = ReadVec3(vd, i, 0);
                    var rr = MathF.Sqrt(p.Y * p.Y + p.Z * p.Z);
                    if (rr > r && rr < 3) r = rr;
                }
            }
        return r;
    }

    private static void AddDict(Ctx ctx, TextureDictionary? d)
    {
        if (d != null && !ctx.Dicts.Contains(d)) ctx.Dicts.Add(d);
    }

    private static int? BoneIndexByTag(Skeleton s, ushort tag)
    {
        var bones = s.Bones?.Items;
        if (bones == null) return null;
        for (var i = 0; i < bones.Length; i++) if (bones[i].Tag == tag) return i;
        return null;
    }

    /// <summary>Абсолютные матрицы костей: поза фрагмента (как в игре), иначе — цепочка родителей скелета.</summary>
    private static Matrix[] Pose(Skeleton? skeleton, FragBoneTransforms? boneTransforms)
    {
        var items = boneTransforms?.Items;
        if (items != null && items.Length > 0)
        {
            return items.Select(p => new Matrix(
                p.Row1.X, p.Row2.X, p.Row3.X, 0,
                p.Row1.Y, p.Row2.Y, p.Row3.Y, 0,
                p.Row1.Z, p.Row2.Z, p.Row3.Z, 0,
                p.Row1.W, p.Row2.W, p.Row3.W, 1)).ToArray();
        }
        var local = skeleton?.Transformations;
        if (local == null) return [];
        var parents = skeleton!.ParentIndices;
        var res = new Matrix[local.Length];
        for (var i = 0; i < local.Length; i++)
        {
            var m = local[i];
            m.Column4 = Vector4.UnitW;
            var p = parents != null && i < parents.Length ? parents[i] : (short)-1;
            while (p >= 0 && p < local.Length)
            {
                var pm = local[p];
                pm.Column4 = Vector4.UnitW;
                m = Matrix.Multiply(m, pm);
                p = parents![p];
            }
            res[i] = m;
        }
        return res;
    }

    private static Matrix ModelTransform(DrawableModel model, Matrix[] pose)
    {
        if (model.HasSkin == 1) return Matrix.Identity;
        return model.BoneIndex < pose.Length ? pose[model.BoneIndex] : Matrix.Identity;
    }

    private static HashSet<int> HiddenBoneIndices(Skeleton? s, HashSet<string> names)
    {
        var res = new HashSet<int>();
        var bones = s?.Bones?.Items;
        if (bones == null || names.Count == 0) return res;
        for (var i = 0; i < bones.Length; i++)
            if (names.Contains(bones[i].Name ?? "")) res.Add(i);
        // потомки скрытых костей тоже скрываем
        var parents = s!.ParentIndices;
        if (parents != null)
        {
            var changed = true;
            while (changed)
            {
                changed = false;
                for (var i = 0; i < parents.Length; i++)
                    if (!res.Contains(i) && parents[i] >= 0 && res.Contains(parents[i])) { res.Add(i); changed = true; }
            }
        }
        return res;
    }

    // ===================== геометрия =====================

    private static void AddModel(Ctx ctx, DrawableBase drawable, DrawableModel model, Matrix transform)
    {
        if (model.Geometries == null) return;
        var shaders = (drawable.ShaderGroup?.Shaders != null ? drawable.ShaderGroup : ctx.ParentShaders)?.Shaders?.data_items;
        // у матриц фрагментов 4-й столбец часто нулевой (M44 = 0) — приводим к аффинной
        transform.Column4 = new Vector4(0, 0, 0, 1);
        var normalMatrix = transform;
        normalMatrix.Row4 = new Vector4(0, 0, 0, 1);

        foreach (var geom in model.Geometries)
        {
            var vd = geom.VertexData;
            var ib = geom.IndexBuffer?.Indices;
            if (vd?.VertexBytes == null || vd.Info == null || ib == null || ib.Length == 0) continue;

            var shader = shaders != null && geom.ShaderID < shaders.Length ? shaders[geom.ShaderID] : null;
            var mat = MaterialFor(ctx, drawable, shader);
            if (mat < 0) continue;

            var n = vd.VertexCount;
            var pos = new float[n * 3];
            var nrm = new float[n * 3];
            var uvs = new float[n * 2];
            var flags = vd.Info.Flags;
            bool Has(int c) => ((flags >> c) & 1) == 1;

            var skin = ctx.Skinned && Has(1) && Has(2);
            var joints = skin ? new ushort[n * 4] : null;
            var weights = skin ? new float[n * 4] : null;
            var boneIds = geom.BoneIds;

            for (var i = 0; i < n; i++)
            {
                var p = Vector3.TransformCoordinate(ReadVec3(vd, i, 0), transform);
                var nn = Has(3) ? Vector3.TransformNormal(ReadVec3(vd, i, 3), normalMatrix) : Vector3.UnitZ;
                if (nn.LengthSquared() > 1e-8f) nn.Normalize();
                if (ctx.Skinned)
                {
                    // скелет сам развернёт в Y-up (корневой узел GLB)
                    pos[i * 3] = p.X; pos[i * 3 + 1] = p.Y; pos[i * 3 + 2] = p.Z;
                    nrm[i * 3] = nn.X; nrm[i * 3 + 1] = nn.Y; nrm[i * 3 + 2] = nn.Z;
                }
                else
                {
                    pos[i * 3] = p.X; pos[i * 3 + 1] = p.Z; pos[i * 3 + 2] = -p.Y;
                    nrm[i * 3] = nn.X; nrm[i * 3 + 1] = nn.Z; nrm[i * 3 + 2] = -nn.Y;
                }

                if (skin)
                {
                    var w = vd.GetColour(i, 1);
                    var b = vd.GetColour(i, 2);
                    float[] ww = [w.R, w.G, w.B, w.A];
                    int[] bb = [b.R, b.G, b.B, b.A];
                    var sum = ww.Sum();
                    for (var k = 0; k < 4; k++)
                    {
                        var bi = bb[k];
                        if (boneIds != null && bi < boneIds.Length) bi = boneIds[bi];
                        if (ctx.JointRemap != null) bi = bi < ctx.JointRemap.Length ? ctx.JointRemap[bi] : 0;
                        joints![i * 4 + k] = (ushort)bi;
                        weights![i * 4 + k] = sum > 0 ? ww[k] / sum : (k == 0 ? 1 : 0);
                    }
                }

                if (Has(6))
                {
                    var uv = ReadVec2(vd, i, 6);
                    uvs[i * 2] = uv.X; uvs[i * 2 + 1] = uv.Y;
                }
            }

            var idx = new uint[ib.Length];
            for (var i = 0; i < ib.Length; i++) idx[i] = ib[i];
            // отражение (поворот 180° у правых колёс — это не зеркало, порядок обхода не меняем)
            if (transform.Determinant() < 0)
                for (var i = 0; i + 2 < idx.Length; i += 3) (idx[i + 1], idx[i + 2]) = (idx[i + 2], idx[i + 1]);

            ctx.Glb.Primitives.Add(new GlbPrimitive
            {
                Positions = pos, Normals = nrm, Uvs = uvs, Indices = idx, Material = mat, Joints = joints, Weights = weights
            });
        }
    }

    internal static bool IsPaintShader(uint hash) => PaintShaders.Contains(hash);
    internal static Vector3 ReadVec3Of(VertexData vd, int v, int c) => ReadVec3(vd, v, c);
    internal static Matrix[] PoseOf(Skeleton? skeleton, FragBoneTransforms? bt) => Pose(skeleton, bt);

    private static Vector3 ReadVec3(VertexData vd, int v, int c)
    {
        switch (vd.Info.GetComponentType(c))
        {
            case VertexComponentType.Float3: return vd.GetVector3(v, c);
            case VertexComponentType.Float4: { var x = vd.GetVector4(v, c); return new Vector3(x.X, x.Y, x.Z); }
            case VertexComponentType.Half4: { var h = vd.GetHalf4(v, c); return new Vector3(h.X, h.Y, h.Z); }
            case VertexComponentType.RGBA8SNorm: { var x = vd.GetRGBA8SNorm(v, c); return new Vector3(x.X, x.Y, x.Z); }
            case VertexComponentType.Colour:
            case VertexComponentType.UByte4:
            {
                var col = vd.GetColour(v, c);
                return new Vector3(col.R / 127.5f - 1, col.G / 127.5f - 1, col.B / 127.5f - 1);
            }
            default: return Vector3.Zero;
        }
    }

    private static Vector2 ReadVec2(VertexData vd, int v, int c)
    {
        switch (vd.Info.GetComponentType(c))
        {
            case VertexComponentType.Float2: return vd.GetVector2(v, c);
            case VertexComponentType.Half2: { var h = vd.GetHalf2(v, c); return new Vector2(h.X, h.Y); }
            case VertexComponentType.Float3: { var x = vd.GetVector3(v, c); return new Vector2(x.X, x.Y); }
            case VertexComponentType.Half4: { var h = vd.GetHalf4(v, c); return new Vector2(h.X, h.Y); }
            default: return Vector2.Zero;
        }
    }

    // ===================== материалы =====================

    private static int MaterialFor(Ctx ctx, DrawableBase drawable, ShaderFX? shader)
    {
        var shaderHash = shader?.Name.Hash ?? 0;
        var key = $"{drawable.GetHashCode()}:{shader?.GetHashCode() ?? 0}";
        if (ctx.MatIndex.TryGetValue(key, out var existing)) return existing;

        TextureBase? diffuseRef = null, bumpRef = null;
        var prm = shader?.ParametersList;
        if (prm?.Hashes != null && prm.Parameters != null)
        {
            for (var i = 0; i < prm.Hashes.Length && i < prm.Parameters.Length; i++)
            {
                var h = (uint)prm.Hashes[i];
                if (prm.Parameters[i].Data is not TextureBase tb) continue;
                if (h == DiffuseSampler) diffuseRef = tb;
                else if (h == DiffuseSampler2 && diffuseRef == null) diffuseRef = tb;
                else if (h == BumpSampler) bumpRef = tb;
            }
        }
        // карта нормалей (рельеф деталей) — для детальных моделей, не для больших сцен
        byte[]? normal = null;
        if (ctx.MaxTex >= 512 && Resolve(ctx, bumpRef) is { } bumpTex) normal = ToNormalPng(ctx, bumpTex);

        GlbMaterial mat;
        if (ctx.Vehicle && PaintShaders.Contains(shaderHash))
        {
            // заводской цвет из carvariations (палитра GTA); колёса — цвет дисков
            var slot = ctx.InWheel ? "paint_wheel" : SecondaryPaint.Contains(shaderHash) ? "paint_secondary" : "paint_primary";
            var idx = ctx.InWheel ? ctx.WheelColor : SecondaryPaint.Contains(shaderHash) ? ctx.Secondary : ctx.Primary;
            var (color, metallic, roughness) = VehiclePalette.Get(idx);
            mat = new GlbMaterial { Name = slot, Color = color, Metallic = metallic, Roughness = roughness, NormalPng = normal };
        }
        else if (ctx.Vehicle && GlassShaders.Contains(shaderHash))
        {
            mat = new GlbMaterial { Name = "glass", Color = [0.05f, 0.06f, 0.07f, 0.55f], AlphaMode = "BLEND", Metallic = 0.3f, Roughness = 0.05f };
        }
        else
        {
            var tex = ctx.ForcedDiffuse != null && !(diffuseRef is Texture { Data: not null })
                ? ctx.ForcedDiffuse
                : Resolve(ctx, diffuseRef);
            var png = tex != null ? ToPng(ctx, tex) : null;
            if (diffuseRef != null && png == null && Environment.GetEnvironmentVariable("CS_TEXLOG") == "1")
                Console.Error.WriteLine($"[tex] не найдена: {diffuseRef.Name} (шейдер {shader?.Name}) {(tex != null ? "формат " + tex.Format : "")}");

            var isTire = ctx.Vehicle && TireShaders.Contains(shaderHash);
            var isLight = ctx.Vehicle && LightShaders.Contains(shaderHash);
            var isDecal = DecalShaders.Contains(shaderHash);
            var isCutout = CutoutShaders.Contains(shaderHash);

            if (png == null && isDecal) { ctx.MatIndex[key] = -1; return -1; } // декаль без текстуры не рисуем

            var alpha = "OPAQUE";
            if (png is { alpha: true })
                alpha = isDecal || isLight ? "BLEND" : (isCutout || ctx.Vehicle ? "MASK" : "OPAQUE");

            // шины в игре затемняются шейдером — текстура боковины слишком светлая сама по себе
            var rubberTex = isTire && (tex?.Name ?? "").ToLowerInvariant() is var tn && new[] { "tyre", "tire", "wall", "side", "rubber", "tread" }.Any(tn.Contains);
            float[] color = png != null ? (rubberTex ? [0.16f, 0.16f, 0.17f, 1] : [1, 1, 1, 1])
                : isTire ? [0.05f, 0.05f, 0.05f, 1]
                : isLight ? [0.85f, 0.85f, 0.85f, 1]
                : ctx.Vehicle ? [0.18f, 0.18f, 0.19f, 1] : [0.55f, 0.55f, 0.58f, 1];

            // текстуры нет нигде — материал по её имени (хром, кожа, карбон, чёрный пластик…)
            var hint = png == null && !isLight ? MaterialHints.For(diffuseRef?.Name) ?? (isTire ? MaterialHints.Rubber : null) : null;
            if (hint != null) color = hint.Color;

            mat = new GlbMaterial
            {
                Name = isTire ? "tire" : isLight ? "light" : isDecal ? "decal" : "mesh",
                Color = color,
                TexturePng = png?.png ?? (hint?.Carbon == true ? MaterialHints.CarbonPng() : null),
                NormalPng = normal,
                AlphaMode = alpha,
                Roughness = hint?.Roughness ?? (isTire ? 0.9f : 0.65f),
                Metallic = hint?.Metallic ?? 0,
                Emissive = isLight
            };
        }

        ctx.Glb.Materials.Add(mat);
        var index = ctx.Glb.Materials.Count - 1;
        ctx.MatIndex[key] = index;
        return index;
    }

    private static Texture? Resolve(Ctx ctx, TextureBase? r)
    {
        if (r == null) return null;
        if (r is Texture { Data: not null } t) return t;
        var hash = r.NameHash != 0 ? r.NameHash : JenkHash.GenHash((r.Name ?? "").ToLowerInvariant());
        foreach (var d in ctx.Dicts)
        {
            var found = d.Lookup(hash);
            if (found != null) return found;
        }
        return null;
    }

    /// <summary>Нормали GTA (DirectX, BC5 — только X/Y) → PNG для glTF (OpenGL: Y вверх, Z восстанавливаем).</summary>
    private static byte[]? ToNormalPng(Ctx ctx, Texture tex)
    {
        var key = tex.NameHash ^ (uint)tex.GetHashCode() ^ 0x5A5A5A5Au;
        if (ctx.NormalCache.TryGetValue(key, out var cached)) return cached;
        byte[]? res = null;
        try
        {
            var mip = 0;
            while (mip < tex.Levels - 1 && (tex.Width >> mip) > Math.Min(ctx.MaxTex, 1024)) mip++;
            var px = DDSIO.GetPixels(tex, mip);
            var w = Math.Max(1, tex.Width >> mip);
            var h = Math.Max(1, tex.Height >> mip);
            if (px != null && px.Length >= w * h * 4)
            {
                Png.SwapRB(px);
                var bc5 = tex.Format == TextureFormat.D3DFMT_ATI2;
                for (var i = 0; i < w * h * 4; i += 4)
                {
                    var x = px[i] / 127.5f - 1;
                    var y = px[i + 1] / 127.5f - 1;
                    var z = bc5 ? MathF.Sqrt(MathF.Max(0, 1 - x * x - y * y)) : px[i + 2] / 127.5f - 1;
                    px[i] = (byte)Math.Clamp((x + 1) * 127.5f, 0, 255);
                    px[i + 1] = (byte)Math.Clamp((-y + 1) * 127.5f, 0, 255); // DirectX → OpenGL
                    px[i + 2] = (byte)Math.Clamp((z + 1) * 127.5f, 0, 255);
                    px[i + 3] = 255;
                }
                res = Png.Encode(px, w, h);
            }
        }
        catch (Exception e)
        {
            Console.Error.WriteLine($"normal {tex.Name}: {e.Message}");
        }
        ctx.NormalCache[key] = res;
        return res;
    }

    private static (byte[] png, bool alpha)? ToPng(Ctx ctx, Texture tex)
    {
        if (ctx.PngCache.TryGetValue(tex.NameHash ^ (uint)tex.GetHashCode(), out var cached)) return cached;
        (byte[], bool)? res = null;
        try
        {
            var mip = 0;
            while (mip < tex.Levels - 1 && (tex.Width >> mip) > ctx.MaxTex) mip++;
            var px = DDSIO.GetPixels(tex, mip);
            if (px != null)
            {
                var w = Math.Max(1, tex.Width >> mip);
                var h = Math.Max(1, tex.Height >> mip);
                if (px.Length >= w * h * 4)
                {
                    Png.SwapRB(px);
                    var hasAlpha = false;
                    for (var i = 3; i < w * h * 4; i += 4) if (px[i] < 200) { hasAlpha = true; break; }
                    res = (Png.Encode(px, w, h), hasAlpha);
                }
            }
        }
        catch (Exception e)
        {
            Console.Error.WriteLine($"texture {tex.Name}: {e.Message}");
        }
        ctx.PngCache[tex.NameHash ^ (uint)tex.GetHashCode()] = res;
        return res;
    }
}
