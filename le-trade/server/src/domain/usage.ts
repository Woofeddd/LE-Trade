// Build usage (data/build-demand.json, scripts/import-build-demand.ts from the pobarchives 3.29 Allflame scrape): how
// often real builds wear an item's mods, its base and, for uniques, the item itself. It drives (1) rare prices (C2R build
// demand and slot buyers, valuation-c2r.ts), (2) which bases count as top bases (mod-profile.ts), (3) how fast every item
// sells (agents/buyers.ts saleUse) and (4) a capped price lift on worn uniques while they are scarce (valuation.ts).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { baseByName, catalogMods } from './catalog.ts'
import { valuation as V } from './data.ts'
import type { Item } from './types.ts'

export const buildDemand = JSON.parse(readFileSync(join(DATA_DIR, 'build-demand.json'), 'utf8')) as {
  builds: number
  slots: Record<string, { ref: number; items?: number; stats: Record<string, { share: number }> }>
  bases?: Record<string, { items: number; bases: Record<string, number> }>
  uniques: Record<string, { builds: number; archetypes: Record<string, number> }>
}
const U = { rateExp: 0.5, rateMin: 0.5, rateMax: 2, topBaseShare: 0.05, uniqueFullShare: 0.05, uniqueLift: 0.3, startDays: 7, ...V.usage }

/** Uniques the scraped builds wear: builds wearing each, by archetype, and the number of builds (Price Lab). */
export const buildUniques = () => ({ builds: buildDemand.builds, uniques: buildDemand.uniques })
/** Build-demand tables an item can sell into: its weapon category (weapon.wand) when builds wear enough of them, else
 *  its slot, plus that table per build archetype (minion|weapon.wand) where one exists. */
export function buildKeysOf(item: Item): string[] {
  const base = item.category && buildDemand.slots[item.category] ? item.category : item.slot as string
  return [base, ...Object.keys(buildDemand.slots).filter(k => k.endsWith('|' + base))]
}
/** Item score in a table: mean of its 3 most worn mods' shares (fewer mods count as 0). */
export const buildScore = (key: string, modIds: string[]) => modIds.map(id => buildShareOf(key, id) ?? 0).sort((a, b) => b - a).slice(0, 3).reduce((a, x) => a + x, 0) / 3
/** Share of the builds' rares under this key (buildKeysOf) wearing the mod's stat (the best of its lines); null: no build data. */
export function buildShareOf(key: string, modId: string): number | null {
  const s = buildDemand.slots[key]
  if (!s) return null
  let best = 0
  for (const l of catalogMods.get(modId)?.lines ?? []) for (const t of l.trade) if (t) best = Math.max(best, s.stats['explicit' + t.slice(t.indexOf('.'))]?.share ?? 0)
  return best
}

/** Share of the worn rares of the base's category on this base; null: builds wear too few rares of the category to tell. */
export function baseShare(baseType: string): number | null {
  const t = buildDemand.bases?.[baseByName.get(baseType)?.category ?? '']
  return t ? t.bases[baseType] ?? 0 : null
}
/** Top bases by usage: at least topBaseShare of the category's worn rares (Two-Stone Ring 16 %, Stygian Vise 38 %). */
export const wornTopBases = (): { categories: Set<string>; bases: Set<string> } => ({
  categories: new Set(Object.keys(buildDemand.bases ?? {})),
  bases: new Set(Object.values(buildDemand.bases ?? {}).flatMap(t => Object.entries(t.bases).filter(([, s]) => s >= U.topBaseShare).map(([b]) => b))),
})

const uniqueBuilds = new Map<string, number>()
for (const [name, u] of Object.entries(buildDemand.uniques)) { const n = name.replace(/^Foulborn /, ''); uniqueBuilds.set(n, (uniqueBuilds.get(n) ?? 0) + u.builds) }
/** Share of the scraped builds wearing this unique (a Foulborn copy counts with its unique). */
export const uniqueShare = (name: string): number => (uniqueBuilds.get(name.replace(/^Foulborn /, '')) ?? 0) / buildDemand.builds
// A typical worn unique: the median share among uniques any build wears (about 5 of 2283 builds).
const shares = [...uniqueBuilds.values()].map(n => n / buildDemand.builds).sort((a, b) => a - b)
const uniqueRef = shares[Math.floor(shares.length / 2)] ?? 0.002

/** How much builds use the item against a typical worn one of its kind (1 = typical, 0 = no build wears it); null: no
 *  build data for this kind (gems, maps, jewels, flasks, thin weapon classes). Rares by their mods, normal and magic
 *  items (crafting bases) by their base, uniques by themselves. */
export function usageOf(item: Item): number | null {
  if (item.rarity === 'unique') return uniqueShare(item.name) / uniqueRef
  if (item.rarity === 'normal' || item.rarity === 'magic') { const s = baseShare(item.baseType); return s == null ? null : s / U.topBaseShare }
  if (item.rarity !== 'rare' || !item.mods?.length) return null
  const ids = item.mods.map(m => m.id)
  let best: number | null = null
  for (const key of buildKeysOf(item)) { const ref = buildDemand.slots[key]?.ref; if (ref) best = Math.max(best ?? 0, buildScore(key, ids) / ref) }
  return best
}
/** Sale-rate factor from usage: usage^rateExp within [rateMin, rateMax]; an item no build wears still sells (rateMin). */
export function saleUse(item: Item): number {
  const u = usageOf(item)
  return u == null ? 1 : Math.min(U.rateMax, Math.max(U.rateMin, Math.pow(u, U.rateExp)))
}
/** Price lift on a worn unique while it is scarce: 1 + uniqueLift x worn (share / uniqueFullShare, at most 1) x scarcity,
 *  scarcity = the larger of the league start (1 at day 0, 0 from startDays) and the chance it has not turned up yet
 *  (availability, league.ts). At most 1 + uniqueLift, and 1 once the league is geared and the unique is common. */
export function uniqueUsePremium(name: string, availability: number, day: number): number {
  const worn = Math.min(1, uniqueShare(name) / U.uniqueFullShare)
  const scarcity = Math.max(1 - Math.max(0, day) / U.startDays, 1 - availability, 0)
  return 1 + U.uniqueLift * worn * Math.min(1, scarcity)
}
