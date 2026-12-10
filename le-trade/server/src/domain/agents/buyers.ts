// Buyer Types (ADR 0008): agent-based demand. Buyers of each type arrive as a Poisson process (rate over the League Day);
// a buyer looks at an item in proportion to the type's affinity for it, needs it as an upgrade (log-normal bar), can
// afford it (log-normal wealth) and buys when the asking price is at most their Willingness to Pay (Fair Value x a
// log-normal factor). Competing Poisson processes add up, so an Offer's sale is one exponential wait at the summed rate
// and the buyer is the type drawn in proportion to its rate: O(types) per Offer, no per-agent loop.
// New types are JSON entries (buyers.json); extra affinity rules register with registerBuyerStrategy (Content Packs later).
import { buyerTable, selling, type BuyerTypeDef } from '../data.ts'
import { affordShare, normalCdf, upgradeShare } from '../demand.ts'
import { league } from '../league.ts'
import { catalogUniques } from '../catalog.ts'
import type { Rng } from '../rng.ts'
import type { Item, Phase } from '../types.ts'
import { atDay } from './curve.ts'
import { saleUse } from '../usage.ts'
import { divineChaosAt } from '../rates.ts'
import { itemTags, RARE_UNIQUE_WEIGHT, type ItemTags } from './tags.ts'

/** Extra affinity rule of a Buyer Type: multiplies its tag affinity. */
export type BuyerStrategy = (item: Item, tags: ItemTags, phase: Phase) => number
const strategies = new Map<string, BuyerStrategy>()
export function registerBuyerStrategy(name: string, fn: BuyerStrategy): void { strategies.set(name, fn) }

// Meta-Follower: this league's meta (league.ts roll on top of poe.ninja prices) draws more buyers to an item.
registerBuyerStrategy('meta', item => league().priceFactor(item.name))
// Collector: the rarer the unique, the more collectors want it.
const uWeight = new Map(catalogUniques.map(u => [u.name, u.weight]))
registerBuyerStrategy('collector', item => {
  const w = uWeight.get(item.name)
  return w == null ? 2 : Math.min(3, Math.sqrt(RARE_UNIQUE_WEIGHT / Math.max(w, 1e-6)))
})

// Flipper: only buys what others would buy back soon at Fair Value (resale rate of the other types x resaleMinutes,
// at most 1), so unwanted items are not flipped just because they are cheap.
registerBuyerStrategy('resale', (item, _tags, phase) => {
  const fair = fairOf.get(item)
  if (fair === undefined) return 1
  let rate = 0
  for (const t of types) if (t.strategy !== 'resale') rate += typeRate(t, item, fair, fair, phase)
  return Math.min(1, rate * (buyerTable.resaleMinutes ?? 240))
})
/** Fair Value of the item being rated (set by buyerRates, read by the resale strategy). */
const fairOf = new WeakMap<Item, number>()

let types: BuyerTypeDef[] = buyerTable.types
let baseRate = buyerTable.baseRatePerMinute
export const buyerTypes = (): readonly BuyerTypeDef[] => types
/** Replaces the Buyer Types (tests, simulation). */
export function setBuyerTypes(defs: BuyerTypeDef[], rate = baseRate): void { types = defs; baseRate = rate }
/** Adds or overrides Buyer Types by id (later: Content Packs). */
export function addBuyerTypes(defs: BuyerTypeDef[]): void { types = [...types.filter(t => !defs.some(d => d.id === t.id)), ...defs] }

/** Arrival share of a type at a league day (0 before its fromDay). */
export const shareAt = (t: BuyerTypeDef, day: number): number => (t.fromDay !== undefined && day < t.fromDay ? 0 : atDay(t.share, day))

/** How much of this type's attention an item gets (0: not of interest, 1: neutral). */
export function affinity(t: BuyerTypeDef, item: Item, tags: ItemTags, phase: Phase): number {
  if (t.require?.some(x => !tags.all.has(x))) return 0
  if (t.requireAny?.length && !t.requireAny.some(x => tags.all.has(x))) return 0
  if (t.exclude?.some(x => tags.all.has(x))) return 0
  let a = 1
  const w = t.tagWeights
  if (w) {
    for (const x of tags.item) if (w[x] !== undefined) a *= w[x]
    if (tags.mods.length) {
      // Each mod counts with its best-liked tag; the item gets the mean over its mods.
      let sum = 0
      for (const m of tags.mods) { let best = 1; for (const x of m) if (w[x] !== undefined && w[x] > best) best = w[x]; sum += best }
      a *= sum / tags.mods.length
    }
  }
  if (t.strategy) a *= strategies.get(t.strategy)?.(item, tags, phase) ?? 1
  return a
}

/** Share of a type's buyers whose Willingness to Pay reaches the price. */
export const wtpShare = (t: BuyerTypeDef, priceChaos: number, fairChaos: number): number =>
  1 - normalCdf(Math.log(Math.max(priceChaos, 0.01) / (Math.max(fairChaos, 0.01) * t.wtp.mu)) / t.wtp.sigma)

/** Purchase rate (per minute) of each Buyer Type for an item at an asking price, in buyerTypes() order. */
export function buyerRates(item: Item, priceChaos: number, fairChaos: number, phase: Phase): number[] {
  fairOf.set(item, fairChaos)
  return types.map(t => typeRate(t, item, priceChaos, fairChaos, phase))
}

/** Extra demand on an item from outside the Buyer Types (market events, events.ts): multiplies every type's rate. */
let demandHook: (item: Item) => number = () => 1
export function setDemandHook(fn: ((item: Item) => number) | null): void { demandHook = fn ?? (() => 1) }

/** Purchase rate (per minute) of one Buyer Type. */
function typeRate(t: BuyerTypeDef, item: Item, priceChaos: number, fairChaos: number, phase: Phase): number {
  const day = phase.leagueDay, share = shareAt(t, day)
  if (share <= 0) return 0
  const w = wtpShare(t, priceChaos, fairChaos)
  if (w <= 1e-9) return 0 // cheap test first: most types would not pay this price anyway
  const aff = affinity(t, item, itemTags(item), phase)
  if (aff <= 0) return 0
  const known = item.rarity === 'unique' || item.rarity === 'gem'
  const up = t.upgradeBar == null ? 1
    : upgradeShare(fairChaos, { ...phase, buyerBarChaos: phase.buyerBarChaos * t.upgradeBar * (known ? selling.uniqueBarFactor : 1) })
  const afford = affordShare(priceChaos, { ...phase, buyerWealthChaos: phase.buyerWealthChaos * t.wealth })
  return baseRate * league().players(day) * share * (t.activity ?? 1) * aff * up * afford * w * demandHook(item) * (t.usage === false ? 1 : useOf(item))
}

// How much real builds use the item (usage.ts): more buyers for what many builds wear, fewer (never none) for the rest.
const useCache = new WeakMap<Item, number>()
function useOf(item: Item): number {
  let u = useCache.get(item)
  if (u === undefined) { u = saleUse(item); useCache.set(item, u) }
  return u
}

const meanOf = (total: number) => Math.max(selling.minMinutes, 1 / Math.max(total, 1e-12))

/** Mean minutes until some buyer takes the item; Infinity when none is expected (it would only expire). */
export function expectedMinutes(item: Item, priceChaos: number, fairChaos: number, phase: Phase): number {
  const m = meanOf(buyerRates(item, priceChaos, fairChaos, phase).reduce((a, b) => a + b, 0))
  return m > selling.maxMinutes ? Infinity : m
}

/** Which Buyer Type takes the item at this price (drawn in proportion to the rates); '?' if none would. */
export function pickBuyer(rng: Rng, item: Item, priceChaos: number, fairChaos: number, phase: Phase): string {
  const rates = buyerRates(item, priceChaos, fairChaos, phase), total = rates.reduce((a, b) => a + b, 0)
  if (!(total > 0)) return '?'
  let r = rng.next() * total, i = 0
  while (i < rates.length - 1 && (r -= rates[i]) > 0) i++
  return types[i].id
}

/** Draws when a buyer takes the item and of which Buyer Type; undefined when none is expected. */
export function sampleSale(rng: Rng, item: Item, priceChaos: number, fairChaos: number, phase: Phase): { waitMs: number; buyer: string } | undefined {
  const rates = buyerRates(item, priceChaos, fairChaos, phase)
  const total = rates.reduce((a, b) => a + b, 0), mean = meanOf(total)
  if (mean > selling.maxMinutes) return undefined
  let r = rng.next() * total, i = 0
  while (i < rates.length - 1 && (r -= rates[i]) > 0) i++
  return { waitMs: rng.exp(mean) * 60_000, buyer: types[i].id }
}

// ---- Player Listings (selling.json player, rewrite/RESEARCH-SELLING-C2R.md): a session scale of their own ----
// The Market Stock keeps the buyer rates above (offers stay 1-48 h, so there is something to browse). A player's own
// Listing sells on a session scale instead: fairly priced within a play session, overpriced late or never, and with an
// Erlang-2 wait (half the variance of the exponential, no near-zero waits) so an overprice is never sniped by luck.

/** Wait factor by r = asking price / Fair Value: a snipe below snipeBelow, gentle up to steepFrom, steep past it. */
export function playerPriceFactor(r: number): number {
  const P = selling.player
  if (r <= P.snipeBelow) return P.snipeFactor
  if (r < 1) return Math.exp(P.kBelow * (r - 1))
  if (r <= P.steepFrom) return Math.exp(P.k * (r - 1))
  return Math.exp(P.k * (P.steepFrom - 1) + P.kSteep * (r - P.steepFrom))
}

/** Mean minutes until a simulated buyer takes a player's Listing; Infinity when none would (it waits for a reprice). */
export function playerMinutes(item: Item, priceChaos: number, fairChaos: number, phase: Phase): number {
  const P = selling.player, day = phase.leagueDay
  const fair = Math.max(fairChaos, 0.01), r = priceChaos / fair
  const fairDiv = fair / divineChaosAt(day)
  let m = P.baseMinutes * Math.pow(1 + fairDiv, P.divExp) * playerPriceFactor(r)
  m /= atDay(P.activity, day) * Math.pow(useOf(item), P.demandExp) * demandHook(item)
  if (day <= P.earlyDays && fairDiv > P.earlyAboveDiv) m *= P.earlyFactor
  // Anti-junk: below the league's gear bar nobody needs it; it goes slowly at Fair Value and not at all above it.
  if (fair < phase.buyerBarChaos) { if (r > 1) return Infinity; m *= P.junkFactor }
  m = Math.max(selling.minMinutes, m)
  return m > P.maxMeanMinutes ? Infinity : m
}

/** Draws the wait of a player's Listing (Erlang-2 around playerMinutes); undefined when no buyer is expected. */
export function samplePlayerSale(rng: Rng, item: Item, priceChaos: number, fairChaos: number, phase: Phase): number | undefined {
  const m = playerMinutes(item, priceChaos, fairChaos, phase)
  return Number.isFinite(m) ? ((rng.exp(m) + rng.exp(m)) / 2) * 60_000 : undefined
}
