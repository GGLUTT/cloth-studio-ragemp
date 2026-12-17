namespace ClothStudio.Engine;

/// <summary>
/// Текстуры, которых нет нигде (лежат в общем текстурном паке сервера, который не подключён):
/// подбираем правдоподобный материал по имени — как деталь выглядела бы с родной текстурой.
/// </summary>
public static class MaterialHints
{
    public sealed record Hint(float[] Color, float Metallic, float Roughness, bool Carbon = false);

    private static readonly (string[] words, Hint hint)[] Rules =
    [
        (["chrome", "chrom", "mirror", "polish"], new([0.85f, 0.86f, 0.88f, 1], 1f, 0.08f)),
        (["carbon", "karbon", "cf_"], new([0.11f, 0.11f, 0.12f, 1], 0.35f, 0.3f, Carbon: true)),
        (["leather", "leder", "kozha"], new([0.045f, 0.04f, 0.038f, 1], 0f, 0.55f)),
        (["alcantara", "velur", "velour", "suede", "fabric", "cloth", "textile", "carpet"], new([0.05f, 0.05f, 0.052f, 1], 0f, 0.95f)),
        (["alu", "metal", "steel", "brushed", "silver"], new([0.6f, 0.61f, 0.63f, 1], 0.9f, 0.35f)),
        (["gold"], new([0.75f, 0.55f, 0.2f, 1], 1f, 0.25f)),
        (["blick", "gloss"], new([0.02f, 0.02f, 0.022f, 1], 0.1f, 0.2f)),
        (["red"], new([0.45f, 0.02f, 0.02f, 1], 0.1f, 0.4f)),
        (["blue"], new([0.02f, 0.06f, 0.35f, 1], 0.1f, 0.4f)),
        (["green"], new([0.03f, 0.25f, 0.06f, 1], 0.1f, 0.45f)),
        (["yellow"], new([0.7f, 0.5f, 0.02f, 1], 0.1f, 0.4f)),
        (["orange"], new([0.7f, 0.2f, 0.02f, 1], 0.1f, 0.4f)),
        (["white"], new([0.8f, 0.8f, 0.8f, 1], 0f, 0.5f)),
        (["grey", "gray"], new([0.2f, 0.2f, 0.21f, 1], 0.1f, 0.55f)),
        (["black", "blk", "noir", "dark"], new([0.025f, 0.025f, 0.027f, 1], 0.05f, 0.6f)),
        (["rubber", "tyre", "tire", "side", "wall", "tread"], new([0.035f, 0.035f, 0.037f, 1], 0f, 0.85f)),
    ];

    /// <summary>Шина без текстуры</summary>
    public static readonly Hint Rubber = new([0.035f, 0.035f, 0.037f, 1], 0f, 0.85f);

    public static Hint? For(string? textureName)
    {
        if (string.IsNullOrEmpty(textureName)) return null;
        var n = textureName.ToLowerInvariant();
        foreach (var (words, hint) in Rules)
            if (words.Any(n.Contains)) return hint;
        return null;
    }

    private static byte[]? _carbon;

    /// <summary>Процедурная текстура карбона (саржевое плетение 2×2), 64×64.</summary>
    public static byte[] CarbonPng()
    {
        if (_carbon != null) return _carbon;
        const int s = 64, cell = 8;
        var px = new byte[s * s * 4];
        for (var y = 0; y < s; y++)
            for (var x = 0; x < s; x++)
            {
                var cx = x / cell;
                var cy = y / cell;
                var along = ((cx + cy) / 2 % 2) == 0;          // направление нити (саржа)
                var t = along ? (x % cell) / (float)cell : (y % cell) / (float)cell;
                var shade = 0.55f + 0.45f * MathF.Sin(t * MathF.PI); // блик на нити
                var v = (byte)(20 + 45 * shade);
                var i = (y * s + x) * 4;
                px[i] = v; px[i + 1] = v; px[i + 2] = (byte)(v + 3); px[i + 3] = 255;
            }
        return _carbon = Png.Encode(px, s, s);
    }
}
