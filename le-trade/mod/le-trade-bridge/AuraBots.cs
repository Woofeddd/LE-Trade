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
/// LE.trade's aura bots: a rented bot is a character the server drives (Program.DriveByServer), spawned beside its renter
/// and following them into every area for the rental's minutes. It never fights: no orders, no skills used, it only walks
/// after the renter. Its auras are shared through LocalExile's native SharedAuras / ZoneKind.SharedAuras pipeline so the
/// renter receives full AuraCatalog.Bonus + RawStats + ResistanceStats + Watcher's Eye effects and top-left buff bar icons
/// (AreaBuffs / 0x01c1) while in range outside towns; allies and minions also benefit.
/// Rented bots also join the renter's party via Social's PartyRoster (showing them in the party panel together with the
/// native 0x0231 extra-difficulty and MF/loot bonus icons), scale newly spawned monsters' life (+50%/+60%/+80%/+100% per
/// extra member across 2-6 players while preserving solo-life stun and elemental ailment thresholds), and grant nearby party
/// currency (via LocalExile's PartyCurrency), item quantity/rarity (GameEvents.Drops), and flask charge gains (GameEvents.Stats).
/// Paid at once from the renter's personal stash: Chaos Orbs, else whole Divine Orbs with the change in Chaos to the
/// Earnings. Rentals are kept in data/mods/le-trade-bridge/aura-bots.json and outlast a Gateway restart (the clock runs on).
///
/// The body (Open, Close, joining the area, the follow step) is adapted from LocalExile-Mods' playerbots mod
/// (mods/playerbots/Server/BotBody.cs, BotPlay.cs, BotFollowing.cs; Apache License 2.0, nikolos89 and LocalExile), cut
/// down to following. Like its director, the bodies run on a loop of their own every 100 ms, not on a player's frame.
/// </summary>
sealed class AuraBots : IDisposable
{
    public const int MaxPerPlayer = 2;
    const int MinAuraRadius = 80;
    const double PartyDropRange = 130;
    const int FlaskChargesPctPerBot = 20;
    const string SoloThresholdKey = "letrade:party_solo";
    // Nearby party IIQ / IIR multipliers by extra nearby party members (0..5 -> 1..6 players; poewiki / poedb).
    // LocalExile's Game.PartyCurrency adds +23% currency per extra player on top of the roll.
    static readonly double[] PartyQuantityTable = [1.0, 1.27, 1.51, 1.73, 1.93, 2.12];
    static readonly double[] PartyRarityTable = [1.0, 1.17, 1.31, 1.44, 1.55, 1.65];
    static readonly string File_ = Path.Combine("data", "mods", "le-trade-bridge", "aura-bots.json");
    const string AccountMark = "LeTradeAuraBot:";

    public sealed record Aura(string Id, int Level);
    public sealed record Spec(string Name, CharacterClass Class, int Level, List<Aura> Auras, int AuraEffect);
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

    /// <summary>The "aurabot" request: <c>{account, bot: {name, class, level, auras: [{id, level}], auraEffect}, minutes,
    /// priceChaos, divineChaos}</c>. Pays from the stash and puts the bot beside the account's character in game.</summary>
    public (bool Ok, string Message, JsonObject? Data) Rent(JsonObject request)
    {
        string account = (string?)request["account"] ?? "";
        Spec? spec;
        try { spec = request["bot"]?.Deserialize<Spec>(Json); }
        catch (JsonException e) { return (false, $"bot: {e.Message}", null); }
        int minutes = (int?)request["minutes"] ?? 30, price = (int?)request["priceChaos"] ?? 0, divine = (int?)request["divineChaos"] ?? 0;
        if (account.Length == 0 || spec is null || spec.Name.Length == 0 || spec.Auras is not { Count: > 0 } || minutes <= 0 || price <= 0 || divine <= 0)
            return (false, "account, bot, minutes, priceChaos and divineChaos are required", null);
        if (ServiceDesk.Online(account) is not { } leader) return (false, "Log in with a character of that account first: the bot joins you in game.", null);
        string name = CharacterName(leader);
        lock (_lock)
        {
            if (_rentals.Any(r => r.Spec.Name == spec.Name)) return (false, $"{spec.Name} is with another player right now.", null);
            if (_rentals.Count(r => r.Leader == name) >= MaxPerPlayer) return (false, $"You already have {MaxPerPlayer} bots.", null);
        }
        try { CharacterOf(spec); }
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
        lock (_lock) { _rentals.Add(new Rental { Leader = name, Spec = spec, Until = until }); Save(); }
        _mod.Log($"aura bot {spec.Name} rented by {name} for {minutes} min, paid {paidWith}");
        return (true, $"{spec.Name} joins you for {minutes} minutes (paid {paidWith}).", new JsonObject { ["until"] = until.ToString("O") });
    }

    uint Hash(string currency) => InstanceEntities.ObjectTypeHash(_notes.MetadataOf(currency) ?? throw new InvalidOperationException($"no {currency}"));

    /// <summary>The bot's character in the save database, made once on an account no one can log in to (its password hash
    /// is a mark, as PlayerBots' accounts). It wears nothing: it is there to be seen and to give its auras.</summary>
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

    // ---- The bodies' loop ----

    async Task Loop()
    {
        while (!_stop.IsCancellationRequested)
        {
            List<Rental> all;
            lock (_lock) all = [.. _rentals];
            foreach (var r in all)
            {
                try { await Step(r); }
                catch (Exception e) when (e is not OperationCanceledException) { _mod.Log($"aura bot {r.Spec.Name}: {e.Message}"); Dismiss(r); }
            }
            try { await Task.Delay(100, _stop.Token).ConfigureAwait(false); }
            catch (OperationCanceledException) { return; }
        }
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
            var shared = r.Shared ??= BuildSharedAuras(leader, r.Spec);
            body = Open(record, record.Name + "_letrade", leader);
            try { await Initialize(body, leader, shared, _stop.Token); }
            catch { Close(body); throw; }
            lock (_lock)
            {
                r.Body = body;
                r.ZoneAt = null;
                if (first) _tell.Add((r.Leader, $"LE.trade: {r.Spec.Name} is here and follows you ({string.Join(", ", r.Spec.Auras.Select(a => a.Id))})."));
            }
            await SyncPartyJoin(r, leader, body);
            return;
        }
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
        if (desired > player.PartySize) player.PartySize = desired;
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

    /// <summary>GameEvents.Drops: scales item quantity and item rarity for nearby rented party bots (poewiki / poedb
    /// party bonus; LocalExile's PartyCurrency separately adds +23% currency per extra player).</summary>
    public void OnDrops(DropRoll roll)
    {
        var player = roll.Player;
        if (!player.HasClient) return;
        int nearby = CountNearbyBots(player, (roll.Monster.X, roll.Monster.Y), PartyDropRange);
        if (nearby <= 0) return;
        int extra = Math.Clamp(nearby, 0, PartyQuantityTable.Length - 1);
        roll.Quantity *= PartyQuantityTable[extra];
        roll.Rarity *= PartyRarityTable[extra];
    }

    /// <summary>GameEvents.Stats: nearby rented aura bots grant increased Flask Charges gained (+20% per bot outside towns).</summary>
    public void AddPartyStats(StatSheet sheet)
    {
        var player = sheet.Player;
        if (!player.HasClient || InTown(player)) return;
        int bots = CountActiveBotsInArea(player);
        if (bots > 0) sheet.Add(Stat.FlaskChargesGainedPlusPct, bots * FlaskChargesPctPerBot);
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
                if (r.Leader == name && r.Shared is { Count: > 0 } && r.Body is { Closed: false, Connection.PlayerSent: true } b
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
                if (r.Body is not { Closed: false } body || r.Shared is not { Count: > 0 } shared || !ReferenceEquals(body.Instance, player.Instance)) continue;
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

    int ExpectedPartySize(Player player)
    {
        int fromRoster = PartyRoster.PartyOf(player) is var p and not 0 ? PartyRoster.Size(p) : 1;
        string name = CharacterName(player);
        var now = DateTime.UtcNow;
        int bots = 0;
        lock (_lock)
            foreach (var r in _rentals)
                if (r.Leader == name && r.Until > now) bots++;
        return Math.Clamp(Math.Max(fromRoster, 1 + bots), 1, PartyRoster.Capacity);
    }

    int CountActiveBotsInArea(Player player)
    {
        string name = CharacterName(player);
        int count = 0;
        lock (_lock)
            foreach (var r in _rentals)
                if (r.Leader == name && r.Body is { Closed: false, Connection.PlayerSent: true } body
                    && ReferenceEquals(body.Instance, player.Instance))
                    count++;
        return count;
    }

    int CountNearbyBots(Player player, (int X, int Y) monsterAt, double range)
    {
        string name = CharacterName(player);
        double now = AreaTime(player);
        var playerAt = player.Walk.Position(now);
        int count = 0;
        lock (_lock)
            foreach (var r in _rentals)
            {
                if (r.Leader != name || r.Body is not { Closed: false, Connection.PlayerSent: true } body
                    || !ReferenceEquals(body.Instance, player.Instance)) continue;
                var botAt = body.Walk.Position(now);
                if (Dist(botAt, monsterAt) <= range || Dist(botAt, playerAt) <= range) count++;
            }
        return count;
    }

    static PartyCompanion CompanionOf(Player body, Spec spec)
    {
        string account = spec.Name + "_letrade";
        byte level = (byte)Math.Clamp(spec.Level, 1, 100);
        return new(account, spec.Name,
            InstanceSocial.KnownPlayer(account, spec.Name, body.Layout.Hash, PackedClass(body), 0, 0, "", level));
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
        return Program.SetPartySize(leader, Math.Clamp(1 + bots, 1, PartyRoster.Capacity));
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
            int freezeMinusDelta = -(int)Math.Round((lifeRatio - 1.0) * 100.0);
            m.SetTemporaryStats(SoloThresholdKey, new Dictionary<uint, int>
            {
                [Stat.StunThresholdPlusPct] = stunDelta,
                [Stat.ChillEffectivenessOnSelfPlusPct] = chillDelta,
                [Stat.ShockedEffectOnSelfPlusPct] = shockDelta,
                [Stat.BaseSelfFreezeDurationMinusPct] = freezeMinusDelta,
            });
        }
    }

    /// <summary>The bot's shared auras at the gem level its character level supports, scaled by the bot's increased aura effect.</summary>
    IReadOnlyList<SharedAura> BuildSharedAuras(Player player, Spec spec)
    {
        var skills = SkillsFor(player);
        var shared = new List<SharedAura>(spec.Auras.Count);
        ushort skillId = SkillCatalog.FirstSkillId;
        foreach (var aura in spec.Auras)
        {
            int effect = AuraCatalog.Supported(aura.Id) && AuraCatalog.Shared(aura.Id) ? skills.EffectRow(aura.Id) : -1;
            if (effect < 0) { _mod.Log($"aura bot {spec.Name}: {aura.Id} is not a shared aura the server models"); continue; }
            int gemLevel = skills.MaxLevelAt(effect, aura.Level);
            var record = new AuraCatalog.Aura(
                SkillId: skillId,
                Effect: effect,
                EffectId: aura.Id,
                Name: aura.Id,
                Buff: 0,
                BuffRow: AuraCatalog.BuffRow(aura.Id),
                ManaFlat: 0,
                ManaPercent: 0,
                Level: gemLevel,
                SupportEffectPct: spec.AuraEffect);
            int radius = Math.Max(MinAuraRadius, AuraRadius.Of(record, 0, skills, Stats));
            shared.Add(new SharedAura(record, radius, spec.AuraEffect));
            skillId += 0x40;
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

    static async Task Initialize(Player player, Player leader, IReadOnlyList<SharedAura> shared, CancellationToken stop)
    {
        RegisterVitalsAdmission(player);
        PrepareCharacterForArea(player, player.Pools.Level);
        InitializeCharacterVitals(player);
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
        Task Join() => JoinArea(player, shared, at);
        if (player.Frames.Running) await player.Frames.Run(Join).WaitAsync(stop);
        else await Join();
    }

    static async Task JoinArea(Player player, IReadOnlyList<SharedAura> shared, (int X, int Y) at)
    {
        if (player.Closed) return;
        await PopulateArea(player);
        if (player.Closed) return;
        PublishPlayerPose(player);
        if (player.Area.Owned) SyncBotAuras(player, shared, at);
        else if (player.Frames.Running) await player.Frames.Run(() => SyncBotAuras(player, shared, at));
        // The clients already past their first frame create it now; the others get it with their own join.
        if (player.Frames.Running && player.Instance.PlayersExcept(player.Id).Any(p => p.HasClient && !p.Frames.WaitingFirstFrame(p)))
        {
            try { Program.Joining?.Invoke(player); }
            finally { player.Area.Delta.RemoveViewer(player); }
        }
        EnsurePlayerUpdates(player);
    }

    /// <summary>Ends a bot's player as a connection ends: out of the game and its instance, saved after its last update.</summary>
    static void Close(Player player)
    {
        if (player.Closed) return;
        var updates = player.PlayerUpdatesState is PlayerUpdatesState state ? state.Completion : Task.CompletedTask;
        player.Closed = true;
        player.SharedAuras = [];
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

    static void RemoveObjects(Player player)
    {
        if (!player.Area.Owned) return;
        player.SharedAuras = [];
        DropZones(player, player.Id, ZoneKind.SharedAuras);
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
