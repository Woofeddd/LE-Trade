using System.Text.Json.Nodes;
using GameServer.Core.Protocol.Instance;

namespace LeTrade.Bridge;

/// <summary>A game item from one of LE.trade's /item_give specs (item-spec.ts).</summary>
static class SpecItems
{
    /// <summary>The item, or null with the reason. Equipment comes from ItemCrafter, which knows no unique names: a unique
    /// takes its name word and art from LocalExile's own unique (the mods and values stay LE.trade's, so the item is the
    /// one listed). A gem (spec "gem": name, level, quality) is made as LocalExile makes a divination card's gem, which
    /// ItemCrafter refuses. <paramref name="warning"/>: the item was built, but not quite as listed.</summary>
    public static Item? Build(JsonObject spec, Random random, out string? error, out string? warning)
    {
        warning = null;
        bool corrupted = spec["states"] is JsonArray states && states.Any(s => (string?)s == "corrupted");
        if (spec["gem"] is JsonObject gem)
        {
            string name = (string?)gem["name"] ?? "";
            // By exact name over every gem row, not FindGem: that skips what LocalExile never creates on its own, the ordinary
            // Awakened supports (disabled since 3.28), which still work when socketed (their stats apply).
            var found = Items.All.Select(t => (Type: t, Gem: Items.Gem(t))).Where(x => x.Gem is not null)
                .SelectMany(x => x.Gem!.Variants.Select(v => (x.Type, Variant: v, Info: x.Gem!)))
                .Where(x => x.Variant.Name.Equals(name, StringComparison.OrdinalIgnoreCase))
                .OrderByDescending(x => x.Variant.Creatable).FirstOrDefault();
            if (found.Info is not { } info) { error = $"no gem \"{name}\" in LocalExile's data"; return null; }
            // Level above the gem's maximum (21/20): experience -1, as a Vaal Orb's or a card's over-levelled gem.
            int level = Math.Clamp((int?)gem["level"] ?? 1, 1, info.MaxLevel + 1);
            error = null;
            return ItemCatalog.Create(found.Type) with
            {
                GemVariant = found.Variant.Index, GemExperience = level > info.MaxLevel ? -1 : info.ExperienceFor(level),
                Quality = (byte)Math.Clamp((int?)gem["quality"] ?? 0, 0, 100), Corrupted = corrupted,
            };
        }
        var give = (JsonObject)spec.DeepClone();
        string? uniqueName = (string?)give["unique"];
        give.Remove("unique");
        var item = ItemCrafter.Build(Items, Rolls, give.ToJsonString(), (int?)spec["itemLevel"] ?? 84, random, out error);
        // ItemCrafter takes only bases that can be fractured; a tincture cannot, so it is built here from the same spec.
        if (item is null && error?.EndsWith("is not a craftable item") == true && Items.Find((string?)spec["base"] ?? "") is { } type
            && type.Components.Contains("Mods") && !type.Stackable) item = Plain(type, spec, corrupted, random, out error);
        if (item is null || uniqueName is null) return item;
        if (global::Game.Uniques.Create(uniqueName, random) is { } unique)
            return item with { Rarity = ItemRarity.Unique, NameWords = unique.NameWords, VisualIdentity = unique.VisualIdentity };
        warning = $"no unique \"{uniqueName}\" in LocalExile's data: shown without its name";
        return item;
    }

    /// <summary>A modifiable base ItemCrafter refuses, with the spec's rarity, level, quality and mods (no sockets,
    /// influences or fractures, which such bases do not have).</summary>
    static Item? Plain(ItemCatalog.BaseType type, JsonObject spec, bool corrupted, Random random, out string? error)
    {
        var mods = new List<ItemMod>();
        foreach (var m in spec["mods"] as JsonArray ?? [])
        {
            string id = (string?)m?["id"] ?? "";
            if (Items.Mods.ById(id) is not { } mod) { error = $"No mod \"{id}\" in Mods.dat"; return null; }
            var section = mod.DefaultSection;
            if ((string?)m!["section"] is { } s && !Enum.TryParse(s, true, out section)) { error = $"no mod list {s}"; return null; }
            mods.Add(mod.With(section, m["values"] is JsonArray v ? v.Select(x => (int)x!).ToArray() : [], random));
        }
        if (!Enum.TryParse((string?)spec["rarity"] ?? "normal", true, out ItemRarity rarity)) { error = $"no rarity {spec["rarity"]}"; return null; }
        error = null;
        return ItemCatalog.Create(type) with
        {
            ItemLevel = (byte)Math.Clamp((int?)spec["itemLevel"] ?? 84, 1, 100), Quality = (byte)Math.Clamp((int?)spec["quality"] ?? 0, 0, 100),
            Rarity = rarity, Identified = (bool?)spec["identified"] ?? true, Mods = mods, Corrupted = corrupted,
        };
    }
}
