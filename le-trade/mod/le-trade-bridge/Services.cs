using System.Collections.Concurrent;
using System.Text.Json.Nodes;
using GameServer.Core.Protocol.Instance;
using GameServer.Modding;

namespace LeTrade.Bridge;

/// <summary>
/// LE.trade's Services in game: hand-ins for Wanted requests and crafting jobs (an item, or a stack amount, leaves the
/// personal stash or the main inventory), the rewards (Faustus's Merchant Tab Earnings, as a sale's price), and boss-kill
/// jobs (armed while the boss lives in the player's area; the kill pays, a death or leaving the area fails the job).
/// The stash and the bag change on the request thread (their own locks keep them consistent); what the client must see
/// goes out on that character's own tick.
/// </summary>
sealed class ServiceDesk(IModContext mod, MerchantSales sales, PriceNotes notes)
{
    readonly ConcurrentDictionary<string, ConcurrentQueue<Func<Player, Task>>> _later = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>An accepted boss job: the varieties whose kill fulfils it, the reward, and where its fight started.</summary>
    sealed class BossJob
    {
        public required string Id, Boss, Account, League;
        /// <summary>Varieties whose kill pays it, and those whose presence in the area starts the fight.</summary>
        public required HashSet<string> Varieties, Arm;
        /// <summary>The boss's arena (area ids): there the client counts as a party member (more monster life).</summary>
        public required HashSet<string> Areas;
        public required JsonNode? Reward;
        /// <summary>Uber: only a kill in an Uber run pays (the Uber pinnacles share the normal fights' monsters).
        /// KillAll: every kill variety must be dead (It That Was Tul and It That Was Esh).</summary>
        public bool Uber, KillAll;
        public InstanceState? Armed;
    }
    readonly Lock _bossLock = new();
    readonly Dictionary<string, BossJob> _boss = new(StringComparer.Ordinal);
    /// <summary>Jobs that ended here: a later sync from LE.trade (which may not have read the event yet) does not bring them back.</summary>
    readonly HashSet<string> _ended = new(StringComparer.Ordinal);
    readonly ConcurrentDictionary<string, long> _lastLook = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>The character of the account in game now (not a bot).</summary>
    internal static Player? Online(string account) => Program.InGame.Keys.FirstOrDefault(p => p.HasClient && !p.Closed
        && string.Equals(p.Character.Account ?? CharacterName(p), account, StringComparison.OrdinalIgnoreCase));

    internal void Later(Player player, Func<Player, Task> send) =>
        _later.GetOrAdd(CharacterName(player), _ => new()).Enqueue(send);

    /// <summary>The "handin" request: <c>{account, league, itemId | type + amount, reward: [{currency, amount}], text}</c>.
    /// The item (or that many of the type) leaves the player's stash or bag and the reward goes to the Earnings.</summary>
    public (bool Ok, string Message) HandIn(JsonObject request)
    {
        string account = (string?)request["account"] ?? "", league = (string?)request["league"] ?? "", text = (string?)request["text"] ?? "Service reward";
        if (account.Length == 0) return (false, "account is required");
        if (Online(account) is not { } player) return (false, "Log in with a character of that account first: the hand-in happens in game.");
        var (pay, error) = sales.PrepareReward(account, league, request["reward"], text);
        if (pay is null) return (false, error!);

        if ((uint?)request["itemId"] is uint itemId)
        {
            var stash = PersonalStashOf(player);
            if (stash.Find(itemId) is (int tab, _))
            {
                if (stash.Take(tab, itemId) is null) return (false, "gone: the item could not be taken from your stash");
                Later(player, p => SendTabChange(p, stash, tab, [itemId], [], $"le-trade-bridge: item {itemId} handed in from stash tab {tab}"));
            }
            else
            {
                var bag = ItemsOf(player);
                if (bag.Remove(PlayerInventories.MainInventory, itemId) is null) return (false, "gone: the item is no longer in your stash or inventory");
                Later(player, p => Send(p, InstanceItems.InventoryChange(PlayerInventories.InventoryId(PlayerInventories.MainInventory),
                    bag.NextRevision(PlayerInventories.MainInventory), [itemId], []), $"0x00bf inventory: item {itemId} handed in"));
            }
        }
        else if ((string?)request["type"] is { } type && (int?)request["amount"] is int amount && amount > 0)
        {
            string? metadata = type.StartsWith("Metadata/", StringComparison.Ordinal) ? type : notes.MetadataOf(type);
            if (metadata is null) return (false, $"unknown item {type}");
            if (!TakeFromStash(player, InstanceEntities.ObjectTypeHash(metadata), amount, $"{amount} x {type} handed in"))
                return (false, $"Your stash holds fewer than {amount} of it.");
        }
        else return (false, "itemId, or type and amount, is required");

        pay();
        return (true, text);
    }

    /// <summary>Takes an amount of an item type from the personal stash (smallest stacks first); the client sees the tabs
    /// change on its next tick. False (nothing taken) when the stash holds fewer.</summary>
    internal bool TakeFromStash(Player player, uint typeHash, int amount, string why)
    {
        var stash = PersonalStashOf(player);
        if (stash.Pay(typeHash, amount) is not { } paid) return false;
        Later(player, async p =>
        {
            foreach (var (tab, change) in paid.Tabs)
                await SendTabChange(p, stash, tab, change.Removed, change.Changed, $"le-trade-bridge: {why}, stash tab {tab}");
        });
        return true;
    }

    /// <summary>Pays a price from the personal stash: Chaos Orbs, else whole Divine Orbs with the change in Chaos to Faustus's
    /// Earnings. Nothing is taken when the stash holds neither or the change cannot be paid back (e.g. no Merchant Tab).
    /// Text: what was paid, or why not.</summary>
    internal (bool Ok, string Text) Pay(Player player, string account, int price, int divineChaos, string what)
    {
        if (TakeFromStash(player, Hash("chaos"), price, $"{what} paid")) return (true, $"{price} Chaos Orbs");
        int divines = (price + divineChaos - 1) / divineChaos, back = divines * divineChaos - price;
        var (change, error) = back > 0
            ? sales.PrepareReward(account, player.Character.League ?? "", new JsonArray(new JsonObject { ["currency"] = "chaos", ["amount"] = back }), $"Change for {what}")
            : (null, null);
        if (back > 0 && change is null)
            return (false, $"Pay {price} Chaos Orbs instead: the {back} Chaos change for your Divine cannot be paid back ({error ?? "no Earnings"}).");
        if (!TakeFromStash(player, Hash("divine"), divines, $"{what} paid"))
            return (false, $"Your stash holds neither {price} Chaos Orbs nor {divines} Divine Orb{(divines == 1 ? "" : "s")}.");
        change?.Invoke();
        return (true, $"{divines} Divine Orb{(divines == 1 ? "" : "s")}" + (change is null ? "" : $", {back} Chaos change in Faustus's Earnings"));
    }

    uint Hash(string currency) => InstanceEntities.ObjectTypeHash(notes.MetadataOf(currency) ?? throw new InvalidOperationException($"no {currency}"));

    // ---- Boss kills ----

    /// <summary>The "bossjobs" request: <c>{account, league, jobs: [{id, boss, arm: [...], varieties: [...], reward}]}</c>, every accepted
    /// boss job of the account; jobs not in it are dropped.</summary>
    public (bool Ok, string Message) SyncBossJobs(JsonObject request)
    {
        string account = (string?)request["account"] ?? "", league = (string?)request["league"] ?? "";
        if (account.Length == 0 || request["jobs"] is not JsonArray jobs) return (false, "account and jobs are required");
        lock (_bossLock)
        {
            var keep = new HashSet<string>(StringComparer.Ordinal);
            foreach (var node in jobs)
            {
                if (node is not JsonObject j || (string?)j["id"] is not { } id || _ended.Contains(id)) continue;
                keep.Add(id);
                if (_boss.ContainsKey(id)) continue;
                _boss[id] = new BossJob
                {
                    Id = id, Boss = (string?)j["boss"] ?? "the boss", Account = account, League = league, Reward = j["reward"]?.DeepClone(),
                    Varieties = Set(j["varieties"]),
                    Arm = Set(j["arm"] ?? j["varieties"]),
                    Areas = Set(j["areas"]),
                    Uber = (bool?)j["uber"] ?? false, KillAll = (bool?)j["killAll"] ?? false,
                };
            }
            foreach (var id in _boss.Values.Where(b => string.Equals(b.Account, account, StringComparison.OrdinalIgnoreCase) && !keep.Contains(b.Id)).Select(b => b.Id).ToList())
                _boss.Remove(id);
            return (true, $"{keep.Count} boss job(s)");
        }
    }

    /// <summary>Accepted boss clients of this player whose boss lives in the area <paramref name="areaId"/>: each joins the
    /// party there as in a real carry, so the boss has more life (AuraBots.ExpectedPartySize).</summary>
    public int BossClientsIn(Player player, string areaId)
    {
        string account = player.Character.Account ?? CharacterName(player);
        lock (_bossLock)
            return _boss.Values.Count(b => string.Equals(b.Account, account, StringComparison.OrdinalIgnoreCase) && b.Areas.Contains(areaId));
    }

    /// <summary>An Uber pinnacle run, as LocalExile's AtlasModule.IsUberBossRun tells it: area level 85+ or opened with an Uber
    /// key (BaseItemTypes rows 4179-4185, the CurrencyUberBossKey* fragments). shortcut: no Atlas-keystone check (a normal
    /// key with an Uber keystone), add it if a job should count those.</summary>
    static bool UberRun(Player player) =>
        global::Game.MapRunOf(player) is { } run && (run.Area.Level >= 85 || run.ItemRow is >= 4179 and <= 4185);

    static HashSet<string> Set(JsonNode? list) =>
        new((list as JsonArray ?? []).Select(v => (string?)v ?? "").Where(v => v.Length > 0), StringComparer.Ordinal);

    /// <summary>Tick: sends what waits for this client, and watches its boss jobs (twice a second).</summary>
    public async Task Tick(Player player, double seconds)
    {
        if (!player.HasClient) return;
        if (_later.TryGetValue(CharacterName(player), out var queue))
            while (queue.TryDequeue(out var send)) await send(player);

        string account = player.Character.Account ?? CharacterName(player);
        long now = Environment.TickCount64;
        if (_lastLook.TryGetValue(account, out long last) && now - last < 500) return;
        _lastLook[account] = now;
        List<(BossJob Job, string Why)> failed = [];
        lock (_bossLock)
        {
            foreach (var job in _boss.Values.Where(b => string.Equals(b.Account, account, StringComparison.OrdinalIgnoreCase)))
            {
                if (job.Armed is null)
                {
                    if (player.PlayerLife > 0 && (!job.Uber || UberRun(player)) && player.Area.Monsters.Values.Any(m => !m.Dead && m.Life > 0 && m.Variety is { } v && job.Arm.Contains(v.Id)))
                    {
                        job.Armed = player.Instance;
                        mod.Log($"boss job {job.Id}: {CharacterName(player)} faces {job.Boss}");
                    }
                }
                else if (player.PlayerLife == 0) failed.Add((job, "you died"));
                else if (!ReferenceEquals(job.Armed, player.Instance)) failed.Add((job, $"you left {job.Boss}'s area"));
            }
            foreach (var (job, _) in failed) End(job);
        }
        foreach (var (job, why) in failed)
        {
            LeTradeBridgeMod.Emit("bossjob", new JsonObject { ["id"] = job.Id, ["account"] = job.Account, ["outcome"] = "failed", ["reason"] = why });
            await PlayerOf(player).Tell($"LE.trade: boss job failed ({why}). No reward; accept it again on the Services page.");
        }
    }

    /// <summary>A kill of an accepted job's boss pays the job.</summary>
    public async Task OnKill(MonsterKill kill)
    {
        string account = kill.Player.Character.Account ?? CharacterName(kill.Player);
        List<BossJob> done;
        lock (_bossLock)
        {
            done = [.. _boss.Values.Where(b => string.Equals(b.Account, account, StringComparison.OrdinalIgnoreCase) && b.Varieties.Contains(kill.Monster.VarietyId)
                && (!b.Uber || UberRun(kill.Player))
                && (!b.KillAll || !kill.Player.Area.Monsters.Values.Any(m => !m.Dead && m.Life > 0 && m.ObjectId != kill.Monster.ObjectId && m.Variety is { } v && b.Varieties.Contains(v.Id))))];
            foreach (var job in done) End(job);
        }
        foreach (var job in done)
        {
            var (pay, error) = sales.PrepareReward(job.Account, job.League, job.Reward, $"Boss kill: {job.Boss} is dead, your client paid");
            pay?.Invoke();
            LeTradeBridgeMod.Emit("bossjob", new JsonObject
            {
                ["id"] = job.Id, ["account"] = job.Account, ["outcome"] = pay is null ? "failed" : "done", ["reason"] = error ?? "killed",
            });
            if (pay is null) mod.Log($"boss job {job.Id}: the reward could not be paid ({error})");
            await PlayerOf(kill.Player).Tell(pay is null ? $"LE.trade: {job.Boss} is dead, but the reward could not be paid: {error}"
                : $"LE.trade: {job.Boss} is dead. Your reward waits in Faustus's Earnings.");
        }
    }

    void End(BossJob job)
    {
        _boss.Remove(job.Id);
        _ended.Add(job.Id);
    }
}
