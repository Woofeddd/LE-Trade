using System.Diagnostics;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using LocalExile.Client.Sdk;
using LocalExile.Client.Sdk.Engine;

namespace LeTrade.Client;

/// <summary>
/// The price check (Ctrl+D over an item, Ctrl+Alt+D keeps it open) in LECE's ImGui overlay: the LE.trade Fair Value, the mods
/// as search filters and the cheapest offers. It copies the item under the mouse with the game's own Ctrl+C, gives the
/// clipboard its text back and asks the LE.trade server. Both keys are in LECE's keybind registry, so they can be rebound.
/// Until 0.4.8 a program of its own (le-trade-overlay.exe) drew this; the LocalExile Archives take no programs.
/// </summary>
sealed class PriceCheckWindow : IDisposable
{
    const int VkEscape = 0x1B;
    const long CopyTimeoutMs = 800, RefilterDelayMs = 180;

    readonly IClientContext _context;
    readonly IOverlayService _overlay;
    readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(10) };

    // Game thread only (keys and frames).
    bool _open, _pinned, _entered;
    (int X, int Y) _origin;
    string? _clipboardBefore;
    long _copyUntil, _refilterAt, _placedUntil;
    int _checkSeq, _searchSeq;

    // Written by the HTTP tasks, read on the game thread: replaced whole.
    volatile PriceCheckCard? _card;
    volatile string? _error;

    readonly Action<bool> _sendCopy;

    /// <param name="sendCopy">Presses Ctrl+C (true: the player holds Ctrl already); a test passes its own, so it presses no
    /// keys on the machine it runs on.</param>
    public PriceCheckWindow(IClientContext context, Action<bool>? sendCopy = null)
    {
        _context = context;
        _sendCopy = sendCopy ?? SendCopy;
        _overlay = context.Game.Overlay;
        var input = context.Game.Input;
        // Also while a text field has the focus: the stash search keeps it after a search, and Ctrl+D types nothing.
        context.TrackDisposable(input.Keybinds.Register("le-trade.price-check", "LE.trade price check", KeyChord.FromKey('D', KeyModifiers.Control),
            () => Copy(pin: false), allowWhenTextInputFocused: true, suppressGameInput: true));
        context.TrackDisposable(input.Keybinds.Register("le-trade.price-check-pinned", "LE.trade price check, stays open",
            KeyChord.FromKey('D', KeyModifiers.Control | KeyModifiers.Alt), () => Copy(pin: true), allowWhenTextInputFocused: true, suppressGameInput: true));
        context.TrackDisposable(input.OnKey(OnKey, allowWhenTextInputFocused: true));
        _overlay.ShortcutPressed += OnShortcut;
        context.TrackDisposable(_overlay.RegisterRenderer("le-trade.price-check", Frame, priority: 51, drawWhenHidden: true));
    }

    public void Dispose()
    {
        _overlay.ShortcutPressed -= OnShortcut;
        if (_copyUntil != 0) RestoreClipboard();
        _http.Dispose();
    }

    // Esc closes the card and stays out of the game (which would open its menu). It comes as a key while the game has the
    // keyboard, as LECE's shortcut while the card has it.
    void OnKey(KeyEventArgs e)
    {
        if (!_open || !e.IsDown || e.VirtualKey != VkEscape) return;
        Close();
        e.Handled = true;
    }

    void OnShortcut(OverlayShortcut s) { if (s == OverlayShortcut.Escape) Close(); }

    void Close()
    {
        _open = _pinned = false;
        _card = null;
        _error = null;
        _refilterAt = 0;
        _checkSeq++; // an answer still on its way is dropped
    }

    // ---- the item under the mouse ----

    void Copy(bool pin)
    {
        if (_copyUntil != 0) return;
        var clipboard = _context.Game.Clipboard;
        try
        {
            _clipboardBefore = clipboard.GetText();
            clipboard.SetText(""); // so the same item copied again is seen as new
        }
        catch (Exception e) { _context.Logger.Warn($"price check: clipboard busy: {e.Message}"); return; }
        Close();
        _pinned = pin;
        _origin = _context.Game.Input.MousePosition;
        _copyUntil = Environment.TickCount64 + CopyTimeoutMs;
        _sendCopy((_context.Game.Input.ActiveModifiers & KeyModifiers.Control) != 0);
    }

    /// <summary>The game writes the clipboard a few frames after the key.</summary>
    void PollClipboard()
    {
        string? text = _context.Game.Clipboard.GetText();
        bool item = IsItemText(text);
        if (!item && Environment.TickCount64 < _copyUntil) return;
        _copyUntil = 0;
        RestoreClipboard();
        _open = true;
        _entered = false;
        _placedUntil = long.MaxValue;
        if (item) _ = Check(text!, ++_checkSeq);
        else _error = "No item under the mouse.";
    }

    void RestoreClipboard()
    {
        if (_clipboardBefore is { Length: > 0 } before)
            try { _context.Game.Clipboard.SetText(before); }
            catch (Exception e) { _context.Logger.Warn($"price check: clipboard not restored: {e.Message}"); }
        _clipboardBefore = null;
    }

    internal static bool IsItemText(string? t) =>
        t?.TrimStart() is { } s && (s.StartsWith("Item Class: ", StringComparison.Ordinal) || s.StartsWith("Rarity: ", StringComparison.Ordinal))
        && s.Contains("--------", StringComparison.Ordinal);

    // ---- the server ----

    async Task Check(string itemText, int seq)
    {
        try
        {
            using var ms = new MemoryStream();
            using (var w = new Utf8JsonWriter(ms)) { w.WriteStartObject(); w.WriteString("rawText", itemText); w.WriteEndObject(); }
            using var doc = await Post("/api/le/price-check", Encoding.UTF8.GetString(ms.ToArray())).ConfigureAwait(false);
            var card = PriceCheckCard.Parse(doc.RootElement);
            if (seq == _checkSeq) { _card = card; _placedUntil = Environment.TickCount64 + 250; }
        }
        catch (Exception e) { if (seq == _checkSeq) _error = e is HttpRequestException { StatusCode: null } or TaskCanceledException ? "LE.trade is not reachable (is the market running?)" : e.Message; }
    }

    async Task Search(PriceCheckCard card, string body, int seq)
    {
        try
        {
            using var doc = await Post("/api/le/price-check/listings", body).ConfigureAwait(false);
            if (seq == _searchSeq) { card.Listings = PriceCheckCard.ReadListings(doc.RootElement, DateTimeOffset.UtcNow); _error = null; }
        }
        catch (Exception e) { if (seq == _searchSeq && _card == card) _error = "search failed: " + e.Message; }
    }

    async Task<JsonDocument> Post(string path, string json)
    {
        using var body = new StringContent(json, Encoding.UTF8);
        body.Headers.ContentType = new MediaTypeHeaderValue("application/json");
        using var res = await _http.PostAsync(ServerAddress.Url + path, body).ConfigureAwait(false);
        string text = await res.Content.ReadAsStringAsync().ConfigureAwait(false);
        if (res.IsSuccessStatusCode) return JsonDocument.Parse(text);
        string? why = null;
        try
        {
            using var doc = JsonDocument.Parse(text);
            if (doc.RootElement.TryGetProperty("error", out var e)) why = e.ValueKind == JsonValueKind.Object && e.TryGetProperty("message", out var m) ? m.GetString() : e.ToString();
        }
        catch (JsonException) { }
        throw new HttpRequestException(why ?? $"LE.trade answered {(int)res.StatusCode}", null, res.StatusCode);
    }

    void OpenOnSite(string searchId)
    {
        string url = $"{ServerAddress.Url}/trade/search/Allflame/{Uri.EscapeDataString(searchId)}";
        _ = Task.Run(() =>
        {
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true })?.Dispose(); }
            catch (Exception e) { _error = "The browser did not open: " + e.Message; }
        });
    }

    // ---- the card ----

    static uint Rgb(int rgb) => 0xFF000000u | (uint)((rgb & 0xFF) << 16) | (uint)(rgb & 0xFF00) | (uint)((rgb >> 16) & 0xFF);
    static readonly uint Gold = Rgb(0xE5C07B), Dim = Rgb(0x8C8A82), Red = Rgb(0xE07070), Orange = Rgb(0xD9A441), Green = Rgb(0x66CC66),
        Blue = Rgb(0x8888FF), Grey = Rgb(0x9AA0B8), White = Rgb(0xE8E4DA);
    // frameType: normal, magic, rare, unique, gem, currency.
    static readonly uint[] Rarity = [Rgb(0xC8C8C8), Rgb(0x8888FF), Rgb(0xFFFF77), Rgb(0xAF6025), Rgb(0x1BA29B), Rgb(0xAA9E82)];

    void Frame(IOverlayDraw ui)
    {
        if (_copyUntil != 0) PollClipboard();
        if (!_open) return;
        if (!_pinned && MouseLeft(ui)) { Close(); return; }
        var card = _card;
        if (card is not null && _refilterAt != 0 && Environment.TickCount64 >= _refilterAt)
        {
            _refilterAt = 0;
            _ = Search(card, card.EditedSearch(), ++_searchSeq);
        }

        Place(ui);
        bool open = true;
        if (ui.BeginWindow("LE.trade price check###le-trade.price-check", ref open,
            OverlayWindowFlags.AlwaysAutoResize | OverlayWindowFlags.NoSavedSettings | OverlayWindowFlags.NoFocusOnAppearing | OverlayWindowFlags.NoCollapse))
            Draw(ui, card);
        ui.EndWindow();
        if (!open) Close();
    }

    /// <summary>The mouse went into the card and out again, or well away from where the key was pressed.</summary>
    bool MouseLeft(IOverlayDraw ui)
    {
        if (ui.State.WantCaptureMouse) { _entered = true; return false; }
        var (x, y) = _context.Game.Input.MousePosition;
        double away = 140 * ui.Scale, dx = x - _origin.X, dy = y - _origin.Y;
        return _entered || dx * dx + dy * dy > away * away;
    }

    /// <summary>Beside the mouse on the side with more room, never over the screen's edge. A pinned card keeps the place the
    /// player drags it to once its answer is drawn.</summary>
    void Place(IOverlayDraw ui)
    {
        float s = ui.Scale, width = 470 * s, gap = 16 * s, w = Math.Max(ui.State.DisplayWidth, 640), h = Math.Max(ui.State.DisplayHeight, 480);
        bool left = _origin.X + gap + width > w, up = _origin.Y > h / 2;
        float y = Math.Clamp(_origin.Y + (up ? 40 : -40) * s, 0, h);
        ui.SetNextWindowPos(Math.Clamp(_origin.X + (left ? -gap : gap), left ? Math.Min(width, w) : 0, w), y,
            !_pinned || Environment.TickCount64 < _placedUntil ? OverlayCond.Always : OverlayCond.Appearing, left ? 1f : 0f, up ? 1f : 0f);
        ui.SetNextWindowSizeConstraints(width, 0, width, up ? y : h - y);
        ui.SetNextWindowBgAlpha(0.96f);
    }

    void Draw(IOverlayDraw ui, PriceCheckCard? card)
    {
        ui.Checkbox("Keep open", ref _pinned);
        if (_error is { } error) ui.TextWrapped(error, Red);
        if (card is null) { if (_error is null) ui.TextDisabled("Checking ..."); return; }

        ui.TextWrapped(card.Title, card.Kind == "currency" ? Rarity[5] : card.FrameType >= 0 && card.FrameType < Rarity.Length ? Rarity[card.FrameType] : White);
        ui.Separator();
        Price(ui, card);
        if (card.Trend is { } trend) Trend(ui, card, trend);
        if (card.Craft is { } craft) Craft(ui, card, craft);
        foreach (var (text, deadly) in card.Warnings) ui.TextWrapped(text, deadly ? Red : Orange);
        if (card.Kind == "map" && card.Warnings.Count == 0) ui.TextColored(Green, "No dangerous map mods.");
        if (card.Filters.Count > 0) Filters(ui, card);
        if (card.Relaxed.Count > 0) ui.TextWrapped("No offers as copied, so: " + string.Join("; ", card.Relaxed), Orange);
        if (card.Listings is { } listings) Listings(ui, listings);
        foreach (string line in card.Unmatched) ui.TextWrapped("? " + line, Dim);

        ui.Separator();
        if (card.Listings is { SearchId.Length: > 0 } l)
        {
            if (ui.Button("Open on LE.trade")) OpenOnSite(l.SearchId);
            ui.SameLine();
        }
        ui.TextDisabled(FormattableString.Invariant($"league day {card.LeagueDay:0.0}"));
    }

    static void Price(IOverlayDraw ui, PriceCheckCard card)
    {
        if (card.Kind != "map" || card.FairChaos is not null)
        {
            ui.Text("LE.trade Fair Value");
            ui.SameLine();
            ui.TextColored(Gold, card.Money(card.FairChaos));
            if (card.FairChaos is { } chaos && chaos >= Math.Max(card.Divine, 1)) { ui.SameLine(); ui.TextDisabled(FormattableString.Invariant($"{chaos:0} c")); }
        }
        if (card.Stack is { } stack) ui.TextDisabled(stack);
        else if (card.Listings is { } l) ui.Text($"Cheapest listed: {card.Money(l.CheapestChaos)}, {l.Total} on the market");
        if (card.Message is { } message && card.Kind != "map") ui.TextWrapped(message, Dim);
    }

    static void Trend(IOverlayDraw ui, PriceCheckCard card, CardTrend t)
    {
        float w = 120 * ui.Scale, h = 28 * ui.Scale, lo = t.Points.Min(), hi = t.Points.Max();
        float X(int i) => i * w / (t.Points.Length - 1);
        float Y(float v) => hi > lo ? h - 2 - (v - lo) / (hi - lo) * (h - 4) : h / 2;
        ui.BeginCanvas("trend", w, h, 0);
        for (int i = 1; i < t.Points.Length; i++) ui.CanvasLine(X(i - 1), Y(t.Points[i - 1]), X(i), Y(t.Points[i]), Gold, 1.5f);
        ui.EndCanvas();
        ui.SameLine();
        ui.BeginGroup();
        ui.Text($"{t.Label}: {card.Money(t.Last)}");
        ui.TextColored(t.Change > 0 ? Green : t.Change < 0 ? Red : Dim, FormattableString.Invariant($"{t.Change:+0;-0;0} % in {t.Days}d"));
        ui.EndGroup();
    }

    static void Craft(IOverlayDraw ui, PriceCheckCard card, CardCraft craft)
    {
        ui.Text(craft.Summary);
        if (craft.Dead > 0) { ui.SameLine(); ui.TextColored(Red, $"{craft.Dead} dead"); }
        if (card.Approximate) { ui.SameLine(); ui.TextColored(Orange, "approximate"); }
        if (craft.Path is { } path) ui.TextWrapped("Cheapest craft: " + path, Dim);
        if (craft.NotInLocalExile is { } missing) ui.TextWrapped("Not in LocalExile yet: " + missing, Orange);
        if (craft.Formula.Count == 0) return;
        // The content always goes out: LECE skips a closed header's natively.
        ui.BeginCollapsingHeader("Price formula");
        foreach (string line in craft.Formula) ui.TextWrapped(line, Dim);
        ui.EndCollapsingHeader();
    }

    void Filters(IOverlayDraw ui, PriceCheckCard card)
    {
        float s = ui.Scale;
        bool changed = false;
        ui.BeginTable("filters", 3, OverlayTableFlags.None);
        ui.TableSetupColumn("use", OverlayTableColumnFlags.WidthFixed, 62 * s);
        ui.TableSetupColumn("mod", OverlayTableColumnFlags.WidthStretch, 1f);
        ui.TableSetupColumn("min", OverlayTableColumnFlags.WidthFixed, 64 * s);
        for (int i = 0; i < card.Filters.Count; i++)
        {
            var f = card.Filters[i];
            ui.PushId(i);
            ui.TableNextRow();
            ui.TableNextColumn();
            changed |= ui.Checkbox("##use", ref f.Selected);
            ui.SameLine();
            ui.TextColored(f.Useful ? Gold : Dim, f.Tag);
            ui.TableNextColumn();
            ui.TextWrapped(f.Text, f.Kind == "crafted" ? Rgb(0xB4B4FF) : f.Kind == "fractured" ? Rgb(0xA29162) : f.Section == "explicit" ? Blue : Grey);
            ui.TableNextColumn();
            if (f.HasMin)
            {
                ui.SetNextItemWidth(-1f);
                if (ui.InputFloat("##min", ref f.Min, format: f.Whole ? "%.0f" : "%.1f")) f.Selected = changed = true;
            }
            ui.PopId();
        }
        ui.EndTable();
        if (changed && card.CanSearch) _refilterAt = Environment.TickCount64 + RefilterDelayMs;
    }

    static void Listings(IOverlayDraw ui, CardListings listings)
    {
        ui.Separator();
        if (listings.Rows.Count == 0) { ui.TextWrapped("No comparable offers. Untick filters or lower minimums.", Dim); return; }
        float s = ui.Scale;
        ui.BeginTable("listings", 4, OverlayTableFlags.None);
        ui.TableSetupColumn("price", OverlayTableColumnFlags.WidthFixed, 72 * s);
        ui.TableSetupColumn("item", OverlayTableColumnFlags.WidthStretch, 1f);
        ui.TableSetupColumn("seller", OverlayTableColumnFlags.WidthFixed, 120 * s);
        ui.TableSetupColumn("age", OverlayTableColumnFlags.WidthFixed, 34 * s);
        foreach (var row in listings.Rows)
        {
            ui.TableNextRow();
            ui.TableNextColumn();
            ui.Text(row.Price);
            ui.TableNextColumn();
            ui.TextColored(White, row.Name);
            ui.TableNextColumn();
            ui.TextColored(row.Status switch { "afk" => Orange, "offline" => Dim, _ => Green }, row.Seller);
            ui.TableNextColumn();
            ui.TextDisabled(row.Age);
        }
        ui.EndTable();
    }

    // ---- Ctrl+C to the game ----

    /// <summary>Ctrl+C as real key input; Ctrl only when the player does not hold it already. Never Alt: the game copies mod
    /// names and tiers without it, and Alt is also its Pin Popups key.</summary>
    static void SendCopy(bool ctrlHeld)
    {
        const ushort ctrl = 0x11, c = 0x43;
        (ushort Key, bool Up)[] keys = ctrlHeld ? [(c, false), (c, true)] : [(ctrl, false), (c, false), (c, true), (ctrl, true)];
        var input = new Input[keys.Length];
        for (int i = 0; i < keys.Length; i++)
            input[i] = new Input { Type = 1, Key = keys[i].Key, Scan = (ushort)MapVirtualKeyW(keys[i].Key, 0), Flags = keys[i].Up ? 2u : 0u };
        SendInput((uint)input.Length, input, Marshal.SizeOf<Input>());
    }

    /// <summary>Win32 INPUT with its KEYBDINPUT member (x64: 40 bytes, the union is as big as MOUSEINPUT).</summary>
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    struct Input
    {
        [FieldOffset(0)] public uint Type;
        [FieldOffset(8)] public ushort Key;
        [FieldOffset(10)] public ushort Scan;
        [FieldOffset(12)] public uint Flags;
    }

    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint code, uint mapType);
}
