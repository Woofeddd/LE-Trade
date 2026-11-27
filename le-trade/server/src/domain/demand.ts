// Listing sales: how long until a simulated buyer takes a listing, as in a real league (selling.json, phases.json).
// Buyers arrive in proportion to the league's players (league.ts: Steam concurrency of Allflame, bent by the league roll). A buyer
// takes an item when it is an upgrade for them (its Fair Value clears their gear bar, which rises as the league gears
// up) and they can pay for it (their wealth grows over the league). Both are log-normal across buyers, so cheap items
// stop selling once the league is geared and expensive ones wait for the few rich buyers early on.
// mean wait = baseMinutes / (players * upgradeShare * affordShare * strongBonus) * priceFactor(asking / Fair Value)
import { selling } from './data.ts'
import type { Phase } from './types.ts'
import { league } from './league.ts'

/** Standard normal CDF (Abramowitz-Stegun 7.1.26, |error| < 1.5e-7). */
export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2)
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2)
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2
}

/** Share of buyers for whom an item of this Fair Value is an upgrade at this phase. */
export function upgradeShare(fairChaos: number, phase: Phase, unique = false): number {
  const bar = phase.buyerBarChaos * (unique ? selling.uniqueBarFactor : 1)
  return normalCdf(Math.log(Math.max(fairChaos, 0.01) / bar) / selling.barSigma)
}

/** Share of buyers who can pay this price at this phase. */
export function affordShare(priceChaos: number, phase: Phase): number {
  return 1 - normalCdf(Math.log(Math.max(priceChaos, 0.01) / phase.buyerWealthChaos) / selling.wealthSigma)
}

/** Over Fair Value the wait grows fast (k), under it shrinks more slowly (kBelow). */
const priceFactor = (r: number) => Math.exp((r < 1 ? selling.kBelow : selling.k) * (r - 1))

/** Mean minutes until a buyer takes the listing; Infinity when no buyer is expected (it would only expire). */
export function expectedSaleMinutes(fairChaos: number, priceChaos: number, phase: Phase, opts: { strong?: boolean; unique?: boolean } = {}): number {
  const rate = league().players(phase.leagueDay) * upgradeShare(fairChaos, phase, opts.unique) * affordShare(priceChaos, phase) * (opts.strong ? selling.gradeADemandBonus : 1)
  const minutes = Math.max(selling.minMinutes, selling.baseMinutes / Math.max(rate, 1e-12) * priceFactor(priceChaos / Math.max(fairChaos, 0.01)))
  return minutes > selling.maxMinutes ? Infinity : minutes
}
