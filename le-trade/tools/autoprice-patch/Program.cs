// LE.trade "Autoprice" in the game's Set Item Price currency list, by hand or as an offline check. The client mod builds
// the same tables itself at every game start (mod/le-trade-client/Autoprice.cs); this tool shares its code
// (AutopriceTables.cs) and writes them from the stock Content.ggpk/bundles into <out folder>\data\.
// Default out folder: <LocalExile>\Client\Mods\le-trade-bridge\files (a Waypoint update removes it; the mod writes it again).
using LocalExile.Client.AssetPipeline.Dat64;
using LeTrade.Client;

if (args.Length < 1) { Console.Error.WriteLine("usage: autoprice-patch <LocalExile folder> [out folder]"); return 2; }
string root = Path.GetFullPath(args[0]);
string client = Path.Combine(root, "Client");
string outDir = args.Length > 1 ? Path.GetFullPath(args[1]) : Path.Combine(client, "Mods", "le-trade-bridge", "files");
// The bundle decoder runs LocalExile's own Node (Tools\node) with its ooz worker.
Environment.SetEnvironmentVariable("PATH", Path.Combine(root, "Tools", "node") + Path.PathSeparator + Environment.GetEnvironmentVariable("PATH"));
using var archive = (IDisposable)GameArchiveReader.Open(client, Path.Combine(root, "Tools", "ooz", "ooz_worker.mjs"));
var reader = (IGameArchiveReader)archive;

var (notes, names) = AutopriceTables.Build(reader.ReadFile("Data/ItemNoteCode.datc64"), reader.ReadFile("Data/CurrencyItems.datc64"),
    reader.ReadFile("Data/BaseItemTypes.datc64"));
string data = Path.Combine(outDir, "data");
Directory.CreateDirectory(data);
File.WriteAllBytes(Path.Combine(data, "itemnotecode.datc64"), notes);
File.WriteAllBytes(Path.Combine(data, "baseitemtypes.datc64"), names);
Console.WriteLine($"Autoprice -> {data}");
return 0;
