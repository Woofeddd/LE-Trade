using System.Text.Json;

namespace LeTrade.Client;

/// <summary>Where the client half finds the LE.trade server on this PC.</summary>
static class ServerAddress
{
    /// <summary>The bridge writes it when it starts the server: &lt;LocalExile&gt;\data\mods\le-trade-bridge\server.json, and
    /// this DLL lies in &lt;LocalExile&gt;\Client\Mods\le-trade-bridge\.</summary>
    static string? _stateFile;

    public static void Load(string modDirectory) =>
        _stateFile = Path.GetFullPath(Path.Combine(modDirectory, "..", "..", "..", "data", "mods", "le-trade-bridge", "server.json"));

    /// <summary>LE_TRADE_URL, else the port the bridge started the server on, else the default port; no slash at the end.</summary>
    // shortcut: a server on this PC only (LE_TRADE_URL names another one), upgrade to the LECE server channel when the
    // client and the server run on different PCs.
    public static string Url
    {
        get
        {
            if (Environment.GetEnvironmentVariable("LE_TRADE_URL") is { Length: > 0 } url) return url.TrimEnd('/');
            int port = 3100;
            try
            {
                using var doc = JsonDocument.Parse(File.ReadAllText(_stateFile!));
                port = doc.RootElement.GetProperty("port").GetInt32();
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentNullException or JsonException
                or InvalidOperationException or KeyNotFoundException or FormatException) { }
            return $"http://127.0.0.1:{port}";
        }
    }
}
