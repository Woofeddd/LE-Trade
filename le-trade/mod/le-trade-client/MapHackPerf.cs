using System.Diagnostics;
using System.Text.Json;

namespace LeTrade.Client;

internal enum MapHackPerfStage
{
    UiDetect = 0,
    TerrainParse,
    TerrainSlice,
    TerrainBackground,
    Mobs,
    Targets,
    Loot,
    PathDispatch,
    PathTask,
    Draw,
    SnapshotIngest,
    Count,
}

/// <summary>
/// Always-on, allocation-free timing and frame-pacing telemetry for MapHack. It is read from the
/// "maphack_perf" control action (reset / report) for before/after measurements. Records the interval
/// between renderer callbacks (frame time) plus per-stage stopwatch samples and LECE draw-call counts.
/// </summary>
internal static class MapHackPerf
{
    private const int FrameCapacity = 16384;
    private const int StageCapacity = 8192;
    private const int StageCount = (int)MapHackPerfStage.Count;
    private static readonly Lock Gate = new();

    private sealed class StageData
    {
        public readonly double[] Samples = new double[StageCapacity];
        public int Pos;
        public long Count;
        public double TotalMs;
        public double MaxMs;

        public void Add(double ms)
        {
            Samples[Pos] = ms;
            Pos = (Pos + 1) % StageCapacity;
            Count++;
            TotalMs += ms;
            if (ms > MaxMs) MaxMs = ms;
        }

        public void Reset()
        {
            Pos = 0;
            Count = 0;
            TotalMs = 0;
            MaxMs = 0;
        }
    }

    private static readonly StageData[] StageStats = CreateStageStats();
    private static readonly double[] FrameMs = new double[FrameCapacity];
    private static readonly int[] LinesPerFrame = new int[FrameCapacity];
    private static readonly int[] ShapesPerFrame = new int[FrameCapacity];
    private static readonly int[] TextsPerFrame = new int[FrameCapacity];
    private static int _pos;
    private static long _frameSamples;
    private static double _frameSumMs;
    private static double _frameMaxMs;
    private static long _lastFrameTs;
    private static bool _haveLastTs;
    private static long _windowStartTs;
    private static int _frameLines;
    private static int _frameShapes;
    private static int _frameTexts;
    private static int _frameHeavy;
    private static long _framesWithHeavy;
    private static int _maxHeavyPerFrame;
    private static long _mobReuseHits;
    private static long _heightCacheHits;
    private static long _pathJobsCancelled;

    private static StageData[] CreateStageStats()
    {
        var stats = new StageData[StageCount];
        for (int i = 0; i < stats.Length; i++) stats[i] = new StageData();
        return stats;
    }

    /// <summary>Called once at the top of every renderer callback, even when MapHack is off or hidden.</summary>
    public static void BeginFrame()
    {
        long now = Stopwatch.GetTimestamp();
        int heavy = Interlocked.Exchange(ref _frameHeavy, 0);
        lock (Gate)
        {
            if (heavy > 0) _framesWithHeavy++;
            if (heavy > _maxHeavyPerFrame) _maxHeavyPerFrame = heavy;
            if (_haveLastTs)
            {
                double ms = (now - _lastFrameTs) * 1000.0 / Stopwatch.Frequency;
                if (ms >= 0 && ms < 60000)
                {
                    FrameMs[_pos] = ms;
                    LinesPerFrame[_pos] = Volatile.Read(ref _frameLines);
                    ShapesPerFrame[_pos] = Volatile.Read(ref _frameShapes);
                    TextsPerFrame[_pos] = Volatile.Read(ref _frameTexts);
                    _pos = (_pos + 1) % FrameCapacity;
                    _frameSamples++;
                    _frameSumMs += ms;
                    if (ms > _frameMaxMs) _frameMaxMs = ms;
                }
            }
            _lastFrameTs = now;
            _haveLastTs = true;
            if (_windowStartTs == 0) _windowStartTs = now;
        }
        Interlocked.Exchange(ref _frameLines, 0);
        Interlocked.Exchange(ref _frameShapes, 0);
        Interlocked.Exchange(ref _frameTexts, 0);
    }

    public static void Record(MapHackPerfStage stage, long startTimestamp) =>
        RecordMs(stage, Stopwatch.GetElapsedTime(startTimestamp).TotalMilliseconds);

    public static void RecordMs(MapHackPerfStage stage, double ms)
    {
        if (double.IsNaN(ms) || ms < 0) return;
        lock (Gate) StageStats[(int)stage].Add(ms);
    }

    public static void AddLines(int count)
    {
        if (count > 0) Interlocked.Add(ref _frameLines, count);
    }

    public static void AddShapes(int count)
    {
        if (count > 0) Interlocked.Add(ref _frameShapes, count);
    }

    public static void AddTexts(int count)
    {
        if (count > 0) Interlocked.Add(ref _frameTexts, count);
    }

    /// <summary>Called once for a scheduled heavy task (mobs / targets / loot / path dispatch / terrain fetch).</summary>
    public static void MarkHeavyTask() => Interlocked.Increment(ref _frameHeavy);

    public static void CountMobReuseHit() => Interlocked.Increment(ref _mobReuseHits);

    public static void CountHeightCacheHit() => Interlocked.Increment(ref _heightCacheHits);

    public static void CountPathJobCancelled() => Interlocked.Increment(ref _pathJobsCancelled);

    public static void Reset()
    {
        lock (Gate)
        {
            _pos = 0;
            _frameSamples = 0;
            _frameSumMs = 0;
            _frameMaxMs = 0;
            _lastFrameTs = 0;
            _haveLastTs = false;
            _windowStartTs = 0;
            _framesWithHeavy = 0;
            _maxHeavyPerFrame = 0;
            _mobReuseHits = 0;
            _heightCacheHits = 0;
            _pathJobsCancelled = 0;
            for (int i = 0; i < StageStats.Length; i++) StageStats[i].Reset();
        }
        Interlocked.Exchange(ref _frameLines, 0);
        Interlocked.Exchange(ref _frameShapes, 0);
        Interlocked.Exchange(ref _frameTexts, 0);
        Interlocked.Exchange(ref _frameHeavy, 0);
    }

    public static void WriteReport(Utf8JsonWriter w)
    {
        lock (Gate)
        {
            int n = (int)Math.Min(_frameSamples, FrameCapacity);
            var frames = new double[n];
            var lines = new int[n];
            var shapes = new int[n];
            var texts = new int[n];
            if (_frameSamples <= FrameCapacity)
            {
                Array.Copy(FrameMs, frames, n);
                Array.Copy(LinesPerFrame, lines, n);
                Array.Copy(ShapesPerFrame, shapes, n);
                Array.Copy(TextsPerFrame, texts, n);
            }
            else
            {
                for (int i = 0; i < n; i++)
                {
                    int at = (_pos + i) % FrameCapacity;
                    frames[i] = FrameMs[at];
                    lines[i] = LinesPerFrame[at];
                    shapes[i] = ShapesPerFrame[at];
                    texts[i] = TextsPerFrame[at];
                }
            }

            double windowMs = _windowStartTs == 0 ? 0 : Stopwatch.GetElapsedTime(_windowStartTs).TotalMilliseconds;
            var sorted = (double[])frames.Clone();
            Array.Sort(sorted);
            double p50 = Percentile(sorted, 0.50);
            double p95 = Percentile(sorted, 0.95);
            double p99 = Percentile(sorted, 0.99);
            double avgFrameMs = _frameSamples > 0 ? _frameSumMs / _frameSamples : 0;
            double avgFps = _frameSumMs > 0 ? 1000.0 * _frameSamples / _frameSumMs : 0;
            int worstCount = Math.Max(1, (int)Math.Ceiling(_frameSamples * 0.01));
            worstCount = Math.Min(worstCount, n);
            double worstSum = 0;
            for (int i = 0; i < worstCount; i++) worstSum += sorted[n - 1 - i];
            double low1Fps = worstCount > 0 && worstSum > 0 ? 1000.0 * worstCount / worstSum : 0;
            int over25 = 0, over33 = 0, over50 = 0;
            for (int i = 0; i < n; i++)
            {
                double ms = frames[i];
                if (ms > 25.0) over25++;
                if (ms > 33.4) over33++;
                if (ms > 50.0) over50++;
            }

            w.WriteStartObject();
            w.WriteNumber("windowMs", Math.Round(windowMs, 1));
            w.WriteNumber("frames", _frameSamples);
            w.WriteNumber("avgFps", Math.Round(avgFps, 2));
            w.WriteNumber("avgFrameMs", Math.Round(avgFrameMs, 3));
            w.WriteNumber("p50FrameMs", Math.Round(p50, 3));
            w.WriteNumber("p95FrameMs", Math.Round(p95, 3));
            w.WriteNumber("p99FrameMs", Math.Round(p99, 3));
            w.WriteNumber("maxFrameMs", Math.Round(_frameMaxMs, 3));
            w.WriteNumber("low1Fps", Math.Round(low1Fps, 2));
            w.WriteNumber("hitchesOver25Ms", over25);
            w.WriteNumber("hitchesOver33Ms", over33);
            w.WriteNumber("hitchesOver50Ms", over50);
            w.WriteNumber("avgLinesPerFrame", Math.Round(Average(lines), 2));
            w.WriteNumber("maxLinesPerFrame", Max(lines));
            w.WriteNumber("avgShapesPerFrame", Math.Round(Average(shapes), 2));
            w.WriteNumber("maxShapesPerFrame", Max(shapes));
            w.WriteNumber("avgTextsPerFrame", Math.Round(Average(texts), 2));
            w.WriteNumber("maxTextsPerFrame", Max(texts));
            w.WriteNumber("framesWithHeavyTask", _framesWithHeavy);
            w.WriteNumber("maxHeavyTasksPerFrame", _maxHeavyPerFrame);
            w.WriteNumber("mobReuseHits", _mobReuseHits);
            w.WriteNumber("heightCacheHits", _heightCacheHits);
            w.WriteNumber("pathJobsCancelled", _pathJobsCancelled);

            w.WritePropertyName("stages");
            w.WriteStartObject();
            for (int i = 0; i < StageStats.Length; i++)
            {
                StageData stage = StageStats[i];
                if (stage.Count == 0) continue;
                int count = (int)Math.Min(stage.Count, StageCapacity);
                var samples = new double[count];
                if (stage.Count <= StageCapacity)
                {
                    Array.Copy(stage.Samples, samples, count);
                }
                else
                {
                    for (int k = 0; k < count; k++) samples[k] = stage.Samples[(stage.Pos + k) % StageCapacity];
                }
                Array.Sort(samples);
                w.WritePropertyName(((MapHackPerfStage)i).ToString());
                w.WriteStartObject();
                w.WriteNumber("calls", stage.Count);
                w.WriteNumber("avgMs", Math.Round(stage.TotalMs / stage.Count, 4));
                w.WriteNumber("maxMs", Math.Round(stage.MaxMs, 4));
                w.WriteNumber("p50Ms", Math.Round(Percentile(samples, 0.50), 4));
                w.WriteNumber("p95Ms", Math.Round(Percentile(samples, 0.95), 4));
                w.WriteNumber("p99Ms", Math.Round(Percentile(samples, 0.99), 4));
                w.WriteEndObject();
            }
            w.WriteEndObject();
            w.WriteEndObject();
        }
    }

    private static double Percentile(double[] sorted, double p)
    {
        if (sorted.Length == 0) return 0;
        int index = (int)Math.Ceiling(p * sorted.Length) - 1;
        index = Math.Clamp(index, 0, sorted.Length - 1);
        return sorted[index];
    }

    private static double Average(int[] values)
    {
        if (values.Length == 0) return 0;
        long sum = 0;
        for (int i = 0; i < values.Length; i++) sum += values[i];
        return (double)sum / values.Length;
    }

    private static int Max(int[] values)
    {
        int max = 0;
        for (int i = 0; i < values.Length; i++) if (values[i] > max) max = values[i];
        return max;
    }
}
