using System.Text;
using System.Text.Json.Nodes;

namespace ClothStudio.Engine;

/// <summary>Материал для glTF. Name используется во вьювере: «paint*» перекрашивается выбранным цветом.</summary>
public sealed class GlbMaterial
{
    public required string Name { get; init; }
    public float[] Color { get; init; } = [1, 1, 1, 1];
    public byte[]? TexturePng { get; init; }
    public byte[]? NormalPng { get; init; }
    public string AlphaMode { get; init; } = "OPAQUE"; // OPAQUE | MASK | BLEND
    public float Metallic { get; init; }
    public float Roughness { get; init; } = 0.7f;
    public bool Emissive { get; init; }
}

public sealed class GlbPrimitive
{
    public required float[] Positions { get; init; } // xyz
    public required float[] Normals { get; init; }   // xyz
    public required float[] Uvs { get; init; }       // uv
    public required uint[] Indices { get; init; }
    public int Material { get; init; }
    /// <summary>Скиннинг: 4 индекса костей и 4 веса на вершину</summary>
    public ushort[]? Joints { get; init; }
    public float[]? Weights { get; init; }
}

public sealed class GlbJoint
{
    public required string Name { get; init; }
    public int Parent { get; init; }
    public float[] T { get; init; } = [0, 0, 0];
    public float[] R { get; init; } = [0, 0, 0, 1];
    public float[] S { get; init; } = [1, 1, 1];
    /// <summary>16 чисел, column-major (glTF)</summary>
    public float[] InverseBind { get; init; } = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

public sealed class GlbSkin
{
    public List<GlbJoint> Joints { get; } = [];
}

public sealed record GlbChannel(int Joint, string Path, float[] Times, float[] Values);

public sealed class GlbAnimation
{
    public required string Name { get; init; }
    public List<GlbChannel> Channels { get; } = [];
}

/// <summary>Сборка бинарного glTF 2.0 (.glb) — один меш, много примитивов.</summary>
public sealed class GlbWriter
{
    public List<GlbMaterial> Materials { get; } = [];
    public List<GlbPrimitive> Primitives { get; } = [];
    /// <summary>Если задан — меш скинится на скелет, вершины в координатах GTA (Z-up), корень разворачивается в Y-up</summary>
    public GlbSkin? Skin { get; set; }
    public List<GlbAnimation> Animations { get; } = [];

    public byte[] Build()
    {
        var bin = new MemoryStream();
        var bufferViews = new JsonArray();
        var accessors = new JsonArray();

        int View(byte[] data, int? target)
        {
            while (bin.Length % 4 != 0) bin.WriteByte(0);
            var offset = (int)bin.Length;
            bin.Write(data);
            var v = new JsonObject { ["buffer"] = 0, ["byteOffset"] = offset, ["byteLength"] = data.Length };
            if (target != null) v["target"] = target;
            bufferViews.Add(v);
            return bufferViews.Count - 1;
        }

        int Accessor(int view, int compType, int count, string type, float[]? min = null, float[]? max = null)
        {
            var a = new JsonObject { ["bufferView"] = view, ["componentType"] = compType, ["count"] = count, ["type"] = type };
            if (min != null) a["min"] = new JsonArray(min.Select(x => (JsonNode)x).ToArray());
            if (max != null) a["max"] = new JsonArray(max.Select(x => (JsonNode)x).ToArray());
            accessors.Add(a);
            return accessors.Count - 1;
        }

        static byte[] Bytes<T>(T[] arr) where T : struct
        {
            var b = new byte[Buffer.ByteLength(arr)];
            Buffer.BlockCopy(arr, 0, b, 0, b.Length);
            return b;
        }

        static void Sanitize(float[] a)
        {
            for (var i = 0; i < a.Length; i++) if (!float.IsFinite(a[i])) a[i] = 0;
        }

        var prims = new JsonArray();
        foreach (var p in Primitives)
        {
            var n = p.Positions.Length / 3;
            if (p.Indices.Length == 0 || n == 0) continue;
            Sanitize(p.Positions); Sanitize(p.Normals); Sanitize(p.Uvs);
            float[] min = [float.MaxValue, float.MaxValue, float.MaxValue], max = [float.MinValue, float.MinValue, float.MinValue];
            for (var i = 0; i < n; i++)
                for (var k = 0; k < 3; k++)
                {
                    var v = p.Positions[i * 3 + k];
                    if (v < min[k]) min[k] = v;
                    if (v > max[k]) max[k] = v;
                }

            var pos = Accessor(View(Bytes(p.Positions), 34962), 5126, n, "VEC3", min, max);
            var nrm = Accessor(View(Bytes(p.Normals), 34962), 5126, n, "VEC3");
            var uv = Accessor(View(Bytes(p.Uvs), 34962), 5126, n, "VEC2");
            var idx = Accessor(View(Bytes(p.Indices), 34963), 5125, p.Indices.Length, "SCALAR");
            var attrs = new JsonObject { ["POSITION"] = pos, ["NORMAL"] = nrm, ["TEXCOORD_0"] = uv };
            if (Skin != null && p.Joints != null && p.Weights != null)
            {
                attrs["JOINTS_0"] = Accessor(View(Bytes(p.Joints), 34962), 5123, n, "VEC4");
                attrs["WEIGHTS_0"] = Accessor(View(Bytes(p.Weights), 34962), 5126, n, "VEC4");
            }
            prims.Add(new JsonObject
            {
                ["attributes"] = attrs,
                ["indices"] = idx,
                ["material"] = p.Material
            });
        }

        // ---- узлы: без скелета — один узел с мешем; со скелетом — корень (Z-up → Y-up), меш со скином, кости ----
        var nodes = new JsonArray();
        JsonArray sceneNodes;
        JsonArray? skins = null;
        JsonArray? animations = null;
        if (Skin == null)
        {
            nodes.Add(new JsonObject { ["mesh"] = 0 });
            sceneNodes = new JsonArray(0);
        }
        else
        {
            const int jointBase = 2;
            var j = Skin.Joints;
            var rootChildren = new JsonArray(1);
            for (var i = 0; i < j.Count; i++) if (j[i].Parent < 0) rootChildren.Add(jointBase + i);
            nodes.Add(new JsonObject
            {
                ["name"] = "root",
                ["rotation"] = new JsonArray(-0.70710677f, 0f, 0f, 0.70710677f),
                ["children"] = rootChildren
            });
            nodes.Add(new JsonObject { ["name"] = "body", ["mesh"] = 0, ["skin"] = 0 });
            for (var i = 0; i < j.Count; i++)
            {
                var node = new JsonObject
                {
                    ["name"] = j[i].Name,
                    ["translation"] = new JsonArray(j[i].T.Select(x => (JsonNode)x).ToArray()),
                    ["rotation"] = new JsonArray(j[i].R.Select(x => (JsonNode)x).ToArray()),
                    ["scale"] = new JsonArray(j[i].S.Select(x => (JsonNode)x).ToArray())
                };
                var kids = new JsonArray();
                for (var c = 0; c < j.Count; c++) if (j[c].Parent == i) kids.Add(jointBase + c);
                if (kids.Count > 0) node["children"] = kids;
                nodes.Add(node);
            }
            var ibm = j.SelectMany(x => x.InverseBind).ToArray();
            skins = new JsonArray(new JsonObject
            {
                ["joints"] = new JsonArray(Enumerable.Range(jointBase, j.Count).Select(x => (JsonNode)x).ToArray()),
                ["inverseBindMatrices"] = Accessor(View(Bytes(ibm), null), 5126, j.Count, "MAT4"),
                ["skeleton"] = jointBase + Math.Max(0, j.FindIndex(x => x.Parent < 0))
            });
            sceneNodes = new JsonArray(0);

            if (Animations.Count > 0)
            {
                animations = new JsonArray();
                foreach (var a in Animations)
                {
                    var samplers = new JsonArray();
                    var channels = new JsonArray();
                    foreach (var ch in a.Channels)
                    {
                        if (ch.Times.Length == 0) continue;
                        var input = Accessor(View(Bytes(ch.Times), null), 5126, ch.Times.Length, "SCALAR",
                            [ch.Times.Min()], [ch.Times.Max()]);
                        var comps = ch.Path == "rotation" ? 4 : 3;
                        var output = Accessor(View(Bytes(ch.Values), null), 5126, ch.Values.Length / comps, comps == 4 ? "VEC4" : "VEC3");
                        samplers.Add(new JsonObject { ["input"] = input, ["output"] = output, ["interpolation"] = "LINEAR" });
                        channels.Add(new JsonObject
                        {
                            ["sampler"] = samplers.Count - 1,
                            ["target"] = new JsonObject { ["node"] = jointBase + ch.Joint, ["path"] = ch.Path }
                        });
                    }
                    animations.Add(new JsonObject { ["name"] = a.Name, ["samplers"] = samplers, ["channels"] = channels });
                }
            }
        }

        var images = new JsonArray();
        var textures = new JsonArray();
        var mats = new JsonArray();
        foreach (var m in Materials)
        {
            var pbr = new JsonObject
            {
                ["baseColorFactor"] = new JsonArray(m.Color.Select(x => (JsonNode)x).ToArray()),
                ["metallicFactor"] = m.Metallic,
                ["roughnessFactor"] = m.Roughness
            };
            if (m.TexturePng != null)
            {
                images.Add(new JsonObject { ["bufferView"] = View(m.TexturePng, null), ["mimeType"] = "image/png" });
                textures.Add(new JsonObject { ["source"] = images.Count - 1, ["sampler"] = 0 });
                pbr["baseColorTexture"] = new JsonObject { ["index"] = textures.Count - 1 };
            }
            JsonObject? normalTex = null;
            if (m.NormalPng != null)
            {
                images.Add(new JsonObject { ["bufferView"] = View(m.NormalPng, null), ["mimeType"] = "image/png" });
                textures.Add(new JsonObject { ["source"] = images.Count - 1, ["sampler"] = 0 });
                normalTex = new JsonObject { ["index"] = textures.Count - 1, ["scale"] = 1.0f };
            }
            var mat = new JsonObject
            {
                ["name"] = m.Name,
                ["pbrMetallicRoughness"] = pbr,
                ["doubleSided"] = true,
                ["alphaMode"] = m.AlphaMode
            };
            if (normalTex != null) mat["normalTexture"] = normalTex;
            if (m.AlphaMode == "MASK") mat["alphaCutoff"] = 0.35f;
            if (m.Emissive) mat["emissiveFactor"] = new JsonArray(0.6f, 0.6f, 0.6f);
            mats.Add(mat);
        }
        if (mats.Count == 0) mats.Add(new JsonObject { ["name"] = "default" });

        while (bin.Length % 4 != 0) bin.WriteByte(0);
        var gltf = new JsonObject
        {
            ["asset"] = new JsonObject { ["version"] = "2.0", ["generator"] = "ClothStudio.Engine" },
            ["scene"] = 0,
            ["scenes"] = new JsonArray(new JsonObject { ["nodes"] = sceneNodes }),
            ["nodes"] = nodes,
            ["meshes"] = new JsonArray(new JsonObject { ["primitives"] = prims }),
            ["materials"] = mats,
            ["accessors"] = accessors,
            ["bufferViews"] = bufferViews,
            ["buffers"] = new JsonArray(new JsonObject { ["byteLength"] = bin.Length })
        };
        if (skins != null) gltf["skins"] = skins;
        if (animations != null) gltf["animations"] = animations;
        if (images.Count > 0)
        {
            gltf["images"] = images;
            gltf["textures"] = textures;
            gltf["samplers"] = new JsonArray(new JsonObject { ["magFilter"] = 9729, ["minFilter"] = 9987, ["wrapS"] = 10497, ["wrapT"] = 10497 });
        }

        var json = Encoding.UTF8.GetBytes(gltf.ToJsonString());
        var jsonPad = (4 - json.Length % 4) % 4;
        var binBytes = bin.ToArray();
        var total = 12 + 8 + json.Length + jsonPad + 8 + binBytes.Length;

        using var o = new MemoryStream(total);
        using var w = new BinaryWriter(o);
        w.Write(0x46546C67u); w.Write(2u); w.Write((uint)total);
        w.Write((uint)(json.Length + jsonPad)); w.Write(0x4E4F534Au);
        w.Write(json); for (var i = 0; i < jsonPad; i++) w.Write((byte)0x20);
        w.Write((uint)binBytes.Length); w.Write(0x004E4942u);
        w.Write(binBytes);
        w.Flush();
        return o.ToArray();
    }
}
