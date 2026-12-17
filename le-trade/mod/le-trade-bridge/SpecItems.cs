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
    public static Item? Build(JsonObject spec, Random random, out string? error, out string? warning, Player? player = null)
    {
        warning = null;
        if (spec["misc"] is JsonObject misc) return Misc(spec, misc, player, out error);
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
        // A unique map (maps.ts): LocalExile's own named map (its name word and art), as Nessa's shop makes it.
        if ((string?)spec["uniqueMap"] is { } mapName)
        {
            if (global::Game.Uniques.NamedMap(mapName) is not { } named) { error = $"no unique map \"{mapName}\" in LocalExile's data"; return null; }
            error = null;
            return named with { Corrupted = corrupted, ItemLevel = (byte)Math.Clamp((int?)spec["itemLevel"] ?? 84, 1, 100) };
        }
        var give = (JsonObject)spec.DeepClone();
        string? uniqueName = (string?)give["unique"];
        give.Remove("unique");
        // The sockets are laid here, not by ItemCrafter: its layouts know no Abyssal socket (A) and refuse more sockets than
        // the base holds, so those items were not made at all.
        string layout = (string?)give["sockets"] ?? "";
        if (give.ContainsKey("sockets")) give["sockets"] = "";
        var item = ItemCrafter.Build(Items, Rolls, give.ToJsonString(), (int?)spec["itemLevel"] ?? 84, random, out error);
        // ItemCrafter takes only bases that can be fractured; a tincture cannot, so it is built here from the same spec.
        if (item is null && error?.EndsWith("is not a craftable item") == true && Items.Find((string?)spec["base"] ?? "") is { } type
            && type.Components.Contains("Mods") && !type.Stackable) item = Plain(type, spec, corrupted, random, out error);
        if (item is not null && layout.Split(' ', StringSplitOptions.RemoveEmptyEntries) is { Length: > 0 } groups)
            item = item with
            {
                Sockets = [.. string.Concat(groups).Select(c => new ItemSocket(c switch
                {
                    'R' => SocketColour.Red, 'G' => SocketColour.Green, 'B' => SocketColour.Blue,
                    'A' => SocketColour.Abyss, 'D' => SocketColour.Delve, _ => SocketColour.White,
                }))],
                Links = [.. groups.Select(g => (byte)g.Length)],
            };
        // A Blighted / Blight-ravaged map (maps.ts): the blight implicit, as a Blight chest drops it (no anoints).
        if (item is not null && (string?)spec["blight"] is { } blight)
            item = GameServer.Modules.Blight.BlightChests.MakeBlightedMap(item, blight == "ravaged", false, random, Items.Mods);
        // An Originator influenced map: the MapZanaInfluenced implicit, as LocalExile's NessaMapStock adds it.
        if (item is not null && spec["originator"] is JsonValue o && o.GetValue<bool>())
        {
            if (Items.Mods.ById("MapZanaInfluenced") is { } originator)
                item = item with { Mods = [.. item.Mods, originator.With(ModSection.Implicit, [1, 5], random)] };
            else warning = "no Originator implicit in LocalExile's data: shown without it";
        }
        if (item is null || uniqueName is null) return item;
        if (global::Game.Uniques.Create(uniqueName, random) is { } unique)
            return item with { Rarity = ItemRarity.Unique, NameWords = unique.NameWords, VisualIdentity = unique.VisualIdentity };
        warning = $"no unique \"{uniqueName}\" in LocalExile's data: shown without its name";
        return item;
    }

    /// <summary>A non-equipment item (LE.trade misc.ts): corpses, embers, fragments, logbooks, blueprints, relics ... Made by
    /// LocalExile's own code for its kind, with the spec's seed, so every build of one listing is the same item. Charts,
    /// wombgifts and Inscribed Ultimatums need the character the item is for (their rolls read its game data).</summary>
    static Item? Misc(JsonObject spec, JsonObject misc, Player? player, out string? error)
    {
        error = null;
        string baseId = (string?)spec["base"] ?? "", kind = (string?)misc["kind"] ?? "plain";
        if (Items.Find(baseId) is not { Supported: true } type) { error = $"no item \"{baseId}\" LocalExile can make"; return null; }
        var rng = new Random((int?)misc["seed"] ?? 0);
        byte level = (byte)Math.Clamp((int?)spec["itemLevel"] ?? 83, 1, 100);
        Item? item = kind switch
        {
            "logbook" => GameServer.Modules.Expedition.ExpeditionLogbooks.Create(level, rng, false),
            "chronicle" => GameServer.Modules.Incursion.IncursionTemple.Create($"le-trade {misc["seed"]}", level) is { } temple
                ? ItemCatalog.Create(type, random: rng) with { ItemLevel = level, Identified = true, IncursionTemple = temple.ItemData(level, rng, randomizeTiers: true) }
                : null,
            "blueprint" => Blueprint(type, rng),
            "magic" => Rolls.Roll(ItemCatalog.Create(type, random: rng) with { ItemLevel = level }, ItemRarity.Magic, rng) with { Identified = true },
            "unique" => GameServer.Modules.Sanctum.SanctumRelics.CreateNamedUnique((string?)spec["unique"] ?? "", rng),
            "wombgift" when player is not null => GameServer.Modules.Breach.BreachTables.MakeWombgift(player, baseId, level, rng),
            "ultimatum" when player is not null => GameServer.Modules.Ultimatum.UltimatumModule.CreateInscribedReward(player, level, rng),
            // A chart's room comes with it as a reward item does (DeepwaterCharts.RewardItem); not the tutorial offer.
            "chart" when player is not null => GameEvents.ResolveRewardItem(player, int.MinValue, ItemCatalog.Create(type, random: rng) with { ItemLevel = level }, type),
            "wombgift" or "ultimatum" or "chart" => null,
            _ => ItemCatalog.Create(type, random: rng) with { ItemLevel = level },
        };
        if (item is null) error = $"{kind} \"{type.Name}\" not made{(player is null ? " (no character to make it for)" : "")}";
        return item;
    }

    /// <summary>A fully revealed blueprint (item level 83, all wings), as LocalExile's divination card reward makes one
    /// (DivinationBlueprintRewards, internal to the game module: its rolls, the same tables).</summary>
    static Item? Blueprint(ItemCatalog.BaseType type, Random random)
    {
        var area = GameServer.Core.ClientTables.Table("HeistAreas").Where(r => r.IntOrNull("Blueprint_BaseItemTypesKey") == type.Row).ToArray();
        if (area.Length != 1) return null;
        var jobs = area[0].Ints("HeistJobsKeys").Where(j => j is >= 0 and < 255).ToArray();
        if (jobs.Length < 3) return null;
        var rewards = GameServer.Core.ClientTables.Table("HeistChestRewardTypes");
        var rooms = rewards.Select((r, row) => (Row: row, Min: r.Int("MinLevel"), Max: r.Int("MaxLevel"),
            Weight: r.Int("Weight"), Jobs: r.Ints("HeistJobsKey").ToHashSet())).ToArray();
        int escape = Enumerable.Range(0, rewards.Count).FirstOrDefault(r => rewards[r].Text("Id") == "EscapeRoom", -1);
        if (escape < 0) return null;
        var wings = new List<HeistWing>();
        for (int i = 0, count = random.Next(3, 5); i < count; i++)
        {
            var pickedJobs = jobs.OrderBy(_ => random.Next()).Take(3).ToArray();
            var allowed = rooms.Where(r => r.Row < 128 && r.Min <= 83 && r.Max >= 83 && r.Weight > 0 && r.Jobs.Overlaps(pickedJobs)).ToArray();
            if (allowed.Length == 0) return null;
            var revealed = new List<HeistRoom>();
            for (int j = 0, countRooms = random.Next(4, 9); j < countRooms; j++)
            {
                int draw = random.Next(allowed.Sum(r => r.Weight));
                var selected = allowed[^1];
                foreach (var room in allowed) if ((draw -= room.Weight) < 0) { selected = room; break; }
                revealed.Add(new((byte)selected.Row, true));
            }
            revealed.Add(new((byte)escape, true)); revealed.Add(new((byte)escape, true));
            wings.Add(new(true, [.. pickedJobs.Select((j, n) => new HeistJob((byte)j, n == 0 ? (byte)5 : (byte)random.Next(1, 6)))], [0xff, 0xff, 0xff], revealed));
        }
        return ItemCatalog.Create(type, random: random) with
        {
            ItemLevel = 83, HeistBlueprint = new((uint)random.NextInt64(1, (long)uint.MaxValue + 1), 83, 1, false, wings),
        };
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
