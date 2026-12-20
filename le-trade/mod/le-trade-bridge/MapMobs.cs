using System.Buffers;
using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using GameServer.Core.Protocol.Instance;
using GameServer.Modding;

namespace LeTrade.Bridge;

/// <summary>
/// Phase 2 server-side hostile monster broadcaster for the LE.trade MapHack client overlay.
/// Uses LocalExile's built-in <see cref="Client.OnRuleset"/> / <see cref="IClientChannel.SendRuleset"/>
/// (<c>0x02CA</c> / <c>0x02C9</c> slot <c>0xA0</c>) with LECE <c>NMOD</c> framing; no packets for unsubscribed players.
/// shortcut: the NMOD envelope is written by hand (LECE 1.8.1, protocol 1) because LocalExile mods have no LECE server SDK;
/// check it on every LECE update, and switch to LECE's server bridge API once LocalExile ships it (0.9.1-beta only answers
/// the handshake itself, LeceHandshake).
/// </summary>
sealed class MapMobs : IDisposable
{
    private const uint EnvelopeMagic = 0x4E4D4F44u; // "NMOD"
    private const ushort ProtocolVersion = 1;

    private const string ChannelName = "le-trade-bridge";
    private const string SubscribeMessageType = "MapMobsSubscribe";
    private const string SnapshotMessageType = "MapMobsSnapshot";

    private const long BroadcastIntervalMs = 1000;
    private const int MaxPayloadJsonBytes = 56_000; // Safe margin under PoE's 65,535 B ruleset packet limit.

    private sealed class SubscriptionState
    {
        public long LastSentMs;
        public string LastAreaId = string.Empty;
        public int LastSentCount = -1;
    }

    private readonly IModContext _mod;
    private readonly List<IDisposable> _hooks = [];
    private readonly ConcurrentDictionary<Player, SubscriptionState> _subscribers = new();
    private long _sequence;
    private volatile bool _disposed;

    public MapMobs(IModContext mod)
    {
        _mod = mod;
        string id = mod.Manifest.Id;
        _hooks.Add(Client.OnRuleset(id, Client.DefaultRulesetId, OnRuleset));
        _hooks.Add(GameEvents.AreaTick.Add(id, GameEvents.Always(Tick)));
        _hooks.Add(GameEvents.PlayerLeaving.Add(id, OnPlayerLeaving));
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _subscribers.Clear();
        for (int i = _hooks.Count - 1; i >= 0; i--)
        {
            try { _hooks[i].Dispose(); } catch { }
        }
        _hooks.Clear();
    }

    private Task OnPlayerLeaving(Player player, string reason)
    {
        _ = reason;
        _subscribers.TryRemove(player, out _);
        return Task.CompletedTask;
    }

    private async Task<bool> OnRuleset(IClientChannel channel, ReadOnlyMemory<byte> payload)
    {
        if (_disposed || !TryDecodeEnvelope(payload.Span, out string envChannel, out string messageType, out string json))
        {
            return false;
        }

        // The LECE client works without a ServerHandshake (LECE ClientHostRuntime only re-sends its ClientHandshake, backing
        // off to every 10 s): never answer it, so a real LECE server bridge stays the only one that does.
        if (!string.Equals(envChannel, ChannelName, StringComparison.Ordinal)
            || !string.Equals(messageType, SubscribeMessageType, StringComparison.Ordinal))
        {
            return false;
        }

        bool enabled = ParseEnabledFlag(json);
        Player player = channel.Player;
        if (enabled)
        {
            var state = _subscribers.GetOrAdd(player, static _ => new SubscriptionState());
            state.LastSentMs = 0; // Trigger immediate snapshot on next tick.
            state.LastSentCount = -1;
        }
        else
        {
            _subscribers.TryRemove(player, out _);
        }

        return true;
    }

    private async Task Tick(Player player, double dt)
    {
        _ = dt;
        if (_disposed || !_subscribers.TryGetValue(player, out SubscriptionState? state))
        {
            return;
        }

        if (player.Closed || !player.HasClient || player.LeavingArea)
        {
            _subscribers.TryRemove(player, out _);
            return;
        }

        if (player.Paused) return;

        long nowMs = Environment.TickCount64;
        string areaId = player.Layout.Id ?? string.Empty;
        bool areaChanged = !string.Equals(areaId, state.LastAreaId, StringComparison.Ordinal);
        if (!areaChanged && nowMs - state.LastSentMs < BroadcastIntervalMs)
        {
            return;
        }

        // Collect all alive hostile monsters across BOTH awake (Area.Monsters) and dormant/distant (Area.DormantMonsters).
        double simNow = player.Clock.Elapsed.TotalSeconds;
        // Through MonsterEmerge.Buried, not the field: LocalExile main changed the field's type (DormantMonsterTable), so
        // a direct read fails to load there (MissingFieldException); Buried has the same signature on 0.9.1-beta and main.
        var dormant = MonsterEmerge.Buried(player);
        var mobs = new List<(uint Id, int X, int Y, byte Rarity, string? VarietyId)>(
            player.Area.Monsters.Count + dormant.Count);

        CollectHostileMonsters(player.Area.Monsters.Values, simNow, mobs);
        if (dormant.Count > 0)
        {
            CollectHostileMonsters(dormant.Values, simNow, mobs);
        }

        // Skip redundant empty snapshots in towns/hideouts/cleared maps after sending one empty clear snapshot.
        if (!areaChanged && mobs.Count == 0 && state.LastSentCount == 0)
        {
            state.LastSentMs = nowMs;
            return;
        }

        state.LastSentMs = nowMs;
        state.LastAreaId = areaId;
        state.LastSentCount = mobs.Count;

        // Prioritize Unique -> Rare -> Magic -> Normal so if a huge map ever approaches the 56 KB frame cap,
        // high-rarity monsters are always preserved.
        if (mobs.Count > 1)
        {
            mobs.Sort(static (a, b) => b.Rarity.CompareTo(a.Rarity));
        }

        string json = SerializeSnapshotJson(areaId, mobs);
        byte[] frame = EncodeEnvelope(ChannelName, SnapshotMessageType, json, Interlocked.Increment(ref _sequence));
        try
        {
            var client = Client.For(player);
            if (!client.Connected)
            {
                _subscribers.TryRemove(player, out _);
                return;
            }
            await client.SendRuleset(Client.DefaultRulesetId, frame, log: null).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or InvalidOperationException)
        {
            _subscribers.TryRemove(player, out _);
            _mod.Log($"map-mobs: stopped broadcast for disconnected client ({ex.Message})");
        }
    }

    private static void CollectHostileMonsters(
        IEnumerable<SpawnedMonster> source,
        double simNow,
        List<(uint Id, int X, int Y, byte Rarity, string? VarietyId)> into)
    {
        foreach (SpawnedMonster m in source)
        {
            if (m.Dead || m.Life == 0 || !m.Hostile || m.WorldHidden) continue;
            if (m.AlliedMinion || m.AlliedFighter || m.IsAlliedCompanion) continue;
            var pos = m.Walk.Position(simNow);
            byte rarity = (byte)m.Rarity;
            // Include VarietyId for Unique monsters (used for Boss identification on client); omit for lower tiers to keep payload compact.
            string? varietyId = rarity >= (byte)MonsterRarity.Unique ? m.Variety?.Id : null;
            into.Add((m.ObjectId, pos.X, pos.Y, rarity, varietyId));
        }
    }

    private static string SerializeSnapshotJson(
        string areaId,
        List<(uint Id, int X, int Y, byte Rarity, string? VarietyId)> mobs)
    {
        var buffer = new ArrayBufferWriter<byte>(Math.Min(MaxPayloadJsonBytes + 512, 128 + mobs.Count * 44));
        using (var w = new Utf8JsonWriter(buffer))
        {
            w.WriteStartObject();
            w.WriteString("areaId", areaId);
            w.WriteStartArray("mobs");
            for (int i = 0; i < mobs.Count; i++)
            {
                var m = mobs[i];
                w.WriteStartObject();
                w.WriteNumber("id", m.Id);
                w.WriteNumber("x", m.X);
                w.WriteNumber("y", m.Y);
                w.WriteNumber("rarity", m.Rarity);
                if (!string.IsNullOrEmpty(m.VarietyId))
                {
                    w.WriteString("varietyId", m.VarietyId);
                }
                w.WriteEndObject();

                // Stop cleanly before hitting PoE's 65,535-byte ruleset packet limit.
                if (w.BytesCommitted + w.BytesPending >= MaxPayloadJsonBytes)
                {
                    break;
                }
            }
            w.WriteEndArray();
            w.WriteEndObject();
        }
        return Encoding.UTF8.GetString(buffer.WrittenSpan);
    }

    private static bool ParseEnabledFlag(string json)
    {
        try
        {
            using JsonDocument doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return false;
            if (doc.RootElement.TryGetProperty("enabled", out JsonElement el)
                && el.ValueKind is JsonValueKind.True or JsonValueKind.False)
            {
                return el.GetBoolean();
            }
            if (doc.RootElement.TryGetProperty("Enabled", out JsonElement el2)
                && el2.ValueKind is JsonValueKind.True or JsonValueKind.False)
            {
                return el2.GetBoolean();
            }
        }
        catch (JsonException) { }
        return false;
    }

    private static byte[] EncodeEnvelope(string channel, string messageType, string payloadJson, long sequence)
    {
        byte[] channelBytes = Encoding.UTF8.GetBytes(channel);
        byte[] typeBytes = Encoding.UTF8.GetBytes(messageType);
        byte[] payloadBytes = Encoding.UTF8.GetBytes(payloadJson);

        int total = 4 + 2 + 2 + channelBytes.Length + 2 + typeBytes.Length + 4 + payloadBytes.Length + 8;
        byte[] buffer = new byte[total];
        Span<byte> span = buffer;
        int offset = 0;

        BinaryPrimitives.WriteUInt32BigEndian(span.Slice(offset, 4), EnvelopeMagic);
        offset += 4;
        BinaryPrimitives.WriteUInt16BigEndian(span.Slice(offset, 2), ProtocolVersion);
        offset += 2;
        BinaryPrimitives.WriteUInt16BigEndian(span.Slice(offset, 2), checked((ushort)channelBytes.Length));
        offset += 2;
        channelBytes.CopyTo(span.Slice(offset, channelBytes.Length));
        offset += channelBytes.Length;
        BinaryPrimitives.WriteUInt16BigEndian(span.Slice(offset, 2), checked((ushort)typeBytes.Length));
        offset += 2;
        typeBytes.CopyTo(span.Slice(offset, typeBytes.Length));
        offset += typeBytes.Length;
        BinaryPrimitives.WriteUInt32BigEndian(span.Slice(offset, 4), (uint)payloadBytes.Length);
        offset += 4;
        payloadBytes.CopyTo(span.Slice(offset, payloadBytes.Length));
        offset += payloadBytes.Length;
        BinaryPrimitives.WriteInt64BigEndian(span.Slice(offset, 8), sequence);
        return buffer;
    }

    private static bool TryDecodeEnvelope(
        ReadOnlySpan<byte> frame,
        out string channel,
        out string messageType,
        out string payloadJson)
    {
        channel = string.Empty;
        messageType = string.Empty;
        payloadJson = string.Empty;
        if (frame.Length < 22) return false;

        int offset = 0;
        if (BinaryPrimitives.ReadUInt32BigEndian(frame.Slice(offset, 4)) != EnvelopeMagic) return false;
        offset += 4;
        // Skip protocol version (2 bytes).
        offset += 2;

        ushort channelLen = BinaryPrimitives.ReadUInt16BigEndian(frame.Slice(offset, 2));
        offset += 2;
        if (offset + channelLen + 2 > frame.Length) return false;
        channel = Encoding.UTF8.GetString(frame.Slice(offset, channelLen));
        offset += channelLen;

        ushort typeLen = BinaryPrimitives.ReadUInt16BigEndian(frame.Slice(offset, 2));
        offset += 2;
        if (offset + typeLen + 4 > frame.Length) return false;
        messageType = Encoding.UTF8.GetString(frame.Slice(offset, typeLen));
        offset += typeLen;

        uint payloadLen = BinaryPrimitives.ReadUInt32BigEndian(frame.Slice(offset, 4));
        offset += 4;
        if (payloadLen > int.MaxValue || offset + (long)payloadLen + 8 > frame.Length) return false;
        payloadJson = Encoding.UTF8.GetString(frame.Slice(offset, (int)payloadLen));
        return true;
    }
}
