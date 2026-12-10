using System.Text.Json.Nodes;
using GameServer.Modding;

namespace LeTrade.Bridge;

/// <summary>
/// LE.trade's Shop, Stash Tabs: a bought tab is appended to the account's personal stash (a Merchant Tab to its trade
/// stash) with LocalExile's <c>AccountStash.AddTabs</c>, paid from the personal stash like a bot rent
/// (<see cref="ServiceDesk.Pay"/>). The client shows the tab after the next area change (its tab list, 0x21).
/// </summary>
sealed class StashShop(IModContext mod, ServiceDesk desk, MerchantSales sales)
{
    readonly Lock _lock = new();

    /// <summary>The "stashtab" request: <c>{account, type, name, colour: {r, g, b}, max, priceChaos, divineChaos}</c>.
    /// <c>type</c> is a StashType row (AccountStash.Types; 2 = Merchant Tab). Data: <c>{owned}</c>, the tabs of that type now.</summary>
    public (bool Ok, string Message, JsonObject? Data) Buy(JsonObject request)
    {
        string account = (string?)request["account"] ?? "", name = (string?)request["name"] ?? "";
        int type = (int?)request["type"] ?? -1, max = (int?)request["max"] ?? 0, price = (int?)request["priceChaos"] ?? 0, divine = (int?)request["divineChaos"] ?? 0;
        if (account.Length == 0 || name.Trim().Length == 0 || type is < 0 or > 255 || !AccountStash.Types.TryGetValue((byte)type, out var kind) || max <= 0 || price <= 0 || divine <= 0)
            return (false, "account, a known type, name, max, priceChaos and divineChaos are required", null);
        if (ServiceDesk.Online(account) is not { } player) return (false, "Log in with a character of that account first: the tab is paid from your stash.", null);
        var c = request["colour"] as JsonObject;
        byte r = (byte?)(int?)c?["r"] ?? 0x7c, g = (byte?)(int?)c?["g"] ?? 0x54, b = (byte?)(int?)c?["b"] ?? 0x36;

        // One purchase at a time: the count check and the new tab must not interleave with another purchase.
        lock (_lock)
        {
            AccountStash stash;
            try { stash = type == StashRules.Trade ? TradeStashOf(player) : PersonalStashOf(player); }
            catch (InvalidOperationException e) { return (false, $"No {name} here: {e.Message}", null); }
            int owned = Owned(stash, kind.Name);
            if (owned >= max) return (false, $"You already have {owned} {name}s, the most the shop sells.", null);

            var (paid, paidWith) = desk.Pay(player, account, price, divine, $"{name} (stash tab)");
            if (!paid) return (false, paidWith, null);
            try { stash.AddTabs((byte)type, 1, name, r, g, b); }
            catch (Exception e) when (e is InvalidOperationException or ArgumentException)
            {
                // Paid, but no tab: the price goes back to Faustus's Earnings.
                var (refund, error) = sales.PrepareReward(account, player.Character.League ?? "", new JsonArray(new JsonObject { ["currency"] = "chaos", ["amount"] = price }), $"Refund: {name}");
                refund?.Invoke();
                mod.Log($"stash shop: {name} for {account} failed after paying {paidWith}: {e.Message}; refund {(refund is null ? $"failed ({error})" : $"{price} Chaos to Earnings")}");
                return (false, $"The tab could not be added ({e.Message}). " + (refund is null ? $"The refund failed too ({error}), tell the admin." : $"{price} Chaos wait in Faustus's Earnings."), null);
            }
            mod.Log($"stash shop: {CharacterName(player)} ({account}) bought a {name}, paid {paidWith}");
            return (true, $"New {name} (paid {paidWith}). It shows after your next area change.", new JsonObject { ["owned"] = owned + 1 });
        }
    }

    static int Owned(AccountStash stash, string typeName)
    {
        int n = 0;
        for (int i = 0; i < stash.Count; i++) if (stash.TypeOf(i) == typeName) n++;
        return n;
    }
}
