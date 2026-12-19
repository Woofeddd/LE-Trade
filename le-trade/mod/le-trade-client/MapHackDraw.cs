using System.Globalization;
using System.Runtime.CompilerServices;
using LocalExile.Client.Sdk.Engine;

namespace LeTrade.Client;

/// <summary>
/// Per-frame screen-space drawing and off-frame pack clustering for MapHack.
/// Designed for &lt; 1 ms per frame: zero terrain/pathfinding work, zero per-vertex P/Invoke,
/// inline matrix projection, viewport clipping, and hard per-frame caps (300 mobs, 40 packs).
/// </summary>
internal static class MapHackDraw
{
    public const int MaxMobIconsPerFrame = 300;
    public const int MaxPacksPerFrame = 40;
    public const float PackClusterRadiusCells = 30f;

    // Base palette (Dear ImGui ABGR via OverlayColors.Rgba). Map opacity scales only the alpha byte; RGB and the
    // per-element relative transparency stay unchanged, so 100% reproduces the original appearance exactly.
    private static readonly uint BaseContourWorld = OverlayColors.Rgba(110, 175, 235, 115);
    private static readonly uint BaseContourLarge = OverlayColors.Rgba(130, 185, 240, 175);
    private static readonly uint BaseTraceYellow = OverlayColors.Rgba(255, 224, 64, 240);
    private static readonly uint BaseTraceYellowFallback = OverlayColors.Rgba(255, 224, 64, 175);
    private static readonly uint BaseTracePurple = OverlayColors.Rgba(205, 115, 255, 240);
    private static readonly uint BaseTracePurpleFallback = OverlayColors.Rgba(205, 115, 255, 175);
    private static readonly uint BaseTraceShadow = OverlayColors.Rgba(10, 10, 14, 165);
    private static readonly uint BaseTargetYellow = OverlayColors.Rgba(255, 226, 72, 255);
    private static readonly uint BaseTargetPurple = OverlayColors.Rgba(212, 120, 255, 255);
    private static readonly uint BaseTargetBoss = OverlayColors.Rgba(255, 92, 185, 255);
    private static readonly uint BaseTargetRed = OverlayColors.Rgba(255, 60, 60, 255);
    private static readonly uint BaseTargetCore = OverlayColors.Rgba(255, 246, 210, 255);
    private static readonly uint BaseBadgeBg = OverlayColors.Rgba(14, 16, 22, 205);
    private static readonly uint BaseMobNormal = OverlayColors.Rgba(242, 244, 248, 225);
    private static readonly uint BaseMobMagic = OverlayColors.Rgba(96, 174, 255, 242);
    private static readonly uint BaseMobRare = OverlayColors.Rgba(255, 224, 64, 250);
    private static readonly uint BaseMobUnique = OverlayColors.Rgba(255, 132, 34, 255);
    private static readonly uint BaseMobOutline = OverlayColors.Rgba(8, 10, 14, 210);
    private static readonly uint BasePackNormalBorder = OverlayColors.Rgba(78, 210, 102, 235);
    private static readonly uint BasePackNormalBg = OverlayColors.Rgba(16, 42, 20, 195);
    private static readonly uint BasePackMagicBorder = OverlayColors.Rgba(94, 172, 255, 240);
    private static readonly uint BasePackMagicBg = OverlayColors.Rgba(16, 30, 56, 200);
    private static readonly uint BasePackRareBorder = OverlayColors.Rgba(255, 218, 64, 245);
    private static readonly uint BasePackRareBg = OverlayColors.Rgba(48, 38, 10, 205);
    private static readonly uint BasePackUniqueBorder = OverlayColors.Rgba(255, 96, 48, 250);
    private static readonly uint BasePackUniqueBg = OverlayColors.Rgba(58, 18, 12, 215);
    private static readonly uint BasePlayerDot = OverlayColors.Rgba(100, 255, 160, 250);

    private static float _opacity = 1f;
    private static uint ColContourWorld = BaseContourWorld;
    private static uint ColContourLarge = BaseContourLarge;
    private static uint ColTraceYellow = BaseTraceYellow;
    private static uint ColTraceYellowFallback = BaseTraceYellowFallback;
    private static uint ColTracePurple = BaseTracePurple;
    private static uint ColTracePurpleFallback = BaseTracePurpleFallback;
    private static uint ColTraceShadow = BaseTraceShadow;
    private static uint ColTargetYellow = BaseTargetYellow;
    private static uint ColTargetPurple = BaseTargetPurple;
    private static uint ColTargetBoss = BaseTargetBoss;
    private static uint ColTargetRed = BaseTargetRed;
    private static uint ColTargetCore = BaseTargetCore;
    private static uint ColBadgeBg = BaseBadgeBg;
    private static uint ColMobNormal = BaseMobNormal;
    private static uint ColMobMagic = BaseMobMagic;
    private static uint ColMobRare = BaseMobRare;
    private static uint ColMobUnique = BaseMobUnique;
    private static uint ColMobOutline = BaseMobOutline;
    private static uint ColPackNormalBorder = BasePackNormalBorder;
    private static uint ColPackNormalBg = BasePackNormalBg;
    private static uint ColPackMagicBorder = BasePackMagicBorder;
    private static uint ColPackMagicBg = BasePackMagicBg;
    private static uint ColPackRareBorder = BasePackRareBorder;
    private static uint ColPackRareBg = BasePackRareBg;
    private static uint ColPackUniqueBorder = BasePackUniqueBorder;
    private static uint ColPackUniqueBg = BasePackUniqueBg;
    private static uint ColPlayerDot = BasePlayerDot;

    /// <summary>Applies one map-wide opacity (0.1..1.0) to every MapHack screen-draw palette entry.</summary>
    public static void SetOpacity(float opacity)
    {
        if (!float.IsFinite(opacity)) opacity = 1f;
        opacity = Math.Clamp(opacity, 0.1f, 1f);
        if (MathF.Abs(opacity - _opacity) < 0.0001f) return;
        _opacity = opacity;
        ColContourWorld = Fade(BaseContourWorld, opacity);
        ColContourLarge = Fade(BaseContourLarge, opacity);
        ColTraceYellow = Fade(BaseTraceYellow, opacity);
        ColTraceYellowFallback = Fade(BaseTraceYellowFallback, opacity);
        ColTracePurple = Fade(BaseTracePurple, opacity);
        ColTracePurpleFallback = Fade(BaseTracePurpleFallback, opacity);
        ColTraceShadow = Fade(BaseTraceShadow, opacity);
        ColTargetYellow = Fade(BaseTargetYellow, opacity);
        ColTargetPurple = Fade(BaseTargetPurple, opacity);
        ColTargetBoss = Fade(BaseTargetBoss, opacity);
        ColTargetRed = Fade(BaseTargetRed, opacity);
        ColTargetCore = Fade(BaseTargetCore, opacity);
        ColBadgeBg = Fade(BaseBadgeBg, opacity);
        ColMobNormal = Fade(BaseMobNormal, opacity);
        ColMobMagic = Fade(BaseMobMagic, opacity);
        ColMobRare = Fade(BaseMobRare, opacity);
        ColMobUnique = Fade(BaseMobUnique, opacity);
        ColMobOutline = Fade(BaseMobOutline, opacity);
        ColPackNormalBorder = Fade(BasePackNormalBorder, opacity);
        ColPackNormalBg = Fade(BasePackNormalBg, opacity);
        ColPackMagicBorder = Fade(BasePackMagicBorder, opacity);
        ColPackMagicBg = Fade(BasePackMagicBg, opacity);
        ColPackRareBorder = Fade(BasePackRareBorder, opacity);
        ColPackRareBg = Fade(BasePackRareBg, opacity);
        ColPackUniqueBorder = Fade(BasePackUniqueBorder, opacity);
        ColPackUniqueBg = Fade(BasePackUniqueBg, opacity);
        ColPlayerDot = Fade(BasePlayerDot, opacity);
    }

    private static uint Fade(uint color, float opacity)
    {
        float alpha = ((color >> 24) & 0xFFu) * opacity + 0.5f;
        return (color & 0x00FFFFFFu) | ((uint)Math.Min(alpha, 255f) << 24);
    }

    public readonly record struct MobPoint(
        uint EntityId,
        float Gx,
        float Gy,
        float Wx,
        float Wy,
        float Wz,
        byte Rarity,
        bool IsBoss,
        bool FromServer);

    public readonly record struct MobPack(
        float CenterGx,
        float CenterGy,
        float CenterWx,
        float CenterWy,
        float CenterWz,
        int Normal,
        int Magic,
        int Rare,
        int Unique,
        float PackValue,
        byte MaxRarity,
        string Label);

    /// <summary>
    /// Value-type per-frame projector built once per frame from <see cref="CameraState"/>.
    /// Avoids all per-vertex P/Invoke and interface dispatch during DrawList emission.
    /// </summary>
    public readonly struct FrameProjector
    {
        public readonly float ScreenW;
        public readonly float ScreenH;
        public readonly float PlayerGx;
        public readonly float PlayerGy;
        public readonly bool LargeMapMode;
        public readonly bool Valid;

        // World-view flattened ViewProjection row-major matrix entries.
        private readonly float _m0, _m1, _m3;
        private readonly float _m4, _m5, _m7;
        private readonly float _m8, _m9, _m11;
        private readonly float _m12, _m13, _m15;
        private readonly float _halfW, _halfH;

        // Large-map isometric 2D basis (grid delta -> screen pixel delta).
        private readonly float _centerX, _centerY;
        private readonly float _axX, _axY;
        private readonly float _ayX, _ayY;

        public FrameProjector(
            CameraState cam,
            float screenW,
            float screenH,
            float playerGx,
            float playerGy,
            float playerWx,
            float playerWy,
            float playerWz,
            bool largeMapMode,
            float largeMapZoom)
        {
            ScreenW = screenW;
            ScreenH = screenH;
            PlayerGx = playerGx;
            PlayerGy = playerGy;
            LargeMapMode = largeMapMode;
            _halfW = screenW * 0.5f;
            _halfH = screenH * 0.5f;
            _centerX = _halfW;
            _centerY = _halfH;

            bool hasMatrix = cam.IsValid && cam.ViewProjectionMatrix is { Count: >= 16 } && screenW > 1f && screenH > 1f;
            if (hasMatrix)
            {
                IReadOnlyList<float> m = cam.ViewProjectionMatrix;
                _m0 = m[0]; _m1 = m[1]; _m3 = m[3];
                _m4 = m[4]; _m5 = m[5]; _m7 = m[7];
                _m8 = m[8]; _m9 = m[9]; _m11 = m[11];
                _m12 = m[12]; _m13 = m[13]; _m15 = m[15];
            }
            else
            {
                _m0 = _m1 = _m3 = _m4 = _m5 = _m7 = _m8 = _m9 = _m11 = _m12 = _m13 = _m15 = 0f;
            }

            // Derive Large Map isometric basis from live camera orientation around player so rotation matches PoE automatically.
            float scale = 1.65f * (screenH / 1080f) * Math.Clamp(largeMapZoom, 0.35f, 3.0f);
            // Canonical PoE isometric fallback (+gx = upper-right, +gy = upper-left, 2:1 diamond).
            float uxX = 0.8944272f, uxY = -0.4472136f;
            float uyX = -0.8944272f, uyY = -0.4472136f;

            if (hasMatrix)
            {
                if (ProjectRaw(_m0, _m1, _m3, _m4, _m5, _m7, _m8, _m9, _m11, _m12, _m13, _m15, _halfW, _halfH, playerWx, playerWy, playerWz, out float p0x, out float p0y)
                    && ProjectRaw(_m0, _m1, _m3, _m4, _m5, _m7, _m8, _m9, _m11, _m12, _m13, _m15, _halfW, _halfH, playerWx + 100f, playerWy, playerWz, out float pxx, out float pxy)
                    && ProjectRaw(_m0, _m1, _m3, _m4, _m5, _m7, _m8, _m9, _m11, _m12, _m13, _m15, _halfW, _halfH, playerWx, playerWy + 100f, playerWz, out float pyx, out float pyy))
                {
                    float dxX = pxx - p0x, dxY = pxy - p0y;
                    float lenX = MathF.Sqrt(dxX * dxX + dxY * dxY);
                    float dyX = pyx - p0x, dyY = pyy - p0y;
                    float lenY = MathF.Sqrt(dyX * dyX + dyY * dyY);
                    if (lenX > 1e-3f && lenY > 1e-3f)
                    {
                        // Preserve exact screen-space aspect ratio of PoE's isometric camera axes.
                        float avgLen = 0.5f * (lenX + lenY);
                        uxX = dxX / avgLen;
                        uxY = dxY / avgLen;
                        uyX = dyX / avgLen;
                        uyY = dyY / avgLen;
                    }
                }
            }

            _axX = uxX * scale;
            _axY = uxY * scale;
            _ayX = uyX * scale;
            _ayY = uyY * scale;
            Valid = largeMapMode ? (screenW > 1f && screenH > 1f) : hasMatrix;
        }

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        private static bool ProjectRaw(
            float m0, float m1, float m3,
            float m4, float m5, float m7,
            float m8, float m9, float m11,
            float m12, float m13, float m15,
            float halfW, float halfH,
            float wx, float wy, float wz,
            out float sx, out float sy)
        {
            float cw = wx * m3 + wy * m7 + wz * m11 + m15;
            if (cw <= 1e-3f)
            {
                sx = 0f;
                sy = 0f;
                return false;
            }
            float invW = 1f / cw;
            float cx = wx * m0 + wy * m4 + wz * m8 + m12;
            float cy = wx * m1 + wy * m5 + wz * m9 + m13;
            sx = halfW * (cx * invW + 1f);
            sy = halfH * (1f - cy * invW);
            return true;
        }

        [MethodImpl(MethodImplOptions.AggressiveInlining)]
        public bool TryProject(float gx, float gy, float wx, float wy, float wz, out float sx, out float sy)
        {
            if (LargeMapMode)
            {
                float dgx = gx - PlayerGx;
                float dgy = gy - PlayerGy;
                sx = _centerX + dgx * _axX + dgy * _ayX;
                sy = _centerY + dgx * _axY + dgy * _ayY;
                return true;
            }

            return ProjectRaw(
                _m0, _m1, _m3,
                _m4, _m5, _m7,
                _m8, _m9, _m11,
                _m12, _m13, _m15,
                _halfW, _halfH,
                wx, wy, wz,
                out sx, out sy);
        }

        /// <summary>Projects a point for off-screen directional arrows even when behind the camera in World View.</summary>
        public bool TryProjectDirection(float gx, float gy, float wx, float wy, float wz, out float sx, out float sy, out bool onScreen)
        {
            if (LargeMapMode)
            {
                TryProject(gx, gy, wx, wy, wz, out sx, out sy);
                onScreen = sx >= 16f && sx <= ScreenW - 16f && sy >= 16f && sy <= ScreenH - 16f;
                return true;
            }

            float cw = wx * _m3 + wy * _m7 + wz * _m11 + _m15;
            float cx = wx * _m0 + wy * _m4 + wz * _m8 + _m12;
            float cy = wx * _m1 + wy * _m5 + wz * _m9 + _m13;

            if (cw > 1e-3f)
            {
                float invW = 1f / cw;
                sx = _halfW * (cx * invW + 1f);
                sy = _halfH * (1f - cy * invW);
                onScreen = sx >= 16f && sx <= ScreenW - 16f && sy >= 16f && sy <= ScreenH - 16f;
                return true;
            }

            // Behind camera: reflect NDC direction across screen center so edge indicator points behind the player.
            float denom = MathF.Max(MathF.Abs(cw), 1e-3f);
            float ndcX = -cx / denom;
            float ndcY = -cy / denom;
            float dirX = ndcX * _halfW;
            float dirY = -ndcY * _halfH;
            float len = MathF.Sqrt(dirX * dirX + dirY * dirY);
            if (len < 1e-3f)
            {
                sx = _halfW;
                sy = ScreenH;
            }
            else
            {
                float scale = MathF.Max(ScreenW, ScreenH);
                sx = _halfW + (dirX / len) * scale;
                sy = _halfH + (dirY / len) * scale;
            }
            onScreen = false;
            return true;
        }
    }

    /// <summary>
    /// Clusters hostile monsters within <see cref="PackClusterRadiusCells"/> (30 cells) into packs,
    /// computes per-rarity counts and pack value (N*0.01 + M*0.05 + R*0.30 + U*1.00),
    /// pre-formats display labels, and returns at most <see cref="MaxPacksPerFrame"/> highest-priority packs.
    /// Runs on the 100 ms mob refresh (never per frame).
    /// </summary>
    public static MobPack[] ClusterMobs(ReadOnlySpan<MobPoint> mobs, float playerGx, float playerGy)
    {
        int n = mobs.Length;
        if (n == 0) return [];

        const float radius = PackClusterRadiusCells;
        const float radiusSq = radius * radius;
        const float invCell = 1f / radius;

        int[] parent = new int[n];
        for (int i = 0; i < n; i++) parent[i] = i;

        // Spatial hash buckets keyed by (bx, by).
        var buckets = new Dictionary<long, List<int>>(Math.Min(n, 256));
        for (int i = 0; i < n; i++)
        {
            int bx = (int)MathF.Floor(mobs[i].Gx * invCell);
            int by = (int)MathF.Floor(mobs[i].Gy * invCell);
            long key = PackBucketKey(bx, by);
            if (!buckets.TryGetValue(key, out List<int>? list))
            {
                list = new List<int>(6);
                buckets[key] = list;
            }
            list.Add(i);
        }

        // Union pairs within 30 cells by checking only the 3x3 neighborhood buckets.
        for (int i = 0; i < n; i++)
        {
            float xi = mobs[i].Gx;
            float yi = mobs[i].Gy;
            int bx = (int)MathF.Floor(xi * invCell);
            int by = (int)MathF.Floor(yi * invCell);

            for (int dy = -1; dy <= 1; dy++)
            {
                for (int dx = -1; dx <= 1; dx++)
                {
                    if (!buckets.TryGetValue(PackBucketKey(bx + dx, by + dy), out List<int>? list)) continue;
                    for (int k = 0; k < list.Count; k++)
                    {
                        int j = list[k];
                        if (j <= i) continue;
                        float ddx = xi - mobs[j].Gx;
                        float ddy = yi - mobs[j].Gy;
                        if (ddx * ddx + ddy * ddy <= radiusSq)
                        {
                            Union(parent, i, j);
                        }
                    }
                }
            }
        }

        var groups = new Dictionary<int, PackAcc>(64);
        for (int i = 0; i < n; i++)
        {
            int root = Find(parent, i);
            ref readonly MobPoint m = ref mobs[i];
            if (!groups.TryGetValue(root, out PackAcc acc)) acc = default;

            acc.Count++;
            acc.SumGx += m.Gx;
            acc.SumGy += m.Gy;
            acc.SumWx += m.Wx;
            acc.SumWy += m.Wy;
            acc.SumWz += m.Wz;
            switch (m.Rarity)
            {
                case 0: acc.Normal++; break;
                case 1: acc.Magic++; break;
                case 2: acc.Rare++; break;
                default: acc.Unique++; break;
            }
            if (m.Rarity > acc.MaxRarity) acc.MaxRarity = m.Rarity;
            groups[root] = acc;
        }

        var packs = new List<(MobPack Pack, float DistSq)>(groups.Count);
        foreach (PackAcc acc in groups.Values)
        {
            // Keep packs of 2+ monsters or any Rare/Unique solo monster.
            if (acc.Count < 2 && acc.Rare == 0 && acc.Unique == 0) continue;

            float inv = 1f / acc.Count;
            float cgx = acc.SumGx * inv;
            float cgy = acc.SumGy * inv;
            float value = acc.Normal * 0.01f + acc.Magic * 0.05f + acc.Rare * 0.30f + acc.Unique * 1.00f;
            string label = FormatPackLabel(acc.Normal, acc.Magic, acc.Rare, acc.Unique, value);

            float dx = cgx - playerGx;
            float dy = cgy - playerGy;
            packs.Add((
                new MobPack(
                    cgx, cgy,
                    acc.SumWx * inv, acc.SumWy * inv, acc.SumWz * inv,
                    acc.Normal, acc.Magic, acc.Rare, acc.Unique,
                    value, acc.MaxRarity, label),
                dx * dx + dy * dy));
        }

        if (packs.Count == 0) return [];

        // Prioritize highest pack value, then closest to the player.
        packs.Sort(static (a, b) =>
        {
            int cmp = b.Pack.PackValue.CompareTo(a.Pack.PackValue);
            return cmp != 0 ? cmp : a.DistSq.CompareTo(b.DistSq);
        });

        int take = Math.Min(packs.Count, MaxPacksPerFrame);
        var result = new MobPack[take];
        for (int i = 0; i < take; i++) result[i] = packs[i].Pack;
        return result;
    }

    private struct PackAcc
    {
        public int Count;
        public float SumGx, SumGy, SumWx, SumWy, SumWz;
        public int Normal, Magic, Rare, Unique;
        public byte MaxRarity;
    }

    private static string FormatPackLabel(int normal, int magic, int rare, int unique, float value)
    {
        Span<char> buf = stackalloc char[48];
        int pos = 0;
        AppendCount(buf, ref pos, unique, 'U');
        AppendCount(buf, ref pos, rare, 'R');
        AppendCount(buf, ref pos, magic, 'M');
        AppendCount(buf, ref pos, normal, 'N');
        if (pos > 0 && pos + 3 < buf.Length)
        {
            buf[pos++] = ' ';
            buf[pos++] = '|';
            buf[pos++] = ' ';
        }
        string valStr = value.ToString("0.##", CultureInfo.InvariantCulture);
        if (pos + valStr.Length <= buf.Length)
        {
            valStr.AsSpan().CopyTo(buf[pos..]);
            pos += valStr.Length;
        }
        return new string(buf[..pos]);
    }

    private static void AppendCount(Span<char> buf, ref int pos, int count, char suffix)
    {
        if (count <= 0) return;
        if (pos > 0 && pos < buf.Length) buf[pos++] = ' ';
        if (count.TryFormat(buf[pos..], out int written, provider: CultureInfo.InvariantCulture))
        {
            pos += written;
            if (pos < buf.Length) buf[pos++] = suffix;
        }
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static long PackBucketKey(int bx, int by) => ((long)bx << 32) | (uint)by;

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static int Find(int[] parent, int x)
    {
        while (parent[x] != x)
        {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        return x;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static void Union(int[] parent, int a, int b)
    {
        int ra = Find(parent, a);
        int rb = Find(parent, b);
        if (ra != rb) parent[rb] = ra;
    }

    /// <summary>Draws cached Marching Squares wall contours (already merged &amp; 3D-elevated on area load).</summary>
    public static void DrawReveal(IOverlayDraw ui, in FrameProjector proj, ReadOnlySpan<MapHackPath.ContourSegment> contours)
    {
        if (contours.Length == 0) return;

        bool large = proj.LargeMapMode;
        uint col = large ? ColContourLarge : ColContourWorld;
        float thickness = large ? 1.35f : 1.15f;
        float minX = -20f, minY = -20f;
        float maxX = proj.ScreenW + 20f, maxY = proj.ScreenH + 20f;

        // In 3D World View, cull segments beyond 210 cells from player (well outside the perspective frustum).
        const float maxDistSqWorld = 210f * 210f;
        float pgx = proj.PlayerGx;
        float pgy = proj.PlayerGy;

        for (int i = 0; i < contours.Length; i++)
        {
            ref readonly MapHackPath.ContourSegment seg = ref contours[i];
            if (!large)
            {
                float dgx = seg.Gx0 - pgx;
                float dgy = seg.Gy0 - pgy;
                if (dgx * dgx + dgy * dgy > maxDistSqWorld)
                {
                    float dgx1 = seg.Gx1 - pgx;
                    float dgy1 = seg.Gy1 - pgy;
                    if (dgx1 * dgx1 + dgy1 * dgy1 > maxDistSqWorld) continue;
                }
            }

            if (!proj.TryProject(seg.Gx0, seg.Gy0, seg.Wx0, seg.Wy0, seg.Wz0, out float x0, out float y0)) continue;
            if (!proj.TryProject(seg.Gx1, seg.Gy1, seg.Wx1, seg.Wy1, seg.Wz1, out float x1, out float y1)) continue;

            if (!ClipSegment(ref x0, ref y0, ref x1, ref y1, minX, minY, maxX, maxY)) continue;
            ui.DrawLine(x0, y0, x1, y1, col, thickness);
            MapHackPerf.AddLines(1);
        }

        // In Large Map mode, mark the player center cleanly.
        if (large && proj.TryProject(pgx, pgy, 0f, 0f, 0f, out float px, out float py))
        {
            ui.DrawCircle(px, py, 5.5f, ColMobOutline, filled: true, segments: 12);
            ui.DrawCircle(px, py, 3.8f, ColPlayerDot, filled: true, segments: 12);
            MapHackPerf.AddShapes(2);
        }
    }

    /// <summary>Draws dotted A* trace lines with directional arrowheads (yellow for Waypoint/Checkpoint, purple for Exit/Objective/Boss).</summary>
    public static void DrawTraceLines(IOverlayDraw ui, in FrameProjector proj, ReadOnlySpan<MapHackPath.TracePath> paths)
    {
        if (paths.Length == 0) return;

        float minX = -32f, minY = -32f;
        float maxX = proj.ScreenW + 32f, maxY = proj.ScreenH + 32f;

        for (int p = 0; p < paths.Length; p++)
        {
            MapHackPath.TracePath path = paths[p];
            MapHackPath.PathPoint[] pts = path.Points;
            if (pts.Length < 2) continue;

            bool yellow = path.Kind is MapTargetKind.Waypoint or MapTargetKind.Checkpoint;
            bool needsDoor = path.NeedsDoor;
            uint col = yellow
                ? (path.Found && !needsDoor ? ColTraceYellow : ColTraceYellowFallback)
                : (path.Found && !needsDoor ? ColTracePurple : ColTracePurpleFallback);

            float dashLen = needsDoor ? 4f : (path.Found ? 7f : 11f);
            float gapLen = needsDoor ? 8f : (path.Found ? 6f : 9f);
            float cycle = dashLen + gapLen;
            float arrowSpacing = 68f;
            float thickness = needsDoor ? 1.4f : (path.Found ? 2.1f : 1.6f);

            float accumDash = 0f;
            float accumArrow = 28f;

            for (int i = 0; i < pts.Length - 1; i++)
            {
                ref readonly MapHackPath.PathPoint a = ref pts[i];
                ref readonly MapHackPath.PathPoint b = ref pts[i + 1];
                if (!proj.TryProject(a.Gx, a.Gy, a.Wx, a.Wy, a.Wz, out float x0, out float y0)) continue;
                if (!proj.TryProject(b.Gx, b.Gy, b.Wx, b.Wy, b.Wz, out float x1, out float y1)) continue;
                if (!ClipSegment(ref x0, ref y0, ref x1, ref y1, minX, minY, maxX, maxY)) continue;

                float dx = x1 - x0;
                float dy = y1 - y0;
                float segLen = MathF.Sqrt(dx * dx + dy * dy);
                if (segLen < 1.5f) continue;

                float ux = dx / segLen;
                float uy = dy / segLen;

                // Emit dotted dashes along the clipped screen segment.
                float dist = 0f;
                int guard = 0;
                while (dist < segLen && guard++ < 120)
                {
                    float phase = (accumDash + dist) % cycle;
                    if (phase < dashLen)
                    {
                        float remain = MathF.Min(dashLen - phase, segLen - dist);
                        float sx0 = x0 + ux * dist;
                        float sy0 = y0 + uy * dist;
                        float sx1 = x0 + ux * (dist + remain);
                        float sy1 = y0 + uy * (dist + remain);
                        ui.DrawLine(sx0, sy0, sx1, sy1, ColTraceShadow, thickness + 1.6f);
                        ui.DrawLine(sx0, sy0, sx1, sy1, col, thickness);
                        MapHackPerf.AddLines(2);
                        dist += remain + gapLen;
                    }
                    else
                    {
                        dist += cycle - phase;
                    }
                }
                accumDash = (accumDash + segLen) % cycle;

                // Emit directional arrowheads pointing along the path toward the target.
                float nextArrow = arrowSpacing - accumArrow;
                while (nextArrow < segLen)
                {
                    if (nextArrow >= 10f && nextArrow <= segLen - 6f)
                    {
                        float tipX = x0 + ux * (nextArrow + 5f);
                        float tipY = y0 + uy * (nextArrow + 5f);
                        DrawArrowHead(ui, tipX, tipY, ux, uy, 8.5f, 4.5f, col);
                    }
                    nextArrow += arrowSpacing;
                }
                accumArrow = (accumArrow + segLen) % arrowSpacing;
            }
        }
    }

    /// <summary>Draws target icons and off-screen viewport-edge directional indicators.</summary>
    public static void DrawTargets(IOverlayDraw ui, in FrameProjector proj, ReadOnlySpan<MapTarget> targets)
    {
        if (targets.Length == 0) return;

        float halfW = proj.ScreenW * 0.5f;
        float halfH = proj.ScreenH * 0.5f;
        const float edgeMargin = 38f;

        for (int i = 0; i < targets.Length; i++)
        {
            ref readonly MapTarget t = ref targets[i];
            if (!proj.TryProjectDirection(t.Gx, t.Gy, t.Wx, t.Wy, t.Wz, out float sx, out float sy, out bool onScreen))
            {
                continue;
            }

            uint col = t.Kind switch
            {
                MapTargetKind.Waypoint or MapTargetKind.Checkpoint => ColTargetYellow,
                MapTargetKind.Boss => ColTargetBoss,
                MapTargetKind.Loot => ColTargetRed,
                _ => ColTargetPurple,
            };

            if (onScreen)
            {
                DrawTargetIcon(ui, t.Kind, sx, sy, col);
                DrawTagPill(ui, sx + 10f, sy - 8f, t.Label, col);
            }
            else
            {
                // Clamp vector from screen center to viewport edge margin.
                float vx = sx - halfW;
                float vy = sy - halfH;
                float len = MathF.Sqrt(vx * vx + vy * vy);
                if (len < 1e-3f) continue;
                float ux = vx / len;
                float uy = vy / len;

                float maxRx = MathF.Max(16f, halfW - edgeMargin);
                float maxRy = MathF.Max(16f, halfH - edgeMargin);
                float scaleX = MathF.Abs(ux) > 1e-4f ? maxRx / MathF.Abs(ux) : 1e6f;
                float scaleY = MathF.Abs(uy) > 1e-4f ? maxRy / MathF.Abs(uy) : 1e6f;
                float tEdge = MathF.Min(scaleX, scaleY);

                float ex = halfW + ux * tEdge;
                float ey = halfH + uy * tEdge;

                DrawArrowHead(ui, ex + ux * 7f, ey + uy * 7f, ux, uy, 11f, 6f, col);
                float labelX = ex - ux * 18f - t.Label.Length * 3.5f;
                float labelY = ey - uy * 14f - 6f;
                labelX = Math.Clamp(labelX, 8f, MathF.Max(8f, proj.ScreenW - 120f));
                labelY = Math.Clamp(labelY, 8f, MathF.Max(8f, proj.ScreenH - 22f));
                DrawTagPill(ui, labelX, labelY, t.Label, col);
            }
        }
    }

    /// <summary>Draws hostile mob rarity icons (capped at 300/frame, pre-sorted by rarity &amp; proximity).</summary>
    public static void DrawMobs(IOverlayDraw ui, in FrameProjector proj, ReadOnlySpan<MobPoint> mobs, byte minRarity)
    {
        if (mobs.Length == 0) return;

        bool large = proj.LargeMapMode;
        float w = proj.ScreenW;
        float h = proj.ScreenH;
        int drawn = 0;

        for (int i = 0; i < mobs.Length && drawn < MaxMobIconsPerFrame; i++)
        {
            ref readonly MobPoint m = ref mobs[i];
            if (m.Rarity < minRarity) continue;
            if (!proj.TryProject(m.Gx, m.Gy, m.Wx, m.Wy, m.Wz, out float sx, out float sy)) continue;
            if (sx < -12f || sx > w + 12f || sy < -12f || sy > h + 12f) continue;

            drawn++;
            MapHackPerf.AddShapes(2);
            switch (m.Rarity)
            {
                case 0: // Normal: white dot
                {
                    float r = large ? 2.8f : 3.4f;
                    ui.DrawCircle(sx, sy, r + 1.0f, ColMobOutline, filled: true, segments: 8);
                    ui.DrawCircle(sx, sy, r, ColMobNormal, filled: true, segments: 8);
                    break;
                }
                case 1: // Magic: blue dot
                {
                    float r = large ? 3.8f : 4.4f;
                    ui.DrawCircle(sx, sy, r + 1.1f, ColMobOutline, filled: true, segments: 10);
                    ui.DrawCircle(sx, sy, r, ColMobMagic, filled: true, segments: 10);
                    break;
                }
                case 2: // Rare: yellow dot
                {
                    float r = large ? 4.8f : 5.4f;
                    ui.DrawCircle(sx, sy, r + 1.3f, ColMobOutline, filled: true, segments: 12);
                    ui.DrawCircle(sx, sy, r, ColMobRare, filled: true, segments: 12);
                    break;
                }
                default: // Unique: orange diamond (+ boss halo)
                {
                    float r = m.IsBoss ? (large ? 7.5f : 8.5f) : (large ? 6.2f : 7.0f);
                    DrawDiamond(ui, sx, sy, r + 1.5f, ColMobOutline, filled: true);
                    DrawDiamond(ui, sx, sy, r, ColMobUnique, filled: true);
                    if (m.IsBoss)
                    {
                        ui.DrawCircle(sx, sy, r + 3.2f, ColTargetBoss, filled: false, thickness: 1.5f, segments: 16);
                    }
                    else
                    {
                        ui.DrawCircle(sx, sy, 2.0f, ColTargetCore, filled: true, segments: 6);
                    }
                    break;
                }
            }
        }
    }

    /// <summary>Draws clustered pack boxes (30-cell clusters, max 40/frame) with rarity counts and pack value.</summary>
    public static void DrawPacks(IOverlayDraw ui, in FrameProjector proj, ReadOnlySpan<MobPack> packs)
    {
        if (packs.Length == 0) return;

        float w = proj.ScreenW;
        float h = proj.ScreenH;
        int count = Math.Min(packs.Length, MaxPacksPerFrame);

        // Stack-allocated placed rects for lightweight overlap nudging (zero heap alloc).
        Span<float> placedX0 = stackalloc float[MaxPacksPerFrame];
        Span<float> placedY0 = stackalloc float[MaxPacksPerFrame];
        Span<float> placedX1 = stackalloc float[MaxPacksPerFrame];
        Span<float> placedY1 = stackalloc float[MaxPacksPerFrame];
        int placed = 0;

        const float boxH = 18f;
        const float padX = 5f;
        const float charW = 6.8f;

        for (int i = 0; i < count; i++)
        {
            ref readonly MobPack p = ref packs[i];
            if (!proj.TryProject(p.CenterGx, p.CenterGy, p.CenterWx, p.CenterWy, p.CenterWz, out float sx, out float sy))
            {
                continue;
            }
            if (sx < -60f || sx > w + 60f || sy < -30f || sy > h + 30f) continue;

            float boxW = MathF.Max(38f, p.Label.Length * charW + padX * 2f);
            float x0 = sx - boxW * 0.5f;
            float y0 = sy - boxH - 8f;

            // Nudge down slightly if overlapping an already-placed higher-value pack box.
            for (int iter = 0; iter < 3; iter++)
            {
                bool hit = false;
                for (int k = 0; k < placed; k++)
                {
                    if (x0 < placedX1[k] + 2f && x0 + boxW > placedX0[k] - 2f
                        && y0 < placedY1[k] + 2f && y0 + boxH > placedY0[k] - 2f)
                    {
                        y0 = placedY1[k] + 3f;
                        hit = true;
                        break;
                    }
                }
                if (!hit) break;
            }

            float x1 = x0 + boxW;
            float y1 = y0 + boxH;
            if (placed < MaxPacksPerFrame)
            {
                placedX0[placed] = x0;
                placedY0[placed] = y0;
                placedX1[placed] = x1;
                placedY1[placed] = y1;
                placed++;
            }

            (uint border, uint bg) = p.MaxRarity switch
            {
                0 => (ColPackNormalBorder, ColPackNormalBg),
                1 => (ColPackMagicBorder, ColPackMagicBg),
                2 => (ColPackRareBorder, ColPackRareBg),
                _ => (ColPackUniqueBorder, ColPackUniqueBg),
            };

            ui.DrawRect(x0, y0, x1, y1, bg, filled: true, rounding: 3f);
            ui.DrawRect(x0, y0, x1, y1, border, filled: false, thickness: 1.4f, rounding: 3f);
            ui.DrawText(x0 + padX, y0 + 2f, border, p.Label);
            MapHackPerf.AddShapes(2);
            MapHackPerf.AddTexts(1);
        }
    }

    private static void DrawTargetIcon(IOverlayDraw ui, MapTargetKind kind, float x, float y, uint col)
    {
        switch (kind)
        {
            case MapTargetKind.Waypoint:
                DrawDiamond(ui, x, y, 9f, ColMobOutline, filled: true);
                DrawDiamond(ui, x, y, 7.2f, col, filled: true);
                ui.DrawCircle(x, y, 2.5f, ColMobOutline, filled: true, segments: 8);
                MapHackPerf.AddShapes(1);
                break;

            case MapTargetKind.Checkpoint:
                ui.DrawCircle(x, y, 7.5f, ColMobOutline, filled: true, segments: 12);
                ui.DrawCircle(x, y, 6.0f, col, filled: false, thickness: 2.0f, segments: 12);
                ui.DrawCircle(x, y, 2.4f, col, filled: true, segments: 8);
                MapHackPerf.AddShapes(3);
                break;

            case MapTargetKind.Exit:
                ui.DrawRect(x - 6.5f, y - 6.5f, x + 6.5f, y + 6.5f, ColMobOutline, filled: true, rounding: 2f);
                ui.DrawRect(x - 5.2f, y - 5.2f, x + 5.2f, y + 5.2f, col, filled: false, thickness: 2.0f, rounding: 2f);
                ui.DrawLine(x - 2.5f, y, x + 2.5f, y, col, 1.8f);
                ui.DrawLine(x, y - 2.5f, x, y + 2.5f, col, 1.8f);
                MapHackPerf.AddShapes(2);
                MapHackPerf.AddLines(2);
                break;

            case MapTargetKind.Boss:
                DrawDiamond(ui, x, y, 10.5f, ColMobOutline, filled: true);
                DrawDiamond(ui, x, y, 8.8f, col, filled: true);
                ui.DrawCircle(x, y, 3.2f, ColTargetCore, filled: true, segments: 8);
                MapHackPerf.AddShapes(1);
                break;

            case MapTargetKind.Loot:
                DrawStar(ui, x, y, 10.5f, ColMobOutline);
                DrawStar(ui, x, y, 8.5f, col);
                break;

            default: // Objective
                DrawDiamond(ui, x, y, 7.5f, ColMobOutline, filled: true);
                DrawDiamond(ui, x, y, 6.0f, col, filled: false);
                ui.DrawCircle(x, y, 2.4f, col, filled: true, segments: 8);
                MapHackPerf.AddShapes(1);
                break;
        }
    }

    private static void DrawTagPill(IOverlayDraw ui, float x, float y, string text, uint col)
    {
        if (string.IsNullOrEmpty(text)) return;
        MapHackPerf.AddShapes(2);
        MapHackPerf.AddTexts(1);
        float w = text.Length * 6.8f + 8f;
        const float h = 16f;
        ui.DrawRect(x, y, x + w, y + h, ColBadgeBg, filled: true, rounding: 3f);
        ui.DrawRect(x, y, x + w, y + h, col, filled: false, thickness: 1.0f, rounding: 3f);
        ui.DrawText(x + 4f, y + 1f, col, text);
    }

    private static void DrawDiamond(IOverlayDraw ui, float cx, float cy, float r, uint col, bool filled)
    {
        Span<float> xs = [cx, cx + r, cx, cx - r];
        Span<float> ys = [cy - r, cy, cy + r, cy];
        MapHackPerf.AddShapes(1);
        if (filled)
        {
            ui.DrawConvexPolyFilled(xs, ys, col);
        }
        else
        {
            ui.DrawPolyline(xs, ys, col, thickness: 1.8f, closed: true);
        }
    }

    // Five-point star, tip up: filled inner pentagon plus one triangle per tip (a star is not convex).
    private static void DrawStar(IOverlayDraw ui, float cx, float cy, float r, uint col)
    {
        const float step = 2f * MathF.PI / 5f;
        MapHackPerf.AddShapes(6);
        float ri = r * 0.42f;
        Span<float> ixs = stackalloc float[5];
        Span<float> iys = stackalloc float[5];
        for (int i = 0; i < 5; i++)
        {
            float a = -MathF.PI / 2f + step / 2f + i * step;
            ixs[i] = cx + MathF.Cos(a) * ri;
            iys[i] = cy + MathF.Sin(a) * ri;
        }
        ui.DrawConvexPolyFilled(ixs, iys, col);
        for (int i = 0; i < 5; i++)
        {
            float a = -MathF.PI / 2f + i * step;
            int prev = (i + 4) % 5;
            ui.DrawTriangle(cx + MathF.Cos(a) * r, cy + MathF.Sin(a) * r, ixs[prev], iys[prev], ixs[i], iys[i], col, filled: true);
        }
    }

    private static void DrawArrowHead(IOverlayDraw ui, float tipX, float tipY, float ux, float uy, float length, float halfWidth, uint col)
    {
        float bx = tipX - ux * length;
        float by = tipY - uy * length;
        float px = -uy * halfWidth;
        float py = ux * halfWidth;
        MapHackPerf.AddShapes(2);

        ui.DrawTriangle(
            tipX + ux * 1.2f, tipY + uy * 1.2f,
            bx + px * 1.25f, by + py * 1.25f,
            bx - px * 1.25f, by - py * 1.25f,
            ColTraceShadow, filled: true);
        ui.DrawTriangle(tipX, tipY, bx + px, by + py, bx - px, by - py, col, filled: true);
    }

    /// <summary>Liang-Barsky 2D segment clipper against the viewport rectangle.</summary>
    private static bool ClipSegment(
        ref float x0, ref float y0, ref float x1, ref float y1,
        float minX, float minY, float maxX, float maxY)
    {
        float dx = x1 - x0;
        float dy = y1 - y0;
        float t0 = 0f;
        float t1 = 1f;

        if (!ClipTest(-dx, x0 - minX, ref t0, ref t1)) return false;
        if (!ClipTest(dx, maxX - x0, ref t0, ref t1)) return false;
        if (!ClipTest(-dy, y0 - minY, ref t0, ref t1)) return false;
        if (!ClipTest(dy, maxY - y0, ref t0, ref t1)) return false;

        if (t1 < 1f)
        {
            x1 = x0 + t1 * dx;
            y1 = y0 + t1 * dy;
        }
        if (t0 > 0f)
        {
            x0 += t0 * dx;
            y0 += t0 * dy;
        }
        return true;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static bool ClipTest(float p, float q, ref float t0, ref float t1)
    {
        if (MathF.Abs(p) < 1e-6f) return q >= 0f;
        float r = q / p;
        if (p < 0f)
        {
            if (r > t1) return false;
            if (r > t0) t0 = r;
        }
        else
        {
            if (r < t0) return false;
            if (r < t1) t1 = r;
        }
        return true;
    }
}
