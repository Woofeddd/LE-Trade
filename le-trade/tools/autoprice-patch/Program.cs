// LE.trade "Autoprice" in the game's Set Item Price currency list (LECE client only).
// 1. LECE's DatPatchMerger appends a BaseItemTypes row "Autoprice" (a Chaos Orb clone) and its CurrencyItems row
//    into <LocalExile>\Client\Mods\le-trade-bridge\files\data\: LECE's shim mounts every Client\Mods\<mod>\files\ before
//    the game reads its tables. Not .merged-cache: Waypoint deletes or rebuilds that one at game start.
// 2. ItemNoteCode (the list's table; LECE's schema does not know it) is written here: its hidden row 38
//    ("infused-engineers-orb", flags 0/0) becomes code "autoprice", shown, pointing at the new CurrencyItems row,
//    and moves to the top so it is the first and preselected entry.
// Not part of a release: Waypoint cannot merge datpatches for a standalone Content.ggpk client, and an ItemNoteCode that
// points at a CurrencyItems row the client lacks crashes the game at start (0.4.2). Run it by hand, with no out folder;
// a Waypoint install or update replaces Client\Mods\le-trade-bridge\ and so removes it again (no crash, no Autoprice).
// A price "~price N autoprice" is then replaced by LE.trade's price in the Merchant Tab (MerchantShops.AutoPrice).
// shortcut: other mods' .merged-cache tables win over files\ (higher priority); if one patches BaseItemTypes or
// CurrencyItems, Autoprice vanishes; then merge through LECE's datPatches instead.
// shortcut: row 38 and the 26-byte row layout are 3.29.3c's (checked against the stock table); re-check on a client patch.
using System.Text;
using System.Text.Json;
using LocalExile.Client.AssetPipeline.Dat64;

if (args.Length < 1) { Console.Error.WriteLine("usage: autoprice-patch <LocalExile folder> [out folder]"); return 2; }
string root = Path.GetFullPath(args[0]);
string client = Path.Combine(root, "Client");
string outDir = args.Length > 1 ? Path.GetFullPath(args[1]) : Path.Combine(client, "Mods", "le-trade-bridge", "files");
// The bundle decoder runs LocalExile's own Node (Tools\node) with its ooz worker.
Environment.SetEnvironmentVariable("PATH", Path.Combine(root, "Tools", "node") + Path.PathSeparator + Environment.GetEnvironmentVariable("PATH"));
using var archive = (IDisposable)GameArchiveReader.Open(client, Path.Combine(root, "Tools", "ooz", "ooz_worker.mjs"));
var reader = (IGameArchiveReader)archive;

// The merger works in a temp folder; only the tables go to outDir (lower-case paths like other mods' files\).
string work = Path.Combine(Path.GetTempPath(), "le-trade-autoprice-" + Environment.ProcessId);
var doc = DatPatchDocument.LoadFromFile(Path.Combine(AppContext.BaseDirectory, "autoprice.datpatch.json"));
DatPatchMerger.Merge(new ArchiveSource(reader), [doc], null, work);

// The new CurrencyItems row, from the merge's content-row-map.json.
using var map = JsonDocument.Parse(File.ReadAllText(Path.Combine(work, "content-row-map.json")));
int currencyRow = FindRow(map.RootElement, "CurrencyItems", "le_trade_autoprice_currency");

const int Row = 38, RowSize = 26;
byte[] stock = reader.ReadFile("Data/ItemNoteCode.datc64");
int rows = BitConverter.ToInt32(stock, 0);
int marker = 4 + rows * RowSize;
if (rows != 39 || !stock.AsSpan(marker, 8).SequenceEqual(Enumerable.Repeat((byte)0xBB, 8).ToArray()))
    throw new InvalidOperationException($"ItemNoteCode is not the 3.29.3c layout ({rows} rows); not patched.");
string oldCode = ReadString(stock, marker, BitConverter.ToInt64(stock, 4 + Row * RowSize + 16));
if (oldCode is not ("infused-engineers-orb" or "autoprice"))
    throw new InvalidOperationException($"ItemNoteCode row {Row} is '{oldCode}', not the expected hidden row; not patched.");

// Append "autoprice" (UTF-16LE, 4-byte null end) to the data section and point row 38 at it.
byte[] code = [.. Encoding.Unicode.GetBytes("autoprice"), 0, 0, 0, 0];
byte[] patched = [.. stock, .. code];
int r = 4 + Row * RowSize;
BitConverter.TryWriteBytes(patched.AsSpan(r, 8), (long)currencyRow);
BitConverter.TryWriteBytes(patched.AsSpan(r + 16, 8), (long)(stock.Length - marker));
patched[r + 24] = 1;
patched[r + 25] = 1;
// Autoprice first: the list follows row order and preselects row 0 (user, 2026-12-09). Rows 0..37 move down one;
// nothing references ItemNoteCode by row (prices are stored as note text), and string offsets are unchanged.
byte[] row = patched[r..(r + RowSize)];
Array.Copy(stock, 4, patched, 4 + RowSize, Row * RowSize);
row.CopyTo(patched, 4);
string data = Path.Combine(outDir, "data");
Directory.CreateDirectory(data);
foreach (var t in new[] { "BaseItemTypes", "CurrencyItems" })
    File.Copy(Path.Combine(work, "Data", t + ".datc64"), Path.Combine(data, t.ToLowerInvariant() + ".datc64"), true);
File.WriteAllBytes(Path.Combine(data, "itemnotecode.datc64"), patched);
Directory.Delete(work, true);
Console.WriteLine($"Autoprice: CurrencyItems row {currencyRow}, ItemNoteCode row {Row} -> {outDir}");
return 0;

static string ReadString(byte[] b, int marker, long offset)
{
    int start = marker + (int)offset, end = start;
    while (end + 3 < b.Length && !(b[end] == 0 && b[end + 1] == 0 && b[end + 2] == 0 && b[end + 3] == 0)) end += 2;
    return Encoding.Unicode.GetString(b, start, end - start);
}

static int FindRow(JsonElement map, string table, string key)
{
    foreach (var t in map.GetProperty("tables").EnumerateObject())
        if (t.Name.Equals(table, StringComparison.OrdinalIgnoreCase))
            if (t.Value.GetProperty("entries").TryGetProperty(key, out var e)) return e.GetProperty("rowIndex").GetInt32();
    throw new InvalidOperationException($"{table} row '{key}' not in content-row-map.json");
}

sealed class ArchiveSource(IGameArchiveReader reader) : IDat64Source
{
    public bool TryReadTable(string tableName, out byte[] bytes) =>
        reader.TryReadFile($"Data/{(tableName.EndsWith(".datc64", StringComparison.OrdinalIgnoreCase) ? tableName : tableName + ".datc64")}", out bytes);
}
