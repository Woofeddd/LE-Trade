using System.Net;
using System.Text;
using System.Text.Json;
using LeTrade.Client;
using LocalExile.Client.Host;
using LocalExile.Client.Host.Native;
using LocalExile.Client.Sdk;
using LocalExile.Client.Sdk.Engine;

const string Item = "Item Class: Boots\nRarity: Rare\nDread Spark\nTwo-Toned Boots\n--------\nQuality: +20% (augmented)\nEvasion Rating: 174 (augmented)\nEnergy Shield: 36 (augmented)\n--------\nRequirements:\nLevel: 70\nDex: 62\nInt: 62\n--------\nSockets: B-G-B-R\n--------\nItem Level: 86\n--------\n+11% to Cold and Lightning Resistances (implicit)\n--------\n+82 to maximum Life\n30% increased Movement Speed\n+42% to Fire Resistance\n+40% to Cold Resistance\n--------\nCorrupted";
const string Answer = """
{"kind":"item","title":"Dread Spark","fairValueChaos":412.4,"rates":{"divine":200,"mirror":90000},"leagueDay":3.25,"approximate":true,"item":{"frameType":2},
 "filters":[{"id":"explicit.stat_1","text":"+82 to maximum Life","value":82,"min":73,"section":"explicit","tier":4,"tierCount":9,"kind":"prefix","useful":true,"selected":true},
  {"id":"explicit.stat_2","text":"1.2% of Damage Leeched","value":1.5,"min":1.2,"section":"explicit","useful":false,"selected":true},
  {"id":"pseudo.x","text":"+60% total Resistance","value":60,"min":54,"section":"pseudo","useful":false,"selected":false}],
 "query":{"query":{"status":{"option":"any"},"stats":[{"type":"and","filters":[]}],"type":"Two-Toned Boots"},"sort":{"price":"asc"}},
 "listings":{"searchId":"abc","total":12,"rows":[{"id":"1","name":"Foe Pace","baseType":"Two-Toned Boots","price":{"amount":2,"currency":"divine"},"priceChaos":400,"fairValueChaos":410,"seller":"Seller#1","status":"afk","indexedAt":1}]},
 "breakdown":{"archetype":"life boots","strong":2,"strongT1":1,"dead":1,"path":"Essence of Greed","formula":["base 5 c"]},
 "history":{"label":"rare boots","points":[{"t":0,"n":1,"avg":100,"min":1,"max":1},{"t":172800000,"n":1,"avg":150,"min":1,"max":1}]},
 "warnings":[],"unmatched":["odd line"],"relaxed":["life 73 to 60"]}
""";
static void Assert(bool ok, string what) { if (!ok) throw new InvalidOperationException("failed: " + what); Console.WriteLine("ok  " + what); }

// The data: money, filters, and the edited search (ticked filters only, decimals as typed).
var card = PriceCheckCard.Parse(JsonDocument.Parse(Answer).RootElement);
Assert(card.Money(412.4) == "2.1 div" && card.Money(9.44) == "9.4 c" && card.Money(0.0184) == "0.018 c" && card.Money(180000) == "2.0 mirror" && card.Money(null) == "-", "money");
Assert(card.Filters.Select(f => f.Tag).SequenceEqual(["T4", "", "sum"]) && card.Filters[0].Whole && !card.Filters[1].Whole, "filters");
Assert(card.Trend is { Change: 50, Days: 2 } && card.Listings!.Rows[0] is { Price: "2 div", Name: "Foe Pace" }, "trend and offers");
using (var edited = JsonDocument.Parse(card.EditedSearch()))
{
    var search = edited.RootElement.GetProperty("query");
    Assert(search.GetProperty("sort").GetProperty("price").GetString() == "asc" && search.GetProperty("query").GetProperty("type").GetString() == "Two-Toned Boots", "the edited search keeps the rest");
    Assert(search.GetProperty("query").GetProperty("stats").GetRawText() == """[{"type":"and","filters":[{"id":"explicit.stat_1","value":{"min":73}},{"id":"explicit.stat_2","value":{"min":1.2}}]}]""", "the edited search's filters");
}

// The window: Ctrl+D, the game's copy, the card, Esc.
HttpListener? canned = null;
if (Environment.GetEnvironmentVariable("LE_TRADE_URL") is null)
{
    canned = new HttpListener();
    canned.Prefixes.Add("http://127.0.0.1:38417/");
    canned.Start();
    Environment.SetEnvironmentVariable("LE_TRADE_URL", "http://127.0.0.1:38417");
    _ = Task.Run(async () =>
    {
        while (true)
        {
            var http = await canned.GetContextAsync();
            byte[] body = Encoding.UTF8.GetBytes(Answer);
            http.Response.OutputStream.Write(body);
            http.Response.Close();
        }
    });
}
var game = new SimulatedNativeBridge();
using var host = new ClientHostRuntime(game);
host.Start();
game.SetSimulatedOverlayState(OverlayState.Empty with { Backend = OverlayBackend.Dx12, IsInitialized = true, DisplayWidth = 1920, DisplayHeight = 1080 });
int copies = 0;
string? copied = Item;
host.Loader.LoadInProcessMod(new ClientModManifest("le-trade-bridge", "test", "1.0.0"), new TestMod(held => { copies++; Assert(held, "Ctrl is held, only C is pressed"); if (copied is not null) game.SetClipboardText(copied); }));
bool Shows(string text) => Encoding.UTF8.GetString(game.LastSubmittedOverlayFrame).Contains(text, StringComparison.Ordinal);
bool Until(string text) { for (int i = 0; i < 300; i++) { host.TickFrame(); if (Shows(text)) return true; Thread.Sleep(20); } return false; }

game.SetClipboardText("my own text");
host.TickFrame();
Assert(!Shows("LE.trade price check"), "closed at first");
Assert(game.SimulateKeyEvent('D', KeyModifiers.Control, true), "Ctrl+D stays out of the game");
Assert(Until("LE.trade Fair Value") && Shows("Dread Spark") && Shows("on the market") && Shows("+82 to maximum Life") && Shows("Open on LE.trade"), "the card");
Assert(game.GetClipboardText() == "my own text", "the clipboard has its text back");
Assert(game.SimulateKeyEvent(0x1B, KeyModifiers.None, true), "Esc stays out of the game");
host.TickFrame();
Assert(!Shows("LE.trade price check"), "Esc closes it");
Assert(!game.SimulateKeyEvent(0x1B, KeyModifiers.None, true), "Esc goes to the game again");
game.SimulateKeyEvent('D', KeyModifiers.Control, false);
copied = null;
game.SimulateKeyEvent('D', KeyModifiers.Control | KeyModifiers.Alt, true);
Assert(Until("No item under the mouse.") && copies == 2, "no item");
Assert(game.GetClipboardText() == "my own text", "the clipboard has its text back without an item too");
canned?.Stop();
Console.WriteLine("all passed");

sealed class TestMod(Action<bool> sendCopy) : IClientMod
{
    PriceCheckWindow? _window;
    public void Load(IClientContext context) => _window = new PriceCheckWindow(context, sendCopy);
    public void Unload() => _window?.Dispose();
}
