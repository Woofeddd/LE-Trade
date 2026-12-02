using System.Diagnostics;
using System.Globalization;
using GameServer.Modding;

namespace LeTrade.Bridge;

/// <summary>
/// The price-check overlay (PLAN-OVERLAY.md phase 3): the small native host in the mod's <c>overlay/</c> folder
/// (le-trade-overlay.exe on Windows with WebView2, le-trade-overlay on Linux with WebKitGTK) that shows the LE.trade
/// server's /overlay page over the game on Ctrl+D. Started with the server when the "overlay" setting is on, tied to the
/// Gateway (job object on Windows, --parent-pid everywhere) and replaced on a mod reload; it keeps no state of its own.
/// </summary>
sealed class LeTradeOverlay(IModContext mod, ServerChoices choices)
{
    static readonly string Root = Path.Combine("data", "mods", "le-trade-bridge");
    static readonly string PidFile = Path.Combine(Root, "overlay.pid");

    readonly string _binary = Path.Combine(mod.Folder, "overlay", OperatingSystem.IsWindows() ? "le-trade-overlay.exe" : "le-trade-overlay");

    /// <summary>Stops an overlay of an earlier load, then starts this one when the setting is on.</summary>
    public void Ensure()
    {
        Stop("a new load of the mod");
        if (!choices.Overlay || !choices.Autostart) return;
        if (!OperatingSystem.IsWindows() && !OperatingSystem.IsLinux()) { mod.Log("price-check overlay: Windows and Linux only"); return; }
        if (!File.Exists(_binary)) { mod.Log($"price-check overlay: {_binary} missing (a build without overlay-host)"); return; }
        var info = new ProcessStartInfo(_binary)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            WorkingDirectory = Path.GetFullPath(Root),
        };
        // The web view's data outside the mod's folder: WebView2 writes "<exe>.WebView2" beside the binary by default, and
        // LocalExile reloads a mod whose folder changes, which restarts the overlay, which writes again (a reload loop).
        string webData = Path.GetFullPath(Path.Combine(Root, "overlay-webview"));
        info.Environment["WEBVIEW2_USER_DATA_FOLDER"] = webData;
        info.ArgumentList.Add("--data-dir"); info.ArgumentList.Add(webData);
        info.ArgumentList.Add("--port"); info.ArgumentList.Add(choices.Port.ToString(CultureInfo.InvariantCulture));
        info.ArgumentList.Add("--parent-pid"); info.ArgumentList.Add(Environment.ProcessId.ToString(CultureInfo.InvariantCulture));
        if (choices.OverlayClipboardWatch) info.ArgumentList.Add("--watch-clipboard");
        Process process;
        try { process = Process.Start(info) ?? throw new InvalidOperationException("no process"); }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            mod.Log($"price-check overlay: starting {_binary} failed: {e.Message}");
            return;
        }
        LeTradeServer.Job.Assign(process.Id, mod);
        string log = Path.Combine(Root, "overlay.log");
        void Write(string? line) { if (line is null) return; try { File.AppendAllText(log, line + Environment.NewLine); } catch (IOException) { } }
        process.OutputDataReceived += (_, e) => Write(e.Data);
        process.ErrorDataReceived += (_, e) => Write(e.Data);
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        try { File.WriteAllText(PidFile, process.Id.ToString(CultureInfo.InvariantCulture)); } catch (IOException) { }
        mod.Log($"price-check overlay started (pid {process.Id}): Ctrl+D over an item in the game; log {log}");
    }

    /// <summary>Ends the recorded overlay process (a reload, the setting turned off, the Gateway stopping).</summary>
    public void Stop(string why)
    {
        try
        {
            if (!File.Exists(PidFile) || !int.TryParse(File.ReadAllText(PidFile), out int pid)) return;
            File.Delete(PidFile);
            using var process = Process.GetProcessById(pid);
            if (!process.ProcessName.StartsWith("le-trade-overlay", StringComparison.OrdinalIgnoreCase)) return;
            process.Kill();
            process.WaitForExit(2000);
            mod.Log($"price-check overlay (pid {pid}) stopped: {why}");
        }
        catch (Exception e) when (e is ArgumentException or InvalidOperationException or System.ComponentModel.Win32Exception or IOException or UnauthorizedAccessException) { }
    }
}
