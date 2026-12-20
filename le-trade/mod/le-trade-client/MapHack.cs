using System.Collections;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using LocalExile.Client.Sdk;
using LocalExile.Client.Sdk.Engine;
using LocalExile.Client.Sdk.Protocol;

namespace LeTrade.Client;

internal enum MapTargetKind : byte
{
    Waypoint = 0,
    Checkpoint = 1,
    Exit = 2,
    Objective = 3,
    Boss = 4,
    Loot = 5, // ground item the active item filter marks "Red Star"; drawn only, never traced
}

internal readonly record struct MapTarget(
    MapTargetKind Kind,
    string Label,
    float Gx,
    float Gy,
    float Wx,
    float Wy,
    float Wz);

/// <summary>Phase 2 C->S subscription toggle sent on channel "le-trade-bridge" via LECE 0x02CA slot 0xA0.</summary>
public sealed record MapMobsSubscribe(bool Enabled);

/// <summary>Compact hostile monster coordinate entry in a Phase 2 server snapshot.</summary>
public sealed record MapMobWire(uint Id, int X, int Y, byte Rarity, string? VarietyId);

/// <summary>Phase 2 S->C area-wide hostile monster snapshot delivered every 1 s when subscribed.</summary>
public sealed record MapMobsSnapshot(string AreaId, List<MapMobWire> Mobs);

/// <summary>
/// Client-side MapHack module inside le-trade-bridge.Client.dll (invoked from <see cref="PriceMenu"/>
/// because LECE loads one <see cref="IClientMod"/> per client assembly).
/// </summary>
internal static class MapHack
{
    private static readonly Lock Gate = new();
    private static Controller? _instance;

    public static void Load(IClientContext context)
    {
        lock (Gate)
        {
            _instance?.Dispose();
            _instance = new Controller(context);
        }
    }

    public static void Unload()
    {
        lock (Gate)
        {
            _instance?.Dispose();
            _instance = null;
        }
    }

    internal static ushort ParseVirtualKey(string? text, out string normalized) =>
        Controller.ParseVirtualKey(text, out normalized);

    private sealed class SettingsSnapshot
    {
        public bool MapHack;
        public bool Reveal = true;
        public bool TraceLines = true;
        public byte TraceTargetMask = AllTargetsMask;
        public bool MobDisplay = true;
        public bool MobPacks = true;
        public byte MobMinRarity;
        public bool RedStarLoot = true;
        public bool HideOnNativeUi = true;
        public float MapOpacity = 100f;
        public bool ForceLargeMap;
        public float LargeMapZoom = 1.0f;
        public string Hotkey = "F9";
        public ushort HotkeyVk = 0x78; // VK_F9

        public const byte AllTargetsMask =
            (1 << (int)MapTargetKind.Waypoint)
            | (1 << (int)MapTargetKind.Checkpoint)
            | (1 << (int)MapTargetKind.Exit)
            | (1 << (int)MapTargetKind.Objective)
            | (1 << (int)MapTargetKind.Boss);

        public bool IsTargetEnabled(MapTargetKind kind) => (TraceTargetMask & (1 << (int)kind)) != 0;
    }

    private sealed class Controller : IDisposable
    {
        private const int MaxTraceTargets = 12;
        private const long MobRefreshIntervalMs = 100;
        private const long TargetRefreshIntervalMs = 500;
        private const long DoorHintRefreshIntervalMs = 500;
        private const long PathRefreshIntervalMs = 500;
        private const float PathRecomputeMoveCells = 10f;
        private const long LargeMapProbeIntervalMs = 200;
        private const long SettingsPollIntervalMs = 1000;
        private const long ServerSnapshotStaleMs = 3500;
        private const long LootRefreshIntervalMs = 250;
        private const long MaxMobRefreshIntervalMs = 4000;
        private const long MaxTargetRefreshIntervalMs = 6000;
        private const long MaxLootRefreshIntervalMs = 3000;
        private const double SlowRefreshThresholdMs = 8.0;
        private const double SlowRefreshBackoffFactor = 32.0;
        private const long NativeUiProbeIntervalMs = 100;
        private const long NativeUiResumeDelayMs = 100;
        private const float MinMapOpacity = 10f;
        private const int MaxLootStars = 24;
        private const float MinLargeMapZoom = 0.4f;
        private const float MaxLargeMapZoom = 2.5f;
        private const double TerrainSliceBudgetMs = 0.35;
        private const int MaxHeightCacheEntries = 32768;

        // Native panels which cover the game world. The Tab world map (Minimap), HUD and chat are intentionally absent:
        // MapHack is meant to draw alongside those. Other overlays (LE.trade price check/menu/settings) are not game panels.
        private static readonly GamePanel[] NativeUiPanels =
        [
            GamePanel.PassiveTree,
            GamePanel.AtlasPassiveTree,
            GamePanel.Inventory,
            GamePanel.Stash,
            GamePanel.MapStash,
            GamePanel.BlightStash,
            GamePanel.GuildStash,
            GamePanel.TradeStash,
            GamePanel.CharacterSheet,
            GamePanel.Vendor,
            GamePanel.VendorBuy,
            GamePanel.VendorSell,
            GamePanel.NpcDialogue,
            GamePanel.PlayerTrade,
            GamePanel.TradeMarket,
            GamePanel.CurrencyExchange,
            GamePanel.MapDevice,
            GamePanel.CraftingBench,
            GamePanel.DynamicCraftingBench,
            GamePanel.MapReceptacle,
            GamePanel.EscapeMenu,
            GamePanel.Cosmetics,
            GamePanel.MercenaryEncounter,
            GamePanel.DeathScreen,
        ];

        private static readonly string[] RarityChoices = ["normal", "magic", "rare", "unique"];
        private static readonly string[] RarityLabels = ["Normal", "Magic", "Rare", "Unique"];
        private static readonly Comparison<MapHackDraw.MobPoint> CompareMobById = static (a, b) => a.EntityId.CompareTo(b.EntityId);
        private static readonly (MapTargetKind Kind, string Key, string Label)[] TargetOptions =
        [
            (MapTargetKind.Waypoint, "waypoint", "Waypoint (yellow)"),
            (MapTargetKind.Checkpoint, "checkpoint", "Checkpoint (yellow)"),
            (MapTargetKind.Exit, "exit", "Area Exit (purple)"),
            (MapTargetKind.Objective, "objective", "Objective (purple)"),
            (MapTargetKind.Boss, "boss", "Boss (purple)"),
        ];

        private readonly IClientContext _context;
        private readonly IOverlayService _overlay;
        private readonly List<IDisposable> _disposables = [];
        private readonly CancellationTokenSource _cts = new();

        private volatile SettingsSnapshot _settings = new();
        private volatile bool _disposed;

        // Area terrain cache (built once per area, never per frame).
        private string _areaId = string.Empty;
        private uint _areaTileHash;
        private float _heightSign = 1f;
        private bool _heightSignCalibrated;
        private MapHackPath.WalkGrid? _walkGrid;
        private MapHackPath.ContourSegment[] _contours = [];
        private MapHackPath.DoorHint[] _doorHints = [];
        private long _lastDoorHintRefreshMs;
        private long _nextTerrainRetryMs;
        // First-time map geometry is built on a worker thread; only the native snapshot fetch and the
        // per-segment height lookups (small time-budgeted slices) stay on the render thread.
        private volatile TerrainBuildResult? _terrainBuildResult;
        private CancellationTokenSource? _terrainJobCts;
        private int _terrainJobRunning;
        private int _terrainGeneration;
        private MapHackPath.WalkGrid? _heightFillGrid;
        private MapHackPath.ContourSegment[]? _heightFillContours;
        private int _heightFillCursor;
        private float _heightFillFallbackZ;

        private sealed record TerrainBuildResult(int Generation, string AreaId, MapHackPath.WalkGrid Grid, MapHackPath.ContourSegment[] Contours);

        // Per-area caches to avoid repeated native queries.
        private readonly Dictionary<uint, bool> _hostileCache = [];
        private readonly Dictionary<uint, string> _displayNameCache = [];
        private readonly HashSet<uint> _deployedIds = [];
        private readonly Dictionary<(float Gx, float Gy), float> _heightCache = [];

        // Targets & background A* paths.
        private MapTarget[] _targets = [];
        private volatile MapHackPath.TracePath[] _tracePaths = [];
        private readonly MapHackPath.AStarWorkspace _astar = new();
        private int _pathJobRunning;
        private CancellationTokenSource? _pathJobCts;
        private int _pathGeneration;
        private bool _pathDirty = true;
        private float _lastPathPlayerGx = float.NaN;
        private float _lastPathPlayerGy = float.NaN;
        private long _lastPathLaunchMs;
        private long _lastTargetRefreshMs;
        private long _mobRefreshIntervalMs = MobRefreshIntervalMs;
        private long _targetRefreshIntervalMs = TargetRefreshIntervalMs;
        private long _lootRefreshIntervalMs = LootRefreshIntervalMs;

        // Native UI occlusion: ScreenChanged only flags a re-probe; the renderer owns the debounced state below.
        private volatile bool _nativeUiDirty = true;
        private volatile bool _nativeUiHidden;
        private GamePanel _nativeUiBlockingPanel;
        private long _lastNativeUiProbeMs;
        private long _nativeUiClearSinceMs;

        // Mobs & packs (refreshed every 100 ms, never clustered per frame).
        private readonly Dictionary<uint, MapHackDraw.MobPoint> _mobScratch = new(256);
        private readonly List<(MapHackDraw.MobPoint Mob, float DistSq)> _mobSortScratch = new(256);
        private MapHackDraw.MobPoint[] _mobs = [];
        private MapHackDraw.MobPack[] _packs = [];
        private MapHackDraw.MobPoint[] _mobInput = [];
        private MapHackDraw.MobPoint[] _mobInputScratch = [];
        private int _mobInputCount;
        private bool _lastMobBuildPacks;
        private float _lastMobPlayerGx = float.NaN;
        private float _lastMobPlayerGy = float.NaN;
        private long _lastMobRefreshMs;

        // Red Star loot: the filter's minimap-icon codes for "MinimapIcon 0|1|2 Red Star", asked from the game's own
        // filter parser once (null = not known yet), and a per-area cache of which ground items carry one.
        private int[]? _redStarCodes;
        private long _redStarRetryAtMs;
        private readonly Dictionary<uint, bool> _redStarCache = [];
        private volatile bool _filterReloaded;
        private MapTarget[] _loot = [];
        private long _lastLootRefreshMs;

        // Phase 2 server monster snapshot state.
        private readonly Lock _serverGate = new();
        private MapMobsSnapshot? _serverSnapshot;
        private long _serverSnapshotAtMs;
        private bool _serverSubscribed;
        private long _lastSubscribeSendMs;

        // Large Overlay Map detection & UI options.
        private bool _largeMapOpen;
        private bool _forceLargeMap;
        private float _largeMapZoom = 1.0f;
        private long _lastLargeMapProbeMs;
        private long _lastSettingsPollMs;
        private bool _settingsWindowOpen = true;
        private string _hotkeyInput = "F9";

        // Live render telemetry (displayed in Insert settings menu and control action).
        private double _drawMsLast;
        private double _drawMsAvg;
        private double _drawMsPeak;
        private float _lastOverlayFps;
        private int _framesMeasured;

        public Controller(IClientContext context)
        {
            _context = context;
            _overlay = context.Game.Overlay;

            ReloadSettings();

            _context.Settings.Changed += OnSettingsChanged;
            _overlay.PassthroughHotkeyPressed += OnHotkeyPressed;
            _context.Game.Screens.ScreenChanged += OnScreenChanged;
            _context.Game.Lifecycle.AreaEntered += OnAreaEntered;
            _context.Game.Lifecycle.AreaLeft += OnAreaLeft;
            _context.Net.HandshakeCompleted += OnHandshakeCompleted;
            _context.Game.ItemFilter.FilterReloaded += OnFilterReloaded;

            _disposables.Add(_context.Net.On<MapMobsSnapshot>(OnServerMobsSnapshot, "MapMobsSnapshot"));
            _disposables.Add(_overlay.RegisterRenderer("le-trade-maphack", DrawOverlay, priority: 15, drawWhenHidden: true));
            _disposables.Add(_overlay.RegisterRenderer("le-trade.maphack.menu", DrawSettingsWindow, priority: 49, drawWhenHidden: false));
            _disposables.Add(_overlay.RegisterControlAction("le-trade-bridge", "maphack_status", HandleStatusAction));
            _disposables.Add(_overlay.RegisterControlAction("le-trade-bridge", "maphack_perf", HandlePerfAction));

            SyncServerSubscription(force: false);
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;

            try { _cts.Cancel(); } catch { }

            try { SendServerSubscribe(false); } catch { }

            _context.Settings.Changed -= OnSettingsChanged;
            _overlay.PassthroughHotkeyPressed -= OnHotkeyPressed;
            _context.Game.Screens.ScreenChanged -= OnScreenChanged;
            _context.Game.Lifecycle.AreaEntered -= OnAreaEntered;
            _context.Game.Lifecycle.AreaLeft -= OnAreaLeft;
            _context.Net.HandshakeCompleted -= OnHandshakeCompleted;
            _context.Game.ItemFilter.FilterReloaded -= OnFilterReloaded;

            for (int i = _disposables.Count - 1; i >= 0; i--)
            {
                try { _disposables[i].Dispose(); } catch { }
            }
            _disposables.Clear();
            _cts.Dispose();
        }

        private void OnSettingsChanged() => ReloadSettings();
        private void OnScreenChanged(ScreenChangedEventArgs _) => _nativeUiDirty = true;

        private bool IsNativeUiCoveringMap()
        {
            var screens = _context.Game.Screens;
            for (int i = 0; i < NativeUiPanels.Length; i++)
            {
                try
                {
                    if (screens.IsPanelOpen(NativeUiPanels[i]))
                    {
                        _nativeUiBlockingPanel = NativeUiPanels[i];
                        return true;
                    }
                }
                catch
                {
                    // Ignore a transient UI teardown while changing areas or panels.
                }
            }
            _nativeUiBlockingPanel = GamePanel.None;
            return false;
        }

        /// <summary>
        /// Hides MapHack while a listed native panel is open, then waits briefly after the last panel closes so
        /// switching between inventory and stash does not flash stale targets. Hotkeys/settings still run above this.
        /// </summary>
        private bool ShouldHideForNativeUi(SettingsSnapshot s, long now)
        {
            if (!s.HideOnNativeUi)
            {
                if (_nativeUiHidden) ResumeAfterNativeUi();
                _nativeUiDirty = true;
                return false;
            }

            if (_nativeUiDirty || now - _lastNativeUiProbeMs >= NativeUiProbeIntervalMs)
            {
                _nativeUiDirty = false;
                _lastNativeUiProbeMs = now;
                if (IsNativeUiCoveringMap())
                {
                    _nativeUiClearSinceMs = 0;
                    if (!_nativeUiHidden)
                    {
                        _nativeUiHidden = true;
                        SyncServerSubscription(force: false);
                    }
                }
                else if (_nativeUiHidden && _nativeUiClearSinceMs == 0)
                {
                    _nativeUiClearSinceMs = now;
                }
            }

            if (!_nativeUiHidden) return false;
            if (_nativeUiClearSinceMs != 0 && now - _nativeUiClearSinceMs >= NativeUiResumeDelayMs)
            {
                ResumeAfterNativeUi();
                return false;
            }
            return true;
        }

        private void ResumeAfterNativeUi()
        {
            if (!_nativeUiHidden) return;
            _nativeUiHidden = false;
            _nativeUiClearSinceMs = 0;
            _nativeUiDirty = true;
            Interlocked.Increment(ref _pathGeneration);
            try { _pathJobCts?.Cancel(); } catch { }

            // Data collected before hiding may be stale. Force a fresh sample, and ignore any in-flight old path job.
            _tracePaths = [];
            _pathDirty = true;
            _lastMobRefreshMs = 0;
            _lastTargetRefreshMs = 0;
            _lastLootRefreshMs = 0;
            ResetAdaptiveRefreshIntervals();
            _lastPathLaunchMs = 0;
            _lastPathPlayerGx = float.NaN;
            _lastPathPlayerGy = float.NaN;
            lock (_serverGate)
            {
                _serverSnapshot = null;
                _serverSnapshotAtMs = 0;
            }
            SyncServerSubscription(force: false);
        }

        private void CancelInFlightPathJob()
        {
            if (Volatile.Read(ref _pathJobRunning) == 0) return;
            Interlocked.Increment(ref _pathGeneration);
            try { _pathJobCts?.Cancel(); } catch { }
            MapHackPerf.CountPathJobCancelled();
        }

        private void OnHotkeyPressed(ushort vk)
        {
            SettingsSnapshot s = _settings;
            if (vk != s.HotkeyVk) return;

            bool next = !s.MapHack;
            _context.Settings.SetRawValue("mapHack", next);
            // Reload immediately in case NullModSettingsService is active in a headless test host.
            if (_settings.MapHack != next)
            {
                SettingsSnapshot copy = CloneSettings(_settings);
                copy.MapHack = next;
                _settings = copy;
            }

            if (!next)
            {
                _tracePaths = [];
                Interlocked.Increment(ref _pathGeneration);
                try { _pathJobCts?.Cancel(); } catch { }
            }
            else
            {
                _lastPathLaunchMs = 0;
                _lastMobRefreshMs = 0;
                _lastTargetRefreshMs = 0;
                ResetAdaptiveRefreshIntervals();
                _pathDirty = true;
            }

            SyncServerSubscription(force: false);
        }

        private void OnAreaEntered(AreaEventArgs args)
        {
            InvalidateAreaState(keepAreaId: args.AreaId);
            SyncServerSubscription(force: true);
        }

        private void OnAreaLeft(string _)
        {
            InvalidateAreaState();
        }

        private void OnHandshakeCompleted(ServerHandshake _)
        {
            SyncServerSubscription(force: true);
        }

        // Game thread: only flag it, the render thread owns the cache.
        private void OnFilterReloaded(ItemFilterReloadedEventArgs _) => _filterReloaded = true;

        private void OnServerMobsSnapshot(MapMobsSnapshot snapshot)
        {
            if (snapshot is null || string.IsNullOrEmpty(snapshot.AreaId)) return;
            long t0 = Stopwatch.GetTimestamp();
            lock (_serverGate)
            {
                _serverSnapshot = snapshot;
                _serverSnapshotAtMs = Environment.TickCount64;
            }
            MapHackPerf.Record(MapHackPerfStage.SnapshotIngest, t0);
        }

        private void InvalidateAreaState(string? keepAreaId = null)
        {
            _areaId = string.Empty;
            _areaTileHash = 0;
            _heightSignCalibrated = false;
            _heightSign = 1f;
            _walkGrid = null;
            _contours = [];
            _doorHints = [];
            _lastDoorHintRefreshMs = 0;
            Interlocked.Increment(ref _terrainGeneration);
            try { _terrainJobCts?.Cancel(); } catch { }
            _terrainBuildResult = null;
            _heightFillGrid = null;
            _heightFillContours = null;
            _heightFillCursor = 0;
            _targets = [];
            _tracePaths = [];
            Interlocked.Increment(ref _pathGeneration);
            try { _pathJobCts?.Cancel(); } catch { }
            _pathDirty = true;
            _mobs = [];
            _packs = [];
            _mobInputCount = 0;
            _hostileCache.Clear();
            _displayNameCache.Clear();
            _heightCache.Clear();
            _redStarCache.Clear();
            _loot = [];
            _lastLootRefreshMs = 0;
            _lastPathPlayerGx = float.NaN;
            _lastPathPlayerGy = float.NaN;
            _lastPathLaunchMs = 0;
            _lastTargetRefreshMs = 0;
            _lastMobRefreshMs = 0;
            ResetAdaptiveRefreshIntervals();
            _nextTerrainRetryMs = 0;
            _nativeUiDirty = true;
            lock (_serverGate)
            {
                if (keepAreaId is null
                    || _serverSnapshot is null
                    || !string.Equals(_serverSnapshot.AreaId, keepAreaId, StringComparison.Ordinal))
                {
                    _serverSnapshot = null;
                    _serverSnapshotAtMs = 0;
                }
            }
        }

        private void ReloadSettings()
        {
            try
            {
                IReadOnlyDictionary<string, object?> raw = _context.Settings.GetRawValues();
                var next = new SettingsSnapshot
                {
                    MapHack = ReadBool(raw, "mapHack", defaultValue: false),
                    Reveal = ReadBool(raw, "reveal", defaultValue: true),
                    TraceLines = ReadBool(raw, "traceLines", defaultValue: true),
                    TraceTargetMask = ReadTargetMask(raw, "traceTargets"),
                    MobDisplay = ReadBool(raw, "mobDisplay", defaultValue: true),
                    MobPacks = ReadBool(raw, "mobPacks", defaultValue: true),
                    MobMinRarity = ParseRarity(ReadString(raw, "mobMinRarity", "normal")),
                    RedStarLoot = ReadBool(raw, "redStarLoot", defaultValue: true),
                    HideOnNativeUi = ReadBool(raw, "hideOnNativeUi", defaultValue: true),
                    MapOpacity = ReadFloat(raw, "mapOpacity", defaultValue: 100f, MinMapOpacity, 100f),
                    ForceLargeMap = ReadBool(raw, "forceLargeMap", defaultValue: false),
                    LargeMapZoom = ReadFloat(raw, "largeMapZoom", defaultValue: 1.0f, MinLargeMapZoom, MaxLargeMapZoom),
                    Hotkey = ReadString(raw, "hotkey", "F9"),
                };
                next.HotkeyVk = ParseVirtualKey(next.Hotkey, out string normalizedKey);
                next.Hotkey = normalizedKey;

                SettingsSnapshot prev = _settings;
                _settings = next;
                _hotkeyInput = next.Hotkey;
                _forceLargeMap = next.ForceLargeMap;
                _largeMapZoom = next.LargeMapZoom;

                if (prev.TraceTargetMask != next.TraceTargetMask || (!prev.TraceLines && next.TraceLines))
                {
                    _lastTargetRefreshMs = 0;
                    _targetRefreshIntervalMs = TargetRefreshIntervalMs;
                    _lastPathLaunchMs = 0;
                    _pathDirty = true;
                    if (prev.TraceTargetMask != next.TraceTargetMask) CancelInFlightPathJob();
                }
                if (prev.TraceLines && !next.TraceLines)
                {
                    _tracePaths = [];
                    CancelInFlightPathJob();
                }
                if (prev.MobMinRarity != next.MobMinRarity || prev.MobPacks != next.MobPacks || prev.MobDisplay != next.MobDisplay)
                {
                    _lastMobRefreshMs = 0;
                    _mobRefreshIntervalMs = MobRefreshIntervalMs;
                }
                if (prev.RedStarLoot != next.RedStarLoot) _lootRefreshIntervalMs = LootRefreshIntervalMs;
                if (prev.HideOnNativeUi != next.HideOnNativeUi) _nativeUiDirty = true;
                if (prev.MapHack != next.MapHack) ResetAdaptiveRefreshIntervals();
                if (prev.MapHack != next.MapHack || prev.MobDisplay != next.MobDisplay || prev.MobPacks != next.MobPacks)
                {
                    SyncServerSubscription(force: false);
                }
            }
            catch
            {
                // Keep previous settings snapshot on malformed override files.
            }
        }

        private void SyncServerSubscription(bool force)
        {
            SettingsSnapshot s = _settings;
            bool want = !_disposed
                && s.MapHack
                && (!s.HideOnNativeUi || !_nativeUiHidden)
                && (s.MobDisplay || s.MobPacks || (s.TraceLines && s.IsTargetEnabled(MapTargetKind.Boss)));

            if (!force && want == _serverSubscribed) return;

            long now = Environment.TickCount64;
            // Rate-limit only redundant forced re-sends; always deliver genuine state transitions immediately.
            if (want == _serverSubscribed && now - _lastSubscribeSendMs < 500) return;

            SendServerSubscribe(want);
        }

        private void SendServerSubscribe(bool enabled)
        {
            try
            {
                if (!_context.Net.Transport.IsConnected)
                {
                    _serverSubscribed = false;
                    return;
                }
                _context.Net.Send(new MapMobsSubscribe(enabled), "MapMobsSubscribe");
                _serverSubscribed = enabled;
                _lastSubscribeSendMs = Environment.TickCount64;
            }
            catch
            {
                _serverSubscribed = false;
            }
        }

        private void DrawOverlay(IOverlayDraw ui)
        {
            if (_disposed) return;
            MapHackPerf.BeginFrame();

            SettingsSnapshot s = _settings;
            // Always register our toggle hotkey so F9 works even while MapHack is off.
            ui.SetPassthroughHotkeys([s.HotkeyVk]);

            long now = Environment.TickCount64;
            if (now - _lastSettingsPollMs >= SettingsPollIntervalMs)
            {
                _lastSettingsPollMs = now;
                ReloadSettings();
                s = _settings;
            }

            // Master switch OFF -> ZERO draw calls and zero game queries.
            if (!s.MapHack)
            {
                if (_serverSubscribed) SyncServerSubscription(force: false);
                return;
            }

            if (!_context.Game.Screens.IsInGame) return;

            long uiDetectTs = Stopwatch.GetTimestamp();
            try
            {
                if (ShouldHideForNativeUi(s, now)) return;
            }
            finally
            {
                MapHackPerf.Record(MapHackPerfStage.UiDetect, uiDetectTs);
            }

            string currentArea = _context.Game.World.CurrentAreaId;
            if (string.IsNullOrEmpty(currentArea)) return;

            // Area change check (covers hot-reload and cases where AreaEntered already fired before Load).
            if (!string.Equals(currentArea, _areaId, StringComparison.Ordinal))
            {
                InvalidateAreaState(keepAreaId: currentArea);
                _areaId = currentArea;
                SyncServerSubscription(force: false);
            }
            else if (!_serverSubscribed && now - _lastSubscribeSendMs >= 2000)
            {
                SyncServerSubscription(force: false);
            }

            WorldEntitySnapshot? localPlayer = _context.Game.World.GetLocalPlayer();
            if (localPlayer is null) return;

            float playerGx = localPlayer.GridX;
            float playerGy = localPlayer.GridY;
            float playerWx = localPlayer.Position.X;
            float playerWy = localPlayer.Position.Y;
            float playerWz = localPlayer.Position.Z;
            if (playerWx == 0f && playerWy == 0f)
            {
                playerWx = playerGx * MapHackPath.GridToWorld;
                playerWy = playerGy * MapHackPath.GridToWorld;
            }

            // First-time geometry: collect the native snapshot, then let the worker build the walk grid and
            // extract contours; native height lookups are filled in small time-budgeted slices below.
            PumpTerrainWork(currentArea, playerWz);

            bool needMobs = s.MobDisplay || s.MobPacks || (s.TraceLines && s.IsTargetEnabled(MapTargetKind.Boss));
            bool needTargets = s.TraceLines && s.TraceTargetMask != 0;
            bool pathWanted = needTargets && _walkGrid is not null && _targets.Length > 0;

            // Re-plan only for a valid move beyond the threshold, or after a target/terrain change (which sets _pathDirty).
            if (pathWanted && !_pathDirty)
            {
                float dpx = playerGx - _lastPathPlayerGx;
                float dpy = playerGy - _lastPathPlayerGy;
                bool movedFar = float.IsNaN(_lastPathPlayerGx)
                    || (dpx * dpx + dpy * dpy >= PathRecomputeMoveCells * PathRecomputeMoveCells);
                if (movedFar && float.IsFinite(playerGx) && float.IsFinite(playerGy)
                    && _walkGrid!.TryGetRegionAt(playerGx, playerGy, 8, out _, out _, out _))
                {
                    _pathDirty = true;
                }
            }

            // Unified scheduler: at most ONE heavy task runs per frame (the earliest overdue one), so the
            // independent mobs / targets / loot / A* timers cannot pile onto the same draw frame.
            int picked = 0;
            long bestDue = long.MaxValue;
            if (_walkGrid is null && _heightFillContours is null && _terrainBuildResult is null
                && Volatile.Read(ref _terrainJobRunning) == 0 && now >= _nextTerrainRetryMs)
            {
                picked = 1;
                bestDue = long.MinValue;
            }
            if (needMobs && now - _lastMobRefreshMs >= _mobRefreshIntervalMs)
            {
                long due = _lastMobRefreshMs + _mobRefreshIntervalMs;
                if (due < bestDue) { picked = 2; bestDue = due; }
            }
            if (needTargets && now - _lastTargetRefreshMs >= _targetRefreshIntervalMs)
            {
                long due = _lastTargetRefreshMs + _targetRefreshIntervalMs;
                if (due < bestDue) { picked = 3; bestDue = due; }
            }
            if (s.RedStarLoot && now - _lastLootRefreshMs >= _lootRefreshIntervalMs)
            {
                long due = _lastLootRefreshMs + _lootRefreshIntervalMs;
                if (due < bestDue) { picked = 4; bestDue = due; }
            }
            if (pathWanted && _pathDirty && Volatile.Read(ref _pathJobRunning) == 0)
            {
                long due = now;
                if (due < bestDue) { picked = 5; bestDue = due; }
            }

            if (picked != 0) MapHackPerf.MarkHeavyTask();
            if (picked == 1)
            {
                long terrainTs = Stopwatch.GetTimestamp();
                TryBuildAreaTerrain(currentArea, playerGx, playerGy, playerWz, now);
                MapHackPerf.Record(MapHackPerfStage.TerrainParse, terrainTs);
            }
            else if (picked == 2)
            {
                _lastMobRefreshMs = now;
                long mobTs = Stopwatch.GetTimestamp();
                RefreshMobsAndPacks(currentArea, playerGx, playerGy, playerWz, s.MobMinRarity, s.MobPacks, now);
                MapHackPerf.Record(MapHackPerfStage.Mobs, mobTs);
                AdaptRefreshInterval(ref _mobRefreshIntervalMs, MobRefreshIntervalMs, MaxMobRefreshIntervalMs,
                    Stopwatch.GetElapsedTime(mobTs).TotalMilliseconds);
            }
            else if (picked == 3)
            {
                _lastTargetRefreshMs = now;
                long targetTs = Stopwatch.GetTimestamp();
                RefreshTargets(s.TraceTargetMask, playerGx, playerGy, playerWz);
                MapHackPerf.Record(MapHackPerfStage.Targets, targetTs);
                AdaptRefreshInterval(ref _targetRefreshIntervalMs, TargetRefreshIntervalMs, MaxTargetRefreshIntervalMs,
                    Stopwatch.GetElapsedTime(targetTs).TotalMilliseconds);
            }
            else if (picked == 4)
            {
                _lastLootRefreshMs = now;
                long lootTs = Stopwatch.GetTimestamp();
                RefreshRedStarLoot(playerGx, playerGy, playerWz, now);
                MapHackPerf.Record(MapHackPerfStage.Loot, lootTs);
                AdaptRefreshInterval(ref _lootRefreshIntervalMs, LootRefreshIntervalMs, MaxLootRefreshIntervalMs,
                    Stopwatch.GetElapsedTime(lootTs).TotalMilliseconds);
            }
            else if (picked == 5)
            {
                if (Interlocked.CompareExchange(ref _pathJobRunning, 1, 0) == 0)
                {
                    _pathDirty = false;
                    _lastPathPlayerGx = playerGx;
                    _lastPathPlayerGy = playerGy;
                    _lastPathLaunchMs = now;
                    long pathTs = Stopwatch.GetTimestamp();
                    LaunchPathfindingTask(_walkGrid!, _targets, playerGx, playerGy, playerWz);
                    MapHackPerf.Record(MapHackPerfStage.PathDispatch, pathTs);
                }
            }

            // Probe Tab Large Map open state every 200 ms.
            if (now - _lastLargeMapProbeMs >= LargeMapProbeIntervalMs)
            {
                _lastLargeMapProbeMs = now;
                _largeMapOpen = DetectLargeMapOpen();
            }

            // Measure pure per-frame render work (target < 1 ms).
            long t0 = Stopwatch.GetTimestamp();

            CameraState cam = _context.Game.Camera.GetState();
            OverlayState ovState = ui.State;
            float screenW = ovState.DisplayWidth > 0 ? ovState.DisplayWidth : cam.ViewportWidth;
            float screenH = ovState.DisplayHeight > 0 ? ovState.DisplayHeight : cam.ViewportHeight;
            if (screenW <= 1f || screenH <= 1f) return;

            var proj = new MapHackDraw.FrameProjector(
                cam,
                screenW, screenH,
                playerGx, playerGy,
                playerWx, playerWy, playerWz,
                largeMapMode: _largeMapOpen,
                largeMapZoom: _largeMapZoom);

            if (!proj.Valid) return;

            MapHackDraw.SetOpacity(s.MapOpacity / 100f);
            ui.BeginScreenDraw(OverlayDrawLayer.Background);
            try
            {
                if (s.Reveal && _contours.Length > 0)
                {
                    MapHackDraw.DrawReveal(ui, in proj, _contours);
                }

                if (s.TraceLines && s.TraceTargetMask != 0)
                {
                    MapHackPath.TracePath[] paths = _tracePaths;
                    if (paths.Length > 0)
                    {
                        MapHackDraw.DrawTraceLines(ui, in proj, paths);
                    }
                    if (_targets.Length > 0)
                    {
                        MapHackDraw.DrawTargets(ui, in proj, _targets);
                    }
                }

                if (s.MobDisplay && _mobs.Length > 0)
                {
                    MapHackDraw.DrawMobs(ui, in proj, _mobs, s.MobMinRarity);
                }

                if (s.MobPacks && _packs.Length > 0)
                {
                    MapHackDraw.DrawPacks(ui, in proj, _packs);
                }

                if (s.RedStarLoot && _loot.Length > 0)
                {
                    MapHackDraw.DrawTargets(ui, in proj, _loot);
                }
            }
            finally
            {
                ui.EndScreenDraw();
            }

            double ms = Stopwatch.GetElapsedTime(t0).TotalMilliseconds;
            MapHackPerf.RecordMs(MapHackPerfStage.Draw, ms);
            _drawMsLast = ms;
            _drawMsAvg = _framesMeasured == 0 ? ms : (_drawMsAvg * 0.94 + ms * 0.06);
            if (ms > _drawMsPeak) _drawMsPeak = ms;
            _lastOverlayFps = ovState.Fps;
            _framesMeasured++;
        }

        private void ResetAdaptiveRefreshIntervals()
        {
            _mobRefreshIntervalMs = MobRefreshIntervalMs;
            _targetRefreshIntervalMs = TargetRefreshIntervalMs;
            _lootRefreshIntervalMs = LootRefreshIntervalMs;
        }

        // A native query that runs long enough to miss frames is retried less often. Keep the backoff while
        // work is still expensive and halve it after a genuinely fast call, so a single cheap sample does not
        // immediately put the overlay back into a frame-by-frame query storm.
        private static void AdaptRefreshInterval(
            ref long intervalMs,
            long baseIntervalMs,
            long maxIntervalMs,
            double elapsedMs)
        {
            if (elapsedMs >= SlowRefreshThresholdMs)
            {
                long neededMs = (long)Math.Ceiling(elapsedMs * SlowRefreshBackoffFactor);
                intervalMs = Math.Max(intervalMs, Math.Clamp(neededMs, baseIntervalMs, maxIntervalMs));
            }
            else if (intervalMs > baseIntervalMs)
            {
                intervalMs = Math.Max(baseIntervalMs, baseIntervalMs + (intervalMs - baseIntervalMs) / 2);
            }
        }

        /// <summary>
        /// Picks up a finished background terrain build and fills contour endpoint heights in small fixed-budget
        /// slices on the render thread (TryGetHeight is a native call that must stay on this thread).
        /// </summary>
        private void PumpTerrainWork(string areaId, float playerWz)
        {
            TerrainBuildResult? built = _terrainBuildResult;
            if (built is not null)
            {
                _terrainBuildResult = null;
                if (built.Generation == _terrainGeneration
                    && string.Equals(built.AreaId, areaId, StringComparison.Ordinal)
                    && _walkGrid is null && _heightFillContours is null)
                {
                    _heightFillGrid = built.Grid;
                    _heightFillContours = built.Contours;
                    _heightFillCursor = 0;
                    _heightFillFallbackZ = playerWz;
                }
            }

            if (_heightFillContours is { } contours && _heightFillGrid is { } grid)
            {
                long sliceTs = Stopwatch.GetTimestamp();
                int cursor = _heightFillCursor;
                int total = contours.Length * 2;
                while (cursor < total)
                {
                    int index = cursor >> 1;
                    if ((cursor & 1) == 0)
                    {
                        contours[index] = contours[index] with
                        {
                            Wz0 = SampleHeight(contours[index].Gx0, contours[index].Gy0, _heightFillFallbackZ),
                        };
                    }
                    else
                    {
                        contours[index] = contours[index] with
                        {
                            Wz1 = SampleHeight(contours[index].Gx1, contours[index].Gy1, _heightFillFallbackZ),
                        };
                    }
                    cursor++;
                    if ((cursor & 63) == 0 && Stopwatch.GetElapsedTime(sliceTs).TotalMilliseconds >= TerrainSliceBudgetMs) break;
                }
                _heightFillCursor = cursor;
                MapHackPerf.Record(MapHackPerfStage.TerrainSlice, sliceTs);
                if (cursor >= total)
                {
                    _walkGrid = grid;
                    _contours = contours;
                    _heightFillGrid = null;
                    _heightFillContours = null;
                    _heightFillCursor = 0;
                    // Targets refreshed before the grid was available could not be region-filtered yet; refresh and
                    // re-plan instead of briefly tracing into an unrelated walkable component.
                    _lastTargetRefreshMs = 0;
                    _lastPathLaunchMs = 0;
                    _pathDirty = true;
                }
            }
        }

        private void TryBuildAreaTerrain(string areaId, float playerGx, float playerGy, float playerWz, long now)
        {
            // Door state is part of the temporary-connectivity model. Refresh before the first build of an area so its
            // grid can link rooms whose doors are currently closed.
            RefreshDoorHints(force: true, rebuildGridOnChange: false);
            MapHackPath.DoorHint[] doorHints = _doorHints;
            TerrainGridSnapshot? snap = _context.Game.Terrain.GetTerrainGrid(includeMinimapIcons: false, includeProjectileLayer: false);
            if (snap is null || snap.Info.Width < 4 || snap.Info.Height < 4 || snap.Layer0WalkabilityBytes.Length == 0)
            {
                _nextTerrainRetryMs = now + 500;
                return;
            }

            // Self-calibrate terrain height sign against live player Z once per area.
            if (!_heightSignCalibrated && _context.Game.Terrain.TryGetHeight(playerGx, playerGy, out float rawH, isGridCoords: true))
            {
                if (MathF.Abs(rawH) > 1f && MathF.Abs(playerWz) > 1f)
                {
                    float diffPos = MathF.Abs(rawH - playerWz);
                    float diffNeg = MathF.Abs(-rawH - playerWz);
                    _heightSign = diffNeg < diffPos ? -1f : 1f;
                }
                _heightSignCalibrated = true;
            }

            _areaTileHash = snap.Info.TileHash;

            // The snapshot owns copies of the walkability bytes; grid/contour computation is pure managed code
            // and runs on a worker. Only the native snapshot read and the height lookups stay on the render thread.
            int generation = _terrainGeneration;
            var cts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
            _terrainJobCts = cts;
            Volatile.Write(ref _terrainJobRunning, 1);
            long backgroundTs = Stopwatch.GetTimestamp();
            _ = Task.Run(() =>
            {
                try
                {
                    CancellationToken ct = cts.Token;
                    ct.ThrowIfCancellationRequested();
                    MapHackPath.WalkGrid grid = MapHackPath.BuildWalkGrid(snap, ct, doorHints);
                    ct.ThrowIfCancellationRequested();
                    MapHackPath.ContourSegment[] contours = MapHackPath.ExtractContours(grid, ct);
                    ct.ThrowIfCancellationRequested();
                    _terrainBuildResult = new TerrainBuildResult(generation, areaId, grid, contours);
                }
                catch
                {
                    // Cancelled by an area change/unload. The renderer retries/rebuilds when the area is still current.
                }
                finally
                {
                    MapHackPerf.Record(MapHackPerfStage.TerrainBackground, backgroundTs);
                    Volatile.Write(ref _terrainJobRunning, 0);
                    cts.Dispose();
                }
            });
        }

        private float SampleHeight(float gx, float gy, float fallbackZ)
        {
            if (_heightSignCalibrated && _heightCache.TryGetValue((gx, gy), out float cached))
            {
                MapHackPerf.CountHeightCacheHit();
                return cached;
            }
            if (_context.Game.Terrain.TryGetHeight(gx, gy, out float h, isGridCoords: true) && float.IsFinite(h))
            {
                float z = h * _heightSign;
                if (_heightSignCalibrated)
                {
                    if (_heightCache.Count >= MaxHeightCacheEntries) _heightCache.Clear();
                    _heightCache[(gx, gy)] = z;
                }
                return z;
            }
            return fallbackZ;
        }

        private bool DetectLargeMapOpen()
        {
            if (_forceLargeMap) return true;
            try
            {
                IUiControl? minimap = _context.Game.Screens.GetPanelControl(GamePanel.Minimap);
                if (minimap is null) return false;

                IReadOnlyList<IUiControl> children = minimap.GetChildren();
                for (int i = 0; i < children.Count; i++)
                {
                    IUiControl c = children[i];
                    if (!c.Visible) continue;
                    UiRect r = c.Rect;
                    if (r.Width >= 900f && r.Height >= 500f) return true;
                }

                if (minimap.Visible && minimap.Rect.Width >= 900f && minimap.Rect.Height >= 500f)
                {
                    return true;
                }
            }
            catch
            {
                // Ignore transient UI tree teardown during area switches.
            }
            return false;
        }

        private void RefreshMobsAndPacks(
            string areaId,
            float playerGx,
            float playerGy,
            float playerWz,
            byte minRarity,
            bool buildPacks,
            long now)
        {
            _mobScratch.Clear();
            _deployedIds.Clear();

            // Collect player's deployed minions/totems/traps/mines so they are never shown as enemies.
            IReadOnlyList<DeployedObjectInfo> deployed = _context.Game.Player.GetDeployedObjects(0);
            for (int i = 0; i < deployed.Count; i++)
            {
                _deployedIds.Add(deployed[i].EntityId);
            }

            // Phase 1: live client entities around the player.
            IReadOnlyList<WorldEntitySnapshot> entities = _context.Game.World.GetEntities(new WorldEntityQuery(
                RequiredKind: WorldEntityKind.Monster | WorldEntityKind.Alive,
                ExcludedKind: WorldEntityKind.Player | WorldEntityKind.Npc | WorldEntityKind.ClientOnly));

            for (int i = 0; i < entities.Count; i++)
            {
                WorldEntitySnapshot e = entities[i];
                if (e.Hp <= 0 || _deployedIds.Contains(e.EntityId)) continue;
                if (!IsHostileMonster(e)) continue;

                byte rarity = ToRarityByte(e.Rarity);
                if (rarity < minRarity) continue;

                float gx = e.GridX;
                float gy = e.GridY;
                float wx = e.Position.X;
                float wy = e.Position.Y;
                float wz = e.Position.Z;
                if (wx == 0f && wy == 0f)
                {
                    wx = gx * MapHackPath.GridToWorld;
                    wy = gy * MapHackPath.GridToWorld;
                    wz = SampleHeight(gx, gy, playerWz);
                }

                bool isBoss = rarity >= 3 && IsBossMetadata(e.MetadataPath);
                _mobScratch[e.EntityId] = new MapHackDraw.MobPoint(e.EntityId, gx, gy, wx, wy, wz, rarity, isBoss, FromServer: false);
            }

            // Phase 2: merge whole-area server monster snapshot (fills monsters outside client wake radius).
            MapMobsSnapshot? serverSnap = null;
            long serverAt = 0;
            lock (_serverGate)
            {
                serverSnap = _serverSnapshot;
                serverAt = _serverSnapshotAtMs;
            }

            if (serverSnap is not null
                && now - serverAt <= ServerSnapshotStaleMs
                && string.Equals(serverSnap.AreaId, areaId, StringComparison.Ordinal)
                && serverSnap.Mobs is { Count: > 0 } serverMobs)
            {
                for (int i = 0; i < serverMobs.Count; i++)
                {
                    MapMobWire sm = serverMobs[i];
                    if (sm.Rarity < minRarity || _deployedIds.Contains(sm.Id)) continue;
                    // Client snapshot already has exact live sub-cell 3D position for awake monsters.
                    if (_mobScratch.ContainsKey(sm.Id)) continue;

                    float gx = sm.X;
                    float gy = sm.Y;
                    float wx = gx * MapHackPath.GridToWorld;
                    float wy = gy * MapHackPath.GridToWorld;
                    float wz = SampleHeight(gx, gy, playerWz);
                    bool isBoss = sm.Rarity >= 3 && IsBossMetadata(sm.VarietyId);
                    _mobScratch[sm.Id] = new MapHackDraw.MobPoint(sm.Id, gx, gy, wx, wy, wz, sm.Rarity, isBoss, FromServer: true);
                }
            }

            int mobCount = _mobScratch.Count;
            if (mobCount == 0)
            {
                _mobs = [];
                _packs = [];
                _mobInputCount = 0;
                _lastMobPlayerGx = playerGx;
                _lastMobPlayerGy = playerGy;
                return;
            }

            // Reuse the previous sorted list and pack clusters when the (canonicalized) mob data, the pack
            // switch and the player position are unchanged. This keeps the 100 ms refresh cheap while idle.
            if (_mobInputScratch.Length < mobCount) _mobInputScratch = new MapHackDraw.MobPoint[mobCount];
            int at = 0;
            foreach (MapHackDraw.MobPoint m in _mobScratch.Values) _mobInputScratch[at++] = m;
            _mobInputScratch.AsSpan(0, mobCount).Sort(CompareMobById);

            bool same = mobCount == _mobInputCount
                && buildPacks == _lastMobBuildPacks
                && playerGx == _lastMobPlayerGx
                && playerGy == _lastMobPlayerGy
                && _mobInputScratch.AsSpan(0, mobCount).SequenceEqual(_mobInput.AsSpan(0, _mobInputCount));
            if (same)
            {
                MapHackPerf.CountMobReuseHit();
                return;
            }

            if (_mobInput.Length < mobCount) _mobInput = new MapHackDraw.MobPoint[mobCount];
            _mobInputScratch.AsSpan(0, mobCount).CopyTo(_mobInput);
            _mobInputCount = mobCount;
            _lastMobBuildPacks = buildPacks;
            _lastMobPlayerGx = playerGx;
            _lastMobPlayerGy = playerGy;

            // Sort once on the 100 ms refresh: higher rarity first, then closest to player.
            _mobSortScratch.Clear();
            foreach (MapHackDraw.MobPoint m in _mobScratch.Values)
            {
                float dx = m.Gx - playerGx;
                float dy = m.Gy - playerGy;
                _mobSortScratch.Add((m, dx * dx + dy * dy));
            }
            _mobSortScratch.Sort(static (a, b) =>
            {
                int cmp = b.Mob.Rarity.CompareTo(a.Mob.Rarity);
                return cmp != 0 ? cmp : a.DistSq.CompareTo(b.DistSq);
            });

            var sorted = new MapHackDraw.MobPoint[_mobSortScratch.Count];
            for (int i = 0; i < sorted.Length; i++) sorted[i] = _mobSortScratch[i].Mob;
            _mobs = sorted;

            _packs = buildPacks ? MapHackDraw.ClusterMobs(sorted, playerGx, playerGy) : [];
        }

        private bool IsHostileMonster(WorldEntitySnapshot e)
        {
            if (_hostileCache.TryGetValue(e.EntityId, out bool cached)) return cached;

            bool hostile = true;
            if (IsFriendlyMetadata(e.MetadataPath))
            {
                hostile = false;
            }
            else
            {
                WorldEntityExtraInfo? extra = _context.Game.World.GetEntityExtra(e.EntityId);
                if (extra is not null)
                {
                    // LocalExile team contract: Team==1 is hostile; bit 15 (0x8000) is AlliedMinion;
                    // Team==0 is player/friendly; Team==70 is mercenary.
                    uint flags = extra.TeamFlags;
                    hostile = (flags & 0x8000u) == 0 && (flags & 0x7FFFu) == 1u;
                }
            }

            if (_hostileCache.Count > 4096) _hostileCache.Clear();
            _hostileCache[e.EntityId] = hostile;
            return hostile;
        }

        private static bool IsFriendlyMetadata(string? path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            return path.Contains("Metadata/Characters/", StringComparison.OrdinalIgnoreCase)
                || path.Contains("Metadata/NPC/", StringComparison.OrdinalIgnoreCase)
                || path.Contains("Minion", StringComparison.OrdinalIgnoreCase)
                || path.Contains("Totem", StringComparison.OrdinalIgnoreCase)
                || path.Contains("Summoned", StringComparison.OrdinalIgnoreCase)
                || path.Contains("RaisedZombie", StringComparison.OrdinalIgnoreCase)
                || path.Contains("RaisedSkeleton", StringComparison.OrdinalIgnoreCase)
                || path.Contains("AnimatedWeapon", StringComparison.OrdinalIgnoreCase)
                || path.Contains("AnimatedArmour", StringComparison.OrdinalIgnoreCase)
                || path.Contains("Mercenary", StringComparison.OrdinalIgnoreCase)
                || path.Contains("Companion", StringComparison.OrdinalIgnoreCase)
                || path.Contains("Mirage", StringComparison.OrdinalIgnoreCase)
                || path.Contains("Decoy", StringComparison.OrdinalIgnoreCase)
                || path.Contains("Brand", StringComparison.OrdinalIgnoreCase)
                || path.Contains("/Pets/", StringComparison.OrdinalIgnoreCase)
                || path.Contains("/Traps/", StringComparison.OrdinalIgnoreCase)
                || path.Contains("/Mines/", StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsBossMetadata(string? path)
        {
            if (string.IsNullOrEmpty(path)) return true; // Any unique hostile monster qualifies if no path excludes it.
            return !path.Contains("Exile", StringComparison.OrdinalIgnoreCase)
                || path.Contains("Boss", StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsDoorMetadata(string? path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            return path.Contains("door", StringComparison.OrdinalIgnoreCase)
                || path.Contains("gate", StringComparison.OrdinalIgnoreCase)
                || path.Contains("barrier", StringComparison.OrdinalIgnoreCase)
                || path.Contains("blockage", StringComparison.OrdinalIgnoreCase);
        }

        private void RefreshDoorHints(bool force, bool rebuildGridOnChange)
        {
            long now = Environment.TickCount64;
            if (!force && now - _lastDoorHintRefreshMs < DoorHintRefreshIntervalMs) return;
            _lastDoorHintRefreshMs = now;

            var found = new List<MapHackPath.DoorHint>(32);
            var seen = new HashSet<uint>();
            bool closedQueryOk = CollectDoorEntities(WorldEntityKind.Targetable, found, seen);
            bool openQueryOk = CollectDoorEntities(WorldEntityKind.Opened, found, seen);
            if (!closedQueryOk || !openQueryOk) return;
            found.Sort(static (a, b) =>
            {
                int cmp = a.Gx.CompareTo(b.Gx);
                if (cmp != 0) return cmp;
                cmp = a.Gy.CompareTo(b.Gy);
                return cmp != 0 ? cmp : a.Open.CompareTo(b.Open);
            });

            MapHackPath.DoorHint[] previous = _doorHints;
            bool same = previous.Length == found.Count;
            for (int i = 0; same && i < found.Count; i++)
            {
                same = previous[i].Gx == found[i].Gx
                    && previous[i].Gy == found[i].Gy
                    && previous[i].Open == found[i].Open;
            }
            if (same) return;

            _doorHints = [.. found];
            if (rebuildGridOnChange
                && (_walkGrid is not null || _heightFillContours is not null
                    || _terrainBuildResult is not null || Volatile.Read(ref _terrainJobRunning) != 0))
            {
                ResetTerrainForDoorChange();
            }
        }

        private bool CollectDoorEntities(
            WorldEntityKind requiredKind,
            List<MapHackPath.DoorHint> found,
            HashSet<uint> seen)
        {
            try
            {
                IReadOnlyList<WorldEntitySnapshot> entities = _context.Game.World.GetEntities(new WorldEntityQuery(
                    RequiredKind: requiredKind,
                    ExcludedKind: WorldEntityKind.ClientOnly
                        | WorldEntityKind.Monster
                        | WorldEntityKind.Npc
                        | WorldEntityKind.WorldItem
                        | WorldEntityKind.Chest
                        | WorldEntityKind.Portal
                        | WorldEntityKind.Player,
                    MaxResults: 2048));
                for (int i = 0; i < entities.Count; i++)
                {
                    WorldEntitySnapshot entity = entities[i];
                    if (entity.IsClientOnly || !entity.HasTransitionable || !IsDoorMetadata(entity.MetadataPath)) continue;
                    if (!float.IsFinite(entity.GridX) || !float.IsFinite(entity.GridY)) continue;
                    if (!seen.Add(entity.EntityId)) continue;
                    bool open = (entity.Kind & WorldEntityKind.Opened) != WorldEntityKind.None;
                    found.Add(new MapHackPath.DoorHint(entity.GridX, entity.GridY, open));
                }
                return true;
            }
            catch
            {
                // A missing/transient snapshot must not fault rendering. The previous hints are kept.
                return false;
            }
        }

        private void ResetTerrainForDoorChange()
        {
            _walkGrid = null;
            _contours = [];
            Interlocked.Increment(ref _terrainGeneration);
            try { _terrainJobCts?.Cancel(); } catch { }
            _terrainBuildResult = null;
            _heightFillGrid = null;
            _heightFillContours = null;
            _heightFillCursor = 0;
            _heightCache.Clear();
            _targets = [];
            _tracePaths = [];
            Interlocked.Increment(ref _pathGeneration);
            try { _pathJobCts?.Cancel(); } catch { }
            _pathDirty = true;
            _lastTargetRefreshMs = 0;
            _targetRefreshIntervalMs = TargetRefreshIntervalMs;
            _lastPathLaunchMs = 0;
            _lastPathPlayerGx = float.NaN;
            _lastPathPlayerGy = float.NaN;
            _nextTerrainRetryMs = 0;
        }

        private void RefreshTargets(byte targetMask, float playerGx, float playerGy, float playerWz)
        {
            // A closed door is a temporary boundary, not an absent target. Refresh its hint before ranking targets so
            // the pathfinder can guide to a door and the grid rebuilds when a door opens or closes.
            RefreshDoorHints(force: false, rebuildGridOnChange: true);
            var found = new List<MapTarget>(24);

            // 1. Minimap icons (covers waypoints, checkpoints, exits, objectives, bosses across the area).
            IReadOnlyList<MinimapIconInfo> icons = _context.Game.Terrain.GetMinimapIcons();
            for (int i = 0; i < icons.Count; i++)
            {
                MinimapIconInfo icon = icons[i];
                if (icon.IsHidden || string.IsNullOrEmpty(icon.IconId)) continue;
                if (!TryClassifyMinimapIcon(icon.IconId, out MapTargetKind kind, out string fallbackLabel)) continue;
                if ((targetMask & (1 << (int)kind)) == 0) continue;

                float gx = icon.GridX;
                float gy = icon.GridY;
                float wx = icon.WorldX != 0f ? icon.WorldX : gx * MapHackPath.GridToWorld;
                float wy = icon.WorldY != 0f ? icon.WorldY : gy * MapHackPath.GridToWorld;
                if (gx == 0f && gy == 0f && (wx != 0f || wy != 0f))
                {
                    gx = wx / MapHackPath.GridToWorld;
                    gy = wy / MapHackPath.GridToWorld;
                }
                float wz = SampleHeight(gx, gy, playerWz);
                string label = ResolveDisplayName(icon.EntityId, fallbackLabel);
                AddTargetDeduped(found, new MapTarget(kind, label, gx, gy, wx, wy, wz));
            }

            // 2. Area transitions (exits/doors that may not carry a separate MinimapIcon).
            if ((targetMask & (1 << (int)MapTargetKind.Exit)) != 0)
            {
                IReadOnlyList<WorldEntitySnapshot> transitions = _context.Game.World.GetEntities(new WorldEntityQuery(
                    RequiredKind: WorldEntityKind.AreaTransition,
                    ExcludedKind: WorldEntityKind.ClientOnly));
                for (int i = 0; i < transitions.Count; i++)
                {
                    WorldEntitySnapshot tr = transitions[i];
                    if (tr.MetadataPath.Contains("TownPortal", StringComparison.OrdinalIgnoreCase)) continue;
                    float gx = tr.GridX;
                    float gy = tr.GridY;
                    float wx = tr.Position.X != 0f ? tr.Position.X : gx * MapHackPath.GridToWorld;
                    float wy = tr.Position.Y != 0f ? tr.Position.Y : gy * MapHackPath.GridToWorld;
                    float wz = tr.Position.Z != 0f ? tr.Position.Z : SampleHeight(gx, gy, playerWz);
                    string label = ResolveDisplayName(tr.EntityId, "Exit");
                    AddTargetDeduped(found, new MapTarget(MapTargetKind.Exit, label, gx, gy, wx, wy, wz));
                }
            }

            // 3. Unique/Boss hostile monsters (both Phase 1 client entities and Phase 2 map-wide snapshot).
            if ((targetMask & (1 << (int)MapTargetKind.Boss)) != 0)
            {
                MapHackDraw.MobPoint[] mobs = _mobs;
                for (int i = 0; i < mobs.Length; i++)
                {
                    ref readonly MapHackDraw.MobPoint m = ref mobs[i];
                    if (m.Rarity < 3) break; // _mobs is sorted by rarity descending!
                    string label = ResolveDisplayName(m.EntityId, "Boss");
                    AddTargetDeduped(found, new MapTarget(MapTargetKind.Boss, label, m.Gx, m.Gy, m.Wx, m.Wy, m.Wz));
                }
            }

            if (found.Count == 0)
            {
                if (_targets.Length != 0)
                {
                    _targets = [];
                    _tracePaths = [];
                    _pathDirty = true;
                    CancelInFlightPathJob();
                }
                return;
            }

            // Prioritize key navigation targets (Waypoint, Boss, Exit, Checkpoint, then nearest Objectives). Within one
            // priority rank, targets we can route to (directly or through a hinted door) come before unreachable ones.
            MapHackPath.WalkGrid? grid = _walkGrid;
            int playerRegion = 0;
            bool havePlayerRegion = grid is not null
                && grid.TryGetRegionAt(playerGx, playerGy, 8, out playerRegion, out _, out _);
            var ranked = new List<(MapTarget Target, byte Tier)>(found.Count);
            for (int i = 0; i < found.Count; i++)
            {
                MapTarget target = found[i];
                byte tier;
                if (grid is null || !havePlayerRegion)
                    tier = grid is null ? (byte)0 : (byte)2;
                else if (grid.TryGetRegionAt(target.Gx, target.Gy, 10, out int targetRegion, out _, out _)
                    && grid.TryFindGateRoute(playerRegion, targetRegion, playerGx, playerGy, target.Gx, target.Gy, out _))
                    tier = 0;
                else
                    tier = 2;
                ranked.Add((target, tier));
            }
            ranked.Sort((a, b) =>
            {
                int pa = TargetPriority(a.Target.Kind);
                int pb = TargetPriority(b.Target.Kind);
                if (pa != pb) return pa.CompareTo(pb);
                if (a.Tier != b.Tier) return a.Tier.CompareTo(b.Tier);
                float da = (a.Target.Gx - playerGx) * (a.Target.Gx - playerGx)
                    + (a.Target.Gy - playerGy) * (a.Target.Gy - playerGy);
                float db = (b.Target.Gx - playerGx) * (b.Target.Gx - playerGx)
                    + (b.Target.Gy - playerGy) * (b.Target.Gy - playerGy);
                return da.CompareTo(db);
            });

            int take = Math.Min(ranked.Count, MaxTraceTargets);
            var trimmed = new MapTarget[take];
            for (int i = 0; i < take; i++) trimmed[i] = ranked[i].Target;
            MapTarget[] previous = _targets;
            _targets = trimmed;
            if (!TargetsEqual(previous, trimmed))
            {
                _pathDirty = true;
                // The old plan was computed for a different target set: stop it instead of letting it overwrite
                // the fresh plan's trace lines when it happens to finish later.
                CancelInFlightPathJob();
            }
        }

        private static bool TargetsEqual(MapTarget[] a, MapTarget[] b)
        {
            if (a.Length != b.Length) return false;
            for (int i = 0; i < a.Length; i++)
            {
                if (!a[i].Equals(b[i])) return false;
            }
            return true;
        }

        private void RefreshRedStarLoot(float playerGx, float playerGy, float playerWz, long now)
        {
            if (_filterReloaded)
            {
                _filterReloaded = false;
                _redStarCache.Clear();
            }

            IItemFilterService filter = _context.Game.ItemFilter;
            IReadOnlyList<WorldEntitySnapshot> items = filter.GetVisibleGroundItems();
            if (items.Count == 0)
            {
                _loot = [];
                return;
            }

            if (_redStarCodes is null)
            {
                if (now < _redStarRetryAtMs) return;
                _redStarCodes = CalibrateRedStar(filter, items[0].EntityId);
                if (_redStarCodes is null)
                {
                    _redStarRetryAtMs = now + 5000;
                    return;
                }
            }

            var found = new List<MapTarget>();
            for (int i = 0; i < items.Count; i++)
            {
                WorldEntitySnapshot it = items[i];
                if (!_redStarCache.TryGetValue(it.EntityId, out bool star))
                {
                    ItemFilterResult r = filter.GetWorldItemResult(it.EntityId);
                    if (!r.Evaluated) continue; // label style not ready yet: ask again next refresh
                    star = r.MinimapIconShape >= 0 && Array.IndexOf(_redStarCodes, r.MinimapIconShape) >= 0;
                    _redStarCache[it.EntityId] = star;
                }
                if (!star) continue;

                float gx = it.GridX;
                float gy = it.GridY;
                float wx = it.Position.X != 0f ? it.Position.X : gx * MapHackPath.GridToWorld;
                float wy = it.Position.Y != 0f ? it.Position.Y : gy * MapHackPath.GridToWorld;
                float wz = it.Position.Z != 0f ? it.Position.Z : SampleHeight(gx, gy, playerWz);
                HoveredItemInfo? info = it.WorldItem;
                string label = string.IsNullOrEmpty(info?.BaseName) ? "Item"
                    : info.StackSize > 1 ? $"{info.StackSize}x {info.BaseName}" : info.BaseName;
                found.Add(new MapTarget(MapTargetKind.Loot, label, gx, gy, wx, wy, wz));
            }

            found.Sort((a, b) =>
            {
                float da = (a.Gx - playerGx) * (a.Gx - playerGx) + (a.Gy - playerGy) * (a.Gy - playerGy);
                float db = (b.Gx - playerGx) * (b.Gx - playerGx) + (b.Gy - playerGy) * (b.Gy - playerGy);
                return da.CompareTo(db);
            });
            if (found.Count > MaxLootStars) found.RemoveRange(MaxLootStars, found.Count - MaxLootStars);
            _loot = [.. found];
        }

        // The filter stores MinimapIcon as one game-internal code; let the game's own parser say which codes mean Red Star.
        private static int[]? CalibrateRedStar(IItemFilterService filter, uint entityId)
        {
            var codes = new int[3];
            for (int size = 0; size < codes.Length; size++)
            {
                ItemFilterResult r = filter.ParseAndEvaluate($"Show\n    MinimapIcon {size} Red Star\n", entityId, out _);
                if (!r.Evaluated || r.MinimapIconShape < 0) return null;
                codes[size] = r.MinimapIconShape;
            }
            return codes;
        }

        private static int TargetPriority(MapTargetKind kind) => kind switch
        {
            MapTargetKind.Boss => 0,
            MapTargetKind.Exit => 1,
            MapTargetKind.Waypoint => 2,
            MapTargetKind.Checkpoint => 3,
            _ => 4,
        };

        private static void AddTargetDeduped(List<MapTarget> list, MapTarget candidate)
        {
            const float dedupeDistSq = 10f * 10f;
            for (int i = 0; i < list.Count; i++)
            {
                MapTarget existing = list[i];
                if (existing.Kind != candidate.Kind) continue;
                float dx = existing.Gx - candidate.Gx;
                float dy = existing.Gy - candidate.Gy;
                if (dx * dx + dy * dy <= dedupeDistSq)
                {
                    // Keep the more descriptive label if one was generic.
                    if (existing.Label is "Exit" or "Boss" or "Objective" && candidate.Label.Length > existing.Label.Length)
                    {
                        list[i] = candidate;
                    }
                    return;
                }
            }
            list.Add(candidate);
        }

        private string ResolveDisplayName(uint entityId, string fallback)
        {
            if (entityId == 0) return fallback;
            if (_displayNameCache.TryGetValue(entityId, out string? cached))
            {
                return string.IsNullOrEmpty(cached) ? fallback : cached;
            }

            string resolved = string.Empty;
            try
            {
                WorldEntityExtraInfo? extra = _context.Game.World.GetEntityExtra(entityId);
                if (!string.IsNullOrWhiteSpace(extra?.DisplayName))
                {
                    resolved = extra.DisplayName.Trim();
                }
            }
            catch { }

            if (_displayNameCache.Count > 512) _displayNameCache.Clear();
            _displayNameCache[entityId] = resolved;
            return resolved.Length > 0 ? resolved : fallback;
        }

        private static bool TryClassifyMinimapIcon(string iconId, out MapTargetKind kind, out string label)
        {
            // Waypoints & Checkpoints (yellow).
            if (iconId.Contains("Waypoint", StringComparison.OrdinalIgnoreCase))
            {
                kind = MapTargetKind.Waypoint;
                label = "Waypoint";
                return true;
            }
            if (iconId.Contains("Checkpoint", StringComparison.OrdinalIgnoreCase))
            {
                kind = MapTargetKind.Checkpoint;
                label = "Checkpoint";
                return true;
            }

            // Bosses (purple).
            if (iconId.Contains("Boss", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("IncursionArchitect", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("FaridunComander", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Commander", StringComparison.OrdinalIgnoreCase))
            {
                kind = MapTargetKind.Boss;
                label = "Boss";
                return true;
            }

            // Area Exits / Doors / Entrances (purple).
            if (iconId.Equals("EntrancePortal", StringComparison.OrdinalIgnoreCase)
                || iconId.Equals("LabyrinthDoor", StringComparison.OrdinalIgnoreCase)
                || iconId.Equals("IncursionDoorOpen", StringComparison.OrdinalIgnoreCase)
                || iconId.Equals("HeistEscapeRoute", StringComparison.OrdinalIgnoreCase)
                || iconId.Equals("ExpeditionCavernEntrance", StringComparison.OrdinalIgnoreCase)
                || iconId.Equals("AncestralArenaEntrance", StringComparison.OrdinalIgnoreCase)
                || iconId.Equals("HarvestPortal", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("AreaTransition", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Stairs", StringComparison.OrdinalIgnoreCase))
            {
                kind = MapTargetKind.Exit;
                label = FormatIconLabel(iconId, "Exit");
                return true;
            }

            // Skip noisy player/NPC/stash/town-portal/item icons.
            if (iconId.Contains("Player", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Party", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("NPC", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Vendor", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Stash", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("TownPortal", StringComparison.OrdinalIgnoreCase)
                || iconId.Equals("Portal", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Crafting", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("MapDevice", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Minion", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Monster", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Pet", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Item", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Currency", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Divination", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Hideout", StringComparison.OrdinalIgnoreCase))
            {
                kind = default;
                label = string.Empty;
                return false;
            }

            // Map & League Objectives (purple).
            if (iconId.Contains("Shrine", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Breach", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Abyss", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Ritual", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Essence", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Strongbox", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Harvest", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Expedition", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Legion", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Blight", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Ultimatum", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Labyrinth", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Incursion", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Heist", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Betrayal", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Delirium", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Valdo", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Quest", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("OreType", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Smuggler", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Sumggler", StringComparison.OrdinalIgnoreCase) // GGG typo in MinimapIcons.datc64
                || iconId.Contains("Altar", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Switch", StringComparison.OrdinalIgnoreCase)
                || iconId.Contains("Lever", StringComparison.OrdinalIgnoreCase))
            {
                kind = MapTargetKind.Objective;
                label = FormatIconLabel(iconId, "Objective");
                return true;
            }

            kind = default;
            label = string.Empty;
            return false;
        }

        private static string FormatIconLabel(string iconId, string fallback)
        {
            if (iconId.Contains("Shrine", StringComparison.OrdinalIgnoreCase)) return "Shrine";
            if (iconId.Contains("Breach", StringComparison.OrdinalIgnoreCase)) return "Breach";
            if (iconId.Contains("Abyss", StringComparison.OrdinalIgnoreCase)) return "Abyss";
            if (iconId.Contains("Ritual", StringComparison.OrdinalIgnoreCase)) return "Ritual";
            if (iconId.Contains("Essence", StringComparison.OrdinalIgnoreCase)) return "Essence";
            if (iconId.Contains("Strongbox", StringComparison.OrdinalIgnoreCase)) return "Strongbox";
            if (iconId.Contains("Harvest", StringComparison.OrdinalIgnoreCase)) return "Harvest";
            if (iconId.Contains("Expedition", StringComparison.OrdinalIgnoreCase)) return "Expedition";
            if (iconId.Contains("Legion", StringComparison.OrdinalIgnoreCase)) return "Legion";
            if (iconId.Contains("Blight", StringComparison.OrdinalIgnoreCase)) return "Blight";
            if (iconId.Contains("Ultimatum", StringComparison.OrdinalIgnoreCase)) return "Ultimatum";
            if (iconId.Contains("Heist", StringComparison.OrdinalIgnoreCase) || iconId.Contains("Sumggler", StringComparison.OrdinalIgnoreCase)) return "Heist";
            if (iconId.Contains("Betrayal", StringComparison.OrdinalIgnoreCase)) return "Betrayal";
            if (iconId.Contains("Delirium", StringComparison.OrdinalIgnoreCase)) return "Delirium";
            if (iconId.Contains("Labyrinth", StringComparison.OrdinalIgnoreCase)) return "Lab";
            if (iconId.Contains("Quest", StringComparison.OrdinalIgnoreCase)) return "Quest";
            if (iconId.Contains("OreType", StringComparison.OrdinalIgnoreCase)) return "Ore";
            return fallback;
        }

        private void LaunchPathfindingTask(
            MapHackPath.WalkGrid grid,
            MapTarget[] targetsSnapshot,
            float playerGx,
            float playerGy,
            float playerWz)
        {
            CancellationTokenSource jobCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
            _pathJobCts = jobCts;
            CancellationToken ct = jobCts.Token;
            string expectedArea = grid.AreaId;
            int expectedGeneration = _pathGeneration;

            long jobStart = Stopwatch.GetTimestamp();
            // No token on Task.Run: a job cancelled before it starts must still reach the finally block that
            // clears _pathJobRunning; the body below observes the token at every expensive step instead.
            _ = Task.Run(() =>
            {
                try
                {
                    if (ct.IsCancellationRequested) return;

                    var results = new MapHackPath.TracePath[targetsSnapshot.Length];
                    for (int i = 0; i < targetsSnapshot.Length; i++)
                    {
                        if (ct.IsCancellationRequested) return;
                        ref readonly MapTarget t = ref targetsSnapshot[i];
                        // Linear Z interpolation along the route keeps background worker 100% off native game threads.
                        float startGx = playerGx, startGy = playerGy, startZ = playerWz;
                        float goalGx = t.Gx, goalGy = t.Gy, goalZ = t.Wz;
                        float totalDist = MathF.Max(1f, MathF.Sqrt((goalGx - startGx) * (goalGx - startGx) + (goalGy - startGy) * (goalGy - startGy)));

                        results[i] = _astar.ComputePath(
                            grid,
                            t.Kind,
                            t.Label,
                            startGx, startGy, startZ,
                            goalGx, goalGy, goalZ,
                            (x, y) =>
                            {
                                float d = MathF.Sqrt((x - startGx) * (x - startGx) + (y - startGy) * (y - startGy));
                                float frac = Math.Clamp(d / totalDist, 0f, 1f);
                                return startZ + (goalZ - startZ) * frac;
                            },
                            ct);
                    }

                    if (!ct.IsCancellationRequested
                        && Volatile.Read(ref _pathGeneration) == expectedGeneration
                        && string.Equals(_areaId, expectedArea, StringComparison.Ordinal))
                    {
                        _tracePaths = results;
                    }
                }
                catch
                {
                    // Background pathfinder must never fault the process.
                }
                finally
                {
                    MapHackPerf.Record(MapHackPerfStage.PathTask, jobStart);
                    if (ReferenceEquals(_pathJobCts, jobCts)) _pathJobCts = null;
                    jobCts.Dispose();
                    Volatile.Write(ref _pathJobRunning, 0);
                }
            });
        }

        private void DrawSettingsWindow(IOverlayDraw ui)
        {
            if (_disposed || !_settingsWindowOpen) return;
            ui.SetNextWindowSize(420f, 520f, OverlayCond.FirstUseEver);
            if (ui.BeginWindow("LE.trade MapHack", ref _settingsWindowOpen))
            {
                DrawSettingsContent(ui);
            }
            ui.EndWindow();
        }

        private void DrawSettingsContent(IOverlayDraw ui)
        {
            SettingsSnapshot s = _settings;

            bool mapHack = s.MapHack;
            if (ui.Checkbox($"Enable MapHack ({s.Hotkey})", ref mapHack))
            {
                _context.Settings.SetRawValue("mapHack", mapHack);
                ReloadSettings();
                SyncServerSubscription(force: false);
            }

            ui.SeparatorText("Overlay Layers");
            ui.BeginDisabled(!mapHack);

            bool hideOnNativeUi = s.HideOnNativeUi;
            if (ui.Checkbox("Hide While Native UI Is Open", ref hideOnNativeUi))
            {
                _context.Settings.SetRawValue("hideOnNativeUi", hideOnNativeUi);
                ReloadSettings();
                SyncServerSubscription(force: false);
            }

            float mapOpacity = s.MapOpacity;
            if (ui.SliderFloat("Map Opacity", ref mapOpacity, MinMapOpacity, 100f, "%.0f%%"))
            {
                mapOpacity = Math.Clamp(mapOpacity, MinMapOpacity, 100f);
                _context.Settings.SetRawValue("mapOpacity", mapOpacity);
                ReloadSettings();
            }

            bool reveal = s.Reveal;
            if (ui.Checkbox("Map Outline Reveal (Marching Squares)", ref reveal))
            {
                _context.Settings.SetRawValue("reveal", reveal);
                ReloadSettings();
            }

            bool traceLines = s.TraceLines;
            if (ui.Checkbox("A* Trace Lines & Target Icons", ref traceLines))
            {
                _context.Settings.SetRawValue("traceLines", traceLines);
                ReloadSettings();
                SyncServerSubscription(force: false);
            }

            if (traceLines)
            {
                ui.Indent(16f);
                byte mask = s.TraceTargetMask;
                bool maskChanged = false;
                for (int i = 0; i < TargetOptions.Length; i++)
                {
                    var (kind, _, label) = TargetOptions[i];
                    bool enabled = (mask & (1 << (int)kind)) != 0;
                    if (ui.Checkbox(label, ref enabled))
                    {
                        if (enabled) mask |= (byte)(1 << (int)kind);
                        else mask &= (byte)~(1 << (int)kind);
                        maskChanged = true;
                    }
                }
                if (maskChanged)
                {
                    var chosen = new List<string>(TargetOptions.Length);
                    for (int i = 0; i < TargetOptions.Length; i++)
                    {
                        if ((mask & (1 << (int)TargetOptions[i].Kind)) != 0) chosen.Add(TargetOptions[i].Key);
                    }
                    _context.Settings.SetRawValue("traceTargets", chosen);
                    ReloadSettings();
                    SyncServerSubscription(force: false);
                }
                ui.Unindent(16f);
            }

            ui.SeparatorText("Monsters & Packs");

            bool mobDisplay = s.MobDisplay;
            if (ui.Checkbox("Hostile Monster Icons (cap 300)", ref mobDisplay))
            {
                _context.Settings.SetRawValue("mobDisplay", mobDisplay);
                ReloadSettings();
                SyncServerSubscription(force: false);
            }

            bool mobPacks = s.MobPacks;
            if (ui.Checkbox("Monster Pack Boxes (30-cell, cap 40)", ref mobPacks))
            {
                _context.Settings.SetRawValue("mobPacks", mobPacks);
                ReloadSettings();
                SyncServerSubscription(force: false);
            }

            int rarityIdx = Math.Clamp((int)s.MobMinRarity, 0, RarityChoices.Length - 1);
            ui.SetNextItemWidth(160f);
            if (ui.Combo("Min Rarity", ref rarityIdx, RarityLabels))
            {
                _context.Settings.SetRawValue("mobMinRarity", RarityChoices[rarityIdx]);
                ReloadSettings();
            }

            ui.SeparatorText("Loot");

            bool redStarLoot = s.RedStarLoot;
            if (ui.Checkbox("Red Star Items (from your item filter)", ref redStarLoot))
            {
                _context.Settings.SetRawValue("redStarLoot", redStarLoot);
                ReloadSettings();
            }

            ui.SeparatorText("Large Overlay Map (Tab)");
            bool forceLargeMap = s.ForceLargeMap;
            if (ui.Checkbox("Force Large Map Overlay Mode", ref forceLargeMap))
            {
                _context.Settings.SetRawValue("forceLargeMap", forceLargeMap);
                ReloadSettings();
            }
            ui.SetNextItemWidth(180f);
            float largeMapZoom = s.LargeMapZoom;
            if (ui.SliderFloat("Large Map Zoom", ref largeMapZoom, MinLargeMapZoom, MaxLargeMapZoom, "%.2fx"))
            {
                largeMapZoom = Math.Clamp(largeMapZoom, MinLargeMapZoom, MaxLargeMapZoom);
                _largeMapZoom = largeMapZoom;
                _context.Settings.SetRawValue("largeMapZoom", largeMapZoom);
                ReloadSettings();
            }

            ui.EndDisabled();

            ui.SeparatorText("Hotkey & Diagnostics");
            ui.SetNextItemWidth(110f);
            OverlayInputTextResult hkRes = ui.InputText("Toggle Key", ref _hotkeyInput, "F9", 16, OverlayInputTextFlags.EnterReturnsTrue);
            ui.SameLine();
            if (hkRes.Submitted || ui.SmallButton("Apply"))
            {
                ParseVirtualKey(_hotkeyInput, out string normalized);
                _hotkeyInput = normalized;
                _context.Settings.SetRawValue("hotkey", normalized);
                ReloadSettings();
            }

            bool hasServerSnap;
            int serverMobCount = 0;
            lock (_serverGate)
            {
                hasServerSnap = _serverSnapshot is not null && Environment.TickCount64 - _serverSnapshotAtMs <= ServerSnapshotStaleMs;
                serverMobCount = _serverSnapshot?.Mobs.Count ?? 0;
            }

            string modeStr = _largeMapOpen ? "Large Map" : "World View";
            string p2Str = hasServerSnap ? $"active ({serverMobCount} mobs)" : (_serverSubscribed ? "waiting" : "off");
            ui.TextDisabled($"Area: {(_areaId.Length > 0 ? _areaId : "-")} | Mode: {modeStr} | Phase 2: {p2Str}");
            ui.TextDisabled(FormattableString.Invariant(
                $"Render: {_drawMsLast:0.00} ms (avg {_drawMsAvg:0.00} ms, peak {_drawMsPeak:0.00} ms) | FPS: {_lastOverlayFps:0.0}"));
            ui.TextDisabled($"Contours: {_contours.Length} | Targets: {_targets.Length} | Mobs: {_mobs.Length} | Packs: {_packs.Length}");
            string starCodes = _redStarCodes is null ? "not calibrated" : string.Join("/", _redStarCodes);
            ui.TextDisabled($"Red Star loot: {_loot.Length} | filter codes: {starCodes}");
        }

        private string HandleStatusAction(string? _)
        {
            SettingsSnapshot s = _settings;
            bool p2Active;
            int p2Count;
            lock (_serverGate)
            {
                p2Active = _serverSnapshot is not null && Environment.TickCount64 - _serverSnapshotAtMs <= ServerSnapshotStaleMs;
                p2Count = _serverSnapshot?.Mobs.Count ?? 0;
            }
            MapHackPath.TracePath[] currentPaths = _tracePaths;
            int doorPaths = 0;
            int closedDoorPaths = 0;
            for (int i = 0; i < currentPaths.Length; i++)
            {
                if (currentPaths[i].ClosedDoorCount <= 0) continue;
                doorPaths++;
                closedDoorPaths += currentPaths[i].ClosedDoorCount;
            }

            using var ms = new MemoryStream(256);
            using (var w = new Utf8JsonWriter(ms))
            {
                w.WriteStartObject();
                w.WriteBoolean("enabled", s.MapHack);
                w.WriteString("areaId", _areaId);
                w.WriteNumber("tileHash", _areaTileHash);
                w.WriteString("mode", _largeMapOpen ? "large_map" : "world");
                w.WriteBoolean("forceLargeMap", s.ForceLargeMap);
                w.WriteNumber("largeMapZoom", Math.Round(s.LargeMapZoom, 2));
                w.WriteString("hotkey", s.Hotkey);
                w.WriteNumber("contours", _contours.Length);
                w.WriteNumber("targets", _targets.Length);
                w.WriteNumber("paths", _tracePaths.Length);
                w.WriteNumber("mobs", _mobs.Length);
                w.WriteNumber("packs", _packs.Length);
                w.WriteNumber("redStarLoot", _loot.Length);
                w.WriteBoolean("phase2Active", p2Active);
                w.WriteNumber("phase2Mobs", p2Count);
                w.WriteNumber("drawMsLast", Math.Round(_drawMsLast, 3));
                w.WriteNumber("drawMsAvg", Math.Round(_drawMsAvg, 3));
                w.WriteNumber("drawMsPeak", Math.Round(_drawMsPeak, 3));
            w.WriteNumber("fps", Math.Round(_lastOverlayFps, 1));
            w.WriteBoolean("hiddenByNativeUi", _nativeUiHidden);
            w.WriteString("nativeUiPanel", _nativeUiBlockingPanel.ToString());
            w.WriteBoolean("hideOnNativeUi", s.HideOnNativeUi);
            w.WriteNumber("mapOpacity", Math.Round(s.MapOpacity, 1));
            w.WriteBoolean("serverSubscribed", _serverSubscribed);
            w.WriteBoolean("pathJobRunning", Volatile.Read(ref _pathJobRunning) != 0);
            w.WriteBoolean("pathDirty", _pathDirty);
            w.WriteNumber("pathGeneration", Volatile.Read(ref _pathGeneration));
            w.WriteNumber("mobRefreshMs", _mobRefreshIntervalMs);
            w.WriteNumber("targetRefreshMs", _targetRefreshIntervalMs);
            w.WriteNumber("lootRefreshMs", _lootRefreshIntervalMs);
            w.WriteBoolean("terrainReady", _walkGrid is not null);
            w.WriteBoolean("terrainBuildRunning", Volatile.Read(ref _terrainJobRunning) != 0);
            w.WriteBoolean("terrainHeightPending", _heightFillContours is not null);
            w.WriteNumber("doorHints", _doorHints.Length);
            w.WriteNumber("doorGates", _walkGrid?.DoorGates.Length ?? 0);
            w.WriteNumber("doorPaths", doorPaths);
            w.WriteNumber("closedDoorPaths", closedDoorPaths);
            w.WriteNumber("heightCache", _heightCache.Count);
            w.WriteEndObject();
            }
            return Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);
        }

        private string HandlePerfAction(string? requestJson)
        {
            string cmd = (requestJson ?? string.Empty).Trim();
            if (cmd.StartsWith("{", StringComparison.Ordinal))
            {
                try
                {
                    using JsonDocument doc = JsonDocument.Parse(cmd);
                    if (doc.RootElement.TryGetProperty("cmd", out JsonElement el) && el.ValueKind == JsonValueKind.String)
                    {
                        cmd = el.GetString() ?? string.Empty;
                    }
                }
                catch { }
            }

            if (string.Equals(cmd, "reset", StringComparison.OrdinalIgnoreCase))
            {
                MapHackPerf.Reset();
                return "{\"ok\":true}";
            }

            using var ms = new MemoryStream(4096);
            using (var w = new Utf8JsonWriter(ms))
            {
                w.WriteStartObject();
                w.WriteString("action", "maphack_perf");
                w.WritePropertyName("report");
                MapHackPerf.WriteReport(w);
                w.WriteEndObject();
            }
            return Encoding.UTF8.GetString(ms.GetBuffer(), 0, (int)ms.Length);
        }

        private static byte ToRarityByte(ItemRarity rarity) => rarity switch
        {
            ItemRarity.Magic => 1,
            ItemRarity.Rare => 2,
            ItemRarity.Unique => 3,
            _ => 0,
        };

        private static SettingsSnapshot CloneSettings(SettingsSnapshot src) => new()
        {
            MapHack = src.MapHack,
            Reveal = src.Reveal,
            TraceLines = src.TraceLines,
            TraceTargetMask = src.TraceTargetMask,
            MobDisplay = src.MobDisplay,
            MobPacks = src.MobPacks,
            MobMinRarity = src.MobMinRarity,
            RedStarLoot = src.RedStarLoot,
            HideOnNativeUi = src.HideOnNativeUi,
            MapOpacity = src.MapOpacity,
            ForceLargeMap = src.ForceLargeMap,
            LargeMapZoom = src.LargeMapZoom,
            Hotkey = src.Hotkey,
            HotkeyVk = src.HotkeyVk,
        };

        private static bool ReadBool(IReadOnlyDictionary<string, object?> raw, string key, bool defaultValue)
        {
            if (!TryGetCaseInsensitive(raw, key, out object? val) || val is null) return defaultValue;
            return val switch
            {
                bool b => b,
                JsonElement je when je.ValueKind is JsonValueKind.True or JsonValueKind.False => je.GetBoolean(),
                string str when bool.TryParse(str, out bool parsed) => parsed,
                int i => i != 0,
                long l => l != 0,
                _ => defaultValue,
            };
        }

        private static string ReadString(IReadOnlyDictionary<string, object?> raw, string key, string defaultValue)
        {
            if (!TryGetCaseInsensitive(raw, key, out object? val) || val is null) return defaultValue;
            return val switch
            {
                string str when !string.IsNullOrWhiteSpace(str) => str.Trim(),
                JsonElement je when je.ValueKind == JsonValueKind.String => je.GetString()?.Trim() ?? defaultValue,
                _ => val.ToString()?.Trim() ?? defaultValue,
            };
        }

        private static float ReadFloat(
            IReadOnlyDictionary<string, object?> raw,
            string key,
            float defaultValue,
            float min,
            float max)
        {
            if (!TryGetCaseInsensitive(raw, key, out object? val) || val is null) return defaultValue;

            double parsed;
            if (val is JsonElement je)
            {
                if (je.ValueKind == JsonValueKind.Number && je.TryGetDouble(out double number)) parsed = number;
                else if (je.ValueKind == JsonValueKind.String
                    && double.TryParse(je.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out double textNumber))
                {
                    parsed = textNumber;
                }
                else return defaultValue;
            }
            else
            {
                parsed = val switch
                {
                    float f => f,
                    double d => d,
                    decimal m => (double)m,
                    int i => i,
                    long l => l,
                    short s => s,
                    byte b => b,
                    string str when double.TryParse(str, NumberStyles.Float, CultureInfo.InvariantCulture, out double textNumber) => textNumber,
                    _ => double.NaN,
                };
            }

            float value = (float)parsed;
            return float.IsFinite(value) ? Math.Clamp(value, min, max) : defaultValue;
        }

        private static byte ReadTargetMask(IReadOnlyDictionary<string, object?> raw, string key)
        {
            if (!TryGetCaseInsensitive(raw, key, out object? val) || val is null)
            {
                return SettingsSnapshot.AllTargetsMask;
            }

            byte mask = 0;
            bool parsedAny = false;

            if (val is JsonElement je)
            {
                if (je.ValueKind == JsonValueKind.Array)
                {
                    parsedAny = true;
                    foreach (JsonElement item in je.EnumerateArray())
                    {
                        if (item.ValueKind == JsonValueKind.String) AddTargetName(item.GetString(), ref mask);
                    }
                }
                else if (je.ValueKind == JsonValueKind.String)
                {
                    parsedAny = true;
                    foreach (string part in (je.GetString() ?? string.Empty).Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                    {
                        AddTargetName(part, ref mask);
                    }
                }
            }
            else if (val is string str)
            {
                parsedAny = true;
                foreach (string part in str.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
                {
                    AddTargetName(part, ref mask);
                }
            }
            else if (val is IEnumerable enumerable)
            {
                parsedAny = true;
                foreach (object? item in enumerable)
                {
                    AddTargetName(item?.ToString(), ref mask);
                }
            }

            return parsedAny ? mask : SettingsSnapshot.AllTargetsMask;
        }

        private static void AddTargetName(string? name, ref byte mask)
        {
            if (string.IsNullOrWhiteSpace(name)) return;
            switch (name.Trim().ToLowerInvariant())
            {
                case "waypoint": mask |= 1 << (int)MapTargetKind.Waypoint; break;
                case "checkpoint": mask |= 1 << (int)MapTargetKind.Checkpoint; break;
                case "exit": mask |= 1 << (int)MapTargetKind.Exit; break;
                case "objective": mask |= 1 << (int)MapTargetKind.Objective; break;
                case "boss": mask |= 1 << (int)MapTargetKind.Boss; break;
            }
        }

        private static byte ParseRarity(string rarity) => rarity.Trim().ToLowerInvariant() switch
        {
            "magic" => 1,
            "rare" => 2,
            "unique" => 3,
            _ => 0,
        };

        private static bool TryGetCaseInsensitive(IReadOnlyDictionary<string, object?> raw, string key, out object? value)
        {
            if (raw.TryGetValue(key, out value)) return true;
            foreach (KeyValuePair<string, object?> kv in raw)
            {
                if (string.Equals(kv.Key, key, StringComparison.OrdinalIgnoreCase))
                {
                    value = kv.Value;
                    return true;
                }
            }
            value = null;
            return false;
        }

        internal static ushort ParseVirtualKey(string? text, out string normalized)
        {
            if (string.IsNullOrWhiteSpace(text))
            {
                normalized = "F9";
                return 0x78;
            }

            string t = text.Trim().ToUpperInvariant();
            if (t.StartsWith("F", StringComparison.Ordinal)
                && int.TryParse(t.AsSpan(1), NumberStyles.Integer, CultureInfo.InvariantCulture, out int fn)
                && fn >= 1 && fn <= 24)
            {
                normalized = $"F{fn}";
                return (ushort)(0x6F + fn);
            }

            if (t.Length == 1 && ((t[0] >= 'A' && t[0] <= 'Z') || (t[0] >= '0' && t[0] <= '9')))
            {
                normalized = t;
                return t[0];
            }

            switch (t)
            {
                case "INSERT" or "INS": normalized = "Insert"; return 0x2D;
                case "DELETE" or "DEL": normalized = "Delete"; return 0x2E;
                case "HOME": normalized = "Home"; return 0x24;
                case "END": normalized = "End"; return 0x23;
                case "PAGEUP" or "PGUP": normalized = "PageUp"; return 0x21;
                case "PAGEDOWN" or "PGDN": normalized = "PageDown"; return 0x22;
                case "TAB": normalized = "Tab"; return 0x09;
                case "PAUSE": normalized = "Pause"; return 0x13;
                case "SCROLL" or "SCROLLLOCK": normalized = "ScrollLock"; return 0x91;
                case "~" or "`" or "OEM3": normalized = "Oem3"; return 0xC0;
            }

            if (t.StartsWith("NUM", StringComparison.Ordinal)
                && int.TryParse(t.AsSpan(3), NumberStyles.Integer, CultureInfo.InvariantCulture, out int num)
                && num >= 0 && num <= 9)
            {
                normalized = $"Num{num}";
                return (ushort)(0x60 + num);
            }

            if (t.StartsWith("0X", StringComparison.Ordinal)
                && ushort.TryParse(t.AsSpan(2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out ushort hex)
                && hex > 0)
            {
                normalized = $"0x{hex:X2}";
                return hex;
            }

            normalized = "F9";
            return 0x78;
        }
    }
}
