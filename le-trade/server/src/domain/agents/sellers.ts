// Seller Types (ADR 0008): how simulated sellers price generated Offers and lower unsold ones (sellers.json).
import { sellerTable, type SellerTypeDef } from '../data.ts'
import type { Rng } from '../rng.ts'
import type { Item } from '../types.ts'
import { atDay } from './curve.ts'

let types: SellerTypeDef[] = sellerTable.types
export const sellerTypes = (): readonly SellerTypeDef[] => types
/** Replaces the Seller Types (tests, simulation, later Content Packs). */
export function setSellerTypes(defs: SellerTypeDef[]): void { types = defs }
export const sellerType = (id: string | undefined): SellerTypeDef | undefined => types.find(t => t.id === id)

export function pickSeller(rng: Rng, day: number): SellerTypeDef {
  return rng.weighted(types, t => atDay(t.share, day)) ?? types[0]
}

/** Asking price factor on Fair Value; uniques and gems have a known price, so sellers stray less. */
export function askingFactor(rng: Rng, t: SellerTypeDef, item: Item): number {
  const known = item.rarity === 'unique' || item.rarity === 'gem'
  const f = t.factor.mu * rng.logNormal(t.factor.sigma * (known ? sellerTable.knownMarketSigma : 1))
  // Upper cap (sellers.json factor.max / maxNormal for white bases): a 5x clueless ask is noise on live, but in a
  // local market a 25 Div white bow at the top of a sorted search reads as a bug (Neon 2026-12-02 0725).
  const max = item.rarity === 'normal' ? t.factor.maxNormal ?? t.factor.max : t.factor.max
  return max !== undefined ? Math.min(max, f) : f
}

/** Demand-aware asking (sellers.json demandPricing): (reference / expected minutes at Fair Value)^elasticity, clamped.
 *  The reference is what a typical item takes on this market right now (`marketMinutes`, when the Market tracks it),
 *  else refMinutes: items that sell faster than usual are asked higher, slower ones lower; never selling: the lower clamp. */
export function demandMarkup(expectedMinutesAtFair: number, marketMinutes?: number): number {
  const d = sellerTable.demandPricing
  if (!d) return 1
  const ref = d.relative && marketMinutes ? marketMinutes : d.refMinutes
  const x = Number.isFinite(expectedMinutesAtFair) ? Math.pow(ref / Math.max(expectedMinutesAtFair, 1e-6), d.elasticity) : 0
  return Math.min(d.clamp[1], Math.max(d.clamp[0], x))
}

/** The lowered asking price after an unsold wait, or undefined when this seller keeps the price. */
export function repricedChaos(t: SellerTypeDef | undefined, priceChaos: number, fairChaos: number): number | undefined {
  if (!t?.reprice) return undefined
  const next = Math.max(fairChaos * t.reprice.floor, priceChaos * (1 - t.reprice.step))
  return next < priceChaos - 0.5 ? next : undefined
}
