using LocalExile.Client.Sdk;
using LocalExile.Client.Sdk.Engine;

namespace LeTrade.Client;

/// <summary>
/// "Autoprice" in Set Item Price: builds ItemNoteCode and BaseItemTypes from this client's stock tables
/// (<see cref="AutopriceTables"/>), plus LE.trade's icon as the renamed orb's art (only it uses that file), and writes them to
/// the mod's files\, which LECE's shim mounts at the next game start
/// (the game reads its tables before mods load). Also served as virtual files at once, in case the game reads them later.
/// When a stock table does not match, nothing is written: no Autoprice, no crash. A Waypoint update clears files\, the next
/// start writes it again (Autoprice from the start after that).
/// </summary>
static class Autoprice
{
    const string IconPath = "Art/2DItems/Currency/InfusedEngineersOrb.dds";

    public static void Load(IClientContext context)
    {
        var files = context.Game.Files;
        string lang = context.Game.DatTables.ActiveLanguage;
        string sub = string.IsNullOrEmpty(lang) || lang.Equals("English", StringComparison.OrdinalIgnoreCase) ? "" : lang + "/";
        string notesPath = "Data/ItemNoteCode.datc64", namesPath = $"Data/{sub}BaseItemTypes.datc64";
        try
        {
            byte[]? notes = files.ReadStockGameFile(notesPath), currency = files.ReadStockGameFile("Data/CurrencyItems.datc64"), names = files.ReadStockGameFile(namesPath);
            if (notes is null || currency is null || names is null) { context.Logger.Warn("Autoprice off: stock tables not readable"); return; }
            var built = AutopriceTables.Build(notes, currency, names);
            // The renamed orb's own art (only it uses this file) becomes LE.trade's icon (tools/autoprice-patch/make-icon.py).
            using var res = typeof(Autoprice).Assembly.GetManifestResourceStream("autoprice-icon.dds")!;
            byte[] icon = new byte[res.Length];
            res.ReadExactly(icon);
            bool changed = Write(context.ModDirectory, notesPath, built.ItemNoteCode) | Write(context.ModDirectory, namesPath, built.BaseItemTypes)
                | Write(context.ModDirectory, IconPath, icon);
            context.TrackDisposable(files.RegisterVirtualFile(notesPath, built.ItemNoteCode));
            context.TrackDisposable(files.RegisterVirtualFile(namesPath, built.BaseItemTypes));
            context.TrackDisposable(files.RegisterVirtualFile(IconPath, icon));
            context.Logger.Info(changed ? "Autoprice tables written: Autoprice from the next game start" : "Autoprice tables up to date");
        }
        catch (Exception e)
        {
            context.Logger.Warn($"Autoprice off: {e.Message}");
        }
    }

    /// <summary>Writes files\&lt;path in lower case&gt; when its content differs; whether it did.</summary>
    static bool Write(string modDir, string virtualPath, byte[] bytes)
    {
        string path = Path.Combine(modDir, "files", virtualPath.ToLowerInvariant().Replace('/', Path.DirectorySeparatorChar));
        if (File.Exists(path) && File.ReadAllBytes(path).AsSpan().SequenceEqual(bytes)) return false;
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllBytes(path, bytes);
        return true;
    }
}
