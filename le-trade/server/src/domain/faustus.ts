// Faustus's Currency Exchange at the 3.29 economy (data/ninja/<league>-exchange.json, from poe.ninja's Allflame history):
// the rates file LocalExile's exchange reads (ExchangeRateStore.Publish, the format of the liveeconomy mod), for the
// League Clock's day. The bridge mod fetches it from /api/le/exchange-rates and publishes it in place of live rates.
//
//  - Price: the item's chaos price on that league day (log-linear between days), times a per-league roll within ±10%
//    (a fixed offset per item plus a slow weekly drift, from the league seed): no two leagues trade at the exact same
//    prices, and none is far from what Allflame paid.
//  - Availability: an item is only traded from the first day it really traded in Allflame (2% of its usual volume), and
//    a thin market only in some hours (chance = volume / 25% of its usual volume; 50+ pieces an hour: every hour): no
//    Mirror on day 1 or 2, one in about half the hours of day 3, every hour from day 4 (when ~70 an hour traded).
//    LocalExile offers at least one of an item per price step and hour, so presence, not volume, is what keeps rare
//    things rare.
//  - Volume (spread, how much an hour can trade): poe.ninja's chaos per hour on that day x 168, over Hours = 168, as
//    liveeconomy's weekly volume. Estimated items (never on poe.ninja's exchange) trade thin: 10% spread, a few hours a day.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { normalOf } from './league.ts'

export interface ExchangeItem {
  name: string; cat: string; sub: string; src: 'ninja' | 'dump' | 'estimate'; league: boolean; standard: boolean
  price: (number | null)[]; volume: number[]; median: number
}
export interface ExchangeData { league: string; start: string; days: number; divine: number[]; items: Record<string, ExchangeItem> }

const file = join(DATA_DIR, 'ninja', `${(process.env.LE_NINJA_LEAGUE ?? 'allflame').toLowerCase()}-exchange.json`)
export const exchangeData: ExchangeData | null = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as ExchangeData) : null

export const CHAOS = 'Metadata/Items/Currency/CurrencyRerollRare'
/** How far the league roll moves a price: ±10%. */
export const ROLL = 0.1
/** Below this share of its usual volume an item is not traded yet (its first days in Allflame). */
const AVAILABLE_SHARE = 0.02
/** At this share of its usual volume an item is on offer every hour; below it, in that share of hours. */
const FULL_SHARE = 0.25
/** Pieces traded an hour from which an item is on offer every hour. */
const BUSY_PIECES = 50
/** Estimated items: first league day, and the share of hours they are on offer. */
const ESTIMATE_FROM_DAY = 2, ESTIMATE_PRESENCE = 0.35

const clampDay = (d: number, data: ExchangeData) => Math.max(0, Math.min(d, data.days - 1))
/** A per-day series at a fractional day: log-linear between two known days, null before the first. */
function at(series: (number | null)[], day: number): number | null {
  const lo = Math.floor(day), hi = Math.min(lo + 1, series.length - 1), f = day - lo
  const a = series[lo], b = series[hi]
  if (a == null || !(a > 0)) return null
  if (b == null || !(b > 0) || f === 0) return a
  return Math.exp(Math.log(a) * (1 - f) + Math.log(b) * f)
}
const linear = (series: number[], day: number) => {
  const lo = Math.floor(day), hi = Math.min(lo + 1, series.length - 1), f = day - lo
  return (series[lo] ?? 0) * (1 - f) + (series[hi] ?? 0) * f
}

/** The key whose roll an item shares: a currency shard moves with its orb, so 20 shards stay one orb. */
const rollKey = (id: string, item: ExchangeItem) => (item.sub === 'Currency Shards' ? id.replace(/Shard$/, '') : id)
/** The league's price factor of an item on a day, within 1 ± ROLL: 60% a fixed offset, 40% a drift between weekly knots. */
export function rollFactor(seed: number, id: string, day: number): number {
  if (id === CHAOS) return 1
  const fixed = Math.tanh(normalOf(seed, 'fx|' + id))
  const k = Math.floor(day / 7), f = day / 7 - k
  const drift = Math.tanh(normalOf(seed, `fx|${id}|${k}`)) * (1 - f) + Math.tanh(normalOf(seed, `fx|${id}|${k + 1}`)) * f
  return 1 + ROLL * (0.6 * fixed + 0.4 * drift)
}

/** The rolled chaos price of an item on a fractional league day, or null when it is not traded yet. */
export function exchangeChaos(id: string, day: number, seed: number, data = exchangeData): number | null {
  const item = data?.items[id]
  if (!data || !item) return null
  if (id === CHAOS) return 1
  const p = at(item.price, clampDay(day, data))
  return p == null ? null : p * rollFactor(seed, rollKey(id, item), day)
}

/** How likely the item is on offer in an hour of that day (0: not traded yet). A market of many pieces an hour is always
 *  there (Divines on day 1: ~1,400 an hour, though only 4% of their later volume); a thin one by its share of volume. */
export function presence(item: ExchangeItem, day: number, data: ExchangeData): number {
  if (item.src !== 'ninja') return day >= ESTIMATE_FROM_DAY ? ESTIMATE_PRESENCE : 0
  if (!(item.median > 0)) return 0
  const d = clampDay(day, data), volume = linear(item.volume, d), share = volume / item.median
  if (share < AVAILABLE_SHARE) return 0
  const price = at(item.price, d)
  if (price && volume / price >= BUSY_PIECES) return 1
  return Math.min(1, share / FULL_SHARE)
}

/** A uniform number in [0, 1) for (seed, item, hour): the same hour always shows the same stock. */
function uniform(seed: number, id: string, hour: number): number {
  let h = 0x811c9dc5 ^ seed ^ Math.imul(hour, 0x9e3779b1)
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

const round = (v: number) => (v > 0 ? Number(v.toPrecision(4)) : 0)

/** LocalExile's rates file (GameServer.Core.Trade.ExchangeRates, web JSON): chaos price, weekly volume and recent history per item. */
export interface RatesFile {
  sourceHour: number; current: string; hours: number
  leagues: Record<string, Record<string, { chaos: number; volume: number; history?: number[][] }>>
}

/**
 * The exchange's rates at a time. `dayAt` maps a time to its league day (the League Clock), `seed` is the league's.
 * Items on offer this hour carry their price, volume and the changes of their price over the last `historyHours`
 * (orders placed while away catch up along it).
 */
export function buildRates(now: number, dayAt: (t: number) => number, seed: number, opts: { historyHours?: number; data?: ExchangeData | null } = {}): RatesFile | null {
  const data = opts.data === undefined ? exchangeData : opts.data
  if (!data) return null
  const hour = Math.floor(now / 3_600_000), day = dayAt(now)
  const historyHours = opts.historyHours ?? 24
  const league: RatesFile['leagues'][string] = {}, standard: RatesFile['leagues'][string] = {}
  for (const [id, item] of Object.entries(data.items)) {
    const chaos = exchangeChaos(id, day, seed, data)
    if (chaos == null) continue
    const pr = id === CHAOS ? 1 : presence(item, day, data)
    if (pr <= 0 || (pr < 1 && uniform(seed, id, hour) >= pr)) continue
    const hourly = item.src === 'ninja' ? linear(item.volume, clampDay(day, data)) : item.median
    const entry: { chaos: number; volume: number; history?: number[][] } = { chaos: round(chaos), volume: round(Math.max(hourly, 1) * 168) }
    if (id !== CHAOS && historyHours > 0) {
      const changes: number[][] = []
      for (let h = hour - historyHours; h < hour; h++) {
        const v = exchangeChaos(id, dayAt(h * 3_600_000), seed, data)
        const r = v == null ? 0 : round(v)
        if (changes.length ? changes[changes.length - 1][1] !== r : r !== 0) changes.push([h, r])
      }
      if (changes.length) entry.history = changes
    }
    if (item.league) league[id] = entry
    if (item.standard) standard[id] = entry
  }
  return { sourceHour: hour * 3600, current: data.league, hours: 168, leagues: { Standard: standard, [data.league]: league } }
}
