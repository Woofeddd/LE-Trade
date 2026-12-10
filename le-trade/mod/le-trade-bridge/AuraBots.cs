using System.Buffers.Binary;
using System.Text.Json;
using System.Text.Json.Nodes;
using GameServer.Core.Accounts;
using GameServer.Core.Protocol.Instance;
using GameServer.Core.World;
using GameServer.Modding;
using GameServer.Modules.Social;
using GameServer.Storage;
using AccountCharacter = GameServer.Core.Accounts.Character;

namespace LeTrade.Bridge;

/// <summary>
/// LE.trade's aura bots: a rented bot is a real build-backed character (passive tree, ascendancy, masteries, equipment,
/// linked leveled gems, jewels/cluster jewels and an offline poe.fashion MTX outfit) driven by the server
/// (Program.DriveByServer), spawned beside its renter and following them into every area for the rental's minutes.
/// It never fights: no orders, no attacks, it only walks after the renter. Its auras, aura effect, Commander of Darkness
/// stamps, Champion Fortification share and Guardian Radiant Faith are evaluated live by LocalExile's own character
/// pipeline (PrepareCharacterForArea, ReconcileOwnAuras, RadiantFaithTick, PublishPlayerPose) and shared through
/// SharedAuras / ZoneKind.SharedAuras outside towns so the renter, allies and minions receive full aura benefits and
/// top-left buff bar icons (AreaBuffs / 0x01c1).
/// Rented bots also join the renter's party via Social's PartyRoster (showing them in the party panel together with their
/// ascendancy, portrait/frame and the native 0x0231 extra-difficulty/MF icons), scale newly spawned monsters' life
/// (+50%/+60%/+80%/+100% per extra member across 2-6 players while preserving solo-life stun and chill/shock thresholds),
/// and grant party currency (+23% per extra member via LocalExile's PartyCurrency).
/// Paid at once from the renter's personal stash: Chaos Orbs, else whole Divine Orbs with the change in Chaos to the
/// Earnings. Rentals are kept in data/mods/le-trade-bridge/aura-bots.json and outlast a Gateway restart (the clock runs on).
///
/// The body (Open, Close, joining the area, the follow step) is adapted from LocalExile-Mods' playerbots mod
/// (mods/playerbots/Server/BotBody.cs, BotPlay.cs, BotFollowing.cs; Apache License 2.0, nikolos89 and LocalExile), cut
/// down to following. Like its director, the bodies run on a loop of their own every 100 ms, not on a player's frame.
/// </summary>
sealed class AuraBots : IDisposable
{
    public const int MaxPerPlayer = 3;
    const int MinAuraRadius = 80;
    const string SoloThresholdKey = "letrade:party_solo";
    static readonly string File_ = Path.Combine("data", "mods", "le-trade-bridge", "aura-bots.json");
    const string AccountMark = "LeTradeAuraBot:";

    public sealed record Aura(string Id, int Level, int EffectPct = 0);
    public sealed record Mastery(ushort Node, ushort Effect);
    public sealed record Gem(string Name, int Level, int Quality = 0, bool IsSupport = false);
    public sealed record Equipment(string Slot, JsonObject Spec, ushort? AnointNodeId = null, List<List<Gem>>? GemGroups = null);
    public sealed record Jewel(ushort SocketNodeId, JsonObject Spec, ushort? ParentSocketNodeId = null, bool IsCluster = false);
    public sealed record MtxPiece(byte Slot, string Name, uint Hash, uint RecordId = 0);
    public sealed record Spec(
        string Name,
        CharacterClass Class,
        int Level,
        List<Aura> Auras,
        int AuraEffect = 0,
        string? Ascendancy = null,
        string? Stage = null,
        string? BuildId = null,
        List<ushort>? Passives = null,
        List<ushort>? AscendancyNodes = null,
        List<Mastery>? Masteries = null,
        List<Equipment>? Equipment = null,
        List<Jewel>? Jewels = null,
        List<MtxPiece>? Mtx = null,
        string? Role = null,
        List<Aura>? Links = null,
        List<Aura>? Curses = null)
    {
        /// <summary>What the bot is rented for, in its arrival line.</summary>
        public string Gives => Role switch
        {
            "link" => $"links {string.Join(", ", (Links ?? []).Select(l => l.Id))} to you",
            "curse" => $"curses the monsters around it: {string.Join(", ", (Curses ?? []).Select(c => c.Id))}",
            "mf" => "culls your rare and unique kills with its own Item Rarity and Quantity",
            _ => string.Join(", ", Auras.Select(a => a.Id)),
        };
    }
    sealed class Rental
    {
        public required string Leader;
        public required Spec Spec;
        public required DateTime Until;
        public Player? Body;
        public IReadOnlyList<SharedAura>? Shared;
        public (int X, int Y)? ZoneAt;
        public uint PartyId;
        public bool PartyJoined;
        public bool SavePrepared;
        /// <summary>Area time of the next link attempt and of the next curse step.</summary>
        public double LinkAt, CurseAt;
        public (int X, int Y)? CursedAt;
        /// <summary>The step in flight, since when, and where it is (logged when it hangs); the body it is opening.</summary>
        public Task? Pending;
        public DateTime PendingSince;
        public string Stage = "";
        public bool StallLogged;
        public Player? Opening;
    }

    sealed class ReceivedSnapshot { public (int Count, ulong Digest) Last; }
    sealed class AreaThresholdState { public int MonstersVersion = -1; }
    static readonly System.Runtime.CompilerServices.ConditionalWeakTable<Player, ReceivedSnapshot> ReceivedSnapshots = new();
    static readonly System.Runtime.CompilerServices.ConditionalWeakTable<GameArea, AreaThresholdState> ThresholdStates = new();

    readonly IModContext _mod;
    readonly ServiceDesk _desk;
    readonly MerchantSales _sales;
    readonly PriceNotes _notes;
    readonly Lock _lock = new();
    readonly List<Rental> _rentals = Load();
    readonly SqliteAccountStore _accounts = new(Saves.Db);
    /// <summary>Renters to tell something, on their own tick.</summary>
    readonly List<(string Leader, string Text)> _tell = [];
    readonly CancellationTokenSource _stop = new();

    public AuraBots(IModContext mod, ServiceDesk desk, MerchantSales sales, PriceNotes notes)
    {
        (_mod, _desk, _sales, _notes) = (mod, desk, sales, notes);
        _ = Task.Run(Loop);
    }

    /// <summary>The "aurabot" request: <c>{account, bot: {name, class, ascendancy, level, passives, ascendancyNodes,
    /// masteries, equipment, jewels, auras, mtx}, minutes, priceChaos, divineChaos}</c>. Builds the bot's character save,
    /// pays from the stash and puts the bot beside the account's character in game.</summary>
    public (bool Ok, string Message, JsonObject? Data) Rent(JsonObject request)
    {
        string account = (string?)request["account"] ?? "";
        Spec? spec;
        try { spec = request["bot"]?.Deserialize<Spec>(Json); }
        catch (JsonException e) { return (false, $"bot: {e.Message}", null); }
        int minutes = (int?)request["minutes"] ?? 30, price = (int?)request["priceChaos"] ?? 0, divine = (int?)request["divineChaos"] ?? 0;
        if (account.Length == 0 || spec is null || spec.Name.Length == 0 || (spec.Auras is not { Count: > 0 } && spec.Links is not { Count: > 0 } && spec.Curses is not { Count: > 0 } && spec.Role != "mf") || minutes <= 0 || price <= 0 || divine <= 0)
            return (false, "account, bot, minutes, priceChaos and divineChaos are required", null);
        if (ServiceDesk.Online(account) is not { } leader) return (false, "Log in with a character of that account first: the bot joins you in game.", null);
        string name = CharacterName(leader);
        lock (_lock)
        {
            if (_rentals.Any(r => r.Spec.Name == spec.Name)) return (false, $"{spec.Name} is with another player right now.", null);
            if (_rentals.Count(r => r.Leader == name) >= MaxPerPlayer) return (false, $"You already have {MaxPerPlayer} bots.", null);
        }
        AccountCharacter character;
        try
        {
            character = CharacterOf(spec);
            PrepareBotSave(spec, character);
        }
        catch (Exception e) when (e is InvalidOperationException or IOException) { return (false, $"{spec.Name} could not be made: {e.Message}", null); }

        // Chaos first; else whole Divines, the change back in Chaos to the Earnings.
        string paidWith = $"{price} Chaos Orbs";
        if (!_desk.TakeFromStash(leader, Hash("chaos"), price, $"aura bot {spec.Name} paid"))
        {
            int divines = (price + divine - 1) / divine, back = divines * divine - price;
            var (change, _) = back > 0
                ? _sales.PrepareReward(account, leader.Character.League ?? "", new JsonArray(new JsonObject { ["currency"] = "chaos", ["amount"] = back }), $"Change for {spec.Name}")
                : (null, null);
            if (!_desk.TakeFromStash(leader, Hash("divine"), divines, $"aura bot {spec.Name} paid"))
                return (false, $"Your stash holds neither {price} Chaos Orbs nor {divines} Divine Orb{(divines == 1 ? "" : "s")}.", null);
            change?.Invoke();
            paidWith = $"{divines} Divine Orb{(divines == 1 ? "" : "s")}" + (change is null ? "" : $", {back} Chaos change in Faustus's Earnings");
        }
        var until = DateTime.UtcNow.AddMinutes(minutes);
        lock (_lock) { _rentals.Add(new Rental { Leader = name, Spec = spec, Until = until, SavePrepared = true }); Save(); }
        _mod.Log($"aura bot {spec.Name} ({spec.Class}/{spec.Ascendancy ?? "Base"} L{spec.Level}, build {spec.BuildId ?? "legacy"}) rented by {name} for {minutes} min, paid {paidWith}");
        return (true, $"{spec.Name} joins you for {minutes} minutes (paid {paidWith}).", new JsonObject { ["until"] = until.ToString("O") });
    }

    uint Hash(string currency) => InstanceEntities.ObjectTypeHash(_notes.MetadataOf(currency) ?? throw new InvalidOperationException($"no {currency}"));

    /// <summary>The bot's character in the save database, made once on an account no one can log in to (its password hash
    /// is a mark, as PlayerBots' accounts). Its gear, tree, ascendancy, jewels and MTX are written by <see cref="PrepareBotSave"/>.</summary>
    AccountCharacter CharacterOf(Spec spec)
    {
        if (_accounts.FindCharacter(spec.Name) is { } existing)
        {
            if (_accounts.GetAccount(existing.AccountId) is not { } owner || !owner.PasswordHash.StartsWith(AccountMark, StringComparison.Ordinal))
                throw new InvalidOperationException("a player's character has that name");
            if (existing.Level != spec.Level || existing.Class != spec.Class)
                _accounts.UpdateCharacter(existing = existing with { Level = spec.Level, Class = spec.Class });
            return existing;
        }
        var now = DateTimeOffset.UtcNow;
        var account = new Account(Guid.NewGuid(), spec.Name + "_letrade", AccountMark + Guid.NewGuid().ToString("N"),
            Convert.ToBase64String(Guid.NewGuid().ToByteArray()), now);
        _accounts.AddAccount(account);
        var character = new AccountCharacter(Guid.NewGuid(), account.Id, spec.Name, spec.Class, spec.Level, "Standard", "1_1_town", now, now, "1_1_town");
        _accounts.AddCharacter(character);
        return character;
    }

    static int StableSeed(string text)
    {
        unchecked
        {
            uint h = 2166136261;
            foreach (char c in text) { h ^= c; h *= 16777619; }
            return (int)h;
        }
    }

    static byte? EquipmentRow(string slot) => slot switch
    {
        "BodyArmour" => PlayerInventories.BodyArmour,
        "Weapon1" => PlayerInventories.Weapon1,
        "Offhand1" => PlayerInventories.Offhand1,
        "Helmet" => PlayerInventories.Helmet,
        "Amulet" => PlayerInventories.Amulet,
        "Ring1" => PlayerInventories.Ring1,
        "Ring2" => PlayerInventories.Ring2,
        "Gloves" => PlayerInventories.Gloves,
        "Boots" => PlayerInventories.Boots,
        "Belt" => PlayerInventories.Belt,
        _ => null,
    };

    /// <summary>Writes the bot's complete character save (equipment, linked leveled gems, jewels &amp; cluster jewels,
    /// passive tree, ascendancy, masteries, active auras and offline poe.fashion MTX) so LocalExile evaluates the
    /// character through its real stats, aura and cosmetic pipelines.</summary>
    void PrepareBotSave(Spec spec, AccountCharacter character)
    {
        if (spec.Equipment is not { Count: > 0 } && spec.Passives is not { Count: > 0 }) return;
        string charName = character.Name ?? spec.Name;
        var rng = new Random(StableSeed(spec.BuildId ?? spec.Name));
        var inventories = new Dictionary<byte, List<CharacterSaves.SavedPlacement>>();
        uint nextId = 1;

        foreach (var eq in spec.Equipment ?? [])
        {
            if (EquipmentRow(eq.Slot) is not byte row) continue;
            var item = SpecItems.Build(eq.Spec, rng, out string? error, out string? warning);
            if (warning is not null) _mod.Log($"aura bot {spec.Name} {eq.Slot}: {warning}");
            if (item is null)
            {
                _mod.Log($"aura bot {spec.Name} {eq.Slot}: item build failed ({error})");
                if (eq.GemGroups is not { Count: > 0 } || Items.Find((string?)eq.Spec["base"] ?? "") is not { } fallbackType)
                    continue;
                item = ItemCatalog.Create(fallbackType) with { ItemLevel = (byte)Math.Clamp(spec.Level, 1, 100), Identified = true };
            }
            item = item with { Identified = true };
            if (eq.AnointNodeId is ushort anoint && Items.Mods.ById("GrantedPassive") is { } grantedPassive
                && !item.Mods.Any(m => m.Hash == grantedPassive.Hash && m.Section == ModSection.Enchant))
            {
                item = item with { Mods = [.. item.Mods, new ItemMod(ModSection.Enchant, grantedPassive.Hash, [anoint])] };
            }
            if (eq.GemGroups is { Count: > 0 } groups)
            {
                var sockets = new List<ItemSocket>();
                var links = new List<byte>();
                foreach (var group in groups)
                {
                    byte linked = 0;
                    foreach (var g in group)
                    {
                        var gemSpec = new JsonObject
                        {
                            ["gem"] = new JsonObject { ["name"] = g.Name, ["level"] = g.Level, ["quality"] = g.Quality },
                        };
                        if (g.Level > 20) gemSpec["states"] = new JsonArray("corrupted");
                        var gem = SpecItems.Build(gemSpec, rng, out string? gemErr, out _);
                        if (gem is null) { _mod.Log($"aura bot {spec.Name} {eq.Slot} gem {g.Name}: {gemErr}"); continue; }
                        sockets.Add(new ItemSocket(SocketColour.White, gem));
                        linked++;
                    }
                    if (linked > 0) links.Add(linked);
                }
                if (sockets.Count > 0) item = item with { Sockets = sockets, Links = links };
            }
            inventories[row] = [new(nextId++, 0, 0, CharacterSaves.ToSaved(item, Items.Mods))];
        }

        // Passive tree jewels first (depth 0), then nested cluster/regular jewels inside open parent cluster sockets.
        var passiveJewels = new List<CharacterSaves.SavedPlacement>();
        var placedByNode = new Dictionary<ushort, (byte Cell, Item Item)>();
        var usedCells = new HashSet<byte>();
        var clusterItems = new List<(byte Cell, Item Item)>();
        var pendingNested = new List<Jewel>();
        var ordinarySet = (spec.Passives ?? []).Where(n => Program.Passives.Find(n) is { IsAscendancy: false }).Distinct().ToList();
        var ordinaryHash = ordinarySet.ToHashSet();

        foreach (var j in spec.Jewels ?? [])
        {
            if (j.ParentSocketNodeId is not null) { pendingNested.Add(j); continue; }
            if (!ordinaryHash.Contains(j.SocketNodeId)) continue;
            if (Program.Passives.JewelSlotForNode(j.SocketNodeId) is not int s || s is < 0 or > 255) continue;
            byte cell = (byte)s;
            if (usedCells.Contains(cell)) continue;
            var item = SpecItems.Build(j.Spec, rng, out string? jErr, out _);
            if (item is null) { _mod.Log($"aura bot {spec.Name} jewel @{j.SocketNodeId}: {jErr}"); continue; }
            item = item with { Identified = true };
            if (!JewelFitsCell(cell, item)) { _mod.Log($"aura bot {spec.Name} jewel @{j.SocketNodeId} does not fit cell {cell}"); continue; }
            usedCells.Add(cell);
            passiveJewels.Add(new(nextId++, cell, 0, CharacterSaves.ToSaved(item, Items.Mods)));
            placedByNode[j.SocketNodeId] = (cell, item);
            if (global::Game.ClusterSize(item) is not null) clusterItems.Add((cell, item));
        }

        bool progressed = true;
        while (progressed && pendingNested.Count > 0)
        {
            progressed = false;
            for (int i = 0; i < pendingNested.Count; i++)
            {
                var j = pendingNested[i];
                if (j.ParentSocketNodeId is not ushort parentNode || !placedByNode.TryGetValue(parentNode, out var parent)) continue;
                var item = SpecItems.Build(j.Spec, rng, out string? jErr, out _);
                if (item is null) { _mod.Log($"aura bot {spec.Name} nested jewel @{j.SocketNodeId}: {jErr}"); pendingNested.RemoveAt(i--); continue; }
                item = item with { Identified = true };
                IEnumerable<int> candidates = ClusterJewelLayout.For(parent.Cell, parent.Item) is { } parentLayout
                    ? parentLayout.ChildSockets.Keys.Order()
                    : Program.Passives.ClusterSlots(parent.Cell);
                int chosen = candidates.FirstOrDefault(c => c is >= 0 and <= 255 && !usedCells.Contains((byte)c) && JewelFitsCell(c, item), -1);
                if (chosen >= 0)
                {
                    byte cell = (byte)chosen;
                    usedCells.Add(cell);
                    passiveJewels.Add(new(nextId++, cell, 0, CharacterSaves.ToSaved(item, Items.Mods)));
                    placedByNode[j.SocketNodeId] = (cell, item);
                    if (global::Game.ClusterSize(item) is not null) clusterItems.Add((cell, item));
                    progressed = true;
                }
                pendingNested.RemoveAt(i--);
            }
        }
        if (passiveJewels.Count > 0) inventories[PlayerInventories.PassiveJewels] = passiveJewels;

        var clusterPassives = new List<ushort>();
        ushort fallbackClusterId = 1000;
        foreach (var (cell, item) in clusterItems)
        {
            if (ClusterJewelLayout.For(cell, item) is { } layout)
            {
                foreach (var kv in layout.ByOffset.OrderBy(k => k.Key))
                    if (kv.Value != ClusterJewelLayout.Kind.None)
                        clusterPassives.Add((ushort)(layout.Base + kv.Key));
            }
            else
            {
                for (int n = 0, budget = global::Game.ClusterNodeBudget(item); n < budget; n++)
                    clusterPassives.Add(fallbackClusterId++);
            }
        }

        AscendancyProgress? mainAsc = null;
        if (!string.IsNullOrWhiteSpace(spec.Ascendancy) && spec.AscendancyNodes is { Count: > 0 } ascNodes)
        {
            byte baseClass = (byte)Program.Skills.ClassFor(Program.Skills.RowOfClass((int)spec.Class)).IntegerId;
            if (global::Game.Ascendancies.Find(baseClass, AscendancyFamily.Normal, spec.Ascendancy) is { } def)
            {
                var candidate = new AscendancyProgress(
                    new AscendancyIdentity(AscendancyFamily.Normal, def.Identity.Id, AscendancyCatalog.Revision),
                    [.. ascNodes.Distinct()],
                    [.. AscendancyRules.AwardKeys]);
                try
                {
                    global::Game.AscendancyRules.Validate(baseClass, candidate);
                    mainAsc = candidate;
                }
                catch (Exception e) { _mod.Log($"aura bot {spec.Name} ascendancy {spec.Ascendancy} rejected: {e.Message}"); }
            }
        }

        var masteries = new Dictionary<ushort, ushort>();
        foreach (var m in spec.Masteries ?? [])
            if (ordinaryHash.Contains(m.Node)) masteries[m.Node] = m.Effect;

        var cosmetics = new Dictionary<byte, CharacterSaves.SavedCosmetic>();
        foreach (var piece in spec.Mtx ?? [])
        {
            if (piece.Slot >= InstanceMicrotransactions.SlotCount) continue;
            if (ResolveMtxRecord(piece) is { } rec)
                cosmetics[piece.Slot] = new CharacterSaves.SavedCosmetic(rec.Id, Option: 0, Hash: rec.MtxTypeHash);
        }

        ushort extraPoints = (ushort)Math.Clamp(Math.Max(24, ordinarySet.Count - Math.Max(0, spec.Level - 1)), 0, ushort.MaxValue);
        var save = new CharacterSaves.Save(
            Inventories: inventories,
            Experience: CharacterStats.ExperienceFor(spec.Level),
            Passives: ordinarySet,
            ExtraPassivePoints: extraPoints,
            MasteryEffects: masteries.Count > 0 ? masteries : null,
            Cosmetics: cosmetics.Count > 0 ? cosmetics : null,
            // Blasphemy curses are auras too: LocalExile turns them on from ActiveAuras like any other.
            ActiveAuras: [.. spec.Auras.Concat(spec.Curses ?? []).Select(a => a.Id).Distinct(StringComparer.Ordinal)],
            MainAscendancy: mainAsc,
            ClusterPassives: clusterPassives.Count > 0 ? clusterPassives : null);

        CharacterSaves.Write(charName, save);
        PlayerInventories.Invalidate(charName);
        CharacterSaves.ForgetExperience(charName);
    }

    static InstanceMicrotransactions.Record? ResolveMtxRecord(MtxPiece piece) =>
        global::Game.Mtx.ByHash(piece.Hash) ?? (piece.RecordId != 0 ? global::Game.Mtx.Find(piece.RecordId) : null);

    static List<InstanceMicrotransactions.Equipped> ResolveMtx(IReadOnlyList<MtxPiece>? pieces)
    {
        if (pieces is not { Count: > 0 }) return [];
        var list = new List<InstanceMicrotransactions.Equipped>(pieces.Count);
        var seenSlots = new HashSet<byte>();
        foreach (var p in pieces)
        {
            if (p.Slot >= InstanceMicrotransactions.SlotCount || !seenSlots.Add(p.Slot)) continue;
            if (ResolveMtxRecord(p) is not { } rec) continue;
            list.Add(new InstanceMicrotransactions.Equipped(p.Slot, rec.Id, rec.MtxTypeHash, rec.Qword, 0));
        }
        return [.. list.OrderBy(e => e.Slot)];
    }

    // ---- The bodies' loop ----

    async Task Loop()
    {
        while (!_stop.IsCancellationRequested)
        {
            List<Rental> all;
            lock (_lock) all = [.. _rentals];
            // Each rental steps on its own: one that hangs (an area frame or a party update that never completes) must not
            // freeze the others. A step stuck past StepTimeout is logged with its stage and its bot taken out of the area,
            // so it does not stand there; the rental steps again once that call returns.
            foreach (var r in all)
            {
                if (r.Pending is { IsCompleted: false })
                {
                    if (!r.StallLogged && DateTime.UtcNow - r.PendingSince > StepTimeout)
                    {
                        r.StallLogged = true;
                        _mod.Log($"aura bot {r.Spec.Name}: stuck {StepTimeout.TotalSeconds:0} s at {r.Stage}; taken out of the area until it returns");
                        Dismiss(r);
                    }
                    continue;
                }
                r.PendingSince = DateTime.UtcNow;
                r.StallLogged = false;
                r.Pending = RunStep(r);
            }
            try { await Task.Delay(100, _stop.Token).ConfigureAwait(false); }
            catch (OperationCanceledException) { return; }
        }
    }

    static readonly TimeSpan StepTimeout = TimeSpan.FromSeconds(15);

    async Task RunStep(Rental r)
    {
        try { await Step(r); }
        catch (Exception e) when (e is not OperationCanceledException) { _mod.Log($"aura bot {r.Spec.Name} ({r.Stage}): {e.Message}"); Dismiss(r); }
    }

    async Task Step(Rental r)
    {
        var leader = Program.InGame.Keys.FirstOrDefault(p => p.HasClient && !p.Closed && CharacterName(p) == r.Leader);
        if (DateTime.UtcNow >= r.Until)
        {
            Dismiss(r, leaveParty: true);
            lock (_lock) { _rentals.Remove(r); Save(); _tell.Add((r.Leader, $"LE.trade: {r.Spec.Name}'s time is up; {r.Spec.Name} leaves.")); }
            return;
        }
        if (leader is not { Connection.PlayerSent: true } || leader.LeavingArea || Program.GameLogicOrNull is null) { Dismiss(r, leaveParty: false); return; }
        if (r.Body is not { Closed: false } body || !ReferenceEquals(body.Instance, leader.Instance) || body.PlayerLife == 0)
        {
            bool first = r.Body is null && !r.PartyJoined;
            Dismiss(r, leaveParty: false);
            if (_accounts.FindCharacter(r.Spec.Name) is not { } record) return;
            if (!r.SavePrepared)
            {
                PrepareBotSave(r.Spec, record);
                r.SavePrepared = true;
            }
            r.Stage = "opening the body";
            body = Open(record, record.Name + "_letrade", leader);
            r.Opening = body;
            IReadOnlyList<SharedAura> shared;
            r.Stage = "joining the area";
            try { shared = await Initialize(body, leader, r.Spec, _stop.Token); }
            catch { Close(body); throw; }
            finally { r.Opening = null; }
            if (body.Closed) return; // dismissed while joining (stuck, or the renter left): the next step opens anew
            lock (_lock)
            {
                r.Body = body;
                r.Shared = shared;
                r.ZoneAt = null;
                if (first) _tell.Add((r.Leader, $"LE.trade: {r.Spec.Name} is here and follows you ({r.Spec.Gives})."));
            }
            r.Stage = "joining the party";
            await SyncPartyJoin(r, leader, body);
            return;
        }
        r.Stage = "following";
        if (body.LeavingArea || body.Paused) return;
        EnsurePlayerUpdates(body);
        KeepNear(body, leader, AreaTime(body));
    }

    /// <summary>GameEvents.BeforeEnterMessages: sets PartySize before PopulateArea spawns monsters so every monster in the
    /// new area scales life by party size (+50%/+60%/+80%/+100% per extra member) and retains MaxLifeWithoutParty.</summary>
    public IEnumerable<(string Log, byte[] Message)> OnBeforeEnter(Player player)
    {
        if (!player.HasClient) return [];
        int desired = ExpectedPartySize(player);
        string name = CharacterName(player);
        // Boss clients count only in their boss's arena: put the party size back to bots and real members when leaving it.
        if (_desk.BossClientsIn(player, player.Layout.Id) > 0) { lock (_lock) _bossBoosted.Add(name); player.PartySize = desired; }
        else if (RemoveBoosted(name)) player.PartySize = desired;
        else if (desired > player.PartySize) player.PartySize = desired;
        return [];
    }

    /// <summary>GameEvents.EnterMessages: sends 0x0231 PartyModifiers on entry so the difficulty and MF bonus icons are
    /// always shown right after an area change (even when PartySize was pre-set before Social's Rebind).</summary>
    public IEnumerable<(string Log, byte[] Message)> OnEnter(Player player)
    {
        if (!player.HasClient || player.PartySize <= 1) return [];
        int size = Math.Clamp(player.PartySize, 1, PartyRoster.Capacity);
        int more = size - 1;
        return [($"0x0231 party modifiers: {size} players",
            InstanceSocial.PartyModifiers((ushort)(100 + 100 * more), (byte)size, 0))];
    }

    /// <summary>GameEvents.AreaPopulated: aligns party-scaled monsters' stun and elemental ailment thresholds back to
    /// their solo life pool (MaxLifeWithoutParty).</summary>
    public Task OnAreaPopulated(AreaPopulated area)
    {
        SyncSoloThresholds(area.Player);
        return Task.CompletedTask;
    }

    /// <summary>Tick of a real player (on its area frame): keeps its bots' shared aura zones on their current cells,
    /// keeps dynamically spawned party monsters on solo stun/ailment thresholds, republishes aura/party stats whenever
    /// ReceivedAuras changes (RawStats-only auras do not alter Pools), and delivers chat lines.</summary>
    public async Task Tick(Player player, double seconds)
    {
        if (!player.HasClient) return;
        if (player.PartySize > 1) SyncSoloThresholds(player);
        string name = CharacterName(player);
        List<Rental>? mine = null;
        List<string>? tell = null;
        lock (_lock)
        {
            foreach (var r in _rentals)
                if (r.Leader == name && r.Body is { Closed: false, Connection.PlayerSent: true } b
                    && ReferenceEquals(b.Instance, player.Instance))
                    (mine ??= []).Add(r);
            if (_tell.Count > 0)
            {
                foreach (var t in _tell) if (t.Leader == name) (tell ??= []).Add(t.Text);
                if (tell is not null) _tell.RemoveAll(t => t.Leader == name);
            }
        }
        if (mine is not null)
        {
            double now = AreaTime(player);
            foreach (var r in mine)
            {
                if (r.Body is not { Closed: false } body || !ReferenceEquals(body.Instance, player.Instance)) continue;
                RadiantFaithTick(body, now);
                await SupportTick(r, body, player, now);
                if (r.Shared is not { Count: > 0 } shared) continue;
                var at = body.Walk.Position(now);
                if (r.ZoneAt != at || !ReferenceEquals(body.SharedAuras, shared))
                {
                    r.ZoneAt = at;
                    if (body.Area.Owned) SyncBotAuras(body, shared, at);
                    else if (body.Frames.Running) _ = body.Frames.Run(() => SyncBotAuras(body, shared, at));
                }
            }
        }
        var sig = ReceivedSignature(player);
        var snap = ReceivedSnapshots.GetOrCreateValue(player);
        if (snap.Last != sig)
        {
            snap.Last = sig;
            MarkPlayerStats(player, PlayerStatStep.Subscribers);
            await SendCharacterStats(player, PlayerStatChange.Auras);
        }
        if (tell is not null)
            foreach (var t in tell) await PlayerOf(player).Tell(t);
    }

    /// <summary>A link bot keeps its link on the renter (LinkSkills.StartLink, recast when it ends) and pays for it
    /// (LinkSkillsTick: bots get no PlayerMinions frame of their own). A curse bot steps its Blasphemy curse zones
    /// (EnemyDebuffsTick) where it stands: its zones follow its id, which is in no area grid, so they sit at the point of
    /// the last step.</summary>
    static async Task SupportTick(Rental r, Player body, Player leader, double now)
    {
        if (InTown(body)) return;
        if (r.Spec.Links is { Count: > 0 } links)
        {
            await LinkSkillsTick(body, now);
            if (now >= r.LinkAt && !body.Links.All.Any(l => l.Target == leader.Id))
            {
                r.LinkAt = now + 2;
                var wanted = links.Select(l => l.Id).ToHashSet(StringComparer.Ordinal);
                var skills = SkillsFor(body);
                foreach (var gem in GemSkillEffects(body))
                    if (skills.EffectId(gem.Effect) is { } effect && wanted.Contains(effect))
                    {
                        await StartLink(body, gem.Id, leader.Id);
                        break; // one link per renter: a second would replace the first
                    }
            }
        }
        if (r.Spec.Curses is { Count: > 0 })
        {
            var at = body.Walk.Position(now);
            if (r.CursedAt != at || now >= r.CurseAt)
            {
                (r.CursedAt, r.CurseAt) = (at, now + 0.5);
                await EnemyDebuffsTick(body, now);
            }
        }
    }

    /// <summary>GameEvents.Drops: an MF bot culls the renter's rare and unique kills. Like a culler in a party, its own
    /// Item Rarity and Quantity count instead of the renter's where they are higher (the area's own share cancels out).</summary>
    public void OnDrops(DropRoll roll)
    {
        if (roll.Monster.Rarity is not (MonsterRarity.Rare or MonsterRarity.Unique) || !roll.Player.HasClient) return;
        string name = CharacterName(roll.Player);
        Player? best = null;
        lock (_lock)
            foreach (var r in _rentals)
                if (r.Leader == name && r.Spec.Role == "mf" && r.Body is { Closed: false } b && ReferenceEquals(b.Instance, roll.Player.Instance)
                    && (best is null || LootModifiersOf(b).MonsterIncreasedRarityPct > LootModifiersOf(best).MonsterIncreasedRarityPct))
                    best = b;
        if (best is null) return;
        double rarity = (100.0 + LootModifiersOf(best).MonsterIncreasedRarityPct) / (100.0 + LootModifiersOf(roll.Player).MonsterIncreasedRarityPct);
        double quantity = LootModifiersOf(best).MonsterQuantityFactor / Math.Max(0.01, LootModifiersOf(roll.Player).MonsterQuantityFactor);
        if (rarity > 1) roll.Rarity *= rarity;
        if (quantity > 1) roll.Quantity *= quantity;
    }

    readonly HashSet<string> _bossBoosted = new(StringComparer.Ordinal);
    bool RemoveBoosted(string name) { lock (_lock) return _bossBoosted.Remove(name); }

    int ExpectedPartySize(Player player)
    {
        int fromRoster = PartyRoster.PartyOf(player) is var p and not 0 ? PartyRoster.Size(p) : 1;
        string name = CharacterName(player);
        var now = DateTime.UtcNow;
        int bots = 0;
        lock (_lock)
            foreach (var r in _rentals)
                if (r.Leader == name && r.Until > now) bots++;
        int clients = _desk.BossClientsIn(player, player.Layout.Id);
        return Math.Clamp(Math.Max(fromRoster, 1 + bots) + clients, 1, PartyRoster.Capacity);
    }

    static PartyCompanion CompanionOf(Player body, Spec spec)
    {
        string account = spec.Name + "_letrade";
        byte level = (byte)Math.Clamp(spec.Level, 1, 100);
        return new(account, spec.Name,
            InstanceSocial.KnownPlayer(account, spec.Name, body.Layout.Hash, PackedClass(body),
                body.Character.PortraitFrame, WornPortrait(body), "", level));
    }

    async Task SyncPartyJoin(Rental r, Player leader, Player body)
    {
        string account = r.Spec.Name + "_letrade";
        var companion = CompanionOf(body, r.Spec);
        if (!r.PartyJoined)
        {
            r.PartyJoined = true;
            if (PartyRoster.TryAddCompanion(leader, companion, out uint party))
            {
                r.PartyId = party;
                await PartyRoster.Publish(party);
                return;
            }
            // SSF or full party: still update PartySize directly so 0x0231 difficulty/MF HUD icons and scaling apply.
            await SyncFallbackPartySize(leader);
            return;
        }
        if (r.PartyId != 0 && PartyRoster.ContainsCompanion(r.PartyId, account))
        {
            PartyRoster.UpdateCompanion(r.PartyId, companion);
            await PartyRoster.Publish(r.PartyId);
        }
        else if (r.PartyId == 0)
        {
            await SyncFallbackPartySize(leader);
        }
    }

    Task SyncFallbackPartySize(Player leader)
    {
        if (PartyRoster.PartyOf(leader) != 0) return Task.CompletedTask;
        string name = CharacterName(leader);
        var now = DateTime.UtcNow;
        int bots = 0;
        lock (_lock)
            foreach (var r in _rentals)
                if (r.Leader == name && r.Until > now && r.Body is { Closed: false }) bots++;
        return Program.SetPartySize(leader, Math.Clamp(1 + bots + _desk.BossClientsIn(leader, leader.Layout.Id), 1, PartyRoster.Capacity));
    }

    void LeaveParty(Rental r)
    {
        uint party;
        string account = r.Spec.Name + "_letrade";
        string leaderName = r.Leader;
        lock (_lock)
        {
            party = r.PartyId;
            r.PartyId = 0;
            r.PartyJoined = false;
        }
        if (party != 0)
        {
            if (PartyRoster.RemoveCompanion(party, account))
                _ = PartyRoster.Publish(party);
            return;
        }
        var leader = Program.InGame.Keys.FirstOrDefault(p => p.HasClient && !p.Closed && CharacterName(p) == leaderName);
        if (leader is not null && PartyRoster.PartyOf(leader) == 0)
            _ = SyncFallbackPartySize(leader);
    }

    /// <summary>PoE uses solo monster life for stun and status ailment thresholds even in parties (poewiki: Partying).
    /// LocalExile keeps MaxLifeWithoutParty only for corpse explosions and passes party-scaled MaxLife into HitReaction.TryFlinch
    /// (linear stun threshold) and MonsterAilments.AilmentThresholdOf -> MonsterElementalAilments.Effectiveness (power 0.4,
    /// multiplicative target EffectModifier). Freeze duration is NOT compensated here because BaseSelfFreezeDurationMinusPct is
    /// applied additively after the 3 s base freeze cap (MonsterElementalAilments.cs:406, 705-706) and would overshoot the cap.</summary>
    static void SyncSoloThresholds(Player player)
    {
        if (player.PartySize <= 1 || player.Frames.Area is not { } area) return;
        var state = ThresholdStates.GetOrCreateValue(area);
        if (state.MonstersVersion == area.MonstersVersion) return;
        state.MonstersVersion = area.MonstersVersion;
        foreach (var m in area.Monsters.Values)
        {
            if (m.Dead || !m.Hostile || m.MaxLifeWithoutParty is not uint solo || solo == 0 || solo >= m.MaxLife) continue;
            if (m.TemporaryStats.ContainsKey(SoloThresholdKey)) continue;
            double lifeRatio = m.MaxLife / (double)solo;
            int existingStun = m.Mods.Effects[Stat.StunThresholdPlusPct];
            int existingChill = m.Mods.Effects[Stat.ChillEffectivenessOnSelfPlusPct] + m.Mods.Effects[Stat.ColdAilmentEffectOnSelfPlusPct];
            int existingShock = m.Mods.Effects[Stat.ShockedEffectOnSelfPlusPct] + m.Mods.Effects[Stat.LightningAilmentEffectOnSelfPlusPct];
            int stunDelta = (int)Math.Round((solo / (double)m.MaxLife - 1.0) * (100.0 + existingStun));
            double ailmentFactor = Math.Pow(lifeRatio, 0.4) - 1.0;
            int chillDelta = (int)Math.Round(ailmentFactor * (100.0 + existingChill));
            int shockDelta = (int)Math.Round(ailmentFactor * (100.0 + existingShock));
            m.SetTemporaryStats(SoloThresholdKey, new Dictionary<uint, int>
            {
                [Stat.StunThresholdPlusPct] = stunDelta,
                [Stat.ChillEffectivenessOnSelfPlusPct] = chillDelta,
                [Stat.ShockedEffectOnSelfPlusPct] = shockDelta,
            });
        }
    }

    /// <summary>Uses LocalExile's live SharedAuras (computed by RefreshPeerScale from the bot's real tree, ascendancy,
    /// masteries, equipment, jewels and socketed gems) with a minimum follow-radius clamp. Only if an advertised aura
    /// could not fit reservation outside towns (or for legacy pre-build rentals) is that single aura supplemented using
    /// the bot's live Pools.AuraEffectPct (never a hardcoded value for build-backed bots).</summary>
    IReadOnlyList<SharedAura> FinalizeSharedAuras(Player body, Spec spec)
    {
        if (InTown(body)) return [];
        var live = body.SharedAuras ?? [];
        var shared = new List<SharedAura>(Math.Max(live.Count, spec.Auras.Count));
        var present = new HashSet<string>(StringComparer.Ordinal);
        foreach (var a in live)
        {
            shared.Add(a with { Radius = Math.Max(MinAuraRadius, a.Radius) });
            present.Add(AuraCatalog.Family(a.Aura.EffectId));
        }

        bool hasBuild = spec.Equipment is { Count: > 0 };
        var skills = SkillsFor(body);
        ushort nextSkillId = (ushort)Math.Max((int)SkillCatalog.FirstSkillId,
            shared.Select(s => (int)s.Aura.SkillId).DefaultIfEmpty(SkillCatalog.FirstSkillId - 0x40).Max() + 0x40);
        foreach (var aura in spec.Auras)
        {
            if (present.Contains(AuraCatalog.Family(aura.Id))) continue;
            int effect = AuraCatalog.Supported(aura.Id) && AuraCatalog.Shared(aura.Id) ? skills.EffectRow(aura.Id) : -1;
            if (effect < 0) { _mod.Log($"aura bot {spec.Name}: {aura.Id} is not a shared aura the server models"); continue; }
            int effectPct = hasBuild ? body.Pools.AuraEffectPct : spec.AuraEffect;
            if (hasBuild)
                _mod.Log($"aura bot {spec.Name}: {aura.Id} not admitted by live reservation ({live.Count}/{spec.Auras.Count}); supplementing with live AuraEffect={effectPct}%");
            int gemLevel = Math.Max(1, aura.Level);
            var record = new AuraCatalog.Aura(
                SkillId: nextSkillId,
                Effect: effect,
                EffectId: aura.Id,
                Name: aura.Id,
                Buff: 0,
                BuffRow: AuraCatalog.BuffRow(aura.Id),
                ManaFlat: 0,
                ManaPercent: 0,
                Level: gemLevel,
                SupportEffectPct: 0);
            int radius = Math.Max(MinAuraRadius, AuraRadius.Of(record, body.Pools.AuraAreaPct, skills, Stats));
            shared.Add(new SharedAura(record, radius, effectPct));
            present.Add(AuraCatalog.Family(aura.Id));
            nextSkillId += 0x40;
        }
        return shared;
    }

    static void SyncBotAuras(Player body, IReadOnlyList<SharedAura> shared, (int X, int Y) at)
    {
        if (body.Closed || !body.Area.Owned) return;
        body.SharedAuras = shared;
        // Bot bodies are not in frames.Players() (thus never in area.Grid), so pin each zone to At with Follows = null
        // and move At as the bot walks.
        SyncZones(body, body.Id, ZoneKind.SharedAuras,
            shared.Select(a => ((uint)a.Aura.SkillId, a.Radius, at)),
            new(ReachesAlliesBut(body, body.Id), Follows: null, Changed: id =>
            {
                if (AreaPlayer(body, id.Value) is { } ally) PresentNearby(ally);
            }));
    }

    static (int Count, ulong Digest) ReceivedSignature(Player player)
    {
        ulong acc = 0;
        int count = 0;
        foreach (var ((peer, skill), aura) in player.ReceivedAuras)
        {
            count++;
            ulong h = 14695981039346656037UL;
            h = (h ^ peer) * 1099511628211UL;
            h = (h ^ skill) * 1099511628211UL;
            h = (h ^ (uint)aura.Effect) * 1099511628211UL;
            h = (h ^ (uint)aura.Level) * 1099511628211UL;
            h = (h ^ (uint)(aura.ExternalEffectPct ?? 0)) * 1099511628211UL;
            acc ^= h;
        }
        return (count, acc);
    }

    void Dismiss(Rental r, bool leaveParty = false)
    {
        Player? body;
        lock (_lock)
        {
            body = r.Body;
            r.Body = null;
            r.ZoneAt = null;
        }
        if (body is not null) Close(body);
        if (r.Opening is { } opening) Close(opening);
        if (leaveParty) LeaveParty(r);
    }

    public void Dispose()
    {
        _stop.Cancel();
        List<Rental> all;
        lock (_lock) all = [.. _rentals];
        foreach (var r in all) Dismiss(r, leaveParty: true);
    }

    // ---- The body (adapted from playerbots, see the summary) ----

    const ushort MoveSkillId = 0x2909;
    const double Leash = 60;
    sealed class Plan { public bool Following, Prepared; public double RepathAt, FarSince = double.NaN; public (int X, int Y) LeaderAt, LeaderGoal; }
    static readonly System.Runtime.CompilerServices.ConditionalWeakTable<Player, Plan> Plans = new();
    static Plan PlanOf(Player p) => Plans.GetValue(p, _ => new());

    /// <summary>A bot's player in its leader's instance: driven by the server, earning its account nothing, not found by name.</summary>
    static Player Open(AccountCharacter character, string account, Player leader)
    {
        var player = new Player(leader.Layout, 0, leader.Seed)
        {
            Character = { Name = character.Name, Id = character.Id, Account = account, League = character.League, ClassRow = Program.Skills.RowOfClass((int)character.Class), LastTown = leader.Character.LastTown },
            Pools = CharacterStats.For(Program.Skills.ClassFor(Program.Skills.RowOfClass((int)character.Class)), character.Level),
            Instance = leader.Instance,
            InstanceNumber = leader.InstanceNumber,
        };
        Program.DriveByServer(player, character.Name!);
        player.Connection.LockstepClient = false;
        return player;
    }

    async Task<IReadOnlyList<SharedAura>> Initialize(Player player, Player leader, Spec spec, CancellationToken stop)
    {
        RegisterVitalsAdmission(player);
        PrepareCharacterForArea(player, player.Pools.Level);
        InitializeCharacterVitals(player);
        if (spec.Mtx is { Count: > 0 } mtx)
            player.Character.WornCosmetics = ResolveMtx(mtx);
        player.Character.PortraitFrame = WornFrame(player);
        if (!InTown(player))
        {
            ReconcileOwnAuras(player, validateSkills: true);
            _ = CharacterStatSources(player);
            RadiantFaithTick(player, AreaTime(player));
        }
        PlanOf(player).Prepared = true;
        var at = FollowPoint(player, leader, arrival: true, AreaTime(player));
        player.Walk.Teleport(at.X, at.Y, AreaTime(player));
        player.PeerType = InstanceEntities.ObjectTypeHash(SkillsFor(player).ClassFor(player.Character.ClassRow).ObjectType);
        var raw = PlayerForCreation(player);
        player.ClientSkillIds = [.. raw.Skills!.Select(s => s.Id)];
        player.PeerTemplate = raw.FitSkillList().Fitted with { GridX = at.X, GridY = at.Y };
        player.Connection.PlayerSent = player.Connection.PlayerObjectCreated = true;
        Program.InGame[player] = 0;
        global::HotReload.Register(player);
        Task<IReadOnlyList<SharedAura>> Join() => JoinArea(player, spec, at);
        return player.Frames.Running ? await player.Frames.Run(Join).WaitAsync(stop) : await Join();
    }

    async Task<IReadOnlyList<SharedAura>> JoinArea(Player player, Spec spec, (int X, int Y) at)
    {
        if (player.Closed) return [];
        await PopulateArea(player);
        if (player.Closed) return [];
        PublishPlayerPose(player);
        var shared = FinalizeSharedAuras(player, spec);
        if (shared.Count > 0)
        {
            if (player.Area.Owned) SyncBotAuras(player, shared, at);
            else if (player.Frames.Running) await player.Frames.Run(() => SyncBotAuras(player, shared, at));
        }
        // The clients already past their first frame create it now; the others get it with their own join.
        if (player.Frames.Running && player.Instance.PlayersExcept(player.Id).Any(p => p.HasClient && !p.Frames.WaitingFirstFrame(p)))
        {
            try { Program.Joining?.Invoke(player); }
            finally { player.Area.Delta.RemoveViewer(player); }
        }
        EnsurePlayerUpdates(player);
        return shared;
    }

    /// <summary>Ends a bot's player as a connection ends: out of the game and its instance, saved after its last update.</summary>
    static void Close(Player player)
    {
        if (player.Closed) return;
        var updates = player.PlayerUpdatesState is PlayerUpdatesState state ? state.Completion : Task.CompletedTask;
        player.Closed = true;
        player.SharedAuras = [];
        RadiantFaithLeaving(player);
        Program.GameLogicOrNull?.Closing(player);
        Program.InGame.TryRemove(player, out _);
        player.Instance.RemovePlayer(player.Id);
        _ = Finish();

        async Task Finish()
        {
            if (player.Frames.Running)
            {
                // Only the removals, not PlayerLeaving: modules would take the bot for a member who left.
                try { await player.Frames.Run(() => RemoveObjects(player)); }
                catch (Exception) { }
            }
            player.Frames.Detach(player);
            try { await updates; } catch (OperationCanceledException) { }
            Program.GameLogicOrNull?.Save(player, prepared: PlanOf(player).Prepared);
            Program.GameLogicOrNull?.Left(player);
        }
    }

    // shortcut: Core's link end on leave is internal; reflection until LocalExile makes it public or adds a mod hook.
    static readonly System.Reflection.MethodInfo? EndLinks = typeof(global::Game).GetMethod("EndOutgoingPlayerLinksOnLeave",
        System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static);

    static void RemoveObjects(Player player)
    {
        if (!player.Area.Owned) return;
        player.SharedAuras = [];
        DropZones(player, player.Id, ZoneKind.SharedAuras);
        // Its link on the renter ends: Core does that on PlayerLeaving, which the bot never raises (see Close).
        if (player.Links.Count > 0) EndLinks?.Invoke(null, [player, "aura bot left"]);
        DropZones(player, player.Id, ZoneKind.EnemyAuras);
        foreach (var ally in player.Frames.Players()) PresentNearby(ally);
        foreach (uint id in player.MinionOrigins.Keys.Prepend(player.Id))
        {
            var remove = InstanceProtocol.RemoveObject(id);
            BinaryPrimitives.WriteUInt32BigEndian(remove.AsSpan(6), uint.MaxValue);
            Program.ToArea(player, remove, $"0x02bd aura bot object 0x{id:x} leaves the area", except: player);
        }
    }

    /// <summary>A cell beside the leader: ahead while they walk, behind while they stand, reachable on foot.</summary>
    static (int X, int Y) FollowPoint(Player player, Player leader, bool arrival, double now)
    {
        var origin = leader.Walk.Position(now);
        var destination = leader.Walk.Destination;
        double dx = destination.X - origin.X, dy = destination.Y - origin.Y;
        if (!leader.Walk.Moving(now) && arrival)
        {
            var entry = player.Layout.AreaTransitions.Select(p => p.Transition).OrderBy(t => Dist(origin, (t.GridX, t.GridY))).FirstOrDefault();
            if (entry is not null && Dist(origin, (entry.GridX, entry.GridY)) < 50) (dx, dy) = (origin.X - entry.GridX, origin.Y - entry.GridY);
        }
        bool forward = arrival || leader.Walk.Moving(now);
        double heading = Math.Atan2(dy, dx) + (forward ? 0 : Math.PI);
        double side = (player.Id % 5 - 2.0) * .22;
        var bodies = player.Blockers;
        bool Floor(int x, int y) => x >= 0 && y >= 0 && x < player.Layout.GridW && y < player.Layout.GridH
            && player.Layout.WalkableFor(x, y, 2) && !player.Barrier.Contains((x, y));
        foreach (int radius in forward ? new[] { 30, 24, 18 } : new[] { 16, 22, 12 })
            foreach (double turn in new[] { 0.0, .5, -.5, 1.0, -1.0, 1.5, -1.5, Math.PI })
            {
                double angle = heading + side + turn;
                var at = (X: origin.X + (int)Math.Round(Math.Cos(angle) * radius), Y: origin.Y + (int)Math.Round(Math.Sin(angle) * radius));
                if (!Floor(at.X, at.Y) || ClientPathfinder.ObjectBlocks(bodies, at.X, at.Y, 3, 6)) continue;
                var path = ClientPathfinder.FindPath(origin, at, Floor, player.Layout.GridW, player.Layout.GridH, [], 2);
                if (path.Count > 1 && path[^1] == at) return at;
            }
        return origin;
    }

    /// <summary>The follow step: a teleport back when far behind for long, else a walk to a cell beside the leader.</summary>
    static void KeepNear(Player player, Player leader, double now)
    {
        var plan = PlanOf(player);
        var here = player.Walk.Position(now);
        var follow = leader.Walk.Position(now);
        double distance = Dist(here, follow);
        if (distance > Leash && double.IsNaN(plan.FarSince)) plan.FarSince = now;
        if (distance <= Leash) plan.FarSince = double.NaN;
        if (distance > 100 || distance > Leash && now - plan.FarSince >= 1.25)
        {
            var at = FollowPoint(player, leader, arrival: false, now);
            Interlocked.Increment(ref player.ActionCount);
            Interlocked.Increment(ref player.ChannelGeneration);
            player.ChannelSkill = 0;
            player.Walk.Teleport(at.X, at.Y, now);
            plan.Following = false;
            plan.FarSince = double.NaN;
            Publish(player, InstanceProtocol.Teleport(player.Id, at.X, at.Y, 0x7fffffff), $"0x01b7 aura bot teleport to ({at.X}, {at.Y})");
            return;
        }
        bool moving = leader.Walk.Moving(now);
        if (plan.Following && !moving && distance <= 30) plan.Following = false;
        if (moving || distance > Leash) plan.Following = true;
        if (!plan.Following) return;
        if (now >= plan.RepathAt && (!player.Walk.Moving(now) || Dist(plan.LeaderAt, follow) >= 12 || Dist(plan.LeaderGoal, leader.Walk.Destination) >= 12))
        {
            Move(player, FollowPoint(player, leader, arrival: false, now), now);
            plan.LeaderAt = follow;
            plan.LeaderGoal = leader.Walk.Destination;
            plan.RepathAt = now + .75;
        }
    }

    static void Move(Player player, (int X, int Y) at, double now)
    {
        if (player.Walk.Moving(now) && Dist(player.Walk.Destination, at) < 6) return;
        if (Dist(player.Walk.Position(now), at) < 3) return;
        Interlocked.Increment(ref player.ActionCount);
        Interlocked.Increment(ref player.ChannelGeneration);
        player.ChannelSkill = 0;
        var from = player.Walk.Order(at.X, at.Y, now);
        Publish(player, InstanceProtocol.ActionStarted(player.Id, from.X, from.Y, at.X, at.Y, MoveSkillId, 0xffff, 0x0408), $"0x01ab aura bot move to ({at.X}, {at.Y})");
    }

    // A bot's record for the others of its area: posted to the area's frame from the loop.
    static void Publish(Player player, byte[] bytes, string log)
    {
        if (!player.Frames.Running) return;
        if (player.Area.Owned) Add();
        else _ = player.Frames.Run(Add);
        void Add() { if (!player.Closed && player.Area.Owned) Program.ToArea(player, bytes, log, except: player); }
    }

    // ---- The rentals file ----

    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() } };
    sealed record Saved(string Leader, Spec Spec, DateTime Until);

    static List<Rental> Load()
    {
        try
        {
            if (!File.Exists(File_)) return [];
            return [.. (JsonSerializer.Deserialize<List<Saved>>(File.ReadAllText(File_), Json) ?? [])
                .Where(s => s.Until > DateTime.UtcNow).Select(s => new Rental { Leader = s.Leader, Spec = s.Spec, Until = s.Until })];
        }
        catch (Exception e) when (e is IOException or JsonException or UnauthorizedAccessException) { return []; }
    }

    void Save()
    {
        try
        {
            string temporary = File_ + ".tmp";
            File.WriteAllText(temporary, JsonSerializer.Serialize(_rentals.Select(r => new Saved(r.Leader, r.Spec, r.Until)), Json));
            File.Move(temporary, File_, overwrite: true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { _mod.Log($"{File_}: {e.Message}"); }
    }
}
