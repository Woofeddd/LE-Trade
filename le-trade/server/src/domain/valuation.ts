// Fair Value of an item in chaos at a League Phase.
// Normal, magic and rare items: Cost-to-Recreate (valuation-c2r.ts, items/craft-db.json). Uniques: real poe.ninja price at the phase's league day.
// Gems: poe.ninja price of their variant.
import { valuation as V } from './data.ts'
import { basePriceAt, findUnique, forbiddenPriceAt, linksPriced, smoothedAt, uniquePriceAt } from './ninja.ts'
import { gemPriceAt } from './gems.ts'
import { mapPrice } from './maps.ts'
import { miscPrice } from './misc.ts'
import { league } from './league.ts'
import { catalogMods, catalogUniques, uniqueByName } from './catalog.ts'
import type { Item, Phase } from './types.ts'
import { curation, valueWithReasons } from './reasons.ts'
import { estimateCostToRecreate, linkAddonChaos } from './valuation-c2r.ts'
import { divineChaosAt } from './rates.ts'
import { timelessValue } from './timeless.ts'
import { uniqueUsePremium } from './usage.ts'
import { adjustFactor } from './price-adjust.ts'


const X = V as any

/** Phase-dependent value of `table` for a category: the longest matching prefix, else 1. */
export function categoryFactor(table: Record<string, number> | undefined, category: string | undefined): number {
  if (!table || !category) return 1
  let best = '', v = 1
  for (const [k, x] of Object.entries(table)) if ((category === k || category.startsWith(k + '.')) && k.length > best.length) { best = k; v = x }
  return v
}

/** Fair Value with the manual price factors (price-adjust.ts) on top. */
export function fairValueChaos(item: Item, phase: Phase): number {
  const f = adjustFactor(item)
  const v = rawFairValue(item, phase)
  return f === 1 ? v : Math.max(V.minPriceChaos, Math.round(v * f))
}

function rawFairValue(item: Item, phase: Phase): number {
  // Gems: poe.ninja price of their variant (level / quality / corrupted) at the league day.
  // League meta (league.ts): this league's builds make some gems, uniques and item categories dearer than in Allflame.
  // Maps (maps.ts): a fixed price by tier; a Valdo Map its reward unique's.
  if (item.map) return Math.max(V.minPriceChaos, mapPrice(item, u => rawFairValue(u, phase), phase.leagueDay))
  // Corpses, embers, fragments, logbooks ... (misc.ts): their price on the league day.
  if (item.misc) return Math.max(V.minPriceChaos, Math.round(miscPrice(item, phase.leagueDay) ?? V.minPriceChaos))
  if (item.rarity === 'gem') return Math.max(V.minPriceChaos, Math.round((gemPriceAt(item, phase.leagueDay) ?? V.minPriceChaos) * league().priceFactor(item.name)))
  // Unidentified uniques: the unique's own art shows (item-json.ts, as in the game), so buyers know which unique it is
  // and pay for its rolls' chance (curation.json gambleFactor x the unique's typical price). Valuing them as the mean of
  // every unique on the base listed unidentified Magebloods (Heavy Belt) for about 8c.
  // Uniques on sale before poe.ninja listed them this league (league.ts launch): dearer the earlier. One builds wear
  // (usage.ts) costs up to +30 % more while it is scarce: at league start or while it has hardly turned up yet.
  const uName = item.name.replace(/^Foulborn /, '')
  const early = item.rarity === 'unique' ? league().uniquePremium(uName, phase.leagueDay)
    * uniqueUsePremium(uName, league().uniqueAvailability(uName, uniqueByName.get(uName)?.weight, phase.leagueDay), phase.leagueDay) : 1
  if (item.rarity === 'unique' && item.identified === false) {
    const typical = baseFairValue({ ...item, identified: undefined }, phase) * league().priceFactor(item.name.replace(/^Foulborn /, '')) * early
    return Math.max(V.minPriceChaos, Math.round(typical * (curation.gambleFactor ?? 1)))
  }
  // Unidentified rares are bought as bases (a gamble on the hidden mods): the poe.ninja base price.
  if (item.rarity === 'rare' && item.identified === false) {
    const b = basePriceAt(item.baseType, Object.keys(item.influences ?? {}), item.ilvl, phase.leagueDay)
    if (b != null) return Math.max(V.minPriceChaos, Math.round(b * (X.unidRareFactor ?? 1)))
    return Math.max(V.minPriceChaos, Math.round(baseFairValue({ ...item, rarity: 'normal', mods: [] }, phase) * (X.unidRareFactor ?? 1)))
  }
  // Uniques carry real market prices already; the phase's category scale is for generated rares and bases.
  // Rares scale by the league day in Cost-to-Recreate itself (currency prices of the day); this league's category factor
  // (league.ts) applies.
  const scale = item.rarity === 'unique' ? league().priceFactor(item.name.replace(/^Foulborn /, '')) * early
    : league().categoryFactor(item.category)
  const base = baseFairValue(item, phase) * scale
  // poe.ninja prices a typical copy: its rolls, links and corruption move a unique's price from there.
  // Special listings (specials.ts): alternate art and bugged items sell to collectors above what their mods are worth.
  // Why it is listed (reasons.ts, curation.json): tier-1 affixes, fractures, Recombinator mods ... add to it; a rare with
  // nothing going for it is worth at most a few chaos, and boots without movement speed little.
  const own = item.rarity === 'unique' ? uniqueCopyValue(item, base, phase) : base
  return Math.max(V.minPriceChaos, Math.round(valueWithReasons(item, own) * (item.special?.factor ?? 1)))
}

// ---- a unique's own copy (valuation.json uniqueRolls, uniqueLinks, corruptionImplicits) ----

/** What this copy of a unique is worth against a typical one (`typical`, poe.ninja's price): roll quality, links, corruption. */
export function uniqueCopyValue(item: Item, typical: number, phase: Phase): number {
  let v = typical * rollFactor(item, typical) * corruptionFactor(item) * (timelessValue(item, X.timeless)?.factor ?? 1)
  v += linkValue(item, phase)
  return v
}

/** Mods whose value picks something instead of being better or worse: a jewel's seed (timeless.ts prices it by what it
 *  does), the minion of The Dark Monarch, the skill of Legacy of the Rose. */
const NOT_A_ROLL = /^(UniqueJewelAlternateTree|DoubleMinionLimits|GrantShaperSkill)/

/** Where a unique's ranged rolls sit (0 = all lowest, 1 = all highest); null when it has none worth comparing. */
export function rollQuality(item: Item): number | null {
  const name = item.name.replace(/^Foulborn /, '')
  const u = catalogUniques.find(x => x.name === name && x.base === item.baseType)
  if (!u) return null
  // The unique's own ranges where it has them, else its mod's (unique mods carry the unique's ranges themselves).
  const ranges = new Map<string, Record<string, [number, number]> | undefined>()
  for (const r of [...u.implicits, ...u.mods]) ranges.set(r.mod, r.ranges)
  for (const g of u.groups ?? []) for (const o of g.options) ranges.set(o.mod, undefined)
  for (const v of u.variants ?? []) for (const x of v.mods) typeof x === 'string' ? ranges.set(x, undefined) : ranges.set(x.mod, x.ranges)
  let sum = 0, n = 0
  for (const m of [...(item.implicits ?? []), ...(item.mods ?? [])]) {
    if (m.mutated || !ranges.has(m.id) || NOT_A_ROLL.test(m.id)) continue
    const r = ranges.get(m.id), def = catalogMods.get(m.id)
    m.values.forEach((v, i) => {
      const x = r?.[String(i)] ?? (def?.stats[i] ? [def.stats[i].min, def.stats[i].max] as [number, number] : undefined)
      if (!x) return
      const lo = Math.min(x[0], x[1]), hi = Math.max(x[0], x[1])
      // A range below zero is a drawback or a reduction: which end is better is not clear, so it does not count.
      if (hi - lo < 1 || hi <= 0) return
      sum += Math.min(1, Math.max(0, (v - lo) / (hi - lo))); n++
    })
  }
  return n ? sum / n : null
}

function rollFactor(item: Item, typical: number): number {
  const R = X.uniqueRolls
  if (!R || typical < (R.minChaos ?? 0)) return 1
  const q = rollQuality(item)
  if (q == null) return 1
  const pts: [number, number][] = R.points
  let f = pts[pts.length - 1][1]
  for (let i = 1; i < pts.length; i++) if (q <= pts[i][0]) { const [a, fa] = pts[i - 1], [b, fb] = pts[i]; f = fa + (fb - fa) * (q - a) / Math.max(b - a, 1e-9); break }
  // Cheap uniques: buyers barely look at the rolls (full effect from fullChaos on).
  const weight = Math.min(1, Math.max(0, (Math.log(typical) - Math.log(R.minChaos ?? 1)) / Math.max(1e-9, Math.log(R.fullChaos ?? 100) - Math.log(R.minChaos ?? 1))))
  return 1 + (f - 1) * weight
}

/** Corruption: a valued corruption implicit (by its text), nothing to show for it, or two (double corruption). */
function corruptionFactor(item: Item): number {
  if (!item.corrupted) return 1
  const C = X.corruptionImplicits
  if (!C) return 1
  const name = item.name.replace(/^Foulborn /, '')
  const u = catalogUniques.find(x => x.name === name && x.base === item.baseType)
  // Always-corrupted uniques (Atziri's, Vaal) are priced as poe.ninja has them.
  if (u?.corrupted) return 1
  const own = new Set(u?.implicits.map(r => r.mod) ?? [])
  const corruption = (item.implicits ?? []).filter(m => !own.has(m.id))
  if (!corruption.length) return C.none ?? 1
  let f = 1
  for (const m of corruption) {
    const text = m.lines.map(l => l.text).join(' ')
    const hit = (C.rules as { match: string; factor: number }[]).find(r => new RegExp(r.match, 'i').test(text))
    f *= hit?.factor ?? C.other ?? 1
  }
  return f * (item.doubleCorrupted ? C.double ?? 1 : 1)
}

/** Five and six links on items that take six sockets: unified Fusing-based cost (valuation-c2r.ts). */
function linkValue(item: Item, phase: Phase): number {
  return linksPriced(item.name) ? 0 : linkAddonChaos(item, phase.leagueDay, true)
}

function baseFairValue(item: Item, phase: Phase): number {
  // Forbidden Flame / Flesh: priced by the ascendancy notable they allocate.
  if (item.rarity === 'unique' && /^Forbidden (Flame|Flesh)$/.test(item.name) && item.variant) {
    const p = forbiddenPriceAt(item.name, item.variant, phase.leagueDay)
    if (p != null) return Math.max(V.minPriceChaos, Math.round(p))
  }
  if (item.rarity === 'unique') {
    const legacy = findUnique(item.name, item.baseType, item.variant)
    const radius = X.uniqueSmoothingDays ?? 0
    const ninjaPrice = legacy ? smoothedAt(legacy.prices, phase.leagueDay, radius) : uniquePriceAt(item.name, item.baseType, phase.leagueDay, [...(item.implicits ?? []), ...(item.mods ?? [])].flatMap(m => m.lines.map(l => l.text)), radius)
    // Chase uniques stay inside their typical league range (uniqueRangesDiv, in divines at this league day).
    const range = X.uniqueRangesDiv?.[item.name]
    const r: [number | null, number | null] | undefined = range?.[phase.rangeId ?? phase.id] ?? range?.all
    const divChaos = divineChaosAt(phase.leagueDay)
    const floor = r?.[0] != null ? r[0] * divChaos : 0
    const ceil = r?.[1] != null ? r[1] * divChaos : Infinity
    if (ninjaPrice != null || floor) return Math.max(V.minPriceChaos, Math.round(Math.min(ceil, Math.max(ninjaPrice ?? 0, floor))))
    // Not on poe.ninja: estimate from rarity (drop weight); encounter-only uniques count as rare.
    const w = uniqueByName.get(item.name)?.weight ?? 0.02
    // Kept low: an unpriced unique has no proven demand (unpricedUniqueCapChaos, before the phase scale).
    return Math.max(V.minPriceChaos, Math.round(Math.min(X.unpricedUniqueCapChaos ?? 300, 1.5 / Math.pow(w, 1.1)) * phase.priceScale))
  }
  if (item.slot === 'unique') return V.minPriceChaos
  // Normal, magic and rare items (crafting bases, jewels, flasks, clusters included): Cost-to-Recreate.
  return estimateCostToRecreate(item, phase).fairChaos
}
