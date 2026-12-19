using System.Globalization;
using System.Text;
using System.Text.Json;

namespace LeTrade.Client;

/// <summary>One mod of the checked item as a search filter; the player ticks it and edits its minimum.</summary>
sealed class CardFilter
{
    public required string Id, Text, Tag, Section, Kind;
    public bool Useful, Selected, HasMin;
    public float Min;
    /// <summary>A whole-number stat: its minimum is shown without decimals.</summary>
    public bool Whole;
}

sealed record CardListing(string Price, string Name, string Seller, string Status, string Age);
sealed record CardListings(string SearchId, int Total, double? CheapestChaos, IReadOnlyList<CardListing> Rows);
sealed record CardTrend(string Label, float[] Points, double Last, int Change, int Days);
sealed record CardCraft(string Summary, int Dead, string? Path, string? NotInLocalExile, IReadOnlyList<string> Formula);

/// <summary>
/// The LE.trade server's answer to POST /api/le/price-check (price-check.ts), ready to draw. The web page /overlay shows the
/// same answer in a browser. Only <see cref="Filters"/> and <see cref="Listings"/> change after it is read.
/// </summary>
sealed class PriceCheckCard
{
    public required string Kind, Title;
    public int FrameType = -1;
    public double? FairChaos;
    public double Divine, Mirror, LeagueDay;
    public bool Approximate;
    public string? Message, Stack;
    public CardCraft? Craft;
    public CardTrend? Trend;
    public IReadOnlyList<(string Text, bool Deadly)> Warnings = [];
    public IReadOnlyList<string> Unmatched = [], Relaxed = [];
    public IReadOnlyList<CardFilter> Filters = [];
    public volatile CardListings? Listings;
    JsonElement _query;
    public bool CanSearch => _query.ValueKind == JsonValueKind.Object;

    static string F(FormattableString s) => FormattableString.Invariant(s);

    /// <summary>A chaos amount in the currency a player names it in, as on the LE.trade page.</summary>
    public string Money(double? chaos)
    {
        if (chaos is not { } c) return "-";
        if (Mirror > 0 && c >= Mirror * 0.95) return F($"{(c / Mirror).ToString(c >= Mirror * 10 ? "0" : "0.0", CultureInfo.InvariantCulture)} 魔镜");
        if (Divine > 0 && c >= Divine) return F($"{(c / Divine).ToString(c >= Divine * 10 ? "0" : "0.0", CultureInfo.InvariantCulture)} 神圣");
        return F($"{c.ToString(c >= 10 ? "0" : c >= 1 ? "0.#" : "0.###", CultureInfo.InvariantCulture)} 混沌");
    }

    public static PriceCheckCard Parse(JsonElement r)
    {
        var rates = r.GetProperty("rates");
        var card = new PriceCheckCard
        {
            Kind = Str(r, "kind") ?? "unknown",
            Title = Str(r, "title") ?? "",
            FairChaos = Num(r, "fairValueChaos"),
            Divine = Num(rates, "divine") ?? 0,
            Mirror = Num(rates, "mirror") ?? 0,
            LeagueDay = Num(r, "leagueDay") ?? 0,
            Approximate = Bool(r, "approximate"),
            Message = Str(r, "message"),
            FrameType = r.TryGetProperty("item", out var item) ? (int)(Num(item, "frameType") ?? 0) : -1,
            Warnings = [.. Items(r, "warnings").Select(w => ($"{Str(w, "label")}: {Str(w, "line")}", Str(w, "level") == "deadly"))],
            Unmatched = Strings(r, "unmatched"),
            Relaxed = Strings(r, "relaxed"),
            Filters = [.. Items(r, "filters").Select(ReadFilter)],
            _query = r.TryGetProperty("query", out var q) ? q.Clone() : default,
        };
        if (r.TryGetProperty("stack", out var stack))
            card.Stack = F($"{Num(stack, "size")} 个 × 每个 {card.Money(Num(stack, "each"))}（法斯特，赛季第 {card.LeagueDay:0.0} 天）");
        if (r.TryGetProperty("listings", out var l)) card.Listings = ReadListings(l, DateTimeOffset.UtcNow);
        if (r.TryGetProperty("breakdown", out var b)) card.Craft = ReadCraft(b);
        if (r.TryGetProperty("history", out var h)) card.Trend = ReadTrend(h);
        return card;
    }

    static CardFilter ReadFilter(JsonElement f)
    {
        string section = Str(f, "section") ?? "";
        double? min = Num(f, "min"), tier = Num(f, "tier");
        return new CardFilter
        {
            Id = Str(f, "id") ?? "", Text = Str(f, "text") ?? "", Section = section, Kind = Str(f, "kind") ?? "",
            Tag = tier is > 0 ? F($"T{tier}") : section switch { "pseudo" => "sum", "implicit" => "imp", "enchant" => "ench", _ => "" },
            Useful = Bool(f, "useful"), Selected = Bool(f, "selected"),
            HasMin = min is not null, Min = (float)(min ?? 0), Whole = min is { } m && m == Math.Floor(m) && Num(f, "value") is { } v && v == Math.Floor(v),
        };
    }

    public static CardListings ReadListings(JsonElement l, DateTimeOffset now)
    {
        var rows = Items(l, "rows").ToList();
        return new CardListings(Str(l, "searchId") ?? "", (int)(Num(l, "total") ?? 0), rows.Count > 0 ? Num(rows[0], "priceChaos") : null,
        [
            .. rows.Select(o =>
            {
                var price = o.GetProperty("price");
                string currency = Str(price, "currency") switch { "divine" => "神圣", "chaos" => "混沌", var c => c ?? "" };
                double minutes = Math.Max(0, (now - DateTimeOffset.FromUnixTimeMilliseconds((long)(Num(o, "indexedAt") ?? 0))).TotalMinutes);
                string name = Str(o, "name") is { Length: > 0 } n ? n : Str(o, "baseType") ?? "";
                return new CardListing(F($"{Num(price, "amount"):0.#} {currency}"), name, Str(o, "seller") ?? "", Str(o, "status") ?? "",
                    minutes < 60 ? F($"{minutes:0} 分钟") : minutes < 1440 ? F($"{minutes / 60:0} 小时") : F($"{minutes / 1440:0} 天"));
            }),
        ]);
    }

    static CardCraft ReadCraft(JsonElement b)
    {
        double t1 = Num(b, "strongT1") ?? 0;
        string missing = string.Join(", ", Strings(b, "notInLocalExile"));
        return new CardCraft(F($"{Str(b, "archetype") ?? "无匹配流派"}   有效词缀 {Num(b, "strong")} 条{(t1 > 0 ? F($"（其中 {t1} 条 T1）") : "")}"),
            (int)(Num(b, "dead") ?? 0), Str(b, "path"), missing.Length > 0 ? missing : null, Strings(b, "formula"));
    }

    static string LocalizeTrendLabel(string label)
    {
        if (label.StartsWith("Rare ", StringComparison.Ordinal)) return "稀有 " + label[5..];
        if (label.EndsWith(" (base)", StringComparison.Ordinal)) return label[..^7] + "（基底）";
        return label;
    }

    static CardTrend? ReadTrend(JsonElement h)
    {
        var points = Items(h, "points").Select(p => (T: Num(p, "t") ?? 0, Avg: Num(p, "avg") ?? 0)).ToList();
        if (points.Count < 2) return null;
        double first = points[0].Avg, last = points[^1].Avg;
        return new CardTrend(LocalizeTrendLabel(Str(h, "label") ?? ""), [.. points.Select(p => (float)p.Avg)], last,
            first > 0 ? (int)Math.Round((last / first - 1) * 100) : 0, Math.Max(1, (int)Math.Round((points[^1].T - points[0].T) / 86_400_000)));
    }

    /// <summary>The body of POST /api/le/price-check/listings: the server's own search with the ticked filters as its stats.</summary>
    public string EditedSearch()
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            w.WriteStartObject();
            w.WriteStartObject("query");
            foreach (var p in _query.EnumerateObject())
            {
                if (p.Name != "query") { p.WriteTo(w); continue; }
                w.WriteStartObject("query");
                foreach (var inner in p.Value.EnumerateObject()) if (inner.Name != "stats") inner.WriteTo(w);
                w.WriteStartArray("stats");
                w.WriteStartObject();
                w.WriteString("type", "and");
                w.WriteStartArray("filters");
                foreach (var f in Filters)
                {
                    if (!f.Selected) continue;
                    w.WriteStartObject();
                    w.WriteString("id", f.Id);
                    w.WriteStartObject("value");
                    // Through decimal: the float 1.2 would go out as 1.2000000476837158 and miss an item with exactly 1.2.
                    if (f.HasMin && float.IsFinite(f.Min)) w.WriteNumber("min", (decimal)Math.Clamp(f.Min, -1e9f, 1e9f));
                    w.WriteEndObject();
                    w.WriteEndObject();
                }
                w.WriteEndArray();
                w.WriteEndObject();
                w.WriteEndArray();
                w.WriteEndObject();
            }
            w.WriteEndObject();
            w.WriteEndObject();
        }
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    static string? Str(JsonElement o, string k) => o.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    static double? Num(JsonElement o, string k) => o.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : null;
    static bool Bool(JsonElement o, string k) => o.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.True;
    static IEnumerable<JsonElement> Items(JsonElement o, string k) => o.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.Array ? v.EnumerateArray() : [];
    static IReadOnlyList<string> Strings(JsonElement o, string k) => [.. Items(o, k).Select(e => e.GetString() ?? "")];
}
