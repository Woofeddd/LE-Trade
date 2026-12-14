// Faustus's Currency Exchange at the 3.29 economy (data/ninja/<league>-exchange.json, from poe.ninja's Allflame history):
// the rates file LocalExile's exchange reads (ExchangeRateStore.Publish, the format of the liveeconomy mod), for the
// League Clock's day. The bridge mod fetches it from /api/le/exchange-rates and publishes it in place of live rates.
//
//  - Price: the item's chaos price on that league day (log-linear between days), times a per-league roll within ±10%
//    (a fixed offset per item plus a slow weekly drift, from the league seed): no two leagues trade at the exact same
//    prices, and none is far from what Allflame paid.
//  - Availability: every item, every hour, from the first hour of the league (a lively exchange from day one, not after
//    a week). Days before Allflame's first trade take that first price.
//  - Launch premium: on day 0 every price is LAUNCH_PREMIUM times its poe.ninja price, falling to the poe.ninja run by
//    day LAUNCH_DAYS ((1 - day/LAUNCH_DAYS)^2: x3 at the start, ~x1.9 on day 1, ~x1.2 on day 2). Scarcity at launch
//    shows in the price, not in empty shelves. The Chaos Orb stays 1.
//  - Volume (spread, how much an hour can trade): poe.ninja's chaos per hour on that day x 168, over Hours = 168, as
//    liveeconomy's weekly volume, at least THIN_SHARE of its usual volume (days before it traded: thin, wide spread).
//    Estimated items (never on poe.ninja's exchange) trade at their estimated volume.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { supply } from './data.ts'
import { launchPremium, normalOf } from './league.ts'

export interface ExchangeItem {
  name: string; cat: string; sub: string; src: 'ninja' | 'dump' | 'estimate'; league: boolean; standard: boolean
  price: (number | null)[]; volume: number[]; median: number
}
export interface ExchangeData { league: string; start: string; days: number; divine: number[]; items: Record<string, ExchangeItem> }

const file = join(DATA_DIR, 'ninja', 'allflame-exchange.json')
export const exchangeData: ExchangeData | null = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as ExchangeData) : null

export const CHAOS = 'Metadata/Items/Currency/CurrencyRerollRare'
/** How far the league roll moves a price: ±10%. */
export const ROLL = 0.1
/** Price factor at the first hour of the league, and the league day by which it has fallen back to 1 (supply.json launch). */
export const LAUNCH_PREMIUM = supply.launch.premium, LAUNCH_DAYS = supply.launch.days
export { launchPremium }
/** Least volume an item trades at, as a share of its usual volume (before it traded in Allflame, or in a quiet spell). */
const THIN_SHARE = 0.1

const clampDay = (d: number, data: ExchangeData) => Math.max(0, Math.min(d, data.days - 1))
/** A price series with every day filled: days before the first known price take it, gaps the last one before. */
const filled = new WeakMap<(number | null)[], number[]>()
function filledSeries(series: (number | null)[]): number[] | null {
  let s = filled.get(series)
  if (s) return s
  const first = series.find(v => v != null && v > 0)
  if (first == null) return null
  let last = first
  s = series.map(v => (v != null && v > 0 ? (last = v) : last))
  filled.set(series, s)
  return s
}
/** A per-day series at a fractional day: log-linear between two days. */
function at(series: number[], day: number): number {
  const lo = Math.floor(day), hi = Math.min(lo + 1, series.length - 1), f = day - lo
  return f === 0 ? series[lo] : Math.exp(Math.log(series[lo]) * (1 - f) + Math.log(series[hi]) * f)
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

/** The rolled chaos price of an item on a fractional league day (launch premium included); null for an item without
 *  any price. */
export function exchangeChaos(id: string, day: number, seed: number, data = exchangeData): number | null {
  const item = data?.items[id]
  if (!data || !item) return null
  if (id === CHAOS) return 1
  const series = filledSeries(item.price)
  return series ? at(series, clampDay(day, data)) * launchPremium(day) * rollFactor(seed, rollKey(id, item), day) : null
}

/** poe.ninja's chaos price of an exchange item on a fractional league day, without the league roll and the launch
 *  premium (Cost-to-Recreate prices its crafting currency with it); null for an item without any price. */
export function ninjaExchangeChaos(item: ExchangeItem, day: number, data = exchangeData): number | null {
  if (!data) return null
  const series = filledSeries(item.price)
  return series ? at(series, clampDay(day, data)) : null
}

/** Chaos an hour the item trades at on that day: poe.ninja's, at least THIN_SHARE of its usual volume. */
export function hourlyVolume(item: ExchangeItem, day: number, data: ExchangeData): number {
  if (item.src !== 'ninja') return Math.max(item.median, 1)
  return Math.max(linear(item.volume, clampDay(day, data)), THIN_SHARE * item.median, 1)
}

const round = (v: number) => (v > 0 ? Number(v.toPrecision(4)) : 0)

/** LocalExile's rates file (GameServer.Core.Trade.ExchangeRates, web JSON): chaos price, weekly volume and recent history per item. */
export interface RatesFile {
  sourceHour: number; current: string; hours: number
  leagues: Record<string, Record<string, { chaos: number; volume: number; history?: number[][] }>>
}

/**
 * The exchange's rates at a time. `dayAt` maps a time to its league day (the League Clock), `seed` is the league's.
 * Every item is on offer; each carries its price, volume and the changes of their price over the last `historyHours`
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
    const entry: { chaos: number; volume: number; history?: number[][] } = { chaos: round(chaos), volume: round(hourlyVolume(item, day, data) * 168) }
    if (id !== CHAOS && historyHours > 0) {
      const changes: number[][] = []
      for (let h = hour - historyHours; h < hour; h++) {
        const v = exchangeChaos(id, dayAt(h * 3_600_000), seed, data)
        const r = v == null ? 0 : round(v)
        if (changes.length ? changes[changes.length - 1][1] !== r : r !== 0) changes.push([h, r])
      }
      if (changes.length) entry.history = changes
    }
    // Both lists hold every item: LocalExile (0.8.0-beta on) trades one a list leaves out at its own fixed baseline price.
    league[id] = standard[id] = entry
  }
  return { sourceHour: hour * 3600, current: data.league, hours: 168, leagues: { Standard: standard, [data.league]: league } }
}
