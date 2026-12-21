using System.Diagnostics;
using System.Net.Http;

namespace LeTrade.Bridge;

/// <summary>
/// Runtime supervisor for the bundled LE.trade Node server.  The upstream launcher
/// only checks that a PID exists.  A process restoring a very large persisted market
/// can stay alive, bound to no port, for tens of minutes; the game then gives up on
/// the market data and keeps an empty session.  This supervisor owns readiness:
/// a process is healthy only after the loopback HTTP endpoint answers.  A launch
/// that misses its startup window is stopped and retried with a fresh stock, while
/// a crashed server is restarted with bounded backoff.
/// </summary>
sealed partial class LeTradeServer
{
    static readonly HttpClient ProbeClient = new() { Timeout = TimeSpan.FromMilliseconds(750) };
    readonly Lock SupervisionGate = new();
    DateTime _lastSupervisionUtc = DateTime.MinValue;
    DateTime _lastWaitingLogUtc = DateTime.MinValue;
    DateTime _nextLaunchUtc = DateTime.MinValue;
    DateTime _unhealthySinceUtc = DateTime.MinValue;
    bool _freshStockOnce;
    bool _launchedFresh;
    bool _wasHealthy;
    bool _runReachedReady;
    int _launchFailures;
    int _consecutiveProbeFailures;

    const int NormalStartupSeconds = 90;
    const int FreshStartupSeconds = 180;
    // A ready server may be busy flushing the background stock on a slow disk. Do not kill it
    // at the short startup deadline; startup (never ready) and a post-ready stall are different states.
    const int HealthyOutageGraceSeconds = 300;

    /// <summary>Called by the bridge's existing 250 ms scan; work is throttled to one probe per second.</summary>
    public void Supervise()
    {
        lock (SupervisionGate)
        {
            if (!_choices.Autostart) return;
            DateTime now = DateTime.UtcNow;
            if (now - _lastSupervisionUtc < TimeSpan.FromSeconds(1)) return;
            _lastSupervisionUtc = now;
            if (!File.Exists(_bundle))
            {
                if ((now - _lastWaitingLogUtc).TotalSeconds >= 60)
                {
                    _lastWaitingLogUtc = now;
                    _mod.Log($"no LE.trade server in {Path.GetDirectoryName(_bundle)}: rebuild the mod with its server bundle");
                }
                return;
            }

            string hash = Hash(_bundle);
            ServerState? running = Recorded();
            if (running is not null
                && (running.Hash != hash || running.Port != _choices.Port || running.Lan != _choices.Lan || running.Tuning != _choices.Tuning))
            {
                StopRecorded("a new build or new settings");
                running = null;
            }
            if (running is not null && !Alive(running.Pid, running.Started))
            {
                _mod.Log($"LE.trade server (pid {running.Pid}) is no longer running; the supervisor will restart it");
                StopRecorded("process exited");
                running = null;
            }

            if (running is null)
            {
                if (now < _nextLaunchUtc) return;
                LaunchFromSupervisor(hash, now);
                return;
            }

            if (Probe())
            {
                if (!_wasHealthy)
                {
                    _wasHealthy = true;
                    _runReachedReady = true;
                    _launchFailures = 0;
                    _launchedFresh = false;
                    _freshStockOnce = false;
                    _unhealthySinceUtc = DateTime.MinValue;
                    _consecutiveProbeFailures = 0;
                    _mod.Log($"LE.trade server ready (pid {running.Pid}) at {LocalUrl}; HTTP market data is being served");
                }
                return;
            }

            // Ignore short pauses while Node fills the market in the background,
            // GC runs or the game loads a map.  Only a sustained outage changes state or logs.
            _consecutiveProbeFailures++;
            if (_consecutiveProbeFailures < 15) return;
            if (_wasHealthy)
            {
                _wasHealthy = false;
                _mod.Log($"LE.trade server (pid {running.Pid}) stopped answering market-data probes; supervising recovery");
            }

            // A single missed probe is not a failed startup (GC pause, host reload).
            // Measure the grace period from the first consecutive failed probe.
            if (_unhealthySinceUtc == DateTime.MinValue) _unhealthySinceUtc = now;
            double age = (now - _unhealthySinceUtc).TotalSeconds;
            int grace = _runReachedReady ? HealthyOutageGraceSeconds : _launchedFresh ? FreshStartupSeconds : NormalStartupSeconds;
            if (age < grace)
            {
                if ((now - _lastWaitingLogUtc).TotalSeconds >= 30)
                {
                    _lastWaitingLogUtc = now;
                    _mod.Log($"LE.trade server (pid {running.Pid}) is {(_runReachedReady ? "recovering its HTTP response" : $"starting in {(_launchedFresh ? "fresh-stock" : "saved-stock")} mode")}"
                        + $" ({age:0}s elapsed; readiness window {grace}s); market requests stay pending");
                }
                return;
            }

            bool servedEarlier = _runReachedReady;
            _mod.Log(servedEarlier
                ? $"LE.trade server (pid {running.Pid}) stopped answering for {age:0}s after becoming ready; restarting it with its saved stock"
                : $"LE.trade server (pid {running.Pid}) was not ready after {age:0}s; stopping the stuck startup and retrying with a fresh stock");
            StopRecorded(servedEarlier ? "market-data response timeout" : "startup readiness timeout");
            _wasHealthy = false;
            _runReachedReady = false;
            _unhealthySinceUtc = DateTime.MinValue;
            _freshStockOnce = !servedEarlier;
            _launchedFresh = false;
            _nextLaunchUtc = now.AddSeconds(2);
        }
    }

    void LaunchFromSupervisor(string hash, DateTime now)
    {
        bool useFresh = _freshStockOnce;
        _launchedFresh = useFresh;
        _wasHealthy = false;
        _runReachedReady = false;
        _unhealthySinceUtc = DateTime.MinValue;
        _consecutiveProbeFailures = 0;
        try { Start(hash); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidOperationException
            or System.ComponentModel.Win32Exception or NotSupportedException)
        {
            _mod.Log($"LE.trade supervisor could not start the server: {e.Message}");
        }
        ServerState? launched = Recorded();
        if (launched is not null && Alive(launched.Pid, launched.Started))
        {
            _freshStockOnce = false;
            _nextLaunchUtc = DateTime.MinValue;
            _lastWaitingLogUtc = DateTime.MinValue;
            _mod.Log($"LE.trade supervisor launched pid {launched.Pid} in {(useFresh ? "fresh-stock" : "saved-stock")} mode");
            return;
        }
        _freshStockOnce = useFresh;
        _launchFailures++;
        int delay = Math.Min(60, 1 << Math.Min(_launchFailures, 6));
        _nextLaunchUtc = now.AddSeconds(delay);
        _mod.Log($"LE.trade supervisor launch did not produce a live process; retry {_launchFailures} in {delay}s");
    }

    bool Probe()
    {
        try
        {
            using var cancellation = new CancellationTokenSource(TimeSpan.FromMilliseconds(750));
            string url = $"http://127.0.0.1:{_choices.Port}/api/trade/data/leagues";
            using var response = ProbeClient.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cancellation.Token)
                .GetAwaiter().GetResult();
            return response.IsSuccessStatusCode;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or OperationCanceledException or InvalidOperationException)
        {
            return false;
        }
    }
}
