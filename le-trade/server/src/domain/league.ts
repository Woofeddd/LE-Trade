// The offline league (supply.json): how far the league has played, which items exist yet and in what numbers, and a
// per-league roll so no two offline leagues are the same.
//  - Players over the league follow the Steam concurrency of Allflame (playerCurve, relative to launch week); the
//    roll's retention bends the decline (players^retention).
//  - Endgame player-days = players summed from the end of the campaign (campaignDays) to the league day: how much has
//    been farmed so far.
//  - A unique has turned up with 1 - exp(-endgame days * drop weight * luck / uniqueRefWeight), never before poe.ninja
//    first listed it (shifted per league), but every unique is on sale from day 0 at least with launch.uniqueFloor:
//    before poe.ninja listed it, at launchPremium times its first price. Gems likewise: every variant from day 0.
//    Uniques poe.ninja never listed in the league are not on the market.
//  - The roll: per unique / gem a price factor (meta) and a supply factor (luck), per category a price factor, and a
//    first-seen shift. Everything is derived from the league seed, so a league replays the same until it is rerolled.
import { supply } from './data.ts'
import { normalCdf } from './demand.ts'
import { ninja } from './ninja.ts'
import type { Rng } from './rng.ts'

/** Deterministic standard-normal sample for (seed, key): FNV-1a hash into mulberry32, Box-Muller. */
export function normalOf(seed: number, key: string): number {
  let h = 0x811c9dc5 ^ seed
  for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  const next = () => { h = (h + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 15), h | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const u = 1 - next(), v = next()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** Players relative to launch week at a (fractional) league day: the Steam curve, linear between its points. */
export function curvePlayers(day: number): number {
  const pts = supply.playerCurve
  if (day <= pts[0][0]) return pts[0][1]
  for (let i = 1; i < pts.length; i++) if (day <= pts[i][0]) {
    const [d0, p0] = pts[i - 1], [d1, p1] = pts[i]
    return p0 + (p1 - p0) * (day - d0) / (d1 - d0)
  }
  return pts[pts.length - 1][1]
}

/** Launch premium (supply.json launch): `premium` at day 0, falling to 1 by `end` (at most launch.days). */
export function launchPremium(day: number, end = supply.launch.days): number {
  const e = Math.min(end, supply.launch.days)
  return day >= e || e <= 0 ? 1 : 1 + (supply.launch.premium - 1) * (1 - Math.max(0, day) / e) ** 2
}

/** First league day poe.ninja lists each unique (any variant). */
/** Uniques LocalExile has no mods for yet: a bought one would be blank in the game. */
const NOT_SOLD = new Set(['Replica Paradoxica'])
const firstSeen = new Map<string, number>()
for (const u of ninja?.uniques ?? []) {
  const d = u.prices.findIndex(p => p != null)
  if (d >= 0 && d < (firstSeen.get(u.name) ?? Infinity)) firstSeen.set(u.name, d)
}

export class League {
  /** > 1: players leave faster than in Allflame; < 1: the league holds them better. */
  readonly retention: number
  constructor(readonly seed: number) {
    const [lo, hi] = supply.roll.retention
    this.retention = lo + (hi - lo) * normalCdf(normalOf(seed, 'retention'))
  }

  /** Players relative to launch week at a league day. */
  players(day: number): number {
    const p = curvePlayers(day)
    return p >= 1 ? p : Math.pow(p, this.retention)
  }

  /** Endgame player-days up to a league day (0 during the campaign). */
  endgameDays(day: number): number {
    const hit = this.endgame.get(day)
    if (hit !== undefined) return hit
    let sum = 0
    for (let t = supply.campaignDays; t < day; t += 0.25) sum += this.players(t) * Math.min(0.25, day - t)
    this.endgame.set(day, sum)
    return sum
  }
  private endgame = new Map<number, number>()
  private available = new Map<string, number>()

  /** Meta: price factor of a unique / gem (by name) this league. */
  priceFactor(name: string): number { return Math.exp(supply.roll.priceSigma * normalOf(this.seed, 'price|' + name)) }
  /** Luck: how many of a unique / gem were found compared with Allflame. */
  supplyFactor(name: string): number { return Math.exp(supply.roll.supplySigma * normalOf(this.seed, 'supply|' + name)) }
  /** Meta: price level of rares of a category (top-level, e.g. "armour") this league. */
  categoryFactor(category: string | undefined): number {
    return Math.exp(supply.roll.categorySigma * normalOf(this.seed, 'cat|' + (category ?? '').split('.')[0]))
  }
  /** League day an item (poe.ninja first listing) shows up this league. */
  firstDay(name: string, ninjaDay: number): number { return ninjaDay * Math.exp(supply.roll.firstSeenSigma * normalOf(this.seed, 'first|' + name)) }

  /** Chance a unique has turned up by this league day: the drop model, at least launch.uniqueFloor from day 0 (a lively
   *  market from the first hour; launchPremium makes the early ones dear). 0 if poe.ninja never listed it. */
  uniqueAvailability(name: string, weight: number | null | undefined, day: number): number {
    const key = `${name}|${day}`
    let a = this.available.get(key)
    if (a === undefined) {
      const seen = NOT_SOLD.has(name) ? undefined : firstSeen.get(name)
      const dropped = seen === undefined || day < this.firstDay(name, seen) ? 0
        : 1 - Math.exp(-this.endgameDays(day) * (weight ?? 0.01) * this.supplyFactor(name) / supply.uniqueRefWeight)
      a = seen === undefined ? 0 : Math.max(dropped, supply.launch.uniqueFloor)
      this.available.set(key, a)
    }
    return a
  }

  /** Price factor of a unique on sale before poe.ninja first listed it this league: launchPremium up to that day. */
  uniquePremium(name: string, day: number): number {
    const seen = firstSeen.get(name)
    return seen === undefined ? 1 : launchPremium(day, this.firstDay(name, seen))
  }

  /** Price factor of a gem variant poe.ninja first listed on `ninjaDay` (every variant is on sale from day 0). */
  gemPremium(name: string, variant: string, ninjaDay: number, day: number): number {
    return launchPremium(day, this.firstDay(`${name}|${variant}`, ninjaDay))
  }
}

/** The running league (set by the Market; valuation and generation read it). */
let current = new League(1)
export const league = () => current
export function setLeague(l: League): void { current = l }

/** Poisson sample (Knuth; fine for the small means used here). */
export function poisson(rng: Rng, mean: number): number {
  if (mean <= 0) return 0
  const limit = Math.exp(-Math.min(mean, 30))
  let k = 0, p = 1
  do { k++; p *= rng.next() } while (p > limit)
  return k - 1
}
