using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using GameServer.Core.Protocol.Instance;
using GameServer.Modding;

namespace LeTrade.Bridge;

/// <summary>
/// LE.trade's way into the game (README.md). LE.trade writes a request into <c>data/mods/le-trade-bridge/requests/</c>; the mod answers in
/// <c>data/mods/le-trade-bridge/replies/</c>, and reports what happens in game (later: Faustus's shop) as files in <c>data/mods/le-trade-bridge/events/</c>.
/// Nothing listens on the network. Actions that change a character run on that character's connection tick (P5 step 4 on).
/// </summary>
public sealed class LeTradeBridgeMod : IMod, IDisposable
{
    /// <summary>The version of the request, reply and event files; LE.trade reads it from <c>loaded.json</c>.</summary>
    const int Protocol = 1;

    /// <summary>The LECE client half reads its switches (the MapHack's) from Client\Mods\le-trade-bridge\settings.json, which a
    /// Waypoint install does not write: the release carries it as client-settings.json here, copied over before the client
    /// starts (the client folder is replaced on each install).</summary>
    static void CopyClientSettings(IModContext mod)
    {
        string source = Path.Combine(mod.Folder, "client-settings.json");
        string clientMod = Path.Combine(GameServer.Core.ServerConfig.ClientFolder, "Mods", mod.Manifest.Id);
        if (!File.Exists(source) || !Directory.Exists(clientMod)) return;
        string target = Path.Combine(clientMod, "settings.json");
        try
        {
            if (File.Exists(target) && File.ReadAllText(target) == File.ReadAllText(source)) return;
            File.Copy(source, target, true);
            mod.Log($"client settings copied to {target}");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { mod.Log($"client settings not copied: {e.Message}"); }
    }

    static readonly string[] Actions = ["ping", "sold", "travel", "handin", "bossjobs", "aurabot", "stashtab"];

    static readonly string Root = Path.Combine("data", "mods", "le-trade-bridge");
    static readonly string Requests = Path.Combine(Root, "requests");
    static readonly string Replies = Path.Combine(Root, "replies");
    static readonly string Events = Path.Combine(Root, "events");
    static readonly string Loaded = Path.Combine(Root, "loaded.json");
    /// <summary>Who plays from which address (LE.trade signs a browser on the same machine in as that character).</summary>
    static readonly string Players = Path.Combine(Root, "players.json");
    string? _playersWritten;

    readonly Lock _scanning = new();
    static readonly string[] AsyncTradeFlags = ["HideoutAsyncTradeEnabled"], NoFlags = [];
    readonly HashSet<string> _greeted = new(StringComparer.OrdinalIgnoreCase);
    IModContext _mod = null!;
    LeTradeServer _server = null!;
    LeTradeOverlay? _overlay;
    MerchantSales _sales = null!;
    MarketPurchases _purchases = null!;
    ServerChoices _choices = null!;
    Timer? _scan;
    FaustusExchange? _exchange;
    ServiceDesk _desk = null!;
    StashShop _shop = null!;
    AuraBots _bots = null!;
    MapMobs? _mapMobs;
    bool _disposed;
    bool _serverEnsured;

    /// <inheritdoc/>
    /// <summary>Up to 0.2.2 the mod kept its exchange files (Merchant Tabs, stash snapshots, players, requests) in
    /// data/le-trade/ and only the market (le-trade.db) in data/mods/&lt;id&gt;/, where LocalExile's mods keep everything.
    /// Moves each entry of the old folder into the new one once, keeping what the new one already has, and removes the old
    /// folder when it is empty. What cannot be moved now (a file in use) stays, and the next load tries again.</summary>
    static void MoveOldData(IModContext mod)
    {
        string old = Path.Combine("data", "le-trade");
        if (!Directory.Exists(old)) return;
        try
        {
            // An LE.trade server of the old version still runs from the old folder (a mod update while the game runs):
            // it is this mod's own, so it stops, and the new folder starts its own.
            string state = Path.Combine(old, "server.json");
            if (File.Exists(state) && System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(state))?["pid"] is { } pid)
            {
                try
                {
                    using var process = System.Diagnostics.Process.GetProcessById((int)pid);
                    if (process.ProcessName.StartsWith("node", StringComparison.OrdinalIgnoreCase))
                    {
                        process.Kill(entireProcessTree: true);
                        process.WaitForExit(5000);
                        mod.Log($"stopped the LE.trade server of {old} (pid {(int)pid}) to move its folder");
                    }
                }
                catch (Exception e) when (e is ArgumentException or InvalidOperationException or System.ComponentModel.Win32Exception) { }
            }
            Directory.CreateDirectory(Root);
            int moved = 0, kept = 0;
            foreach (string entry in Directory.EnumerateFileSystemEntries(old).ToList())
            {
                string target = Path.Combine(Root, Path.GetFileName(entry));
                // server.json names the stopped server; requests and replies are a moment's messages.
                if (Path.GetFileName(entry) == "server.json") { File.Delete(entry); continue; }
                if (Directory.Exists(entry))
                {
                    if (!Directory.Exists(target)) { Directory.Move(entry, target); moved++; continue; }
                    foreach (string file in Directory.EnumerateFiles(entry).ToList())
                    {
                        string to = Path.Combine(target, Path.GetFileName(file));
                        if (File.Exists(to)) kept++; else { File.Move(file, to); moved++; }
                    }
                    if (!Directory.EnumerateFileSystemEntries(entry).Any()) Directory.Delete(entry);
                }
                else if (File.Exists(target)) kept++;
                else { File.Move(entry, target); moved++; }
            }
            if (!Directory.EnumerateFileSystemEntries(old).Any()) Directory.Delete(old);
            mod.Log($"moved {moved} entries of {old} to {Root}" + (kept > 0 ? $"; {kept} stay in {old} ({Root} has them already)" : ""));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Text.Json.JsonException)
        {
            mod.Log($"could not move {old} to {Root} yet ({e.Message}); trying again on the next load");
        }
    }

    public void Load(IModContext mod)
    {
        _mod = mod;
        _choices = mod.Settings<ServerChoices>();
        MoveOldData(mod);
        _server = new LeTradeServer(mod, _choices);
        Directory.CreateDirectory(Requests);
        Directory.CreateDirectory(Replies);
        Directory.CreateDirectory(Events);
        try { if (Serving()) EnsureServer(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { mod.Log($"writing {Loaded} failed: {e.Message}"); }
        // The client's own Trade Market rate limit (Client\Game.patched.exe, before the client starts).
        mod.Log(ClientRateLimit.Apply(_choices.ClientRateLimitOff));
        CopyClientSettings(mod);
        string id = mod.Manifest.Id;
        // Not "/trade": the client keeps that one for itself (it never reaches the server).
        GameEvents.Command(id, "letrade", "/letrade (opens LE.trade); /letrade time, day <n> [fresh], speed <x>, pause, resume, time reset, rebuild, reset confirm", OpenTrade);
        // Faustus offers "Manage Shop" (own hideout) and "Purchase Items" (another's) only with this flag (NPCTalk 3548/3549,
        // QuestFlags 3332). LocalExile never sets it: grant it in every hideout, for the area only (not saved). Not in SSF.
        GameEvents.AreaQuestFlags.Add(id, player => !player.Character.Ssf && HideoutCatalog.ByArea(player.Layout.Hash) is not null ? AsyncTradeFlags : NoFlags);
        GameEvents.EnterMessages.Add(id, Greet);
        var notes = new PriceNotes(Path.Combine(mod.Folder, "server"));
        _sales = new MerchantSales(mod, notes);
        var shops = new MerchantShops(mod, notes, _sales, () => _choices.Port);
        GameEvents.AreaTick.Add(id, GameEvents.Always(shops.Tick));
        GameEvents.Packet(InstanceItems.SetItemNoteId).Add(id, shops.OnSetNote);
        // C->S 0x01a2 (Ctrl + click with a price into a merchant tab) is LocalExile's own since LocalExile#1643.
        // The Wealth page: the personal stash, inventory, gold and earnings of each account, as a snapshot.
        GameEvents.AreaTick.Add(id, GameEvents.Always(new StashSnapshots(mod).Tick));
        // Phase C: buying in game (Faustus "Purchase Items" in another hideout or the Market Hideout).
        _purchases = new MarketPurchases(mod, notes, _sales, () => _choices.Port, _choices.AsyncWindow);
        GameEvents.AreaTick.Add(id, GameEvents.Always(_purchases.Tick));
        GameEvents.NpcOption.Add(id, _purchases.OnNpcOption);
        GameEvents.Packet(0x007d).Add(id, _purchases.OnAreaGenerated);
        // Phase D (spike): the client's Trade Market panel, answered from LE.trade's trade API.
        var panel = new MarketPanel(mod, () => _choices.Port, _purchases);
        foreach (ushort request in MarketPanel.Requests) GameEvents.Packet(request).Add(id, panel.OnRequest);
        // Services (LE.trade's Services page): hand-ins, rewards in the Earnings, boss-kill jobs and rented aura bots.
        _desk = new ServiceDesk(mod, _sales, notes);
        _bots = new AuraBots(mod, _desk, _sales, notes);
        _shop = new StashShop(mod, _desk, _sales);
        GameEvents.AreaTick.Add(id, GameEvents.Always(_desk.Tick));
        GameEvents.AreaTick.Add(id, GameEvents.Always(_bots.Tick));
        GameEvents.MonsterKilled.Add(id, _desk.OnKill);
        GameEvents.BeforeEnterMessages.Add(id, _bots.OnBeforeEnter);
        GameEvents.EnterMessages.Add(id, _bots.OnEnter);
        GameEvents.AreaPopulated.Add(id, _bots.OnAreaPopulated);
        GameEvents.Drops.Add(id, _bots.OnDrops);
        // Phase 2 MapHack: broadcasts whole-area hostile monster positions over LECE 0x02C9/0x02CA slot 0xA0 only when subscribed.
        _mapMobs = new MapMobs(mod);
        // Faustus's Currency Exchange at LE.trade's 3.29 economy (needs the LE.trade server, so only with autostart).
        if (_choices.FaustusExchange && _choices.Autostart) _exchange = new FaustusExchange(mod, () => _choices.Port);
        _scan = new Timer(_ => Scan(), null, TimeSpan.Zero, TimeSpan.FromMilliseconds(250));
        mod.Log($"serving {Root} (protocol {Protocol})");
    }

    /// <summary>Starts the LE.trade server once this Gateway serves the folder (ADR 0007).</summary>
    void EnsureServer()
    {
        if (_serverEnsured) return;
        _serverEnsured = true;
        try { _server.Ensure(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { _mod.Log($"LE.trade server: {e.Message}"); }
        // The price-check overlay (PLAN-OVERLAY.md): on the machine whose Gateway runs the game, beside the server.
        _overlay = new LeTradeOverlay(_mod, _choices);
        try { _overlay.Ensure(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { _mod.Log($"price-check overlay: {e.Message}"); }
    }

    /// <summary>/letrade: opens LE.trade in the browser of this machine, or names the address for a player on another one.</summary>
    async Task OpenTrade(Player player, string[] args)
    {
        var me = PlayerOf(player);
        if (!_choices.Autostart) { await me.Tell("LE.trade: the server's autostart is off (Waypoint → Mods → LE.trade Bridge → Settings)."); return; }
        if (!_server.Running()) { await me.Tell("LE.trade: the server is not running; see data/mods/le-trade-bridge/server.log."); return; }
        // "fresh", "rebuild" and "reset confirm" build the whole market stock again (a minute or more on a big market):
        // awaiting it here would hold this player's Gateway loop until the client times out. Answer at once and report the
        // result when the server is done.
        if (args.Length > 0 && Rebuilds(args))
        {
            await me.Tell("LE.trade: building the market stock again, this takes a minute or more on a big market ...");
            _ = Task.Run(async () =>
            {
                try { await me.Tell(await MarketTime(args)); }
                catch (Exception e) { _mod.Log($"/letrade {string.Join(' ', args)}: {e.Message}"); }
            });
            return;
        }
        if (args.Length > 0) { await me.Tell(await MarketTime(args)); return; }
        string remote = player.Connection.Remote;
        bool local = remote.StartsWith("127.", StringComparison.Ordinal) || remote.StartsWith("[::1]", StringComparison.Ordinal) || remote.StartsWith("::1", StringComparison.Ordinal);
        if (local && _choices.OpenBrowser)
        {
            try
            {
                using var _ = Process.Start(new ProcessStartInfo(_server.LocalUrl) { UseShellExecute = true });
                await me.Tell($"LE.trade: opened {_server.LocalUrl}");
                return;
            }
            catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException) { _mod.Log($"opening the browser failed: {e.Message}"); }
        }
        await me.Tell(local ? $"LE.trade: {_server.LocalUrl}" : $"LE.trade: http://<this server's address>:{_server.Port}/");
    }

    static readonly HttpClient TimeHttp = new() { Timeout = TimeSpan.FromSeconds(900) };

    /// <summary>Whether a /letrade command builds the market stock again (fresh, rebuild, reset confirm).</summary>
    static bool Rebuilds(string[] args) =>
        args.Any(a => a.Equals("fresh", StringComparison.OrdinalIgnoreCase))
        || args[0].Equals("rebuild", StringComparison.OrdinalIgnoreCase)
        || (args[0].Equals("reset", StringComparison.OrdinalIgnoreCase) && args.Length > 1 && args[1].Equals("confirm", StringComparison.OrdinalIgnoreCase));

    const string TimeHelp = "LE.trade: /letrade time | day <n> [fresh] | speed <x> | pause | resume | time reset [fresh] | rebuild | reset confirm";

    /// <summary>/letrade time | day N [fresh] | speed X | pause | resume | time reset [fresh] | rebuild | reset confirm: the
    /// market's league day and how fast it moves (x real time), through the server's /api/le/time. rebuild: the market stock
    /// built again from scratch at today's day. reset confirm: a new league from day 1 (new league roll, market, sales log,
    /// price history and events); wallets, the site's inventory and own listings stay.</summary>
    async Task<string> MarketTime(string[] args)
    {
        string verb = args[0].ToLowerInvariant();
        bool fresh = args.Any(a => a.Equals("fresh", StringComparison.OrdinalIgnoreCase));
        string? body = verb switch
        {
            "time" when args.Length > 1 && args[1].Equals("reset", StringComparison.OrdinalIgnoreCase) => $"{{\"reset\":true,\"fresh\":{(fresh ? "true" : "false")}}}",
            "time" => null,
            "day" when args.Length > 1 && double.TryParse(args[1], NumberStyles.Float, CultureInfo.InvariantCulture, out double d) => FormattableString.Invariant($"{{\"day\":{d},\"fresh\":{(fresh ? "true" : "false")}}}"),
            "speed" when args.Length > 1 && double.TryParse(args[1].TrimEnd('x', 'X'), NumberStyles.Float, CultureInfo.InvariantCulture, out double s) => FormattableString.Invariant($"{{\"speed\":{s}}}"),
            "pause" or "stop" => "{\"speed\":0}",
            "resume" or "start" => FormattableString.Invariant($"{{\"speed\":{Math.Max(1, _choices.MarketSpeed)}}}"),
            "rebuild" => "{\"rebuild\":true}",
            "reset" when args.Length > 1 && args[1].Equals("confirm", StringComparison.OrdinalIgnoreCase) => "{\"league\":true}",
            "reset" => "reset?",
            _ => "?",
        };
        if (body == "?") return TimeHelp;
        if (body == "reset?") return "LE.trade: /letrade reset confirm starts a new league at day 1: a new market, league roll, sales log, price history and events. Your wallet, the site's inventory and your listings stay.";
        string done = verb switch { "rebuild" => "; the market was built again", "reset" => "; a new league started", _ => fresh ? "; a fresh market was built" : "" };
        string url = $"http://127.0.0.1:{_choices.Port}/api/le/time";
        try
        {
            using var response = body is null ? await TimeHttp.GetAsync(url)
                : await TimeHttp.PutAsync(url, new StringContent(body, System.Text.Encoding.UTF8, "application/json"));
            string text = await response.Content.ReadAsStringAsync();
            using var doc = System.Text.Json.JsonDocument.Parse(text);
            var root = doc.RootElement;
            if (!response.IsSuccessStatusCode) return $"LE.trade: {(root.TryGetProperty("message", out var m) ? m.GetString() : text)}";
            double day = root.GetProperty("day").GetDouble(), speed = root.GetProperty("speed").GetDouble();
            string label = root.TryGetProperty("label", out var l) ? l.GetString() ?? "" : "";
            string pace = speed <= 0 ? "stopped" : FormattableString.Invariant($"{speed:0.##}x real time");
            // A market built in the background: the search finds what is listed so far.
            if (root.TryGetProperty("filling", out var f)) done = FormattableString.Invariant($"{(done.Length > 0 ? done.Replace("was built", "is being built") : "")}; market building: {Math.Floor(f.GetDouble() * 100)}%");
            return FormattableString.Invariant($"LE.trade: market day {Math.Floor(day)} ({label}), time {pace}{done}");
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or System.Text.Json.JsonException or KeyNotFoundException or InvalidOperationException)
        { return $"LE.trade: market time: {e.Message}"; }
    }

    /// <summary>Tells each character once per Gateway where LE.trade is, when it first enters an area.</summary>
    IEnumerable<(string Log, byte[] Message)> Greet(Player player)
    {
        if (!_choices.Autostart) yield break;
        string name = CharacterName(player);
        lock (_greeted) if (!_greeted.Add(name)) yield break;
        yield return ("le-trade-bridge: LE.trade address", InstanceChat.ChatLine($"LE.trade: {_server.LocalUrl}  (/letrade opens it)"));
    }

    /// <inheritdoc/>
    public void Dispose()
    {
        _overlay?.Stop("the mod unloads");
        lock (_scanning) _disposed = true;
        _exchange?.Dispose();
        _mapMobs?.Dispose();
        _bots?.Dispose();
        using (var stopped = new ManualResetEvent(false))
            if (_scan?.Dispose(stopped) == true) stopped.WaitOne(TimeSpan.FromSeconds(2));
        // Unanswered requests stay for the next load. loaded.json goes only when it is this Gateway's.
        try { if (Named() is var (pid, _) && pid == Environment.ProcessId) File.Delete(Loaded); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    /// <summary>The characters in game now (LocalExile's own list of connections that entered an area). Not from ticks: an
    /// area collects its tick work when the player enters it, so after a hot reload a tick hook sees nobody until the next area.</summary>
    static List<string> InGame() =>
        [.. Program.InGame.Keys.Where(p => p.HasClient).Select(CharacterName).Where(n => n.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).Order(StringComparer.OrdinalIgnoreCase)];

    /// <summary>
    /// Whether this Gateway is the one <c>loaded.json</c> names: the first to load the mod in this folder, while it runs.
    /// A Gateway started only to answer a question (its <c>commands</c> or <c>values</c> mode) loads mods too, and must
    /// leave the file and the requests to the one that runs the game (as LocalExile's waypoint-tools mod does).
    /// </summary>
    bool Serving()
    {
        if (Named() is var (pid, started))
        {
            if (pid == Environment.ProcessId) return true;
            if (Runs(pid, started)) return false;
        }
        using var me = Process.GetCurrentProcess();
        WriteAtomically(Loaded, new JsonObject
        {
            ["protocol"] = Protocol,
            ["version"] = _mod.Manifest.Version,
            ["pid"] = Environment.ProcessId,
            ["started"] = me.StartTime.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture),
            ["actions"] = new JsonArray([.. Actions.Select(a => (JsonNode)a)]),
        });
        return true;
    }

    static (int Pid, DateTime? Started)? Named()
    {
        try
        {
            if (!File.Exists(Loaded) || JsonNode.Parse(File.ReadAllText(Loaded)) is not JsonObject json || (int?)json["pid"] is not int pid) return null;
            return (pid, DateTime.TryParse((string?)json["started"], CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var started)
                ? started.ToUniversalTime() : null);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException or FormatException)
        {
            return null;
        }
    }

    static bool Runs(int pid, DateTime? started)
    {
        try
        {
            using var process = Process.GetProcessById(pid);
            if (process.HasExited) return false;
            if (started is { } at) return Math.Abs((process.StartTime.ToUniversalTime() - at).TotalSeconds) < 2;
            using var me = Process.GetCurrentProcess();
            return string.Equals(process.ProcessName, me.ProcessName, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception e) when (e is ArgumentException or InvalidOperationException or System.ComponentModel.Win32Exception or NotSupportedException)
        {
            return false;
        }
    }

    /// <summary>Reads the new requests and answers those that need no character (ping).</summary>
    void Scan()
    {
        lock (_scanning)
        {
            if (_disposed) return;
            try
            {
                if (!Serving()) return;
                EnsureServer();
                WritePlayers();
                foreach (string file in Directory.EnumerateFiles(Requests, "*.json"))
                {
                    string id = Path.GetFileNameWithoutExtension(file);
                    string text;
                    try { text = File.ReadAllText(file); }
                    catch (IOException) { continue; } // still being written
                    Handle(id, file, text);
                }
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                _mod.Log($"reading {Requests} failed: {e.Message}");
            }
        }
    }

    void Handle(string id, string file, string text)
    {
        JsonObject? json;
        try { json = JsonNode.Parse(text) as JsonObject; }
        catch (JsonException e) { Answer(id, file, false, $"Not JSON: {e.Message}"); return; }
        if (json is null) { Answer(id, file, false, "A request is one JSON object"); return; }
        string action = (string?)json["action"] ?? "";
        switch (action)
        {
            case "ping":
                Answer(id, file, true, "pong", new JsonObject
                {
                    ["version"] = _mod.Manifest.Version,
                    ["gatewayPid"] = Environment.ProcessId,
                    ["inGame"] = new JsonArray([.. InGame().Select(c => (JsonNode)c)]),
                });
                break;
            case "travel":
                var (travelOk, travelMessage) = _purchases.Travel(json);
                Answer(id, file, travelOk, travelMessage, travelOk && MarketPurchases.CharacterOf((string?)json["who"] ?? "") is { } character
                    ? new JsonObject { ["character"] = character } : null);
                break;
            case "handin":
                var (handOk, handMessage) = _desk.HandIn(json);
                Answer(id, file, handOk, handMessage);
                break;
            case "bossjobs":
                var (bossOk, bossMessage) = _desk.SyncBossJobs(json);
                Answer(id, file, bossOk, bossMessage);
                break;
            case "aurabot":
                var (botOk, botMessage, botData) = _bots.Rent(json);
                Answer(id, file, botOk, botMessage, botData);
                break;
            case "stashtab":
                var (tabOk, tabMessage, tabData) = _shop.Buy(json);
                Answer(id, file, tabOk, tabMessage, tabData);
                break;
            case "sold":
                var (ok, message, data) = _sales.Sell(json);
                Answer(id, file, ok, message, data);
                break;
            default:
                Answer(id, file, false, $"Unknown action \"{action}\"");
                break;
        }
    }

    /// <summary>Writes the reply, then removes the request: a request without a reply is still waiting.</summary>
    void Answer(string id, string file, bool ok, string message, JsonObject? data = null)
    {
        try
        {
            var reply = new JsonObject { ["protocol"] = Protocol, ["id"] = id, ["ok"] = ok, ["message"] = message };
            if (data is not null) reply["data"] = data;
            WriteAtomically(Path.Combine(Replies, id + ".json"), reply);
            File.Delete(file);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            _mod.Log($"answering {id} failed: {e.Message}");
        }
    }

    /// <summary>
    /// The characters in game now with the address their client connects from (no port), written when it changes.
    /// LE.trade compares it with a browser's address: the same machine signs in as that character (auto login).
    /// </summary>
    void WritePlayers()
    {
        var list = Program.InGame.Keys.Where(p => p.HasClient)
            .Select(p => (Character: CharacterName(p), Account: p.Character.Account ?? CharacterName(p), League: p.Character.League ?? "",
                Address: AddressOf(p.Connection.Remote)))
            .Where(p => p.Character.Length > 0)
            .DistinctBy(p => p.Character, StringComparer.OrdinalIgnoreCase)
            .OrderBy(p => p.Character, StringComparer.OrdinalIgnoreCase)
            .ToList();
        var players = new JsonArray([.. list.Select(p => (JsonNode)new JsonObject
        {
            ["character"] = p.Character, ["account"] = p.Account, ["league"] = p.League, ["address"] = p.Address,
        })]);
        string body = players.ToJsonString();
        if (body == _playersWritten) return;
        WriteAtomically(Players, new JsonObject
        {
            ["protocol"] = Protocol,
            ["players"] = players,
            ["updated"] = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture),
        });
        _playersWritten = body;
    }

    /// <summary>"127.0.0.1:63306" or "[::1]:63306" -> the address without the port.</summary>
    static string AddressOf(string remote)
    {
        if (remote.StartsWith('[')) { int end = remote.IndexOf(']'); return end > 0 ? remote[1..end] : remote; }
        int colon = remote.LastIndexOf(':');
        return colon > 0 && remote.IndexOf(':') == colon ? remote[..colon] : remote;
    }

    /// <summary>Reports something that happened in game to LE.trade (read and removed by LE.trade).</summary>
    internal static void Emit(string type, JsonObject body)
    {
        body["protocol"] = Protocol;
        body["type"] = type;
        body["at"] = DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture);
        WriteAtomically(Path.Combine(Events, $"{DateTime.UtcNow:yyyyMMddHHmmssfff}-{Guid.NewGuid():N}.json"), body);
    }

    static void WriteAtomically(string path, JsonNode json)
    {
        string temporary = path + ".tmp";
        File.WriteAllText(temporary, json.ToJsonString());
        File.Move(temporary, path, overwrite: true);
    }
}
