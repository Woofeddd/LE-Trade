using System.Text;

namespace LeTrade.Client;

/// <summary>
/// Builds the two game tables behind LE.trade's "Autoprice" entry in Set Item Price, from the client's own stock tables.
/// ItemNoteCode's hidden row 38 ("infused-engineers-orb") becomes code "autoprice", shown, and moves to the top (first and
/// preselected entry); it keeps pointing at its stock CurrencyItems row, whose BaseItemTypes Name becomes "Autoprice".
/// No row is added, so no table points at a row the client lacks (the 0.4.2 start crash). Pure bytes in, bytes out: the
/// client mod (Autoprice.cs) and tools/autoprice-patch (offline check) share it.
/// </summary>
public static class AutopriceTables
{
    public const string Code = "autoprice", Name = "Autoprice";
    const int NoteRow = 38, NoteRowSize = 26;
    // shortcut: BaseItemTypes.Name sits at byte 32 of the row in 3.29 (Id 8, ItemClassesKey 16, Width 4, Height 4);
    // the stock name is checked before it is changed, re-check on a client patch.
    const int NameOffset = 32;

    /// <summary>The patched ItemNoteCode and BaseItemTypes, or an exception naming what did not match.</summary>
    public static (byte[] ItemNoteCode, byte[] BaseItemTypes) Build(byte[] itemNoteCode, byte[] currencyItems, byte[] baseItemTypes)
    {
        var note = Dat.Of(itemNoteCode, "ItemNoteCode");
        if (note.Rows != 39 || note.Stride != NoteRowSize)
            throw new InvalidOperationException($"ItemNoteCode is not the 3.29.3 layout ({note.Rows} rows of {note.Stride} bytes)");
        int r = note.RowAt(NoteRow);
        string oldCode = note.ReadString(BitConverter.ToInt64(itemNoteCode, r + 16));
        if (oldCode != "infused-engineers-orb")
            throw new InvalidOperationException($"ItemNoteCode row {NoteRow} is '{oldCode}', not the expected hidden row");
        long currencyRow = BitConverter.ToInt64(itemNoteCode, r);

        var cur = Dat.Of(currencyItems, "CurrencyItems");
        if (currencyRow < 0 || currencyRow >= cur.Rows) throw new InvalidOperationException($"ItemNoteCode row {NoteRow} points at CurrencyItems row {currencyRow}, outside {cur.Rows} rows");
        long baseRow = BitConverter.ToInt64(currencyItems, cur.RowAt((int)currencyRow)); // CurrencyItems.BaseItemTypesKey, column 0

        var bit = Dat.Of(baseItemTypes, "BaseItemTypes");
        if (baseRow < 0 || baseRow >= bit.Rows) throw new InvalidOperationException($"CurrencyItems row {currencyRow} points at BaseItemTypes row {baseRow}, outside {bit.Rows} rows");
        int b = bit.RowAt((int)baseRow) + NameOffset;
        string oldName = bit.ReadString(BitConverter.ToInt64(baseItemTypes, b));
        if (!oldName.Contains("Engineer", StringComparison.OrdinalIgnoreCase) && oldName != Name)
            throw new InvalidOperationException($"BaseItemTypes row {baseRow} is named '{oldName}', not the expected orb");

        byte[] names = bit.Append(baseItemTypes, Name, out long nameAt);
        BitConverter.TryWriteBytes(names.AsSpan(b, 8), nameAt);

        byte[] codes = note.Append(itemNoteCode, Code, out long codeAt);
        BitConverter.TryWriteBytes(codes.AsSpan(r + 16, 8), codeAt);
        codes[r + 24] = 1;
        codes[r + 25] = 1;
        // The list follows row order and preselects row 0: rows 0..37 move down one. Nothing references ItemNoteCode by
        // row (prices are stored as note text) and string offsets are relative, so they stay valid.
        byte[] row = codes[r..(r + NoteRowSize)];
        Array.Copy(itemNoteCode, 4, codes, 4 + NoteRowSize, NoteRow * NoteRowSize);
        row.CopyTo(codes, 4);
        return (codes, names);
    }

    /// <summary>A .datc64: row count, fixed rows, then the variable section starting with eight 0xBB bytes.</summary>
    readonly record struct Dat(byte[] Bytes, int Rows, int Stride, int Marker)
    {
        public static Dat Of(byte[] b, string table)
        {
            int rows = BitConverter.ToInt32(b, 0);
            int marker = b.AsSpan(4).IndexOf(new byte[] { 0xBB, 0xBB, 0xBB, 0xBB, 0xBB, 0xBB, 0xBB, 0xBB }) + 4;
            if (rows <= 0 || marker < 4 || (marker - 4) % rows != 0) throw new InvalidOperationException($"{table} is not a .datc64 table");
            return new Dat(b, rows, (marker - 4) / rows, marker);
        }

        public int RowAt(int row) => 4 + row * Stride;

        public string ReadString(long offset)
        {
            int start = Marker + (int)offset, end = start;
            while (end + 3 < Bytes.Length && !(Bytes[end] == 0 && Bytes[end + 1] == 0 && Bytes[end + 2] == 0 && Bytes[end + 3] == 0)) end += 2;
            return Encoding.Unicode.GetString(Bytes, start, end - start);
        }

        /// <summary>A copy with the UTF-16LE string (4-byte null end) appended to the variable section; its offset in nameAt.</summary>
        public byte[] Append(byte[] b, string s, out long at)
        {
            at = b.Length - Marker;
            return [.. b, .. Encoding.Unicode.GetBytes(s), 0, 0, 0, 0];
        }
    }
}
