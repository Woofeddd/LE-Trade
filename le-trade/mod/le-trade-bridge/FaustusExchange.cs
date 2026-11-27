using GameServer.Modding;

namespace LeTrade.Bridge;

/// <summary>
/// Faustus's Currency Exchange at the 3.29 economy: LE.trade's server builds the rates for its League Clock's day (poe.ninja's
/// Allflame exchange history, each item rolled within ±10% per league, items only from the day they really traded) and this
/// publishes them to LocalExile's exchange, as the liveeconomy mod does with live prices. Turn liveeconomy off with it: both
/// write the same rates file. The server answers locally; nothing here goes to the internet.
/// </summary>
sealed class FaustusExchange : IDisposable
{
    static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(20) };
    /// <summary>Often enough that a new hour's stock (thin items come and go by the hour) and the clock's day show soon.</summary>
    static readonly TimeSpan Every = TimeSpan.FromMinutes(5), AfterFailure = TimeSpan.FromSeconds(30);

    readonly IModContext _mod;
    readonly Func<int> _port;
    readonly CancellationTokenSource _stop = new();
    string? _last;

    public FaustusExchange(IModContext mod, Func<int> port)
    {
        _mod = mod;
        _port = port;
        // LocalExile's defaults (20 order slots, 10% of the hourly volume, spreads by volume); the rates are LE.trade's.
        ExchangeRateStore.Use(mod.Manifest.Id, new ExchangeOptions());
        var token = _stop.Token;
        _ = Task.Run(() => KeepUpdated(token), token);
    }

    async Task KeepUpdated(CancellationToken stop)
    {
        bool told = false;
        try
        {
            while (!stop.IsCancellationRequested)
            {
                TimeSpan wait = Every;
                try
                {
                    string json = await Http.GetStringAsync($"http://127.0.0.1:{_port()}/api/le/exchange-rates", stop);
                    if (json != _last)
                    {
                        ExchangeRateStore.Publish(json);
                        _last = json;
                        if (!told) { _mod.Log("Faustus's exchange trades at LE.trade's 3.29 economy"); told = true; }
                    }
                }
                catch (Exception e) when (!stop.IsCancellationRequested && e is HttpRequestException or IOException or UnauthorizedAccessException
                    or FormatException or TaskCanceledException)
                {
                    // The LE.trade server is still starting (or off): the exchange keeps the last rates.
                    if (told) _mod.Log($"exchange rates: {e.Message} (the last ones stay)");
                    wait = AfterFailure;
                }
                await Task.Delay(wait, stop);
            }
        }
        catch (Exception e) when (stop.IsCancellationRequested && e is OperationCanceledException or ObjectDisposedException) { }
    }

    public void Dispose()
    {
        _stop.Cancel();
        _stop.Dispose();
    }
}
