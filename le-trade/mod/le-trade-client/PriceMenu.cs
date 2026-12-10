using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using LocalExile.Client.Sdk;
using LocalExile.Client.Sdk.Engine;

namespace LeTrade.Client;

/// <summary>
/// The "LE.trade prices" window (F8) in LECE's ImGui overlay: price factors per item class and per item (searchable), with
/// the average listing price of the market now and with the new factor. It reads and writes the LE.trade server's
/// /api/price-adjust; the server multiplies the Fair Value with them (new listings and repricing).
/// </summary>
public sealed class PriceMenu : IClientMod
{
    // shortcut: the LE.trade server on this PC at its default port (LE_TRADE_URL overrides), upgrade to the LECE server
    // channel when the client and the server run on different PCs.
    static readonly string Api = (Environment.GetEnvironmentVariable("LE_TRADE_URL") ?? "http://127.0.0.1:3100").TrimEnd('/') + "/api/price-adjust";
    const ushort F8 = 0x77;

    readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(5) };
    IOverlayService? _overlay;
    bool _open;

    // Written by the HTTP tasks, read on the game thread: each replaced whole, never changed in place.
    volatile State _state = new([], new Dictionary<string, float>(), new Dictionary<string, float>(), "loading ...");
    volatile IReadOnlyList<(string Name, string Kind)> _hits = [];
    // Previews by query: both tabs' content runs every frame, so one slot would make them fetch in turn without end.
    readonly System.Collections.Concurrent.ConcurrentDictionary<string, Preview> _previews = new();

    sealed record State(IReadOnlyList<(string Id, string Text)> Classes, Dictionary<string, float> Groups, Dictionary<string, float> Items, string Status);
    sealed record Preview(string Key, int Count, int? Current, int? Next);

    // What the player picked: a class id or an item name, the slider's factor and the search text.
    string? _class, _item;
    float _classFactor = 1f, _itemFactor = 1f;
    string _search = string.Empty, _searched = string.Empty;
    volatile string? _previewRunning;

    public void Load(IClientContext context)
    {
        // An own window toggled by F8 (LECE draws Mod-Tab Hub tabs only inside another mod's overlay shell, which a plain
        // install does not have). drawWhenHidden: the renderer runs without LECE's overlay, so F8 is seen at all times.
        _overlay = context.Game.Overlay;
        _overlay.PassthroughHotkeyPressed += OnHotkey;
        context.TrackDisposable(_overlay.RegisterRenderer("le-trade.prices", Window, priority: 50, drawWhenHidden: true));
        MapHack.Load(context);
        Autoprice.Load(context);
        _ = Reload();
    }

    public void Unload()
    {
        MapHack.Unload();
        if (_overlay is not null) _overlay.PassthroughHotkeyPressed -= OnHotkey;
        _http.Dispose();
        _rebuildHttp.Dispose();
    }

    void OnHotkey(ushort vk)
    {
        if (vk != F8) return;
        _open = !_open;
        if (_open) _ = Reload();
    }

    void Window(IOverlayDraw ui)
    {
        ui.SetPassthroughHotkeys([F8]);
        if (!_open) return;
        ui.SetNextWindowSize(680f, 640f);
        if (ui.BeginWindow("LE.trade prices (F8)", ref _open)) Draw(ui);
        ui.EndWindow();
    }

    void Draw(IOverlayDraw ui)
    {
        var s = _state;
        ui.TextWrapped("A factor multiplies the LE.trade Fair Value: 2 = twice as dear. An item's own factor (else its base's) times its class's. New listings and repricing follow.");
        if (ui.Button("Reload")) _ = Reload();
        ui.SameLine();
        ui.Text(s.Status);
        ui.Separator();

        // Each tab's content always goes out: LECE skips an inactive tab's commands natively (BeginTabItem reserves the
        // skip), and its return value stayed false here, so gating on it showed empty tabs.
        ui.BeginTabBar("tabs");
        ui.BeginTabItem("Item classes");
        ClassesTab(ui, s);
        ui.EndTabItem();
        ui.BeginTabItem("Items");
        ItemsTab(ui, s);
        ui.EndTabItem();
        ui.EndTabBar();

        // The market built again at today's league day with the factors (= /letrade rebuild); a second click confirms,
        // because it replaces the generated listings.
        ui.Separator();
        if (ui.Button(_confirmRebuild ? "Click again: rebuild the market now" : "Rebuild market"))
        {
            if (_confirmRebuild) { _confirmRebuild = false; _ = Rebuild(); } else _confirmRebuild = true;
        }
        if (_confirmRebuild) { ui.SameLine(); if (ui.Button("Cancel")) _confirmRebuild = false; }
    }

    bool _confirmRebuild;

    async Task Rebuild()
    {
        _state = _state with { Status = "rebuilding the market ..." };
        try
        {
            using var body = new StringContent("{\"rebuild\":true}", Encoding.UTF8);
            body.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            using var res = await _rebuildHttp.PutAsync(Api.Replace("/api/price-adjust", "/api/le/time"), body).ConfigureAwait(false);
            _state = _state with { Status = res.IsSuccessStatusCode ? "market rebuilt" : $"rebuild failed: {(int)res.StatusCode}" };
            _previews.Clear();
        }
        catch (Exception e) { _state = _state with { Status = "rebuild failed: " + e.Message }; }
    }

    // A rebuild of a big market takes longer than the menu's 5 s requests.
    readonly HttpClient _rebuildHttp = new() { Timeout = TimeSpan.FromMinutes(5) };

    void ClassesTab(IOverlayDraw ui, State s)
    {
        ui.BeginChild("classes", 0f, 220f, OverlayChildFlags.Borders);
        foreach (var (id, text) in s.Classes)
        {
            string label = s.Groups.TryGetValue(id, out float f) ? $"{text}  x{f:0.00}" : text;
            if (ui.Selectable($"{label}##{id}", _class == id))
            {
                _class = id;
                _classFactor = s.Groups.GetValueOrDefault(id, 1f);
            }
        }
        ui.EndChild();
        if (_class is { } c) Editor(ui, s, groups: true, c, s.Classes.FirstOrDefault(x => x.Id == c).Text ?? c, ref _classFactor);
        Active(ui, s, groups: true);
    }

    void ItemsTab(IOverlayDraw ui, State s)
    {
        ui.SetNextItemWidth(-1f);
        ui.InputText("##search", ref _search, "Search: unique, gem, base or misc item (2+ letters)", 120);
        if (_search != _searched)
        {
            _searched = _search;
            _ = Search(_search);
        }
        ui.BeginChild("items", 0f, 220f, OverlayChildFlags.Borders);
        foreach (var (name, kind) in _hits)
        {
            string label = s.Items.TryGetValue(name, out float f) ? $"{name}  ({kind})  x{f:0.00}" : $"{name}  ({kind})";
            if (ui.Selectable($"{label}##{name}", _item == name))
            {
                _item = name;
                _itemFactor = s.Items.GetValueOrDefault(name, 1f);
            }
        }
        ui.EndChild();
        if (_item is { } i) Editor(ui, s, groups: false, i, i, ref _itemFactor);
        Active(ui, s, groups: false);
    }

    /// <summary>The picked class or item: factor slider, average listing price now and with the factor, Set.</summary>
    void Editor(IOverlayDraw ui, State s, bool groups, string key, string text, ref float factor)
    {
        ui.Separator();
        ui.Text(text);
        ui.SetNextItemWidth(260f);
        ui.SliderFloat("##factor", ref factor, 0.1f, 5f, "x%.2f");
        ui.SameLine();
        if (ui.Button("Set")) Change(s, groups, key, factor);
        ui.SameLine();
        if (ui.Button("x1")) factor = 1f;

        string wanted = (groups ? "group=" : "item=") + Uri.EscapeDataString(key) + "&factor="
            + MathF.Round(factor, 2).ToString(System.Globalization.CultureInfo.InvariantCulture);
        // One request at a time; the next frame asks again if the player moved the slider meanwhile.
        if (!_previews.TryGetValue(wanted, out var p) && _previewRunning is null) _ = Fetch(wanted);
        if (p is null) ui.Text("average listing price: ...");
        else if (p.Count == 0) ui.Text("average listing price: none on the market right now");
        else ui.Text($"average listing price: now {p.Current}c  ->  new {p.Next}c   ({p.Count} listings)");
    }

    void Active(IOverlayDraw ui, State s, bool groups)
    {
        var table = groups ? s.Groups : s.Items;
        if (table.Count == 0) return;
        ui.Separator();
        ui.Text("Set factors");
        foreach (var (name, f) in table.OrderBy(e => e.Key, StringComparer.Ordinal))
        {
            ui.PushId((groups ? "g:" : "i:") + name);
            if (ui.Button("Reset")) Change(s, groups, name, 1f);
            ui.SameLine();
            string text = groups ? s.Classes.FirstOrDefault(x => x.Id == name).Text ?? name : name;
            ui.Text($"{text}  x{f:0.00}");
            ui.PopId();
        }
    }

    void Change(State s, bool groups, string name, float factor)
    {
        var g = new Dictionary<string, float>(s.Groups);
        var i = new Dictionary<string, float>(s.Items);
        var t = groups ? g : i;
        // 1 removes the entry (the server drops factors of 1 too).
        if (Math.Abs(factor - 1f) < 0.005f) t.Remove(name); else t[name] = MathF.Round(factor, 2);
        _ = Save(s, g, i);
    }

    async Task Reload()
    {
        try
        {
            using var doc = JsonDocument.Parse(await _http.GetStringAsync(Api).ConfigureAwait(false));
            var root = doc.RootElement;
            var classes = root.GetProperty("classes").EnumerateArray().Select(e => (e.GetProperty("id").GetString() ?? "", e.GetProperty("text").GetString() ?? "")).ToList();
            _state = new State(classes, Read(root.GetProperty("groups")), Read(root.GetProperty("items")), "loaded");
        }
        catch (Exception e) { _state = _state with { Status = "LE.trade not reachable: " + e.Message }; }
    }

    async Task Search(string text)
    {
        try
        {
            using var doc = JsonDocument.Parse(await _http.GetStringAsync(Api + "/items?q=" + Uri.EscapeDataString(text)).ConfigureAwait(false));
            var hits = doc.RootElement.EnumerateArray().Select(e => (e.GetProperty("name").GetString() ?? "", e.GetProperty("kind").GetString() ?? "")).ToList();
            if (text == _searched) _hits = hits; // an older answer arriving late does not replace a newer one
        }
        catch (Exception e) { _state = _state with { Status = "search failed: " + e.Message }; }
    }

    async Task Fetch(string query)
    {
        _previewRunning = query;
        try
        {
            using var doc = JsonDocument.Parse(await _http.GetStringAsync(Api + "/preview?" + query).ConfigureAwait(false));
            var r = doc.RootElement;
            int? Num(string k) => r.GetProperty(k).ValueKind == JsonValueKind.Number ? r.GetProperty(k).GetInt32() : null;
            if (_previews.Count > 500) _previews.Clear();
            _previews[query] = new Preview(query, r.GetProperty("count").GetInt32(), Num("current"), Num("next"));
        }
        catch (Exception e) { _previews[query] = new Preview(query, 0, null, null); _state = _state with { Status = "preview failed: " + e.Message }; }
        finally { _previewRunning = null; }
    }

    async Task Save(State s, Dictionary<string, float> groups, Dictionary<string, float> items)
    {
        try
        {
            using var body = new StringContent(Write(groups, items), Encoding.UTF8);
            body.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            using var res = await _http.PutAsync(Api, body).ConfigureAwait(false);
            if (!res.IsSuccessStatusCode) { _state = s with { Status = $"not saved: {(int)res.StatusCode} {await res.Content.ReadAsStringAsync().ConfigureAwait(false)}" }; return; }
            _state = s with { Groups = groups, Items = items, Status = "saved" };
            _previews.Clear(); // the averages now start from the new factors
        }
        catch (Exception e) { _state = s with { Status = "not saved: " + e.Message }; }
    }

    static Dictionary<string, float> Read(JsonElement o)
    {
        var d = new Dictionary<string, float>(StringComparer.Ordinal);
        foreach (var p in o.EnumerateObject()) d[p.Name] = (float)p.Value.GetDouble();
        return d;
    }

    // Utf8JsonWriter, no reflection: the client host unloads the mod's collectible load context cleanly.
    static string Write(Dictionary<string, float> groups, Dictionary<string, float> items)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            w.WriteStartObject();
            foreach (var (key, t) in new[] { ("groups", groups), ("items", items) })
            {
                w.WriteStartObject(key);
                foreach (var (name, f) in t) w.WriteNumber(name, Math.Round(f, 2));
                w.WriteEndObject();
            }
            w.WriteEndObject();
        }
        return Encoding.UTF8.GetString(ms.ToArray());
    }
}
