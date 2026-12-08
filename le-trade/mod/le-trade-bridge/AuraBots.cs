using System.Buffers.Binary;
using System.Text.Json;
using System.Text.Json.Nodes;
using GameServer.Core.Accounts;
using GameServer.Core.Protocol.Instance;
using GameServer.Core.World;
using GameServer.Modding;
using GameServer.Storage;
using AccountCharacter = GameServer.Core.Accounts.Character;

namespace LeTrade.Bridge;

/// <summary>
/// LE.trade's aura bots: a rented bot is a character the server drives (Program.DriveByServer), spawned beside its renter
/// and following them into every area for the rental's minutes. It never fights: no orders, no skills used, it only walks
/// after the renter. Its auras are stats on the renter (GameEvents.Stats: what an aura of that gem level gives as a
/// minion's aura, PlayerMinions.AuraStatsAt, times the bot's increased aura effect) while it stands in the renter's area.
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
        public IReadOnlyList<(uint Key, int Value)>? Stats;
    }

    readonly IModContext _mod;
    readonly ServiceDesk _desk;
    readonly MerchantSales _sales;
    readonly PriceNotes _notes;
    readonly Lock _lock = new();
    readonly List<Rental> _rentals = Load();
    readonly SqliteAccountStore _accounts = new(Saves.Db);
    /// <summary>Renters whose stats must be built again (a bot came or went), on their own tick.</summary>
    readonly HashSet<string> _restat = new(StringComparer.OrdinalIgnoreCase);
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
            Dismiss(r);
            lock (_lock) { _rentals.Remove(r); Save(); _restat.Add(r.Leader); _tell.Add((r.Leader, $"LE.trade: {r.Spec.Name}'s time is up; {r.Spec.Name} leaves.")); }
            return;
        }
        if (leader is not { Connection.PlayerSent: true } || leader.LeavingArea || Program.GameLogicOrNull is null) { Dismiss(r); return; }
        if (r.Body is not { Closed: false } body || !ReferenceEquals(body.Instance, leader.Instance) || body.PlayerLife == 0)
        {
            bool first = r.Body is null;
            Dismiss(r);
            if (_accounts.FindCharacter(r.Spec.Name) is not { } record) return;
            body = Open(record, record.Name + "_letrade", leader);
            r.Body = body;
            await Initialize(body, leader, _stop.Token);
            r.Stats ??= StatsOf(leader, r.Spec);
            lock (_lock) { _restat.Add(r.Leader); if (first) _tell.Add((r.Leader, $"LE.trade: {r.Spec.Name} is here and follows you ({string.Join(", ", r.Spec.Auras.Select(a => a.Id))}).")); }
            return;
        }
        if (body.LeavingArea || body.Paused) return;
        EnsurePlayerUpdates(body);
        KeepNear(body, leader, AreaTime(body));
    }

    /// <summary>Tick of a real player (on its frame): stats built again when a bot came or went, and what to tell it.</summary>
    public async Task Tick(Player player, double seconds)
    {
        if (!player.HasClient) return;
        string name = CharacterName(player);
        bool restat;
        List<string> tell;
        lock (_lock)
        {
            restat = _restat.Remove(name);
            tell = [.. _tell.Where(t => t.Leader == name).Select(t => t.Text)];
            _tell.RemoveAll(t => t.Leader == name);
        }
        if (restat) await SendCharacterStats(player, PlayerStatChange.Build);
        foreach (var t in tell) await PlayerOf(player).Tell(t);
    }

    /// <summary>GameEvents.Stats: each bot in the renter's area adds its auras.</summary>
    public void AddStats(StatSheet sheet)
    {
        var player = sheet.Player;
        if (!player.HasClient) return;
        string name = CharacterName(player);
        lock (_lock)
            foreach (var r in _rentals)
                if (r.Leader == name && r.Stats is { } stats && r.Body is { Closed: false } body && ReferenceEquals(body.Instance, player.Instance))
                    foreach (var (k, v) in stats) sheet.Add(k, v);
    }

    /// <summary>The bot's auras as raw stats: what each gives at its gem level as a minion's aura, times the bot's increased
    /// aura effect.</summary>
    IReadOnlyList<(uint Key, int Value)> StatsOf(Player player, Spec spec)
    {
        var skills = SkillsFor(player);
        var sum = new Dictionary<uint, long>();
        foreach (var aura in spec.Auras)
        {
            int effect = AuraCatalog.Supported(aura.Id) ? skills.EffectRow(aura.Id) : -1;
            if (effect < 0) { _mod.Log($"aura bot {spec.Name}: {aura.Id} is not an aura the server models"); continue; }
            foreach (var (k, v) in PlayerMinions.AuraStatsAt(skills, Stats, effect, aura.Id, aura.Level))
                sum[k] = sum.GetValueOrDefault(k) + v * (100L + spec.AuraEffect) / 100;
        }
        return [.. sum.Select(s => (s.Key, (int)Math.Clamp(s.Value, int.MinValue, int.MaxValue)))];
    }

    void Dismiss(Rental r)
    {
        if (r.Body is { } body) Close(body);
        r.Body = null;
    }

    public void Dispose()
    {
        _stop.Cancel();
        lock (_lock) foreach (var r in _rentals) Dismiss(r);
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

    static async Task Initialize(Player player, Player leader, CancellationToken stop)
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
        Task Join() => JoinArea(player);
        if (player.Frames.Running) await player.Frames.Run(Join).WaitAsync(stop);
        else await Join();
    }

    static async Task JoinArea(Player player)
    {
        if (player.Closed) return;
        await PopulateArea(player);
        if (player.Closed) return;
        PublishPlayerPose(player);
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
            PublishPlayerPose(player);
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
        PublishPlayerPose(player);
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
