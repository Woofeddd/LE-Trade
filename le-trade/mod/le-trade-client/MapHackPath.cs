using LocalExile.Client.Sdk.Engine;

namespace LeTrade.Client;

/// <summary>
/// Off-renderer terrain geometry and pathfinding for MapHack:
/// - Downsampled walkability grid (2x2 or 4x4 fine cells per coarse cell) built once per area;
/// - Marching Squares contour extraction with collinear edge merging, cached with 3D world heights;
/// - 8-directional A* pathfinding with Line-of-Sight shortcut smoothing (runs on a background Task).
/// </summary>
internal static class MapHackPath
{
    /// <summary>Exact PoE 3.29 world units per terrain walkability grid cell (250 / 23).</summary>
    public const float GridToWorld = 250f / 23f;

    public readonly record struct ContourSegment(
        float Gx0, float Gy0, float Gx1, float Gy1,
        float Wx0, float Wy0, float Wz0,
        float Wx1, float Wy1, float Wz1);

    public readonly record struct PathPoint(float Gx, float Gy, float Wx, float Wy, float Wz);

    /// <summary>A door-like world entity used to recognise a temporarily closed boundary between two regions.</summary>
    public readonly record struct DoorHint(float Gx, float Gy, bool Open);

    /// <summary>A pair of walkable cells on opposite sides of a door hint, with their connected region ids.</summary>
    public readonly record struct DoorGate(
        int RegionA, int RegionB,
        int AX, int AY, int BX, int BY,
        bool Open);

    public readonly record struct DirectedGate(
        int FromRegion, int ToRegion,
        int FromX, int FromY, int ToX, int ToY,
        bool Open);

    public sealed record TracePath(
        MapTargetKind Kind,
        string Label,
        float TargetGx,
        float TargetGy,
        float TargetWz,
        bool Found,
        PathPoint[] Points,
        bool NeedsDoor = false,
        int ClosedDoorCount = 0);

    public sealed class WalkGrid
    {
        public string AreaId { get; }
        public int FineWidth { get; }
        public int FineHeight { get; }
        public int Step { get; }
        public int Width { get; }
        public int Height { get; }
        public byte[] Walkable { get; }
        /// <summary>Connected walkable region per coarse cell (0 = blocked); two regions never share a path.</summary>
        public int[] Regions { get; }
        public int RegionCount { get; }
        /// <summary>Door hints that currently bridge distinct connected regions; empty for doors already open in the grid.</summary>
        public DoorGate[] DoorGates { get; }

        public WalkGrid(string areaId, int fineWidth, int fineHeight, int step, int width, int height, byte[] walkable,
            int[]? regions = null, DoorGate[]? doorGates = null)
        {
            AreaId = areaId;
            FineWidth = fineWidth;
            FineHeight = fineHeight;
            Step = step;
            Width = width;
            Height = height;
            Walkable = walkable;
            Regions = regions is not null && regions.Length == walkable.Length
                ? regions
                : LabelRegions(walkable, width, height, out _);
            int maxRegion = 0;
            for (int i = 0; i < Regions.Length; i++)
            {
                if (Regions[i] > maxRegion) maxRegion = Regions[i];
            }
            RegionCount = maxRegion;
            DoorGates = doorGates is not null && doorGates.Length > 0 ? doorGates : [];
        }

        public bool IsWalkable(int cx, int cy) =>
            (uint)cx < (uint)Width && (uint)cy < (uint)Height && Walkable[cy * Width + cx] != 0;

        public bool IsWalkableInRegion(int cx, int cy, int region) =>
            (uint)cx < (uint)Width && (uint)cy < (uint)Height
            && Walkable[cy * Width + cx] != 0
            && Regions[cy * Width + cx] == region;

        /// <summary>
        /// Returns the connected region that owns a point, snapping within <paramref name="maxSnapRadius"/> coarse cells
        /// when the point itself is blocked. Points outside the grid never snap onto an unrelated edge region.
        /// </summary>
        public bool TryGetRegionAt(float gx, float gy, int maxSnapRadius, out int region, out int outX, out int outY)
        {
            int cx = (int)MathF.Floor(gx / Step);
            int cy = (int)MathF.Floor(gy / Step);
            outX = 0;
            outY = 0;
            if ((uint)cx >= (uint)Width || (uint)cy >= (uint)Height
                || !TryFindNearestWalkableCore(cx, cy, maxSnapRadius, 0, out outX, out outY))
            {
                region = 0;
                return false;
            }
            region = Regions[outY * Width + outX];
            return region != 0;
        }

        public bool TryFindNearestWalkable(int cx, int cy, int maxRadius, out int outX, out int outY) =>
            TryFindNearestWalkableCore(cx, cy, maxRadius, 0, out outX, out outY);

        /// <summary>
        /// Finds a route through recognised closed-door hints. Ordinary connected regions use the same region id and need
        /// no gate. The route prefers open doors, then the smallest number of closed doors; small distance tie-breakers
        /// keep parallel doors ordered by their proximity to the target.
        /// </summary>
        public bool TryFindGateRoute(
            int startRegion, int goalRegion,
            float startGx, float startGy, float goalGx, float goalGy,
            out List<DirectedGate> route)
        {
            route = new List<DirectedGate>();
            if (startRegion <= 0 || goalRegion <= 0 || startRegion > RegionCount || goalRegion > RegionCount)
                return false;
            if (startRegion == goalRegion) return true;
            if (DoorGates.Length == 0) return false;

            float[] dist = new float[RegionCount + 1];
            int[] prevRegion = new int[RegionCount + 1];
            int[] prevGate = new int[RegionCount + 1];
            Array.Fill(dist, float.PositiveInfinity);
            Array.Fill(prevGate, -1);
            dist[startRegion] = 0f;

            var open = new PriorityQueue<int, float>();
            open.Enqueue(startRegion, 0f);
            float goalCx = goalGx / Step;
            float goalCy = goalGy / Step;
            while (open.TryDequeue(out int cur, out float queuedDist))
            {
                if (queuedDist > dist[cur] + 0.0001f) continue;
                if (cur == goalRegion) break;
                for (int gi = 0; gi < DoorGates.Length; gi++)
                {
                    DoorGate gate = DoorGates[gi];
                    int next;
                    if (gate.RegionA == cur) next = gate.RegionB;
                    else if (gate.RegionB == cur) next = gate.RegionA;
                    else continue;

                    float mx = (gate.AX + gate.BX) * 0.5f + 0.5f;
                    float my = (gate.AY + gate.BY) * 0.5f + 0.5f;
                    float dx = mx - goalCx;
                    float dy = my - goalCy;
                    float tieBreak = MathF.Min(0.5f, (dx * dx + dy * dy) * 0.0001f);
                    float nextDist = queuedDist + (gate.Open ? 0.05f : 10f) + tieBreak;
                    if (nextDist + 0.00001f >= dist[next]) continue;
                    dist[next] = nextDist;
                    prevRegion[next] = cur;
                    prevGate[next] = gi;
                    open.Enqueue(next, nextDist);
                }
            }

            if (prevGate[goalRegion] < 0) return false;
            var reversed = new List<DirectedGate>();
            int region = goalRegion;
            while (region != startRegion)
            {
                int gi = prevGate[region];
                int from = prevRegion[region];
                if (gi < 0 || from <= 0) { route.Clear(); return false; }
                DoorGate gate = DoorGates[gi];
                if (gate.RegionA == from && gate.RegionB == region)
                    reversed.Add(new DirectedGate(from, region, gate.AX, gate.AY, gate.BX, gate.BY, gate.Open));
                else if (gate.RegionB == from && gate.RegionA == region)
                    reversed.Add(new DirectedGate(from, region, gate.BX, gate.BY, gate.AX, gate.AY, gate.Open));
                else { route.Clear(); return false; }
                region = from;
            }
            reversed.Reverse();
            route = reversed;
            return true;
        }

        private bool TryFindNearestWalkableCore(int cx, int cy, int maxRadius, int region, out int outX, out int outY)
        {
            cx = Math.Clamp(cx, 0, Math.Max(0, Width - 1));
            cy = Math.Clamp(cy, 0, Math.Max(0, Height - 1));
            if (IsWalkable(cx, cy) && (region == 0 || Regions[cy * Width + cx] == region))
            {
                outX = cx;
                outY = cy;
                return true;
            }
            for (int r = 1; r <= maxRadius; r++)
            {
                int minX = Math.Max(0, cx - r);
                int maxX = Math.Min(Width - 1, cx + r);
                int minY = Math.Max(0, cy - r);
                int maxY = Math.Min(Height - 1, cy + r);
                for (int x = minX; x <= maxX; x++)
                {
                    if (IsWalkable(x, minY) && (region == 0 || Regions[minY * Width + x] == region)) { outX = x; outY = minY; return true; }
                    if (IsWalkable(x, maxY) && (region == 0 || Regions[maxY * Width + x] == region)) { outX = x; outY = maxY; return true; }
                }
                for (int y = minY + 1; y < maxY; y++)
                {
                    if (IsWalkable(minX, y) && (region == 0 || Regions[y * Width + minX] == region)) { outX = minX; outY = y; return true; }
                    if (IsWalkable(maxX, y) && (region == 0 || Regions[y * Width + maxX] == region)) { outX = maxX; outY = y; return true; }
                }
            }

            outX = cx;
            outY = cy;
            return false;
        }
    }

    /// <summary>
    /// Builds a 2x2 (or 4x4 for huge areas) downsampled walkability grid once per area.
    /// Connectivity is labelled on the fine ground grid first: a coarse cell that mixes fine regions, or that would
    /// bridge two independent regions across a wall thinner than <c>Step</c>, is dropped. This prevents pathfinding
    /// and trace lines from leaking into a second, unreachable map region on the same layer.
    /// </summary>
    public static WalkGrid BuildWalkGrid(
        TerrainGridSnapshot snap,
        CancellationToken cancellationToken = default,
        IReadOnlyList<DoorHint>? doorHints = null)
    {
        int fw = snap.Info.Width;
        int fh = snap.Info.Height;
        int step = Math.Max(fw, fh) > 900 ? 4 : 2;
        int cw = Math.Max(1, (fw + step - 1) / step);
        int ch = Math.Max(1, (fh + step - 1) / step);
        byte[] walk = new byte[cw * ch];
        int[] coarseRegion = new int[cw * ch];

        byte[] data = snap.Layer0WalkabilityBytes;
        int stride = snap.Info.RowStrideBytes;
        if (data.Length > 0 && stride > 0)
        {
            // Fine-cell connectivity is the source of truth for what the player can actually walk between.
            byte[] fineWalk = new byte[fw * fh];
            for (int fy = 0; fy < fh; fy++)
            {
                if ((fy & 63) == 0) cancellationToken.ThrowIfCancellationRequested();
                int rowByte = fy * stride;
                int rowFine = fy * fw;
                for (int fx = 0; fx < fw; fx++)
                {
                    int bi = rowByte + (fx >> 1);
                    if ((uint)bi >= (uint)data.Length) continue;
                    byte packed = data[bi];
                    byte nibble = (byte)((fx & 1) == 0 ? (packed & 0x0F) : ((packed >> 4) & 0x0F));
                    if (nibble > 0) fineWalk[rowFine + fx] = 1;
                }
            }

            int[] fineRegion = LabelRegions(fineWalk, fw, fh, out _, cancellationToken);
            for (int cy = 0; cy < ch; cy++)
            {
                if ((cy & 31) == 0) cancellationToken.ThrowIfCancellationRequested();
                int fy0 = cy * step;
                int fy1 = Math.Min(fh, fy0 + step);
                int rowOff = cy * cw;
                for (int cx = 0; cx < cw; cx++)
                {
                    int fx0 = cx * step;
                    int fx1 = Math.Min(fw, fx0 + step);
                    int onlyRegion = 0;
                    bool mixed = false;
                    for (int fy = fy0; fy < fy1 && !mixed; fy++)
                    {
                        int rowFine = fy * fw;
                        for (int fx = fx0; fx < fx1; fx++)
                        {
                            int region = fineRegion[rowFine + fx];
                            if (region == 0) continue;
                            if (onlyRegion == 0) onlyRegion = region;
                            else if (onlyRegion != region) { mixed = true; break; }
                        }
                    }
                    if (onlyRegion != 0 && !mixed)
                    {
                        int index = rowOff + cx;
                        walk[index] = 1;
                        coarseRegion[index] = onlyRegion;
                    }
                }
            }

            // Two coarse cells from different fine regions must not touch (not even diagonally): A*'s smoothing and
            // the marching-squares outline both use this binary grid too. Dropping the contact cells widens the wall
            // by at most one coarse cell and keeps every surviving edge inside one fine region.
            byte[] conflict = new byte[walk.Length];
            for (int cy = 0; cy < ch; cy++)
            {
                if ((cy & 31) == 0) cancellationToken.ThrowIfCancellationRequested();
                for (int cx = 0; cx < cw; cx++)
                {
                    int index = cy * cw + cx;
                    int region = coarseRegion[index];
                    if (region == 0) continue;
                    for (int dy = -1; dy <= 1 && conflict[index] == 0; dy++)
                    {
                        int ny = cy + dy;
                        if ((uint)ny >= (uint)ch) continue;
                        for (int dx = -1; dx <= 1; dx++)
                        {
                            if (dx == 0 && dy == 0) continue;
                            int nx = cx + dx;
                            if ((uint)nx >= (uint)cw) continue;
                            int other = coarseRegion[ny * cw + nx];
                            if (other != 0 && other != region)
                            {
                                conflict[index] = 1;
                                break;
                            }
                        }
                    }
                }
            }
            for (int i = 0; i < walk.Length; i++)
            {
                if (conflict[i] == 0) continue;
                walk[i] = 0;
                coarseRegion[i] = 0;
            }
        }

        int[] coarseRegions = LabelRegions(walk, cw, ch, out _, cancellationToken);
        DoorGate[] doorGates = BuildDoorGates(walk, coarseRegions, cw, ch, step, doorHints, cancellationToken);
        return new WalkGrid(snap.AreaId, fw, fh, step, cw, ch, walk, coarseRegions, doorGates);
    }

    /// <summary>4-connected walkable-component labels (1-based; 0 is blocked or outside).</summary>
    private static int[] LabelRegions(byte[] walk, int width, int height, out int regionCount, CancellationToken cancellationToken = default)
    {
        int total = width * height;
        int[] regions = new int[total];
        if (total == 0) { regionCount = 0; return regions; }

        int[] queue = new int[total];
        int next = 0;
        int visited = 0;
        for (int start = 0; start < total; start++)
        {
            if (walk[start] == 0 || regions[start] != 0) continue;
            next++;
            regions[start] = next;
            int head = 0;
            int tail = 0;
            queue[tail++] = start;
            while (head < tail)
            {
                if ((++visited & 4095) == 0) cancellationToken.ThrowIfCancellationRequested();
                int cur = queue[head++];
                int x = cur % width;
                int y = cur / width;
                if (x > 0) TryVisit(cur - 1);
                if (x + 1 < width) TryVisit(cur + 1);
                if (y > 0) TryVisit(cur - width);
                if (y + 1 < height) TryVisit(cur + width);

                void TryVisit(int nextIndex)
                {
                    if (walk[nextIndex] == 0 || regions[nextIndex] != 0) return;
                    regions[nextIndex] = next;
                    queue[tail++] = nextIndex;
                }
            }
        }
        regionCount = next;
        return regions;
    }

    private const float DoorHintSearchRadius = 5f;
    private const float DoorGateMaxSpanSquared = 36f;

    /// <summary>
    /// Turns live door-like entity positions into explicit links between distinct regions. Geometry alone cannot tell a
    /// closed doorway from a thin wall, so only hint-backed gates are added; without a hint a target stays unreachable
    /// and the existing no-wall-crossing guarantee remains intact.
    /// </summary>
    private static DoorGate[] BuildDoorGates(
        byte[] walk, int[] regions, int width, int height, int step,
        IReadOnlyList<DoorHint>? hints, CancellationToken cancellationToken)
    {
        if (hints is null || hints.Count == 0) return [];
        var gates = new List<DoorGate>(hints.Count);
        for (int hi = 0; hi < hints.Count; hi++)
        {
            if ((hi & 31) == 0) cancellationToken.ThrowIfCancellationRequested();
            DoorHint hint = hints[hi];
            if (!float.IsFinite(hint.Gx) || !float.IsFinite(hint.Gy)) continue;
            float hx = hint.Gx / step;
            float hy = hint.Gy / step;
            int centerX = (int)MathF.Floor(hx);
            int centerY = (int)MathF.Floor(hy);
            int radius = (int)MathF.Ceiling(DoorHintSearchRadius);
            var nearest = new Dictionary<int, (int X, int Y, float DistSq)>();
            for (int y = centerY - radius; y <= centerY + radius; y++)
            {
                if ((uint)y >= (uint)height) continue;
                for (int x = centerX - radius; x <= centerX + radius; x++)
                {
                    if ((uint)x >= (uint)width) continue;
                    int index = y * width + x;
                    int region = regions[index];
                    if (region == 0 || walk[index] == 0) continue;
                    float dx = x + 0.5f - hx;
                    float dy = y + 0.5f - hy;
                    float distSq = dx * dx + dy * dy;
                    if (distSq > DoorHintSearchRadius * DoorHintSearchRadius) continue;
                    if (!nearest.TryGetValue(region, out var existing) || distSq < existing.DistSq)
                        nearest[region] = (x, y, distSq);
                }
            }
            if (nearest.Count < 2) continue;

            var points = new List<(int Region, int X, int Y, float DistSq)>(nearest.Count);
            foreach (var (region, cell) in nearest)
                points.Add((region, cell.X, cell.Y, cell.DistSq));
            points.Sort(static (a, b) => a.DistSq.CompareTo(b.DistSq));

            bool added = false;
            for (int i = 0; i < points.Count && !added; i++)
            {
                for (int j = i + 1; j < points.Count; j++)
                {
                    var a = points[i];
                    var b = points[j];
                    if (a.Region == b.Region) continue;
                    float dx = a.X - b.X;
                    float dy = a.Y - b.Y;
                    if (dx * dx + dy * dy > DoorGateMaxSpanSquared) continue;

                    float mx = (a.X + b.X) * 0.5f + 0.5f - hx;
                    float my = (a.Y + b.Y) * 0.5f + 0.5f - hy;
                    float midLimit = DoorHintSearchRadius * 0.7f;
                    if (mx * mx + my * my > midLimit * midLimit) continue;
                    if (!DoorGateLineAllowed(regions, width, height, a.X, a.Y, b.X, b.Y, a.Region, b.Region))
                        continue;

                    DoorGate gate;
                    if (a.Region < b.Region)
                        gate = new DoorGate(a.Region, b.Region, a.X, a.Y, b.X, b.Y, hint.Open);
                    else
                        gate = new DoorGate(b.Region, a.Region, b.X, b.Y, a.X, a.Y, hint.Open);
                    int duplicate = -1;
                    for (int gi = 0; gi < gates.Count; gi++)
                    {
                        DoorGate old = gates[gi];
                        if (old.RegionA == gate.RegionA && old.RegionB == gate.RegionB
                            && old.AX == gate.AX && old.AY == gate.AY && old.BX == gate.BX && old.BY == gate.BY)
                        {
                            duplicate = gi;
                            break;
                        }
                    }
                    if (duplicate >= 0)
                    {
                        if (gate.Open && !gates[duplicate].Open)
                            gates[duplicate] = gates[duplicate] with { Open = true };
                    }
                    else gates.Add(gate);
                    added = true;
                    break;
                }
            }
        }
        return [.. gates];
    }

    private static bool DoorGateLineAllowed(
        int[] regions, int width, int height,
        int ax, int ay, int bx, int by, int regionA, int regionB)
    {
        float x0 = ax + 0.5f;
        float y0 = ay + 0.5f;
        float dx = bx - ax;
        float dy = by - ay;
        int steps = Math.Max(1, (int)MathF.Ceiling(MathF.Max(MathF.Abs(dx), MathF.Abs(dy)) * 4f));
        for (int s = 1; s < steps; s++)
        {
            float t = s / (float)steps;
            int x = (int)MathF.Floor(x0 + dx * t);
            int y = (int)MathF.Floor(y0 + dy * t);
            if ((uint)x >= (uint)width || (uint)y >= (uint)height) return false;
            int region = regions[y * width + x];
            if (region != 0 && region != regionA && region != regionB) return false;
        }
        return true;
    }

    // Marching Squares edge pairs per 4-bit corner mask (bit0=TL, bit1=TR, bit2=BR, bit3=BL).
    // Edge indices: 0=Top(x+0.5,y), 1=Right(x+1,y+0.5), 2=Bottom(x+0.5,y+1), 3=Left(x,y+0.5).
    private static readonly sbyte[][] MsEdges =
    [
        [],             // 0
        [3, 0],         // 1: TL
        [0, 1],         // 2: TR
        [3, 1],         // 3: TL+TR
        [1, 2],         // 4: BR
        [3, 0, 1, 2],   // 5: TL+BR (saddle)
        [0, 2],         // 6: TR+BR
        [3, 2],         // 7: TL+TR+BR
        [2, 3],         // 8: BL
        [2, 0],         // 9: TL+BL
        [0, 1, 2, 3],   // 10: TR+BL (saddle)
        [2, 1],         // 11: TL+TR+BL
        [1, 3],         // 12: BR+BL
        [1, 0],         // 13: TL+BR+BL
        [0, 3],         // 14: TR+BR+BL
        [],             // 15: all walkable
    ];

    /// <summary>
    /// Extracts Marching Squares boundary contours between walkable and blocked cells on <paramref name="grid"/>,
    /// merges collinear consecutive segments to cut draw call count 3-5x, and precomputes 3D world coordinates.
    /// Called once per area load (never inside the per-frame renderer).
    /// </summary>
    public static ContourSegment[] ExtractContours(WalkGrid grid, CancellationToken cancellationToken = default) =>
        ExtractContoursCore(grid, null, cancellationToken);

    public static ContourSegment[] ExtractContours(WalkGrid grid, Func<float, float, float> getHeight) =>
        ExtractContoursCore(grid, getHeight, default);

    private static ContourSegment[] ExtractContoursCore(WalkGrid grid, Func<float, float, float>? getHeight, CancellationToken cancellationToken)
    {
        int w = grid.Width;
        int h = grid.Height;
        if (w < 2 || h < 2) return [];

        byte[] walk = grid.Walkable;
        // Quantized half-cell coordinates (2 * coarseCoord) so collinear merging is exact integer math.
        var raw = new List<(int X0, int Y0, int X1, int Y1)>(Math.Min(16384, w * h / 2));

        for (int y = 0; y < h - 1; y++)
        {
            if ((y & 63) == 0) cancellationToken.ThrowIfCancellationRequested();
            int r0 = y * w;
            int r1 = r0 + w;
            for (int x = 0; x < w - 1; x++)
            {
                int mask = (walk[r0 + x] != 0 ? 1 : 0)
                         | (walk[r0 + x + 1] != 0 ? 2 : 0)
                         | (walk[r1 + x + 1] != 0 ? 4 : 0)
                         | (walk[r1 + x] != 0 ? 8 : 0);
                if (mask == 0 || mask == 15) continue;

                sbyte[] edges = MsEdges[mask];
                int bx = x * 2;
                int by = y * 2;
                for (int i = 0; i < edges.Length; i += 2)
                {
                    (int ax, int ay) = EdgePoint(bx, by, edges[i]);
                    (int cx, int cy) = EdgePoint(bx, by, edges[i + 1]);
                    raw.Add((ax, ay, cx, cy));
                }
            }
        }

        if (raw.Count == 0) return [];

        List<(int X0, int Y0, int X1, int Y1)> merged = MergeCollinear(raw);
        float halfStep = grid.Step * 0.5f;
        var result = new ContourSegment[merged.Count];
        for (int i = 0; i < merged.Count; i++)
        {
            var (x0, y0, x1, y1) = merged[i];
            float gx0 = (x0 + 1) * halfStep;
            float gy0 = (y0 + 1) * halfStep;
            float gx1 = (x1 + 1) * halfStep;
            float gy1 = (y1 + 1) * halfStep;
            if ((i & 255) == 0) cancellationToken.ThrowIfCancellationRequested();
            float z0 = getHeight is null ? 0f : getHeight(gx0, gy0);
            float z1 = getHeight is null ? 0f : getHeight(gx1, gy1);
            result[i] = new ContourSegment(
                gx0, gy0, gx1, gy1,
                gx0 * GridToWorld, gy0 * GridToWorld, z0,
                gx1 * GridToWorld, gy1 * GridToWorld, z1);
        }

        return result;
    }

    private static (int X, int Y) EdgePoint(int bx, int by, sbyte edge) => edge switch
    {
        0 => (bx + 1, by),
        1 => (bx + 2, by + 1),
        2 => (bx + 1, by + 2),
        _ => (bx, by + 1),
    };

    /// <summary>Merges consecutive collinear Marching Squares micro-segments into maximal straight runs.</summary>
    private static List<(int X0, int Y0, int X1, int Y1)> MergeCollinear(List<(int X0, int Y0, int X1, int Y1)> segs)
    {
        // Bucket by direction class (0=horiz, 1=vert, 2=diag+1, 3=diag-1) and line invariant, then sort & merge intervals.
        var groups = new Dictionary<long, List<(int A, int B, int Y0, int X0, int X1, int Y1)>>(segs.Count / 2);
        var others = new List<(int X0, int Y0, int X1, int Y1)>();

        foreach (var (x0, y0, x1, y1) in segs)
        {
            int dx = x1 - x0;
            int dy = y1 - y0;
            if (dy == 0)
            {
                int a = Math.Min(x0, x1), b = Math.Max(x0, x1);
                long key = ((long)y0 << 3) | 0L;
                AddGroup(groups, key, (a, b, y0, a, b, y0));
            }
            else if (dx == 0)
            {
                int a = Math.Min(y0, y1), b = Math.Max(y0, y1);
                long key = ((long)x0 << 3) | 1L;
                AddGroup(groups, key, (a, b, a, x0, x0, b));
            }
            else if (dx == dy)
            {
                int a = Math.Min(x0, x1), b = Math.Max(x0, x1);
                int inv = y0 - x0;
                long key = ((long)inv << 3) | 2L;
                AddGroup(groups, key, (a, b, a + inv, a, b, b + inv));
            }
            else if (dx == -dy)
            {
                int a = Math.Min(x0, x1), b = Math.Max(x0, x1);
                int inv = y0 + x0;
                long key = ((long)inv << 3) | 3L;
                AddGroup(groups, key, (a, b, inv - a, a, b, inv - b));
            }
            else
            {
                others.Add((x0, y0, x1, y1));
            }
        }

        var merged = new List<(int X0, int Y0, int X1, int Y1)>(groups.Count + others.Count);
        foreach (var (key, list) in groups)
        {
            list.Sort(static (u, v) => u.A.CompareTo(v.A));
            int kind = (int)(key & 7L);
            int curA = list[0].A;
            int curB = list[0].B;
            int inv = (int)(key >> 3);

            for (int i = 1; i < list.Count; i++)
            {
                if (list[i].A <= curB)
                {
                    if (list[i].B > curB) curB = list[i].B;
                }
                else
                {
                    merged.Add(Reconstruct(kind, inv, curA, curB));
                    curA = list[i].A;
                    curB = list[i].B;
                }
            }
            merged.Add(Reconstruct(kind, inv, curA, curB));
        }

        merged.AddRange(others);
        return merged;
    }

    private static void AddGroup(
        Dictionary<long, List<(int A, int B, int Y0, int X0, int X1, int Y1)>> groups,
        long key,
        (int A, int B, int Y0, int X0, int X1, int Y1) item)
    {
        if (!groups.TryGetValue(key, out var list))
        {
            list = new List<(int, int, int, int, int, int)>(4);
            groups[key] = list;
        }
        list.Add(item);
    }

    private static (int X0, int Y0, int X1, int Y1) Reconstruct(int kind, int inv, int a, int b) => kind switch
    {
        0 => (a, inv, b, inv),
        1 => (inv, a, inv, b),
        2 => (a, a + inv, b, b + inv),
        _ => (a, inv - a, b, inv - b),
    };

    /// <summary>Reusable A* workspace (owned by the single background pathfinding worker; zero per-search arrays).</summary>
    public sealed class AStarWorkspace
    {
        private const int MaxExpansions = 60_000;
        private static readonly (int Dx, int Dy, int Cost)[] Dirs =
        [
            (1, 0, 10), (-1, 0, 10), (0, 1, 10), (0, -1, 10),
            (1, 1, 14), (1, -1, 14), (-1, 1, 14), (-1, -1, 14),
        ];

        private int[] _gScore = [];
        private int[] _parent = [];
        private int[] _stamp = [];
        private int[] _closed = [];
        private int _gen;
        private readonly PriorityQueue<int, int> _open = new(2048);

        private void EnsureCapacity(int totalCells)
        {
            if (_gScore.Length < totalCells)
            {
                _gScore = new int[totalCells];
                _parent = new int[totalCells];
                _stamp = new int[totalCells];
                _closed = new int[totalCells];
                _gen = 0;
            }
            _gen++;
            if (_gen == int.MaxValue)
            {
                Array.Clear(_stamp);
                Array.Clear(_closed);
                _gen = 1;
            }
            _open.Clear();
        }

        public TracePath ComputePath(
            WalkGrid grid,
            MapTargetKind kind,
            string label,
            float startGx,
            float startGy,
            float startWz,
            float goalGx,
            float goalGy,
            float goalWz,
            Func<float, float, float> approxHeight,
            CancellationToken cancellationToken = default)
        {
            cancellationToken.ThrowIfCancellationRequested();
            int step = grid.Step;

            // Connected regions are walkable directly. A different region is only guided when live door hints bridge
            // it; without one it stays unreachable, preserving the no-wall-crossing guarantee.
            if (!grid.TryGetRegionAt(startGx, startGy, 8, out int startRegion, out int sx, out int sy) ||
                !grid.TryGetRegionAt(goalGx, goalGy, 10, out int goalRegion, out int gx, out int gy))
            {
                return Unreachable(kind, label, goalGx, goalGy, goalWz);
            }

            List<DirectedGate> route;
            if (goalRegion == startRegion) route = [];
            else if (!grid.TryFindGateRoute(startRegion, goalRegion, startGx, startGy, goalGx, goalGy, out route))
                return Unreachable(kind, label, goalGx, goalGy, goalWz);

            int closedDoorCount = 0;
            for (int i = 0; i < route.Count; i++)
                if (!route[i].Open) closedDoorCount++;

            var fineWaypoints = new List<(float X, float Y)>(32) { (startGx, startGy) };
            int curX = sx;
            int curY = sy;
            for (int segment = 0; segment <= route.Count; segment++)
            {
                int region;
                int endX;
                int endY;
                if (segment < route.Count)
                {
                    DirectedGate hop = route[segment];
                    region = hop.FromRegion;
                    endX = hop.FromX;
                    endY = hop.FromY;
                }
                else
                {
                    region = goalRegion;
                    endX = gx;
                    endY = gy;
                }

                if (!TryFindCoarsePath(grid, region, curX, curY, endX, endY, cancellationToken, out var coarse))
                {
                    if (route.Count == 0)
                        return StraightFallback(kind, label, startGx, startGy, startWz, goalGx, goalGy, goalWz);
                    return Unreachable(kind, label, goalGx, goalGy, goalWz);
                }

                List<(int X, int Y)> smooth = SmoothPath(grid, coarse, region, cancellationToken);
                int first = segment == 0 ? 1 : 0;
                for (int i = first; i < smooth.Count - 1; i++)
                    fineWaypoints.Add(((smooth[i].X + 0.5f) * step, (smooth[i].Y + 0.5f) * step));

                if (segment < route.Count)
                {
                    (int lastX, int lastY) = smooth[^1];
                    fineWaypoints.Add(((lastX + 0.5f) * step, (lastY + 0.5f) * step));
                    curX = route[segment].ToX;
                    curY = route[segment].ToY;
                }
            }
            fineWaypoints.Add((goalGx, goalGy));

            var points = new List<PathPoint>(fineWaypoints.Count * 2);
            for (int i = 0; i < fineWaypoints.Count; i++)
            {
                (float px, float py) = fineWaypoints[i];
                float pz = i == 0 ? startWz : (i == fineWaypoints.Count - 1 ? goalWz : approxHeight(px, py));
                points.Add(new PathPoint(px, py, px * GridToWorld, py * GridToWorld, pz));

                if (i + 1 < fineWaypoints.Count)
                {
                    (float nx, float ny) = fineWaypoints[i + 1];
                    float ddx = nx - px;
                    float ddy = ny - py;
                    float dist = MathF.Sqrt(ddx * ddx + ddy * ddy);
                    if (dist > 24f)
                    {
                        int subs = Math.Min(16, (int)(dist / 20f));
                        for (int s = 1; s < subs; s++)
                        {
                            float t = s / (float)subs;
                            float ix = px + (nx - px) * t;
                            float iy = py + (ny - py) * t;
                            float iz = approxHeight(ix, iy);
                            points.Add(new PathPoint(ix, iy, ix * GridToWorld, iy * GridToWorld, iz));
                        }
                    }
                }
            }

            return new TracePath(kind, label, goalGx, goalGy, goalWz, Found: true, [.. points],
                NeedsDoor: closedDoorCount > 0, ClosedDoorCount: closedDoorCount);
        }

        private bool TryFindCoarsePath(
            WalkGrid grid, int region,
            int sx, int sy, int gx, int gy,
            CancellationToken cancellationToken,
            out List<(int X, int Y)> coarse)
        {
            int w = grid.Width;
            int h = grid.Height;
            if (sx == gx && sy == gy)
            {
                coarse = [(sx, sy)];
                return true;
            }

            EnsureCapacity(w * h);
            int gen = _gen;
            byte[] walk = grid.Walkable;
            int[] regions = grid.Regions;
            int startIdx = sy * w + sx;
            int goalIdx = gy * w + gx;
            _stamp[startIdx] = gen;
            _gScore[startIdx] = 0;
            _parent[startIdx] = -1;
            _open.Enqueue(startIdx, Heuristic(sx, sy, gx, gy));

            bool found = false;
            int expanded = 0;
            while (_open.Count > 0 && expanded < MaxExpansions)
            {
                if ((expanded & 1023) == 0) cancellationToken.ThrowIfCancellationRequested();
                int cur = _open.Dequeue();
                if (_closed[cur] == gen) continue;
                _closed[cur] = gen;
                if (cur == goalIdx) { found = true; break; }
                expanded++;

                int curG = _gScore[cur];
                int cx = cur % w;
                int cy = cur / w;

                for (int d = 0; d < 8; d++)
                {
                    var (dx, dy, cost) = Dirs[d];
                    int nx = cx + dx;
                    int ny = cy + dy;
                    if ((uint)nx >= (uint)w || (uint)ny >= (uint)h) continue;
                    int nIdx = ny * w + nx;
                    if (walk[nIdx] == 0 || regions[nIdx] != region) continue;

                    // Prevent diagonal corner cutting through blocked orthogonal walls.
                    if (dx != 0 && dy != 0)
                    {
                        int sideX = cy * w + nx;
                        int sideY = ny * w + cx;
                        if (walk[sideX] == 0 || walk[sideY] == 0
                            || regions[sideX] != region || regions[sideY] != region) continue;
                    }

                    int tentativeG = curG + cost;
                    if (_stamp[nIdx] != gen || tentativeG < _gScore[nIdx])
                    {
                        _stamp[nIdx] = gen;
                        _gScore[nIdx] = tentativeG;
                        _parent[nIdx] = cur;
                        _open.Enqueue(nIdx, tentativeG + Heuristic(nx, ny, gx, gy));
                    }
                }
            }

            if (!found)
            {
                coarse = [];
                return false;
            }

            coarse = new List<(int X, int Y)>(128);
            for (int cur = goalIdx; cur >= 0; cur = _parent[cur])
                coarse.Add((cur % w, cur / w));
            coarse.Reverse();
            return true;
        }

        private static TracePath StraightFallback(
            MapTargetKind kind, string label,
            float sx, float sy, float sz, float gx, float gy, float gz) =>
            new(kind, label, gx, gy, gz, Found: false,
            [
                new PathPoint(sx, sy, sx * GridToWorld, sy * GridToWorld, sz),
                new PathPoint(gx, gy, gx * GridToWorld, gy * GridToWorld, gz),
            ]);

        private static TracePath Unreachable(MapTargetKind kind, string label, float gx, float gy, float gz) =>
            new(kind, label, gx, gy, gz, Found: false, []);

        private static int Heuristic(int x0, int y0, int x1, int y1)
        {
            int dx = Math.Abs(x1 - x0);
            int dy = Math.Abs(y1 - y0);
            return 10 * (dx + dy) - 6 * Math.Min(dx, dy);
        }

        private static List<(int X, int Y)> SmoothPath(WalkGrid grid, List<(int X, int Y)> path, int region, CancellationToken cancellationToken = default)
        {
            if (path.Count <= 2) return path;
            var smoothed = new List<(int X, int Y)>(Math.Min(path.Count, 32)) { path[0] };
            int anchor = 0;
            while (anchor < path.Count - 1)
            {
                cancellationToken.ThrowIfCancellationRequested();
                int furthest = anchor + 1;
                // Walk backwards from the end so we take the longest clear shortcut immediately.
                for (int probe = path.Count - 1; probe > anchor + 1; probe--)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (HasLineOfSight(grid, path[anchor].X, path[anchor].Y, path[probe].X, path[probe].Y, region, cancellationToken))
                    {
                        furthest = probe;
                        break;
                    }
                }
                smoothed.Add(path[furthest]);
                anchor = furthest;
            }
            return smoothed;
        }

        /// <summary>Supercover Bresenham LOS check ensuring the straight ray stays strictly inside walkable cells.</summary>
        private static bool HasLineOfSight(WalkGrid grid, int x0, int y0, int x1, int y1, int region, CancellationToken cancellationToken = default)
        {
            int dx = Math.Abs(x1 - x0);
            int dy = Math.Abs(y1 - y0);
            int sx = x0 < x1 ? 1 : -1;
            int sy = y0 < y1 ? 1 : -1;
            int err = dx - dy;

            int x = x0;
            int y = y0;
            int steps = 0;
            while (true)
            {
                if ((++steps & 255) == 0) cancellationToken.ThrowIfCancellationRequested();
                if (!grid.IsWalkableInRegion(x, y, region)) return false;
                if (x == x1 && y == y1) return true;
                int e2 = err * 2;
                int nextX = x;
                int nextY = y;
                if (e2 > -dy) { err -= dy; nextX += sx; }
                if (e2 < dx) { err += dx; nextY += sy; }
                // Supercover guard when stepping diagonally.
                if (nextX != x && nextY != y)
                {
                    if (!grid.IsWalkableInRegion(nextX, y, region)
                        || !grid.IsWalkableInRegion(x, nextY, region)) return false;
                }
                x = nextX;
                y = nextY;
            }
        }
    }
}
