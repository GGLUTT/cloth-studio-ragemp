using System.Text.RegularExpressions;

namespace ClothStudio.Engine;

/// <summary>Порт src/shared/naming.ts — правила должны совпадать один в один.</summary>
public static partial class Naming
{
    [GeneratedRegex(@"_\d{3}_([a-z]+)\.ydd$", RegexOptions.IgnoreCase)]
    private static partial Regex SuffixRe();

    public static string ModelSuffix(string modelFile)
    {
        var m = SuffixRe().Match(modelFile);
        return m.Success ? m.Groups[1].Value.ToLowerInvariant() : "";
    }

    public static string TextureSuffix(string suffix) => suffix switch
    {
        "u" => "uni",
        "r" => "whi",
        "m" => "uni",
        _ => suffix
    };

    public static bool IsProp(string slot) => slot.StartsWith("p_");

    public static string ModelName(string slot, int index, string suffix)
        => IsProp(slot) || suffix.Length == 0 ? $"{slot}_{index:000}.ydd" : $"{slot}_{index:000}_{suffix}.ydd";

    public static string TextureName(string slot, int index, int tex, string suffix)
    {
        var letter = (char)('a' + tex);
        return IsProp(slot) || suffix.Length == 0
            ? $"{slot}_diff_{index:000}_{letter}.ytd"
            : $"{slot}_diff_{index:000}_{letter}_{TextureSuffix(suffix)}.ytd";
    }

    /// <summary>Номер компонента в игре (для availComp в .ymt)</summary>
    public static readonly Dictionary<string, int> ComponentId = new()
    {
        ["head"] = 0, ["berd"] = 1, ["hair"] = 2, ["uppr"] = 3, ["lowr"] = 4, ["hand"] = 5,
        ["feet"] = 6, ["teef"] = 7, ["accs"] = 8, ["task"] = 9, ["decl"] = 10, ["jbib"] = 11
    };

    public static string SlotTitle(string slot) => slot switch
    {
        "jbib" => "Верх", "lowr" => "Низ", "feet" => "Обувь", "accs" => "Майка", "teef" => "Аксессуар",
        "hand" => "Сумка", "berd" => "Маска", "hair" => "Причёска", "uppr" => "Торс", "task" => "Бронежилет",
        "decl" => "Нашивка", "p_head" => "Головной убор", "p_eyes" => "Очки", "p_ears" => "Серьги",
        "p_lwrist" => "Часы", "p_rwrist" => "Браслет", _ => slot
    };
}
