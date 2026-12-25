using System.Buffers.Binary;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using GameServer.Core.Protocol.Instance;
using GameServer.Modding;

namespace LeTrade.Bridge;

/// <summary>
/// ASYNC-TRADE.md phase D (spike): the client's Trade Market panel ("The Market") talks GGG's trade API through the game
/// connection (Ghidra, CHANGELOG "Trade Market (Phase D)"). Each request carries a request number; the answer echoes it and
/// carries the API's JSON, packed as [u32 length][LZ4 block] of [u32 length][JSON]. LE.trade serves the same API, so the mod
/// only translates: data requests → <c>/api/trade/data/*</c>, search (0x1e2) → <c>/api/trade/search</c>, fetch (0x1e4) →
/// <c>/api/trade/fetch</c> plus each listed item as a game item (0x01e5). Everything it sees and sends is logged, so the open
/// points (which answer id, status values) can be read off one session. A mapping file
/// <c>data/mods/le-trade-bridge/market-map.json</c> (<c>{"0x01da": "/api/trade/data/items", …}</c>) overrides the guessed data mapping
/// without a rebuild.
/// </summary>
sealed class MarketPanel(IModContext mod, Func<int> port, MarketPurchases purchases)
{
    public static readonly ushort[] Requests = [0x01da, 0x01dc, 0x01e0, 0x01e2, 0x01e4, 0x01e6, 0x01e8, 0x01ea, 0x01ec];
    static readonly string MapFile = Path.Combine("data", "mods", "le-trade-bridge", "market-map.json");
    static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(10) };
    static readonly Lazy<IReadOnlyDictionary<string, string>> MarketLabelTranslations = new(LoadMarketLabelTranslations);
    static readonly Lazy<MarketItemLexicon> MarketItemNames = new(LoadMarketItemLexicon);
    static readonly JsonSerializerOptions MarketJson = new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    uint _nextItemId = 0x78000000;

    /// <summary>Guess from address order (senders 0x1408c3000/3070/30e0, JSON readers items/stats/filters in the same order).</summary>
    static readonly Dictionary<ushort, string> DefaultMap = new()
    {
        [0x01da] = "/api/trade/data/items",
        [0x01dc] = "/api/trade/data/stats",
        [0x01e0] = "/api/trade/data/filters",
    };

    public async Task<bool> OnRequest(Player player, byte[] m)
    {
        try { await Handle(player, m); }
        catch (Exception e) { mod.Log($"market: 0x{Id(m):x4} failed: {e}"); }
        return true;
    }

    static ushort Id(byte[] m) => BinaryPrimitives.ReadUInt16BigEndian(m);

    async Task Handle(Player player, byte[] m)
    {
        ushort id = Id(m);
        byte flag = m[2];
        uint number = BinaryPrimitives.ReadUInt32BigEndian(m.AsSpan(3, 4));
        int pos = 7;
        mod.Log($"market: C→S 0x{id:x4} flag {flag} request {number} ({m.Length} B): {Hex(m, 64)}");
        var me = PlayerOf(player);
        switch (id)
        {
            case 0x01da or 0x01dc or 0x01e0:
            {
                string? path = MapOf(id);
                if (path is null) { await Answer(me, id, number, "{\"result\":[]}"); break; }
                // The client asks for items / stats / filters once when the Market opens and keeps what it gets: an empty
                // list while LE.trade is still starting (a big market takes a while to fill) left the name search without
                // suggestions for the whole session. So these wait for the server, in the background: the gateway handles
                // a client's packets one after another, and blocking here would hold up everything else the player does.
                _ = Task.Run(() => AnswerWhenUp(me, id, number, path));
                break;
            }
            case 0x01e2:
            {
                byte[] blob = ReadCint(m, ref pos);
                string body = Unpack(blob) ?? Encoding.UTF8.GetString(blob);
                mod.Log($"market: search body {body}");
                string upstreamBody = TranslateMarketSearchBody(body);
                if (upstreamBody != body) mod.Log($"market: search translated for upstream {upstreamBody}");
                string json = await Post("/api/trade/search/LE", upstreamBody);
                await Answer(me, id, number, json);
                break;
            }
            case 0x01e4:
            {
                byte[] blob = ReadCint(m, ref pos);
                string text = Unpack(blob) ?? Encoding.UTF8.GetString(blob);
                string extra = ReadStr(m, ref pos);
                mod.Log($"market: fetch \"{text}\" extra \"{extra}\"");
                string json = InGameListings(await Get("/api/trade/fetch/" + text));
                string ids = text.Split('?')[0];
                var items = await Items(ids, player);
                json = KeepItemsWithPayload(json, items);
                await Answer(me, id, number, json, items);
                break;
            }
            case 0x01e6 or 0x01e8 or 0x01ea:
            {
                string text = ReadStr(m, ref pos);
                byte? tail = pos < m.Length ? m[pos] : null;
                mod.Log($"market: 0x{id:x4} text \"{text}\" u8 {tail}");
                // "Travel to Hideout" sends the listing's hideout_token (LE.trade: the offer id). Which of these ids carries
                // it is not known yet: any text that is a token travels.
                string travel = await TravelBy(player, text);
                await Answer(me, id, number, travel);
                break;
            }
            case 0x01ec:
                await Answer(me, id, number, "{\"result\":[],\"pagination\":{\"page\":1,\"per_page\":20,\"total\":0}}");
                break;
        }
    }

    /// <summary>The fetch JSON for the game: a listing with a hideout_token is an async-trade listing, bought by travelling to
    /// the hideout, so its whisper goes (the client then shows "Travel to Hideout"). Also drops any extended.hashes entry
    /// without a non-empty stat id string: the PoE C++ client reads entry[0] as std::string and throws std::bad_variant_access
    /// on null.</summary>
    static string InGameListings(string json)
    {
        try
        {
            if (JsonNode.Parse(json) is not JsonObject root || root["result"] is not JsonArray results) return json;
            foreach (var r in results.OfType<JsonObject>())
            {
                if (r["listing"] is JsonObject l && l["hideout_token"] is not null) l.Remove("whisper");
                if (r["item"]?["extended"]?["hashes"] is JsonObject hashes)
                    foreach (var (_, list) in hashes)
                        if (list is JsonArray arr)
                            for (int i = arr.Count - 1; i >= 0; i--)
                                if (arr[i] is JsonArray pair && (pair.Count < 1 || pair[0] is not JsonValue v || !v.TryGetValue<string>(out var s) || s.Length == 0))
                                    arr.RemoveAt(i);
            }
            return root.ToJsonString();
        }
        catch (JsonException) { return json; }
    }

    async Task<string> TravelBy(Player player, string token)
    {
        if (token.Length == 0 || token.Length > 2000) return "{\"result\":[]}";
        JsonObject? target;
        // ?buyer: from here on the item is reserved for this character (LE.trade refuses when someone else holds it).
        string buyer = CharacterName(player);
        try
        {
            using var r = await Http.GetAsync($"http://127.0.0.1:{port()}/api/le/game/travel/{Uri.EscapeDataString(token)}?buyer={Uri.EscapeDataString(buyer)}");
            target = await r.Content.ReadFromJsonAsync<JsonObject>();
            if (!r.IsSuccessStatusCode)
            {
                string why = (string?)target?["error"] ?? $"LE.trade answered {(int)r.StatusCode}";
                await PlayerOf(player).Tell($"LE.trade 原因：{why}");
                return "{\"error\":{\"code\":1,\"message\":\"" + JsonEncodedText.Encode(why) + "\"}}";
            }
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException) { mod.Log($"market: travel {token}: {e.Message}"); return "{\"result\":[]}"; }
        if (target is null) return "{\"result\":[]}";
        target["who"] = CharacterName(player);
        var (ok, message) = purchases.Travel(target);
        mod.Log($"market: travel {token}: {message}");
        if (!ok) await PlayerOf(player).Tell($"LE.trade 消息：{message}");
        return ok ? "{\"success\":true}" : "{\"error\":{\"code\":1,\"message\":\"" + JsonEncodedText.Encode(message) + "\"}}";
    }

    string? MapOf(ushort id)
    {
        try
        {
            if (File.Exists(MapFile) && JsonNode.Parse(File.ReadAllText(MapFile)) is JsonObject map && (string?)map[$"0x{id:x4}"] is { } p) return p;
        }
        catch (Exception e) when (e is IOException or JsonException) { mod.Log($"market: {MapFile}: {e.Message}"); }
        return DefaultMap.GetValueOrDefault(id);
    }

    /// <summary>How long a data request waits for a LE.trade server that is not up yet (starting, or restarting after a
    /// settings change) before it answers an empty list.</summary>
    static readonly TimeSpan StartupWait = TimeSpan.FromSeconds(120);

    static readonly string MarketDataCacheDirectory = Path.Combine("data", "mods", "le-trade-bridge", "market-data-cache");
    readonly Lazy<string> MarketDataCacheTag = new(() => FindMarketDataCacheTag(mod.Folder));

    /// <summary>These three tables are game data, not stock: use the last response from this exact server bundle at
    /// once, so a large SQLite restore does not hold the market's filter controls hostage. The bundle hash is part of
    /// the cache name, so upgrading LE.trade invalidates it.</summary>
    string? ReadCachedMarketData(ushort id)
    {
        try
        {
            string tag = MarketDataCacheTag.Value;
            if (tag.Length == 0) return null;
            string path = Path.Combine(MarketDataCacheDirectory, $"{tag}-0x{id:x4}.json");
            return File.Exists(path) ? File.ReadAllText(path) : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            mod.Log($"market: cached data for 0x{id:x4}: {e.Message}");
            return null;
        }
    }

    static string FindMarketDataCacheTag(string directory)
    {
        try
        {
            string bundle = Path.Combine(directory, "server", "le-trade-server.mjs");
            if (!File.Exists(bundle)) return "";
            return Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(bundle)))[..16].ToLowerInvariant();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return "";
        }
    }

    void RememberMarketData(ushort id, string rawJson)
    {
        try
        {
            string tag = MarketDataCacheTag.Value;
            if (tag.Length == 0) return;
            Directory.CreateDirectory(MarketDataCacheDirectory);
            string path = Path.Combine(MarketDataCacheDirectory, $"{tag}-0x{id:x4}.json");
            if (File.Exists(path) && File.ReadAllText(path) == rawJson) return;
            string temporary = path + ".tmp";
            File.WriteAllText(temporary, rawJson, new UTF8Encoding(false));
            File.Move(temporary, path, overwrite: true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            mod.Log($"market: saving cached data for 0x{id:x4}: {e.Message}");
        }
    }

    static string TranslateMarketData(ushort id, string json) =>
        id == 0x01e0 ? TranslateMarketFilterLabels(json)
        : id == 0x01da ? TranslateMarketItemNames(json)
        : id == 0x01dc ? TranslateMarketStats(json)
        : json;

    /// <summary>These three game-data answers wait for LE.trade only when no cache exists for this bundle. Once a
    /// server answers, its raw response is kept and later sessions do not depend on the large stock restore. The
    /// upstream 120s fallback bounds a first-run wait; a successful response is never replaced by an empty list.</summary>
    async Task AnswerWhenUp(IPlayer me, ushort id, uint number, string path)
    {
        try
        {
            if (ReadCachedMarketData(id) is { } cached)
            {
                mod.Log($"market: GET {path}: answered from the cached static data");
                await Answer(me, id, number, TranslateMarketData(id, cached));
                return;
            }
            var until = DateTime.UtcNow + StartupWait;
            int tries = 0;
            DateTime nextWaitingLog = DateTime.MinValue;
            string? json = null;
            bool fromServer = false;
            while (json is null)
            {
                tries++;
                try
                {
                    json = await Http.GetStringAsync($"http://127.0.0.1:{port()}{path}");
                    fromServer = true;
                }
                catch (Exception e) when (e is HttpRequestException or TaskCanceledException)
                {
                    if (DateTime.UtcNow >= until)
                    {
                        mod.Log($"market: GET {path}: {e.Message}; gave up after {tries} tries");
                        json = "{\"result\":[]}";
                        break;
                    }
                    DateTime now = DateTime.UtcNow;
                    if (tries == 1 || now >= nextWaitingLog)
                    {
                        nextWaitingLog = now.AddSeconds(30);
                        mod.Log($"market: GET {path}: {e.Message}; waiting for LE.trade readiness (attempt {tries})");
                    }
                    await Task.Delay(1000);
                }
            }
            if (tries > 1) mod.Log($"market: GET {path}: answered after {tries} tries once LE.trade became ready");
            if (fromServer) RememberMarketData(id, json);
            await Answer(me, id, number, TranslateMarketData(id, json));
        }
        catch (Exception e) { mod.Log($"market: 0x{id:x4} request {number} failed: {e}"); }
    }

    static readonly Lazy<IReadOnlyDictionary<string, string>> MarketStatTranslations = new(LoadMarketStatTranslations);

    static IReadOnlyDictionary<string, string> LoadMarketStatTranslations()
    {
        using var stream = typeof(MarketPanel).Assembly.GetManifestResourceStream("LeTrade.Bridge.trade-market-stats-zh.json")
            ?? throw new InvalidDataException("The embedded Simplified Chinese market-stat dictionary is missing.");
        return JsonSerializer.Deserialize<Dictionary<string, string>>(stream)
            ?? throw new InvalidDataException("The embedded Simplified Chinese market-stat dictionary is invalid.");
    }

    /// <summary>Display-only localization: keep each stat entry's stable ID and type byte-for-byte,
    /// replace only its visible text. Search, range filters and saved criteria still use the original IDs.</summary>
    static string TranslateMarketStats(string json)
    {
        try
        {
            if (JsonNode.Parse(json) is not JsonObject root || root["result"] is not JsonArray groups) return json;
            var labels = MarketLabelTranslations.Value;
            var stats = MarketStatTranslations.Value;
            foreach (var group in groups.OfType<JsonObject>())
            {
                TranslateLabel(group, "label", labels);
                if (group["entries"] is not JsonArray entries) continue;
                foreach (var entry in entries.OfType<JsonObject>())
                {
                    if (entry["id"] is JsonValue idValue && idValue.TryGetValue<string>(out string? id)
                        && id is not null && stats.TryGetValue(id, out string? target)
                        && entry["text"] is JsonValue textValue && textValue.TryGetValue<string>(out _))
                        entry["text"] = target;
                }
            }
            return root.ToJsonString(MarketJson);
        }
        catch (JsonException) { return json; }
    }

    static IReadOnlyDictionary<string, string> LoadMarketLabelTranslations()
    {
        using var stream = typeof(MarketPanel).Assembly.GetManifestResourceStream("LeTrade.Bridge.trade-market-zh.json")
            ?? throw new InvalidDataException("The in-game market Simplified Chinese dictionary is missing.");
        return JsonSerializer.Deserialize<Dictionary<string, string>>(stream)
            ?? throw new InvalidDataException("The in-game market Simplified Chinese dictionary is invalid.");
    }

    static void TranslateLabel(JsonObject? value, string key, IReadOnlyDictionary<string, string> dictionary)
    {
        if (value?[key] is JsonValue label && label.TryGetValue<string>(out string? source)
            && source is not null && dictionary.TryGetValue(source, out string? target))
            value[key] = target;
    }

    sealed class MarketItemLexicon
    {
        public IReadOnlyDictionary<string, string> Names { get; init; } = new Dictionary<string, string>();
        public IReadOnlyDictionary<string, string> Types { get; init; } = new Dictionary<string, string>();
        public IReadOnlyDictionary<string, string> Texts { get; init; } = new Dictionary<string, string>();
        public IReadOnlyDictionary<string, string> ReverseNames { get; init; } = new Dictionary<string, string>();
        public IReadOnlyDictionary<string, string> ReverseTypes { get; init; } = new Dictionary<string, string>();
        public IReadOnlyDictionary<string, string> ReverseTexts { get; init; } = new Dictionary<string, string>();
    }

    static IReadOnlyDictionary<string, string> LoadItemNameMap(JsonElement root, string property)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        if (root.TryGetProperty(property, out JsonElement map) && map.ValueKind == JsonValueKind.Object)
            foreach (JsonProperty pair in map.EnumerateObject())
                if (pair.Value.ValueKind == JsonValueKind.String && pair.Value.GetString() is { Length: > 0 } value)
                    result[pair.Name] = value;
        return result;
    }

    static IReadOnlyDictionary<string, string> ReverseItemNameMap(IReadOnlyDictionary<string, string> map)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        // Files are sorted by the English key, so a rare real-world translation collision deterministically keeps the first entry.
        foreach ((string english, string chinese) in map) result.TryAdd(chinese, english);
        return result;
    }

    static MarketItemLexicon LoadMarketItemLexicon()
    {
        using var stream = typeof(MarketPanel).Assembly.GetManifestResourceStream("LeTrade.Bridge.trade-market-items-zh.json")
            ?? throw new InvalidDataException("The embedded Simplified Chinese market item-name dictionary is missing.");
        using var document = JsonDocument.Parse(stream);
        var names = LoadItemNameMap(document.RootElement, "names");
        var types = LoadItemNameMap(document.RootElement, "types");
        var texts = LoadItemNameMap(document.RootElement, "texts");
        return new MarketItemLexicon
        {
            Names = names, Types = types, Texts = texts,
            ReverseNames = ReverseItemNameMap(names), ReverseTypes = ReverseItemNameMap(types), ReverseTexts = ReverseItemNameMap(texts),
        };
    }

    /// <summary>Display-only localization of item suggestions. The native client filters this list locally before it
    /// submits a search, so keep the original English entry next to each translated entry: Chinese input matches the
    /// translated entry, English input still matches the original alias. The reverse lexicon handles the former;
    /// untouched English input continues to index exactly as upstream expects.</summary>
    static string TranslateMarketItemNames(string json)
    {
        try
        {
            if (JsonNode.Parse(json) is not JsonObject root || root["result"] is not JsonArray groups) return json;
            var translations = MarketLabelTranslations.Value;
            var names = MarketItemNames.Value;
            foreach (var group in groups.OfType<JsonObject>())
            {
                TranslateLabel(group, "label", translations);
                if (group["entries"] is not JsonArray entries) continue;
                var sourceEntries = entries.OfType<JsonObject>().Select(entry => entry.DeepClone().AsObject()).ToList();
                var visibleEntries = new JsonArray();
                foreach (var sourceEntry in sourceEntries)
                {
                    var translatedEntry = sourceEntry.DeepClone().AsObject();
                    TranslateLabel(translatedEntry, "name", names.Names);
                    TranslateLabel(translatedEntry, "type", names.Types);
                    TranslateLabel(translatedEntry, "text", names.Texts);
                    // Localized entry first so Chinese/numeric queries prefer it; the English alias keeps
                    // client-side autocomplete searchable for English names, base types and combined text.
                    visibleEntries.Add(translatedEntry);
                    visibleEntries.Add(sourceEntry);
                }
                group["entries"] = visibleEntries;
            }
            return root.ToJsonString(MarketJson);
        }
        catch (JsonException) { return json; }
    }

    /// <summary>Translate only the user-entered item name/type fields back to the English values the upstream
    /// search indexes. Filter IDs, option values, stats, ranges, sort, discriminator and English queries stay unchanged.</summary>
    static string TranslateMarketSearchBody(string body)
    {
        try
        {
            if (JsonNode.Parse(body) is not JsonObject root || root["query"] is not JsonObject query) return body;
            var names = MarketItemNames.Value;
            bool changed = TranslateSearchField(query, "name", names.ReverseNames);
            changed |= TranslateSearchField(query, "type", names.ReverseTypes);
            if (query["term"] is JsonValue termValue && termValue.TryGetValue<string>(out string? term) && term is not null)
            {
                string translated = TranslateMarketSearchTerm(term, names);
                if (translated != term) { query["term"] = translated; changed = true; }
            }
            return changed ? root.ToJsonString(MarketJson) : body;
        }
        catch (JsonException) { return body; }
    }

    static bool TranslateSearchField(JsonObject query, string key, IReadOnlyDictionary<string, string> reverse)
    {
        if (query[key] is JsonValue value && value.TryGetValue<string>(out string? text)
            && text is not null && reverse.TryGetValue(text, out string? english))
        {
            query[key] = english;
            return true;
        }
        if (query[key] is JsonObject wrapped && wrapped["option"] is JsonValue option
            && option.TryGetValue<string>(out string? optionText) && optionText is not null
            && reverse.TryGetValue(optionText, out string? optionEnglish))
        {
            wrapped["option"] = optionEnglish;
            return true;
        }
        return false;
    }

    static string TranslateMarketSearchTerm(string term, MarketItemLexicon names)
    {
        string trimmed = term.Trim();
        if (trimmed.Length == 0) return term;
        if (names.ReverseTexts.TryGetValue(trimmed, out string? full)) return full;
        string[] words = trimmed.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        bool changed = false;
        for (int i = 0; i < words.Length; i++)
        {
            string word = words[i];
            string? english = null;
            if (!names.ReverseNames.TryGetValue(word, out english) && !names.ReverseTypes.TryGetValue(word, out english)) continue;
            words[i] = english;
            changed = true;
        }
        return changed ? string.Join(' ', words) : term;
    }

    static string TranslateMarketFilterLabels(string json)
    {
        try
        {
            if (JsonNode.Parse(json) is not JsonObject root || root["result"] is not JsonArray groups) return json;
            var translations = MarketLabelTranslations.Value;
            foreach (var group in groups.OfType<JsonObject>())
            {
                TranslateLabel(group, "title", translations);
                if (group["filters"] is not JsonArray filters) continue;
                foreach (var filter in filters.OfType<JsonObject>())
                {
                    TranslateLabel(filter, "text", translations);
                    if (filter["option"]?["options"] is JsonArray options)
                        foreach (var option in options.OfType<JsonObject>()) TranslateLabel(option, "text", translations);
                }
            }
            return root.ToJsonString(MarketJson);
        }
        catch (JsonException) { return json; }
    }

    async Task<string> Get(string path)
    {
        try { return await Http.GetStringAsync($"http://127.0.0.1:{port()}{path}"); }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException) { mod.Log($"market: GET {path}: {e.Message}"); return "{\"result\":[]}"; }
    }

    async Task<string> Post(string path, string body)
    {
        try
        {
            using var r = await Http.PostAsync($"http://127.0.0.1:{port()}{path}", new StringContent(body, Encoding.UTF8, "application/json"));
            return await r.Content.ReadAsStringAsync();
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException) { mod.Log($"market: POST {path}: {e.Message}"); return "{\"result\":[]}"; }
    }

    /// <summary>The fetched offers as game items (by listing id), built from LE.trade's /item_give specs.
    /// The JSON can arrive before every offer has its /item_give spec, especially on a cold or busy
    /// LE.trade process. Keep retrying the missing ids instead of accepting an answer that would
    /// leave price/seller rows with no item icon or tooltip.</summary>
    async Task<List<(string Id, byte[] Payload)>> Items(string ids, Player player)
    {
        string[] offerIds = ids.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Distinct(StringComparer.Ordinal).Take(20).ToArray();
        var built = new Dictionary<string, (string Id, byte[] Payload)>(StringComparer.Ordinal);
        var reported = new HashSet<string>(StringComparer.Ordinal);
        var random = new Random();
        DateTime until = DateTime.UtcNow.AddSeconds(20);
        int tries = 0;
        while (built.Count < offerIds.Length)
        {
            tries++;
            string missing = string.Join(',', offerIds.Where(id => !built.ContainsKey(id)));
            JsonObject? r = null;
            try
            {
                r = await Http.GetFromJsonAsync<JsonObject>($"http://127.0.0.1:{port()}/api/le/game/offers?ids={Uri.EscapeDataString(missing)}");
            }
            catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException)
            {
                mod.Log($"market: offers attempt {tries}: {e.Message}");
            }
            var returned = new HashSet<string>(StringComparer.Ordinal);
            foreach (var o in (r?["result"] as JsonArray ?? []).OfType<JsonObject>())
            {
                string offerId = (string?)o["offerId"] ?? "";
                returned.Add(offerId);
                if (built.ContainsKey(offerId)) continue;
                if (o["spec"] is not JsonObject spec)
                {
                    if (reported.Add(offerId)) mod.Log($"market: {offerId} has no game item: {(string?)o["error"]}");
                    continue;
                }
                var item = SpecItems.Build(spec, random, out string? error, out string? warning, player);
                if (item is null)
                {
                    if (reported.Add(offerId)) mod.Log($"market: {offerId} not built: {error}");
                    continue;
                }
                if (warning is not null && reported.Add(offerId)) mod.Log($"market: {offerId}: {warning}");
                Interlocked.Increment(ref _nextItemId);
                try { built.Add(offerId, (offerId, item.Payload())); }
                catch (Exception e)
                {
                    if (reported.Add(offerId)) mod.Log($"market: {offerId} payload: {e.Message}");
                }
            }
            if (built.Count >= offerIds.Length) break;
            // An HTTP 200 that accounts for every requested id is a final per-offer answer;
            // retrying those cannot help. Transport failures and omitted ids are retried.
            if (r is not null && offerIds.All(returned.Contains)) break;
            if (DateTime.UtcNow >= until) break;
            if (tries == 1) mod.Log($"market: waiting for {offerIds.Length - built.Count} of {offerIds.Length} item detail(s)");
            await Task.Delay(250);
        }
        var list = offerIds.Where(built.ContainsKey).Select(id => built[id]).ToList();
        if (list.Count < offerIds.Length)
            mod.Log($"market: item details ready {list.Count}/{offerIds.Length}; omitted {offerIds.Length - list.Count} listing(s) with no renderable game item");
        return list;
    }

    /// <summary>Never send a row whose game item payload is unavailable: the native client renders
    /// price and seller from the JSON but leaves the icon and tooltip blank when its item id is
    /// absent from 0x01e5's item block. Keep only rows that have a matching payload.</summary>
    static string KeepItemsWithPayload(string json, List<(string Id, byte[] Payload)> items)
    {
        try
        {
            if (JsonNode.Parse(json) is not JsonObject root || root["result"] is not JsonArray results) return json;
            var ready = items.Select(x => x.Id).ToHashSet(StringComparer.Ordinal);
            int removed = 0;
            for (int i = results.Count - 1; i >= 0; i--)
            {
                if (results[i] is JsonObject row && row["id"] is JsonValue idValue
                    && idValue.TryGetValue<string>(out string? id) && id is not null && ready.Contains(id)) continue;
                results.RemoveAt(i);
                removed++;
            }
            return removed == 0 ? json : root.ToJsonString();
        }
        catch (JsonException) { return json; }
    }

    /// <summary>The answer: id + 1, u8 0, u32 request number, cint + packed JSON, u16 status 0; the fetch answer (0x01e5)
    /// adds a text and the items (u8 count, each str listing id + u16 length + item payload).</summary>
    async Task Answer(IPlayer me, ushort request, uint number, string json, List<(string Id, byte[] Payload)>? items = null)
    {
        ushort id = (ushort)(request + 1);
        var w = new List<byte>();
        U16(w, id);
        w.Add(0);
        U32(w, number);
        byte[] packed = Pack(json);
        Cint(w, (uint)packed.Length);
        w.AddRange(packed);
        U16(w, 0);
        if (id == 0x01e5)
        {
            Str(w, "");
            var list = items ?? [];
            w.Add((byte)Math.Min(list.Count, 255));
            foreach (var (listing, payload) in list.Take(255))
            {
                Str(w, listing);
                U16(w, (ushort)payload.Length);
                w.AddRange(payload);
            }
        }
        byte[] bytes = [.. w];
        mod.Log($"market: S→C 0x{id:x4} request {number}: json {json.Length} B, packed {packed.Length} B, items {items?.Count ?? 0}, total {bytes.Length} B; json starts {Trim(json, 160)}");
        await me.Send(bytes, $"0x{id:x4} LE.trade Market answer to request {number}");
    }

    // ---- packing: [u32 LE raw length][LZ4 block] of [u32 LE length][UTF-8 text] (0x14085f600 / sender 0x1408c31f0) ----

    static byte[] Pack(string text)
    {
        byte[] t = Encoding.UTF8.GetBytes(text);
        byte[] raw = new byte[4 + t.Length];
        BinaryPrimitives.WriteUInt32LittleEndian(raw, (uint)t.Length);
        t.CopyTo(raw, 4);
        byte[] block = Lz4Literals(raw);
        byte[] result = new byte[4 + block.Length];
        BinaryPrimitives.WriteUInt32LittleEndian(result, (uint)raw.Length);
        block.CopyTo(result, 4);
        return result;
    }

    /// <summary>A greedy LZ4 block compressor (hash of 4 bytes, 64 KiB window), keeping the format's end rules: the last 5
    /// bytes are literals and no match starts in the last 12.</summary>
    internal static byte[] Lz4Literals(byte[] data)
    {
        var o = new List<byte>(data.Length / 2 + 16);
        int n = data.Length, anchor = 0, i = 0;
        int limit = n - 12;
        var table = new int[1 << 16];
        Array.Fill(table, -1);
        static uint Read(byte[] b, int p) => BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(p, 4));
        static int Hash(uint v) => (int)((v * 2654435761u) >> 16);
        while (i < limit)
        {
            uint v = Read(data, i);
            int h = Hash(v);
            int cand = table[h];
            table[h] = i;
            if (cand < 0 || i - cand > 0xffff || Read(data, cand) != v) { i++; continue; }
            int len = 4;
            while (i + len < n - 5 && data[cand + len] == data[i + len]) len++;
            Sequence(o, data, anchor, i - anchor, i - cand, len);
            i += len;
            anchor = i;
        }
        // last literals
        int lit = n - anchor;
        o.Add((byte)(Math.Min(lit, 15) << 4));
        if (lit >= 15) Extend(o, lit - 15);
        o.AddRange(data.AsSpan(anchor, lit).ToArray());
        return [.. o];
    }

    static void Sequence(List<byte> o, byte[] data, int start, int lit, int offset, int matchLen)
    {
        int ml = matchLen - 4;
        o.Add((byte)(Math.Min(lit, 15) << 4 | Math.Min(ml, 15)));
        if (lit >= 15) Extend(o, lit - 15);
        for (int k = 0; k < lit; k++) o.Add(data[start + k]);
        o.Add((byte)offset); o.Add((byte)(offset >> 8));
        if (ml >= 15) Extend(o, ml - 15);
    }

    static void Extend(List<byte> o, int rest)
    {
        while (rest >= 255) { o.Add(255); rest -= 255; }
        o.Add((byte)rest);
    }

    /// <summary>Unpacks a request's blob; null when it is not packed that way.</summary>
    string? Unpack(byte[] blob)
    {
        try
        {
            if (blob.Length < 4) return null;
            int size = (int)BinaryPrimitives.ReadUInt32LittleEndian(blob);
            if (size < 4 || size > 0x1000000) return null;
            byte[] raw = Lz4Decode(blob.AsSpan(4), size);
            int len = (int)BinaryPrimitives.ReadUInt32LittleEndian(raw);
            return Encoding.UTF8.GetString(raw, 4, Math.Min(len, raw.Length - 4));
        }
        catch (Exception e) { mod.Log($"market: unpack failed ({e.Message}): {Hex(blob, 64)}"); return null; }
    }

    internal static byte[] Lz4Decode(ReadOnlySpan<byte> src, int size)
    {
        byte[] dst = new byte[size];
        int s = 0, d = 0;
        while (s < src.Length)
        {
            int token = src[s++];
            int lit = token >> 4;
            if (lit == 15) { int b; do { b = src[s++]; lit += b; } while (b == 255); }
            src.Slice(s, lit).CopyTo(dst.AsSpan(d));
            s += lit; d += lit;
            if (s >= src.Length) break;
            int offset = src[s] | src[s + 1] << 8;
            s += 2;
            int match = token & 15;
            if (match == 15) { int b; do { b = src[s++]; match += b; } while (b == 255); }
            match += 4;
            for (int i = 0; i < match; i++, d++) dst[d] = dst[d - offset];
        }
        if (d != size) throw new InvalidDataException($"LZ4 gave {d} B, expected {size}");
        return dst;
    }

    // ---- wire helpers (big-endian, as the client's writers) ----

    static byte[] ReadCint(byte[] m, ref int pos)
    {
        byte b = m[pos];
        int size = b < 0x80 ? 1 : b < 0xc0 ? 2 : b < 0xe0 ? 3 : b < 0xf0 ? 4 : 5;
        int n = size switch
        {
            1 => b,
            2 => (b & 0x3f) << 8 | m[pos + 1],
            3 => (b & 0x1f) << 16 | m[pos + 1] << 8 | m[pos + 2],
            4 => (b & 0x0f) << 24 | m[pos + 1] << 16 | m[pos + 2] << 8 | m[pos + 3],
            _ => (int)BinaryPrimitives.ReadUInt32BigEndian(m.AsSpan(pos + 1, 4)),
        };
        pos += size;
        byte[] r = m.AsSpan(pos, n).ToArray();
        pos += n;
        return r;
    }

    static string ReadStr(byte[] m, ref int pos)
    {
        if (pos + 2 > m.Length) return "";
        int n = m[pos] << 8 | m[pos + 1];
        pos += 2;
        string s = Encoding.UTF8.GetString(m, pos, Math.Min(n, m.Length - pos));
        pos += n;
        return s;
    }

    static void U16(List<byte> w, ushort v) { w.Add((byte)(v >> 8)); w.Add((byte)v); }
    static void U32(List<byte> w, uint v) { U16(w, (ushort)(v >> 16)); U16(w, (ushort)v); }
    static void Str(List<byte> w, string s) { byte[] b = Encoding.UTF8.GetBytes(s); U16(w, (ushort)b.Length); w.AddRange(b); }

    /// <summary>Unsigned compact int as the client writes it (0x14089f790).</summary>
    static void Cint(List<byte> w, uint v)
    {
        if (v < 0x80) { w.Add((byte)v); return; }
        if (v < 0x4000) { w.Add((byte)(0x80 | v >> 8)); w.Add((byte)v); return; }
        if (v < 0x200000) { w.Add((byte)(0xc0 | v >> 16)); w.Add((byte)(v >> 8)); w.Add((byte)v); return; }
        if (v < 0x8000000) { w.Add((byte)(0xe0 | v >> 24)); w.Add((byte)(v >> 16)); w.Add((byte)(v >> 8)); w.Add((byte)v); return; }
        w.Add(0xf0); U32(w, v);
    }

    static string Hex(byte[] b, int max) => Convert.ToHexString(b, 0, Math.Min(b.Length, max)) + (b.Length > max ? "…" : "");
    static string Trim(string s, int max) => s.Length <= max ? s : s[..max] + "…";
}
