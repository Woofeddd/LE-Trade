// Cost-to-Recreate (C2R) pricing for Normal, Magic and Rare items (PoE 3.29.3): what it costs to craft the item again by
// the cheapest real 3.29 path, damped by how many buyers want exactly this. Crafting rules from data/items/craft-db.json
// (Craft of Exile 3.29, built by rewrite/build-cost-db.mjs), mod pools and weights from the catalog (pools.json, mods.json),
// currency, fossil, essence and lifeforce prices by name from ninja/allflame-exchange.json at the league day, build demand
// from rare-matrix.json (mod-profile.ts). Ported from rewrite/cost-to-recreate.ts (PLAN-C2R phase 1).
//
// Supported real PoE 3.29 craft paths (engine picks exact minimum cost + receipt):
//   1. Alt + Aug + Regal (+ Bench)
//   2. Chaos Spam (+ Bench)
//   3. Deafening & Corrupted Essence Spam (24 Essences, per-slot 1:1 CoE mapping)
//   4. 1-Socket & 2-Socket Fossil Craft (21 CoE Fossils, exact tag multipliers)
//   5. Harvest Reforge Spam (11 CoE Harvest tags, real Lifeforce prices)
//   6. Split-Side Metamod (2 Div Lock + Harvest Reforge / Augment / Veiled Chaos / Exalt)
//   7. Cannot Roll Attack/Caster (1 Div) + Deterministic Harvest Augment (+2 Gem Amulets/Weapons/Quivers)
//   8. Eldritch Split-Side Craft (non-influenced Body/Helmet/Gloves/Boots)
//   9. Fractured Base + Essence/Fossil/Harvest/Eldritch Finish
//  10. Awakener's Orb (Double-Influenced items)
//  11. Kingsmarch Recombinator (3.29 2-base recombination for 4–6 mod non-double-influenced items)
// Steps the pinned LocalExile build cannot do yet (valuation.json c2r.localExile: fossils, Veiled Chaos, Harvest Augment
// after a metamod, Harvest Reforge after a prefix/suffix lock, side-wise Eldritch currency, Awakener's Orb) cost c2r.unplayableSurcharge more, so a path a player can
// repeat in game wins when it comes close; the result names the cheapest path's unplayable steps (localExileSteps).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { affixRules, anoints, baseByName, catalogMods, modSources, type CatalogBase, type CatalogMod, type ModSourceKind } from './catalog.ts'
import { exchangeData, ninjaExchangeChaos, type ExchangeItem } from './faustus.ts'
import { poolOf, type PoolEntry } from './generator.ts'
import { clusterBasePriceAt, seriesAt } from './ninja.ts'
import { craftingBaseValueChaos, getModProfile, rareMatrix, type ModProfile } from './mod-profile.ts'
import { valuation as V } from './data.ts'
import type { Item, ItemMod, Phase, Slot } from './types.ts'

const DB = JSON.parse(readFileSync(join(DATA_DIR, 'items', 'craft-db.json'), 'utf8')) as CostDb

/** Craft steps the pinned LocalExile build can do (valuation.json c2r.localExile; a missing step counts as available).
 *  A step it cannot do yet stays a priced path (the market's 3.29 crafters can), but dearer by c2r.unplayableSurcharge,
 *  so a path a player can repeat in LocalExile wins whenever it comes close. LXF.<step> is that step's cost factor. */
type LxStep = 'fossils' | 'veiledChaos' | 'harvestAugmentAfterMetamod' | 'harvestReforgeAfterLock' | 'eldritchSides' | 'awakenerOrb'
const LX_STEPS: LxStep[] = ['fossils', 'veiledChaos', 'harvestAugmentAfterMetamod', 'harvestReforgeAfterLock', 'eldritchSides', 'awakenerOrb']
const LX = Object.fromEntries(LX_STEPS.map(k => [k, V.c2r?.localExile?.[k] ?? true])) as Record<LxStep, boolean>
const LX_SURCHARGE = V.c2r?.unplayableSurcharge ?? 1.5
/** Craft payoff (valuation.json c2r.payoff): a finished coherent item sells above what crafting it costs. */
/** Fractured bases bought from drops: their market term x marketFactor (valuation.json c2r.fracture). */
const FRACTURE = { marketFactor: 1.8, ...V.c2r?.fracture }
// Cluster jewels (estimateClusterC2R): the share of Alteration rolls with the wanted mod's side, the factor for a
// cluster of the wrong passive count (not 8 / 12 passives ...), for one with notables buyers do not search for, and the
// search share exponent on the exact chain's cost.
const CLUSTER = { altSide: 0.75, wrongPassives: 0.25, regularFactor: 0.2, searchW: 0.8, ...V.c2r?.cluster }
// Build demand (scripts/import-build-demand.ts, data/build-demand.json): share of real 3.29 builds' rares in a slot that
// wear a mod's stat. An item's top-3 shares against the slot's typical worn item (ref) scale demand, (score/ref)^exp
// within [min, max]: a craft nobody wears sells under its cost, one every build wants above it.
const BUILD = { enabled: true, exp: 0.5, min: 0.6, max: 1.4, ...V.c2r?.buildDemand }
const buildDemand = JSON.parse(readFileSync(join(DATA_DIR, 'build-demand.json'), 'utf8')) as { builds: number; slots: Record<string, { ref: number; items?: number; stats:Record<string, { share: number }> }>; uniques: Record<string, { builds: number; archetypes: Record<string, number> }> }
// Slot buyers (valuation.json c2r.slotBuyers): share of the scraped builds that wear a rare in the item's slot (rings: per
// ring slot). Below refShare the slot has fewer buyers (quivers 4 %, shields 29 %), demand x (share/refShare)^exp.
const SLOT_BUYERS = { enabled: true, exp: 0.35, refShare: 0.5, ...V.c2r?.slotBuyers }
function slotBuyersOf(slot: string): { share: number; mult: number } | null {
  const items = buildDemand.slots[slot]?.items
  if (!SLOT_BUYERS.enabled || !items) return null
  const share = items / buildDemand.builds / (slot === 'ring' ? 2 : 1)
  return { share, mult: Math.min(1, Math.pow(share / SLOT_BUYERS.refShare, SLOT_BUYERS.exp)) }
}
/** Uniques the scraped builds wear: builds wearing each, by archetype, and the number of builds (Price Lab). */
export const buildUniques = () => ({ builds: buildDemand.builds, uniques: buildDemand.uniques })
/** Build-demand tables an item can sell into: its weapon category (weapon.wand) when builds wear enough of them, else
 *  its slot, plus that table per build archetype (minion|weapon.wand) where one exists. */
export function buildKeysOf(item: Item): string[] {
  const base = item.category && buildDemand.slots[item.category] ? item.category : item.slot as string
  return [base, ...Object.keys(buildDemand.slots).filter(k => k.endsWith('|' + base))]
}
/** Item score in a table: mean of its 3 most worn mods' shares (fewer mods count as 0). */
const buildScore = (key: string, modIds: string[]) => modIds.map(id => buildShareOf(key, id) ?? 0).sort((a, b) => b - a).slice(0, 3).reduce((a, x) => a + x, 0) / 3
/** Share of the builds' rares under this key (buildKeysOf) wearing the mod's stat (the best of its lines); null: no build data. */
export function buildShareOf(key: string, modId: string): number | null {
  const s = buildDemand.slots[key]
  if (!s) return null
  let best = 0
  for (const l of catalogMods.get(modId)?.lines ?? []) for (const t of l.trade) if (t) best = Math.max(best, s.stats['explicit' + t.slice(t.indexOf('.'))]?.share ?? 0)
  return best
}
const CEIL = { enabled: true, goodUtility: 0.4, goodTier: 4, goodShare: 0.5, ceilingDiv: [0.3, 1, 1, 5], ...V.c2r?.tierCeiling }
/** Tier ceiling's good mod: in the top goodShare of its ladder and at most goodTier (T2 of 3, T3 of 6, T4 of 8+). */
const goodTierOf = (tierCount: number) => Math.min(CEIL.goodTier, Math.max(1, Math.ceil(tierCount * CEIL.goodShare)))
const PAYOFF = { premium: [1.2, 1.28, 1.35], kneeDiv: 12, exp: 0.75, maxLift: 1.25, fadeDiv: [40, 200], minSearchShare: 0.6, ...V.c2r?.payoff }
const LXF = Object.fromEntries(LX_STEPS.map(k => [k, LX[k] ? 1 : LX_SURCHARGE])) as Record<LxStep, number>
/** Markers in a path name for each step (the path names below keep them unique). */
const LX_MARKERS: Record<LxStep, string[]> = {
  fossils: ['Fossil ('],
  veiledChaos: ['Veiled'],
  harvestAugmentAfterMetamod: ['Harvest Aug ', '-> Aug ', '+ Aug ', 'Aug 3rd'],
  harvestReforgeAfterLock: ['Lock 2d + Harvest Reforge ', 'Lock 2d + Reforge '],
  eldritchSides: ['Eldritch Exalt', 'Eldritch Chaos', 'Eldritch 3-Mod', 'Eldritch ['],
  awakenerOrb: ["Awakener's Orb"],
}
/** The steps of a path (by its name) that LocalExile cannot do yet; empty: a player can craft it in game. */
export function offLocalExileSteps(pathName: string): LxStep[] {
  return LX_STEPS.filter(k => !LX[k] && LX_MARKERS[k].some(m => pathName.includes(m)))
}

/** The (fractional) league day prices are taken at. */
type PriceDay = number

interface FossilDef {
  name: string
  tagMultipliers: Record<string, number>
  special: string | null
}

interface EssenceSlotEffect {
  text: string
  kind: 'prefix' | 'suffix'
  statIds: string[]
  tag: string
}

interface EssenceDef {
  name: string
  corrupted: boolean
  bySlot: Record<string, EssenceSlotEffect>
}

interface HarvestDef {
  color: 'lfWild' | 'lfVivid' | 'lfPrimal'
  reforgeCost: number
  augmentCost: number
  augmentSacred: number
}

interface BenchCeiling {
  id: string
  statId: string
  maxVal: number
  slots: string[]
  costChaos: number
}

interface CostDb {
  currencies: Record<string, { name: string }>
  fossils: Record<string, FossilDef>
  essences: Record<string, EssenceDef>
  harvest: Record<string, HarvestDef>
  benchCeilings: BenchCeiling[]
  eldritchImplicitCosts: Record<string, { tierCurrency: 'lesser' | 'greater' | 'grand' | 'exceptional'; tries: number; conflicts: number }>
}

export interface TargetModInfo {
  id: string
  name: string
  kind: 'prefix' | 'suffix'
  tier: number
  tierCount: number
  utility: number
  rollPct: number
  pSingle: number
  tags: string[]
  statIds: string[]
  primaryValue: number
  maxStatValue: number
  families: number[]
  benchable: boolean
  benchCost: number
  crafted: boolean
  fractured: boolean
  isInfluence: boolean
  primaryTier: 'chase' | 'core' | 'support' | 'junk'
  primaryClass: string
  /** Utility in the chosen archetype only (no cross-archetype chase override). */
  archUtility?: number
  /** Share of real builds' rares in this slot wearing this stat (build-demand.json). */
  buildShare?: number
  text: string
}

export interface CraftPathQuote {
  name: string
  costChaos: number
  detail: string
}

export interface C2RResult {
  fairChaos: number
  rawCraftChaos: number
  demandFactor: number
  bestPath: string
  bestDetail: string
  /** Steps of the cheapest path the pinned LocalExile build cannot do yet (c2r.localExile); empty or absent: craftable in game. */
  localExileSteps?: string[]
  topPaths: CraftPathQuote[]
  archetype: string
  archetypePop: number
  targetMods: TargetModInfo[]
  deadMods: string[]
  baseFloorChaos: number
  implicitAddonChaos: number
  implicitMult: number
  divChaos: number
  /** Rare main path: exact craft -> buyer search cost (exact^W) -> byproduct damping -> x demand, brick, base, ilvl, rolls
   *  = market (chaos); payoff, floors, implicits and caps come after it (formula). */
  /** Tier ceiling (c2r.tierCeiling): good mods counted, the cap, whether it lowered the market value. */
  ceiling?: { good: number; capChaos: number; applied: boolean }
  steps?: { exact: number; search: number; damped: number; searchShare: number; demand: number; brick: number; base: number; ilvl: number; rolls: number; market: number }
  /** Build demand: item score (mean top-3 build share), the slot's ref and the resulting factor on demand. */
  build?: { key: string; score: number; ref: number; mult: number }
  /** Price formula step by step (rare main path only; test page). */
  formula?: string[]
}

// ---------- Phase & Currency Helpers ----------

// Exchange items by name (craft-db.json names its currencies, fossils and essences as poe.ninja does).
const exchangeByName = new Map<string, ExchangeItem>()
for (const it of Object.values(exchangeData?.items ?? {})) if (!exchangeByName.has(it.name)) exchangeByName.set(it.name, it)

// Prices of the day asked last, by craft-db entry: one market tick asks for one day, thousands of times.
let pricesDay = Number.NaN
const pricesOfDay = new Map<{ name: string }, number>()
/** Chaos price of a craft-db currency, fossil or essence at a league day (poe.ninja's, without Faustus's league roll or
 *  launch premium); 1 when the exchange has no price for it. */
function priceOf(def: { name: string } | undefined, day: PriceDay): number {
  if (!def) return 1
  if (day !== pricesDay) { pricesDay = day; pricesOfDay.clear() }
  let p = pricesOfDay.get(def)
  if (p === undefined) {
    const it = exchangeByName.get(def.name)
    p = (it && ninjaExchangeChaos(it, day)) || 1
    pricesOfDay.set(def, p)
  }
  return p
}

function curPrice(key: string, day: PriceDay): number {
  return priceOf(DB.currencies[key], day)
}

function weaponEssenceSlot(category: string | undefined, slot: Slot): string {
  if (slot !== 'weapon') return slot
  const c = category ?? ''
  if (c === 'weapon.bow') return 'weapon.bow'
  if (c === 'weapon.wand') return 'weapon.wand'
  if (c === 'weapon.claw') return 'weapon.claw'
  if (c.includes('dagger')) return 'weapon.dagger'
  if (c.includes('sceptre')) return 'weapon.sceptre'
  if (c.includes('two') || c.includes('staff')) return 'weapon.2h'
  return 'weapon.1h'
}

// ---------- Canonical Pool Indexing (ilvl >= 86 for strict ilvl monotonicity!) ----------

interface SidePool {
  entries: PoolEntry[]
  totalWeight: number
  famTotal: Map<number, number>
}

interface CombinedPool {
  pre: SidePool
  suf: SidePool
  all: PoolEntry[]
  infModIds: Set<string>
}

const combinedPoolCache = new Map<string, CombinedPool>()

function getCombinedPool(base: CatalogBase | undefined, ilvl: number, influences?: Record<string, true>): CombinedPool {
  if (!base) {
    const empty: SidePool = { entries: [], totalWeight: 0, famTotal: new Map() }
    return { pre: empty, suf: empty, all: [], infModIds: new Set() }
  }
  // Canonical ilvl >= 86 ensures raising an item's ilvl NEVER decreases its craft-cost estimate!
  const canonIlvl = Math.max(86, ilvl)
  const infKeys = influences ? Object.keys(influences).sort() : []
  const cacheKey = `${base.pool}|${canonIlvl}|${infKeys.join(',')}`
  const hit = combinedPoolCache.get(cacheKey)
  if (hit) return hit

  const all: PoolEntry[] = []
  const seen = new Set<string>()
  const infModIds = new Set<string>()

  const addPool = (day: string | undefined, isInf: boolean) => {
    if (!day) return
    const list = poolOf(day, canonIlvl)
    for (let i = 0; i < list.length; i++) {
      const e = list[i]
      if (e.weight <= 0) continue
      if (isInf) infModIds.add(e.def.id)
      if (seen.has(e.def.id)) continue
      seen.add(e.def.id)
      all.push(e)
    }
  }
  addPool(base.pool, false)
  for (const inf of infKeys) addPool(base.influence?.[inf], true)

  const preEntries: PoolEntry[] = []
  const sufEntries: PoolEntry[] = []
  let preTotal = 0, sufTotal = 0
  const preFam = new Map<number, number>()
  const sufFam = new Map<number, number>()

  for (let i = 0; i < all.length; i++) {
    const e = all[i]
    const f = e.def.families[0]
    if (e.def.generation === 1) {
      preEntries.push(e)
      preTotal += e.weight
      if (f !== undefined) preFam.set(f, (preFam.get(f) ?? 0) + e.weight)
    } else if (e.def.generation === 2) {
      sufEntries.push(e)
      sufTotal += e.weight
      if (f !== undefined) sufFam.set(f, (sufFam.get(f) ?? 0) + e.weight)
    }
  }

  const built: CombinedPool = {
    pre: { entries: preEntries, totalWeight: preTotal, famTotal: preFam },
    suf: { entries: sufEntries, totalWeight: sufTotal, famTotal: sufFam },
    all,
    infModIds,
  }
  combinedPoolCache.set(cacheKey, built)
  return built
}

const ELE_RES_STATS = new Set([
  'base_fire_damage_resistance_%',
  'base_cold_damage_resistance_%',
  'base_lightning_damage_resistance_%',
])

// Jewel classes that pool into Craft of Exile "OR-Groups" (interchangeable compatible mods on a Jewel)
const JEWEL_POOLABLE_CLASSES = new Set([
  'res_ele', 'res_all', 'attr', 'attack_dmg_global', 'spell_ele_dmg', 'speed_global',
  'crit_chance_global', 'crit_multi_global', 'minion_dmg', 'minion_def', 'es_global', 'armour_evasion', 'mana_flat',
])

function sameStatSignature(a: CatalogMod, bIds: string[]): boolean {
  if (a.stats.length !== bIds.length) return false
  for (let i = 0; i < a.stats.length; i++) {
    if (!bIds.includes(a.stats[i].id)) return false
  }
  return true
}

function entryMaxVal(def: CatalogMod): number {
  const s = def.stats[0]
  return s ? Math.max(Math.abs(s.min), Math.abs(s.max)) : 0
}

/** Each fossil's tag rules, parsed once ("a+b" = the mod has both tags), and its index in a mod's multiplier table. */
const FOSSIL_RULES = new Map<FossilDef, { idx: number; rules: [string[], number][] }>()
Object.values(DB.fossils).forEach((f, idx) => FOSSIL_RULES.set(f, { idx, rules: Object.entries(f.tagMultipliers).map(([k, v]) => [k.split('+'), v]) }))
/** Per mod: its weight multiplier under each single fossil (profile: the hottest spot of C2R was re-parsing the tag rules
 *  for every mod x fossil pair of every item; the table is built once per mod on first use). */
const fossilMultTable = new WeakMap<CatalogMod, Float64Array>()

function singleFossilMultiplier(tags: string[], rules: [string[], number][]): number {
  let mult = 1
  for (let r = 0; r < rules.length; r++) {
    const [parts, factor] = rules[r]
    if (parts.every(p => tags.includes(p))) mult *= factor
    if (mult === 0) return 0
  }
  return mult
}

/** Exact CoE fossil weight multiplier for a mod given 1 or 2 fossils (the product of the single-fossil multipliers). */
function fossilModMultiplier(def: CatalogMod, fossils: FossilDef[]): number {
  let table = fossilMultTable.get(def)
  if (!table) {
    table = new Float64Array(FOSSIL_RULES.size)
    const tags = def.tags ?? []
    for (const { idx, rules } of FOSSIL_RULES.values()) table[idx] = singleFossilMultiplier(tags, rules)
    fossilMultTable.set(def, table)
  }
  let mult = 1
  for (let i = 0; i < fossils.length; i++) {
    const fr = FOSSIL_RULES.get(fossils[i])
    mult *= fr ? table[fr.idx] : singleFossilMultiplier(def.tags ?? [], Object.entries(fossils[i].tagMultipliers).map(([k, v]) => [k.split('+'), v]))
    if (mult === 0) return 0
  }
  return mult
}

/**
 * Exact 1:1 Craft of Exile probability of hitting `targets` on one side (`pre` or `suf`)
 * in `slotsDrawn` draws without family replacement, under optional fossil multipliers.
 * - Matches "at least as good" by stat magnitude (`entryMaxVal >= target.maxStatValue`), guaranteeing
 *   strict monotonicity across both item-level upgrades and tier upgrades!
 * - Includes Harvest single-ele-res substitutability AND Jewel OR-Group equivalence pooling!
 */
function sideHitProbability(
  side: SidePool,
  targets: TargetModInfo[],
  slotsDrawn: number,
  fossils: FossilDef[] = [],
  allowEleResSwap = true,
  isJewel = false,
): { prob: number; swapCost: number } {
  if (targets.length === 0) return { prob: 1, swapCost: 0 }
  // `slotsDrawn` is an average number of affixes on this side (e.g. 2.35, or 1.45 next to a Deafening Essence's mod),
  // so it may not fit the targets on average and still fit them often: the side is closed only when even the whole
  // number of slots it can reach is too small. (Comparing the average with `targets - 0.5` closed 3-prefix Chaos/Fossil
  // spam at 2.35 < 2.5 and 2 prefixes next to an Essence at 1.45 < 1.5; the formulas below expect such averages.)
  if (Math.ceil(slotsDrawn - 1e-9) < targets.length || side.entries.length === 0) return { prob: 0, swapCost: 0 }

  const hasSanctified = fossils.some(f => f.special === 'higher_tier_bias')
  const useFossil = fossils.length > 0

  let totalW = 0
  const targetW = new Float64Array(targets.length)
  const targetFamW = new Float64Array(targets.length)
  const usedEleResCount = targets.filter(t => t.statIds.length === 1 && ELE_RES_STATS.has(t.statIds[0])).length
  const canSwapEleRes = allowEleResSwap && usedEleResCount > 0 && usedEleResCount < 3

  for (let i = 0; i < side.entries.length; i++) {
    const e = side.entries[i]
    let w = useFossil ? e.weight * fossilModMultiplier(e.def, fossils) : e.weight
    if (w <= 0) continue
    if (hasSanctified) {
      const et = e.tier ?? e.def.tier ?? 5
      w *= et === 1 ? 1.75 : et === 2 ? 1.35 : et === 3 ? 1.05 : 0.85
    }
    totalW += w

    const eFam = e.def.families[0]
    const eMax = entryMaxVal(e.def)
    const eTier = e.tier ?? e.def.tier ?? 99
    const eProf = isJewel ? getModProfile(e.def.id) : undefined

    for (let j = 0; j < targets.length; j++) {
      const t = targets[j]
      if (eFam !== undefined && t.families.includes(eFam)) {
        targetFamW[j] += w
        if (sameStatSignature(e.def, t.statIds) && (eMax >= t.maxStatValue - 1e-6 || eTier <= t.tier)) {
          targetW[j] += w
        }
      } else if (
        canSwapEleRes &&
        t.statIds.length === 1 &&
        ELE_RES_STATS.has(t.statIds[0]) &&
        e.def.stats.length === 1 &&
        ELE_RES_STATS.has(e.def.stats[0].id) &&
        eMax >= t.maxStatValue - 1e-6
      ) {
        targetW[j] += w * ((3 - usedEleResCount) / 2)
      } else if (
        isJewel &&
        eProf &&
        JEWEL_POOLABLE_CLASSES.has(t.primaryClass) &&
        eProf.primaryClass === t.primaryClass &&
        eTier <= t.tier
      ) {
        // Craft of Exile OR-Group for interchangeable Jewel mods (e.g. any Dual-Res / Dual-Attr / Generic Damage)
        targetW[j] += w * 0.45
      }
    }
  }

  if (totalW <= 0) return { prob: 0, swapCost: 0 }

  // If a target mod is an Elevated / Maven / Special mod not present in normal pool, never return 0!
  // Assign realistic rare weight floor (pSingle fallback) so craft solver still produces valid quotes.
  for (let j = 0; j < targets.length; j++) {
    if (targetW[j] <= 0) {
      if (useFossil) return { prob: 0, swapCost: 0 } // Fossil blocked it!
      targetW[j] = totalW * Math.max(0.0015, targets[j].pSingle || 0.002)
      targetFamW[j] = targetW[j] * 2
    }
  }

  const swapCost = canSwapEleRes ? 12 * usedEleResCount : 0
  const order = targets.map((_, idx) => idx).sort((a, b) => targetW[a] - targetW[b])
  const r = targets.length

  if (r === 1) {
    const p1 = Math.min(1, targetW[0] / totalW)
    const prob = 1 - Math.pow(1 - p1, Math.max(0.5, slotsDrawn))
    return { prob: Math.min(0.999, prob), swapCost }
  }

  if (r === 2) {
    const a = order[0], b = order[1]
    const remW = Math.max(targetW[b], totalW - targetFamW[a])
    const orderedPairs = Math.max(0.4, slotsDrawn * Math.max(0.25, slotsDrawn - 1))
    const p = orderedPairs * (targetW[a] / totalW) * (targetW[b] / remW)
    return { prob: Math.min(0.99, p), swapCost }
  }

  // r >= 3 (supports 3 OR 4 mods on one side, e.g. Helical Ring with 4 Suffixes!)
  let p = slotsDrawn >= r - 0.05 ? 1.0 : Math.max(0.18, (slotsDrawn - (r - 1.2)) * 0.65)
  let remW = totalW
  // Permutations of r items in r slots: r!
  const fact = r === 3 ? 6 : 24
  p *= fact
  for (let k = 0; k < r; k++) {
    const idx = order[k]
    const denom = Math.max(targetW[idx], remW)
    p *= targetW[idx] / denom
    remW = Math.max(1, remW - targetFamW[idx])
  }
  return { prob: Math.min(0.95, p), swapCost }
}

function harvestGuaranteedProb(side: SidePool, target: TargetModInfo, harvestTag: string, allowEleResSwap = true): number {
  let tagTotalW = 0
  let hitW = 0
  const isEleRes = target.statIds.length === 1 && ELE_RES_STATS.has(target.statIds[0])
  for (let i = 0; i < side.entries.length; i++) {
    const e = side.entries[i]
    if (!e.def.tags?.includes(harvestTag)) continue
    tagTotalW += e.weight
    const eFam = e.def.families[0]
    const eMax = entryMaxVal(e.def)
    const eTier = e.tier ?? e.def.tier ?? 99
    if (eFam !== undefined && target.families.includes(eFam) && sameStatSignature(e.def, target.statIds) && (eMax >= target.maxStatValue - 1e-6 || eTier <= target.tier)) {
      hitW += e.weight
    } else if (allowEleResSwap && isEleRes && e.def.stats.length === 1 && ELE_RES_STATS.has(e.def.stats[0].id) && eMax >= target.maxStatValue - 1e-6) {
      hitW += e.weight
    }
  }
  return tagTotalW > 0 ? hitW / tagTotalW : 0
}

function harvestReforgeFullPoolProb(pool: CombinedPool, target: TargetModInfo, harvestTag: string): number {
  let tagTotalW = 0
  let hitW = 0
  for (let i = 0; i < pool.all.length; i++) {
    const e = pool.all[i]
    if (!e.def.tags?.includes(harvestTag)) continue
    tagTotalW += e.weight
    const eFam = e.def.families[0]
    const eMax = entryMaxVal(e.def)
    const eTier = e.tier ?? e.def.tier ?? 99
    if (eFam !== undefined && target.families.includes(eFam) && sameStatSignature(e.def, target.statIds) && (eMax >= target.maxStatValue - 1e-6 || eTier <= target.tier)) {
      hitW += e.weight
    }
  }
  return tagTotalW > 0 ? hitW / tagTotalW : 0
}

// ---------- Craft Path Solvers ----------

const ALL_FOSSILS: [string, FossilDef][] = Object.entries(DB.fossils)
const ALL_ESSENCES: [string, EssenceDef][] = Object.entries(DB.essences)
const HARVEST_ENTRIES: [string, HarvestDef][] = Object.entries(DB.harvest)

function findMatchingEssences(targets: TargetModInfo[], essSlot: string, day: PriceDay): { name: string; price: number; targetIdx: number }[] {
  const hits: { name: string; price: number; targetIdx: number }[] = []
  for (let i = 0; i < ALL_ESSENCES.length; i++) {
    const [eName, eDef] = ALL_ESSENCES[i]
    const eff = eDef.bySlot[essSlot]
    if (!eff) continue
    for (let j = 0; j < targets.length; j++) {
      const t = targets[j]
      if (t.kind !== eff.kind) continue
      if (t.statIds.some(s => eff.statIds.includes(s))) {
        hits.push({ name: eName, price: priceOf(eDef, day), targetIdx: j })
      }
    }
  }
  return hits
}

function solveDirectSpam(
  pool: CombinedPool,
  preT: TargetModInfo[],
  sufT: TargetModInfo[],
  essSlot: string,
  day: PriceDay,
  preSlotsAvg = 2.35,
  sufSlotsAvg = 2.35,
  benchFee = 0,
  isJewel = false,
): CraftPathQuote[] {
  const quotes: CraftPathQuote[] = []
  const nPre = preT.length, nSuf = sufT.length, nTot = nPre + nSuf
  if (nTot === 0) return [{ name: 'Bench Only', costChaos: benchFee, detail: 'Bench craft only' }]

  const pChaos = curPrice('chaos', day)
  const pAlt = curPrice('alt', day)
  const pAug = curPrice('aug', day)
  const pRegal = curPrice('regal', day)
  const pScour = curPrice('scour', day)
  const pRes1 = curPrice('res1', day)
  const pRes2 = curPrice('res2', day)
  const altClickCost = pAlt + 0.45 * pAug + 0.05

  // 1) Alt + Aug + Regal
  if (nPre <= 1 && nSuf <= 1) {
    const rPre = sideHitProbability(pool.pre, preT, 1.0, [], true, isJewel)
    const rSuf = sideHitProbability(pool.suf, sufT, 1.0, [], true, isJewel)
    if (rPre.prob > 0 && rSuf.prob > 0) {
      let tries = 0
      if (nPre === 1 && nSuf === 0) tries = 1 / (rPre.prob * 0.72)
      else if (nPre === 0 && nSuf === 1) tries = 1 / (rSuf.prob * 0.72)
      else tries = 1 / (rPre.prob * rSuf.prob * 0.85)
      quotes.push({
        name: 'Alt+Aug+Regal',
        costChaos: tries * altClickCost + pRegal + benchFee + rPre.swapCost + rSuf.swapCost,
        detail: `~${Math.round(tries)} Alts + Regal${benchFee ? ' + Bench' : ''}`,
      })
    }
  } else if (nTot === 2 && (nPre === 2 || nSuf === 2)) {
    const side = nPre === 2 ? pool.pre : pool.suf
    const pair = nPre === 2 ? preT : sufT
    const r0 = sideHitProbability(side, [pair[0]], 1.0, [], true, isJewel)
    const r1 = sideHitProbability(side, [pair[1]], 1.0, [], true, isJewel)
    if (r0.prob > 0 && r1.prob > 0) {
      const pHard = Math.min(r0.prob, r1.prob)
      const pEasy = Math.max(r0.prob, r1.prob)
      const altToHitHard = (1 / (pHard * 0.72)) * altClickCost
      const triesRegal = 1 / Math.max(1e-7, 0.5 * pEasy)
      quotes.push({
        name: 'Alt+Regal Loop',
        costChaos: triesRegal * (altToHitHard + pRegal + pScour) + benchFee + r0.swapCost + r1.swapCost,
        detail: `~${Math.round(triesRegal)}x (Alt+Regal+Scour)${benchFee ? ' + Bench' : ''}`,
      })
    }
  }

  // 2) Chaos Spam
  {
    const rPre = sideHitProbability(pool.pre, preT, preSlotsAvg, [], true, isJewel)
    const rSuf = sideHitProbability(pool.suf, sufT, sufSlotsAvg, [], true, isJewel)
    const pBoth = rPre.prob * rSuf.prob
    if (pBoth > 0) {
      const tries = 1 / pBoth
      quotes.push({
        name: 'Chaos Spam',
        costChaos: tries * pChaos + benchFee + rPre.swapCost + rSuf.swapCost,
        detail: `~${Math.round(tries)} Chaos${benchFee ? ' + Bench' : ''}`,
      })
    }
  }

  // 3) Deafening Essence Spam
  const allTargets = [...preT, ...sufT]
  const essMatches = isJewel ? [] : findMatchingEssences(allTargets, essSlot, day)
  let bestEss: CraftPathQuote | null = null
  for (let i = 0; i < essMatches.length; i++) {
    const em = essMatches[i]
    const chosen = allTargets[em.targetIdx]
    const remPre = chosen.kind === 'prefix' ? preT.filter(x => x !== chosen) : preT
    const remSuf = chosen.kind === 'suffix' ? sufT.filter(x => x !== chosen) : sufT
    const kPre = chosen.kind === 'prefix' ? Math.max(0.8, preSlotsAvg - 0.9) : preSlotsAvg
    const kSuf = chosen.kind === 'suffix' ? Math.max(0.8, sufSlotsAvg - 0.9) : sufSlotsAvg
    const rPre = sideHitProbability(pool.pre, remPre, kPre, [], true, isJewel)
    const rSuf = sideHitProbability(pool.suf, remSuf, kSuf, [], true, isJewel)
    const pBoth = rPre.prob * rSuf.prob
    if (pBoth <= 0) continue
    const tries = Math.max(1, 1 / pBoth)
    const cost = tries * em.price + benchFee + rPre.swapCost + rSuf.swapCost
    if (!bestEss || cost < bestEss.costChaos) {
      bestEss = {
        name: `Essence (${em.name})`,
        costChaos: cost,
        detail: `~${Math.round(tries)}x Deafening ${em.name} (${em.price.toFixed(1)}c)${benchFee ? ' + Bench' : ''}`,
      }
    }
  }
  if (bestEss) quotes.push(bestEss)

  // 4) 1-Socket & 2-Socket Fossil Craft (LXF.fossils: LocalExile has no fossil handler yet)
  const usefulFossils: [string, FossilDef][] = []
  for (let i = 0; i < ALL_FOSSILS.length; i++) {
    const [fName, fDef] = ALL_FOSSILS[i]
    if (fDef.special === 'abyss_socket' || fDef.special === 'corrupted_essence_mod' || fName === 'Opulent') continue
    let blocksTarget = false, boostsTarget = false
    for (let j = 0; j < allTargets.length; j++) {
      const def = catalogMods.get(allTargets[j].id)
      if (!def) continue
      const m = fossilModMultiplier(def, [fDef])
      if (m === 0) { blocksTarget = true; break }
      if (m > 1.0) boostsTarget = true
    }
    if (blocksTarget) continue
    const hasBlock = Object.values(fDef.tagMultipliers).some(v => v === 0 || v < 0.5)
    if (boostsTarget || fDef.special === 'higher_tier_bias' || (hasBlock && nTot >= 2)) {
      usefulFossils.push([fName, fDef])
    }
  }
  usefulFossils.sort((a, b) => priceOf(a[1], day) - priceOf(b[1], day))
  const candFossils = usefulFossils.slice(0, 6)

  let bestFossil: CraftPathQuote | null = null
  for (let i = 0; i < candFossils.length; i++) {
    const [fName, fDef] = candFossils[i]
    const rPre = sideHitProbability(pool.pre, preT, preSlotsAvg, [fDef], true, isJewel)
    const rSuf = sideHitProbability(pool.suf, sufT, sufSlotsAvg, [fDef], true, isJewel)
    const pBoth = rPre.prob * rSuf.prob
    if (pBoth <= 0) continue
    const tries = Math.max(1, 1 / pBoth)
    const perTry = pRes1 + priceOf(fDef, day)
    const cost = tries * perTry + benchFee + rPre.swapCost + rSuf.swapCost
    if (!bestFossil || cost < bestFossil.costChaos) {
      bestFossil = {
        name: `Fossil (${fName})`,
        costChaos: cost,
        detail: `~${Math.round(tries)}x ${fName} (${perTry.toFixed(1)}c/try)${benchFee ? ' + Bench' : ''}`,
      }
    }
  }
  if (nTot >= 2) {
    for (let i = 0; i < candFossils.length; i++) {
      for (let j = i + 1; j < candFossils.length; j++) {
        const [n1, f1] = candFossils[i], [n2, f2] = candFossils[j]
        const rPre = sideHitProbability(pool.pre, preT, preSlotsAvg, [f1, f2], true, isJewel)
        const rSuf = sideHitProbability(pool.suf, sufT, sufSlotsAvg, [f1, f2], true, isJewel)
        const pBoth = rPre.prob * rSuf.prob
        if (pBoth <= 0) continue
        const tries = Math.max(1, 1 / pBoth)
        const perTry = pRes2 + priceOf(f1, day) + priceOf(f2, day)
        const cost = tries * perTry + benchFee + rPre.swapCost + rSuf.swapCost
        if (!bestFossil || cost < bestFossil.costChaos) {
          bestFossil = {
            name: `Fossil (${n1}+${n2})`,
            costChaos: cost,
            detail: `~${Math.round(tries)}x ${n1}+${n2} (${perTry.toFixed(1)}c/try)${benchFee ? ' + Bench' : ''}`,
          }
        }
      }
    }
  }
  if (bestFossil) quotes.push({ ...bestFossil, costChaos: bestFossil.costChaos * LXF.fossils })

  // 5) Harvest Reforge Spam
  let bestHarvest: CraftPathQuote | null = null
  for (let i = 0; i < HARVEST_ENTRIES.length; i++) {
    const [hTag, hDef] = HARVEST_ENTRIES[i]
    const matching = allTargets.filter(t => t.tags.includes(hTag))
    if (!matching.length) continue
    const perTry = hDef.reforgeCost * curPrice(hDef.color, day)
    for (let j = 0; j < matching.length; j++) {
      const chosen = matching[j]
      const pGuar = harvestReforgeFullPoolProb(pool, chosen, hTag)
      if (pGuar <= 0) continue
      const remPre = chosen.kind === 'prefix' ? preT.filter(x => x !== chosen) : preT
      const remSuf = chosen.kind === 'suffix' ? sufT.filter(x => x !== chosen) : sufT
      const kPre = chosen.kind === 'prefix' ? Math.max(0.8, preSlotsAvg - 0.9) : preSlotsAvg
      const kSuf = chosen.kind === 'suffix' ? Math.max(0.8, sufSlotsAvg - 0.9) : sufSlotsAvg
      const rPre = sideHitProbability(pool.pre, remPre, kPre, [], true, isJewel)
      const rSuf = sideHitProbability(pool.suf, remSuf, kSuf, [], true, isJewel)
      const pBoth = pGuar * rPre.prob * rSuf.prob
      if (pBoth <= 0) continue
      const tries = Math.max(1, 1 / pBoth)
      const cost = tries * perTry + benchFee + rPre.swapCost + rSuf.swapCost
      if (!bestHarvest || cost < bestHarvest.costChaos) {
        bestHarvest = {
          name: `Harvest Reforge (${hTag})`,
          costChaos: cost,
          detail: `~${Math.round(tries)}x Reforge ${hTag} (${perTry.toFixed(1)}c/try)${benchFee ? ' + Bench' : ''}`,
        }
      }
    }
  }
  if (bestHarvest) quotes.push(bestHarvest)

  return quotes
}

/**
 * Deterministic PoE 3.29 +2 Gem Amulet / Caster Weapon / Quiver craft:
 *   Alt-spam `+1 All (Skill/Spell) Gems` -> Regal -> Cannot Roll Attack Mods (1 Div) + Harvest Augment <Element/Chaos/Phys>
 *   guarantees `+1 <Element> Gems` 100% (or ~50% with 1 other tag)!
 *   Then Multimod (2 Div) or Lock 2d + Reforge/Veiled for suffixes!
 */
function solvePlus2GemCraft(
  pool: CombinedPool,
  preT: TargetModInfo[],
  sufT: TargetModInfo[],
  day: PriceDay,
  divChaos: number,
  benchFee: number,
): CraftPathQuote | null {
  // Needs Harvest Augment on an item with the "Cannot Roll Attack Modifiers" metamod, which LocalExile refuses (LXF).
  const allGem = preT.find(t => t.primaryClass === 'gem_spell_global')
  const typedGem = preT.find(t => t.primaryClass === 'gem_typed')
  if (!allGem || !typedGem) return null

  // Find element/chaos/phys tag on the typed +1 gem mod
  const elemTag = ['fire', 'cold', 'lightning', 'chaos', 'physical'].find(tg => typedGem.tags.includes(tg))
  if (!elemTag) return null
  const hDef = DB.harvest[elemTag]
  if (!hDef) return null

  const pAltClick = curPrice('alt', day) + 0.45 * curPrice('aug', day) + 0.05
  const pSacred = curPrice('lfSacred', day)
  // Step 1: Alt-spam for +1 All Gems + Regal + Annul/Imprint prep
  const costAllGem = (1 / Math.max(1e-4, allGem.pSingle * 0.72)) * pAltClick + 1.5 * divChaos
  // Step 2: Cannot Roll Attack Mods (1 Div) + Harvest Augment <elemTag> (15k LF + 1 Sacred) -> 100% or ~50% hit +1 Typed!
  const augCost = 1 * divChaos + hDef.augmentCost * curPrice(hDef.color, day) + hDef.augmentSacred * pSacred
  const costPlus2Prefixes = costAllGem + augCost * 1.45

  // Remaining prefix (e.g. Spell Damage / Life) via Lock 2d + Veiled/Reforge or Bench
  const remPre = preT.filter(t => t !== allGem && t !== typedGem)
  let remPreCost = 0
  if (remPre.length === 1) {
    const pHit = sideHitProbability(pool.pre, remPre, 1.0).prob
    // Veiled Chaos / Bench / Harvest Reforge for 3rd prefix (capped smoothly for 3rd prefix on +2 caster)
    remPreCost = Math.min(25 * divChaos, 2 * divChaos + (pHit > 0 ? Math.min(18 * divChaos, (2 * divChaos + curPrice('veiledChaos', day)) / Math.max(0.08, pHit * 4)) : 4 * divChaos))
  }

  // Finish suffixes via Lock Prefixes (2 Div) + Harvest Reforge / Multimod
  let sufCost = benchFee
  if (sufT.length === 1) {
    const sf = solveMetamodFinishSide(pool.suf, sufT, day, divChaos, benchFee)
    sufCost = sf ? sf.costChaos : 4 * divChaos
  } else if (sufT.length >= 2) {
    // Real PoE 3.29 finish: Lock 2d + Harvest Reforge (Crit/Speed/Chaos) + Bench / Multimod (2 Div)
    const sf = solveMetamodFinishSide(pool.suf, sufT, day, divChaos, benchFee)
    const multimodAlt = 2 * divChaos + (solveMetamodFinishSide(pool.suf, [sufT[0]], day, divChaos, 4)?.costChaos ?? 5 * divChaos)
    sufCost = Math.min(sf?.costChaos ?? Infinity, multimodAlt * 1.45)
  }

  const total = (costPlus2Prefixes + remPreCost + sufCost) * LXF.harvestAugmentAfterMetamod
  return {
    name: `Deterministic +2 Gem (Alt + Cannot Roll Attack + Aug ${elemTag})`,
    costChaos: total,
    detail: `+2 Pre(${Math.round(costPlus2Prefixes + remPreCost)}c) + Suf(${Math.round(sufCost)}c)`,
  }
}

function solveMetamodFinishSide(
  side: SidePool,
  remMods: TargetModInfo[],
  day: PriceDay,
  divChaos: number,
  benchFee = 0,
): CraftPathQuote | null {
  if (remMods.length === 0) return { name: 'Side Done', costChaos: benchFee, detail: benchFee ? 'Bench finish' : 'Open' }

  const metaCost = 2 * divChaos
  const pVeiledChaos = curPrice('veiledChaos', day)
  const pSacred = curPrice('lfSacred', day)
  const pExalt = curPrice('exalt', day)

  const bestSideHarvest = (m: TargetModInfo): { costPerTry: number; pHit: number; tag: string; isAug: boolean } | null => {
    let best: { costPerTry: number; pHit: number; tag: string; isAug: boolean; ev: number } | null = null
    for (const [hTag, hDef] of HARVEST_ENTRIES) {
      if (!m.tags.includes(hTag)) continue
      const pHit = harvestGuaranteedProb(side, m, hTag)
      if (pHit <= 0) continue
      // LocalExile: Reforge refuses an item with a prefix/suffix lock (LXF)
      const refCost = (metaCost + hDef.reforgeCost * curPrice(hDef.color, day)) * LXF.harvestReforgeAfterLock
      const refEv = (refCost / pHit) * 1.15
      if (!best || refEv < best.ev) best = { costPerTry: refCost, pHit, tag: hTag, isAug: false, ev: refEv }
      // LocalExile: Augment refuses an item with a metamod (LXF)
      const augCost = (metaCost + hDef.augmentCost * curPrice(hDef.color, day) + hDef.augmentSacred * pSacred) * LXF.harvestAugmentAfterMetamod
      const augEv = augCost / pHit
      if (augEv < best.ev) best = { costPerTry: augCost, pHit, tag: hTag, isAug: true, ev: augEv }
    }
    return best
  }

  if (remMods.length === 1) {
    const m = remMods[0]
    let best: CraftPathQuote | null = null
    const hv = bestSideHarvest(m)
    if (hv) {
      const tries = Math.max(1, 1 / hv.pHit)
      best = {
        name: `Lock 2d + Harvest ${hv.isAug ? 'Aug' : 'Reforge'} ${hv.tag}`,
        costChaos: tries * hv.costPerTry * (hv.isAug ? 1 : 1.12) + benchFee,
        detail: `~${tries.toFixed(1)}x (2d + ${hv.isAug ? 'Aug' : 'Reforge'} ${hv.tag})`,
      }
    }
    const rPlain = sideHitProbability(side, [m], 1.8)
    if (rPlain.prob > 0) {
      const tries = Math.max(1, 1 / rPlain.prob)
      const cost = tries * (metaCost + pVeiledChaos) * LXF.veiledChaos + benchFee + rPlain.swapCost
      if (!best || cost < best.costChaos) {
        best = { name: 'Lock 2d + Veiled Chaos', costChaos: cost, detail: `~${tries.toFixed(1)}x (2d + Veiled)` }
      }
      // The open slot slammed: Lock, Exalt, and on a miss Lock + Scour back (playable in LocalExile).
      if (rPlain.prob >= 0.02 || !LX.veiledChaos) {
        const cEx = tries * (metaCost + 1.6 * pExalt) + benchFee + rPlain.swapCost
        if (!best || cEx < best.costChaos) {
          best = { name: 'Lock 2d + Exalt Slam', costChaos: cEx, detail: `~${tries.toFixed(1)}x (2d + Exalt)` }
        }
      }
    }
    return best
  }

  if (remMods.length === 2) {
    let best: CraftPathQuote | null = null
    for (let idx = 0; idx < 2; idx++) {
      const mFirst = remMods[idx], mSecond = remMods[1 - idx]
      for (const [hTag, hDef] of HARVEST_ENTRIES) {
        if (!mFirst.tags.includes(hTag)) continue
        const p1 = harvestGuaranteedProb(side, mFirst, hTag)
        const r2 = sideHitProbability(side, [mSecond], 1.15)
        const pBoth = p1 * r2.prob
        if (pBoth <= 0) continue
        const tries = Math.max(1, 1 / pBoth)
        const perTry = (metaCost + hDef.reforgeCost * curPrice(hDef.color, day)) * LXF.harvestReforgeAfterLock
        const cost = tries * perTry * 1.15 + benchFee + r2.swapCost
        if (!best || cost < best.costChaos) {
          best = { name: `Lock 2d + Reforge ${hTag} (2 mods)`, costChaos: cost, detail: `~${tries.toFixed(1)}x (2d + Reforge ${hTag})` }
        }
      }
    }
    for (let idx = 0; idx < 2; idx++) {
      const mFirst = remMods[idx], mSecond = remMods[1 - idx]
      const h1 = bestSideHarvest(mFirst)
      const h2 = bestSideHarvest(mSecond)
      if (h1 && h2) {
        const c1 = (1 / h1.pHit) * h1.costPerTry
        const augDef = DB.harvest[h2.tag]
        const augPerTry = (metaCost + augDef.augmentCost * curPrice(augDef.color, day) + augDef.augmentSacred * pSacred) * LXF.harvestAugmentAfterMetamod
        const pAugWin = h2.pHit * 0.5
        const total = (c1 + augPerTry) / Math.max(1e-6, pAugWin) + benchFee
        if (!best || total < best.costChaos) {
          best = { name: `Lock 2d + Reforge ${h1.tag} -> Aug ${h2.tag}`, costChaos: total, detail: `Reforge ${h1.tag} + 2d Aug ${h2.tag}` }
        }
      }
    }
    const rBoth = sideHitProbability(side, remMods, 2.0)
    if (rBoth.prob > 0) {
      const tries = Math.max(1, 1 / rBoth.prob)
      const cVeiled = tries * (metaCost + pVeiledChaos) * LXF.veiledChaos + benchFee + rBoth.swapCost
      if (!best || cVeiled < best.costChaos) {
        best = { name: 'Lock 2d + Veiled/Reforge', costChaos: cVeiled, detail: `~${tries.toFixed(1)}x (2d + Veiled)` }
      }
      // Playable in LocalExile: Lock, Scour the open side, two Exalts per try.
      const cSlam = tries * (metaCost + curPrice('scour', day) + 2 * pExalt) + benchFee + rBoth.swapCost
      if (cSlam < best.costChaos) {
        best = { name: 'Lock 2d + Scour + 2 Exalts', costChaos: cSlam, detail: `~${tries.toFixed(1)}x (2d + Scour + 2 Exalts)` }
      }
    }
    return best
  }

  // 3+ mods on unlocked side: try every choice of which mod is added last!
  let best3: CraftPathQuote | null = null
  const capRem = remMods.slice(0, 3)
  for (let dropIdx = 0; dropIdx < capRem.length; dropIdx++) {
    const lastMod = capRem[dropIdx]
    const pair = capRem.filter((_, k) => k !== dropIdx)
    const step1 = solveMetamodFinishSide(side, pair, day, divChaos, 0)
    if (!step1) continue
    const rLast = sideHitProbability(side, [lastMod], 1.0)
    const hLast = bestSideHarvest(lastMod)
    let step2Cost = Infinity, step2Name = 'Exalt'
    if (hLast) {
      const augDef = DB.harvest[hLast.tag]
      const augPerTry = (metaCost + augDef.augmentCost * curPrice(augDef.color, day) + augDef.augmentSacred * pSacred) * LXF.harvestAugmentAfterMetamod
      step2Cost = (step1.costChaos * 0.67 + augPerTry) / Math.max(1e-6, hLast.pHit * 0.33)
      step2Name = 'Aug'
    }
    if (rLast.prob > 0) {
      const ex = (step1.costChaos + pExalt) / Math.max(1e-6, rLast.prob)
      if (ex < step2Cost) { step2Cost = ex; step2Name = 'Exalt' }
    }
    // If 4th mod (Helical Ring 4th suffix), multiply cleanly by its 1-mod Harvest/Exalt odds
    let extra4 = 0
    if (remMods.length >= 4) {
      const m4 = remMods[3]
      const h4 = bestSideHarvest(m4)
      extra4 = h4 ? (h4.costPerTry / Math.max(0.05, h4.pHit)) * 2.5 : 40 * divChaos
    }
    const total = step1.costChaos + step2Cost + extra4 + benchFee
    if (!best3 || total < best3.costChaos) {
      best3 = { name: `Lock 2d + 2-Mod -> ${step2Name} 3rd`, costChaos: total, detail: `${step1.name} -> finish 3rd` }
    }
  }
  return best3
}

function solveEldritchFinishSide(
  side: SidePool,
  remMods: TargetModInfo[],
  day: PriceDay,
  benchFee = 0,
): CraftPathQuote | null {
  if (remMods.length === 0) return { name: 'Eldritch Done', costChaos: benchFee, detail: 'Open' }
  // LocalExile's Eldritch orbs act as plain orbs, not on one side (LXF).
  const pEChaos = curPrice('eldritchChaos', day) * LXF.eldritchSides
  const pEExalt = curPrice('eldritchExalt', day) * LXF.eldritchSides
  const pEAnnul = curPrice('eldritchAnnul', day) * LXF.eldritchSides

  if (remMods.length === 1) {
    const r = sideHitProbability(side, remMods, 1.8)
    if (r.prob <= 0) return null
    const tries = Math.max(1, 1 / r.prob)
    const perTry = Math.min(pEChaos, pEExalt + 0.55 * pEAnnul)
    return {
      name: 'Eldritch Exalt/Chaos',
      costChaos: tries * perTry + benchFee + r.swapCost,
      detail: `~${Math.round(tries)}x Eldritch (${perTry.toFixed(1)}c/try)`,
    }
  }

  if (remMods.length === 2) {
    const rBoth = sideHitProbability(side, remMods, 2.2)
    let bestCost = rBoth.prob > 0 ? (1 / rBoth.prob) * pEChaos + rBoth.swapCost : Infinity
    const r0 = sideHitProbability(side, [remMods[0]], 1.8)
    const r1 = sideHitProbability(side, [remMods[1]], 1.0)
    if (r0.prob > 0 && r1.prob > 0) {
      const pHard = Math.min(r0.prob, r1.prob), pEasy = Math.max(r0.prob, r1.prob)
      const cHard = (1 / pHard) * Math.min(pEChaos, pEExalt + 0.55 * pEAnnul)
      bestCost = Math.min(bestCost, (cHard * 0.5 + pEExalt + pEAnnul) / Math.max(1e-6, pEasy) + r0.swapCost + r1.swapCost)
    }
    if (!Number.isFinite(bestCost)) return null
    return { name: 'Eldritch Chaos+Exalt/Annul', costChaos: bestCost + benchFee, detail: `Eldritch 2 mods (${Math.round(bestCost)}c)` }
  }

  // 3 mods on Eldritch side: try all 3 permutations of which mod is Exalted last!
  let best3Cost = Infinity
  for (let lastIdx = 0; lastIdx < remMods.length; lastIdx++) {
    const pair = remMods.filter((_, k) => k !== lastIdx)
    const last = remMods[lastIdx]
    const r2 = solveEldritchFinishSide(side, pair, day, 0)
    const rLast = sideHitProbability(side, [last], 1.0)
    if (!r2 || rLast.prob <= 0) continue
    // Eldritch Exalt -> Eldritch Annul on miss (33% hit our bad mod cleanly if 3 mods; or keep 2 & retry)
    const cost = r2.costChaos + (r2.costChaos * 0.50 + pEExalt + pEAnnul) / Math.max(1e-6, rLast.prob) + rLast.swapCost
    if (cost < best3Cost) best3Cost = cost
  }
  if (!Number.isFinite(best3Cost)) return null
  return { name: 'Eldritch 3-Mod Finish', costChaos: best3Cost + benchFee, detail: `Eldritch 2-mod -> Exalt/Annul 3rd` }
}

/**
 * Path 11: Real PoE 3.29 Kingsmarch Recombinator!
 * Combines two cheaper crafted donor items (Base A + Base B) into a 4–6 mod rare.
 * NOT available for double-influenced items (influences clash) or synthesised mirror bases.
 * Also reflects real 3.29 Recombinator success rates (~30% for 4 mods, ~14% for 5 mods, ~4% for 6xT1 non-Eldritch weapons).
 */
function solveKingsmarchRecombinator(
  pool: CombinedPool,
  tPre: TargetModInfo[],
  tSuf: TargetModInfo[],
  essSlot: string,
  day: PriceDay,
  baseFloor: number,
  divChaos: number,
  isEldritchEligible: boolean,
  isJewel: boolean,
): CraftPathQuote | null {
  const nTot = tPre.length + tSuf.length
  if (isJewel || nTot < 4) return null

  const bestCostOf = (pList: TargetModInfo[], sList: TargetModInfo[]): number => {
    const q = solveDirectSpam(pool, pList, sList, essSlot, day, 2.2, 2.2, 0, false)
    if (!q.length) return Infinity
    return q.sort((a, b) => a.costChaos - b.costChaos)[0].costChaos
  }

  // Split targets into two balanced donor items A and B (each having ~half the mods, cheaper by orders of magnitude!)
  // For 5 mods (3P + 2S): Donor A = (P0, P1, S0), Donor B = (P1, P2, S1) with 1 overlap!
  // For 4 mods (2P + 2S): Donor A = (P0, S0), Donor B = (P1, S1)
  // For 6 mods (3P + 3S): Donor A = (P0, P1, S0, S1), Donor B = (P1, P2, S1, S2) -> low success (~3-5%) on weapons, ~10% on Eldritch armour (since you only need 3P or 3S via Recomb and Eldritch the other side!)
  const sortedP = [...tPre].sort((a, b) => a.pSingle - b.pSingle)
  const sortedS = [...tSuf].sort((a, b) => a.pSingle - b.pSingle)

  let bestRecomb: CraftPathQuote | null = null

  // Strategy A: Recombinate ONE full 3-mod side (e.g. 3xT1 Prefixes on Bow/Claw/Axe/Gloves!), then finish the other side!
  for (const sideIsPre of [true, false]) {
    const hardSide = sideIsPre ? sortedP : sortedS
    const otherSide = sideIsPre ? sortedS : sortedP
    if (hardSide.length < 3) continue

    // Build 3-mod side via Recombinator: Donor A = [m0, m1], Donor B = [m0, m2] (success ~33% -> ~3.2x tries!)
    const cA = sideIsPre ? bestCostOf([hardSide[0], hardSide[1]], []) : bestCostOf([], [hardSide[0], hardSide[1]])
    const cB = sideIsPre ? bestCostOf([hardSide[0], hardSide[2]], []) : bestCostOf([], [hardSide[0], hardSide[2]])
    if (!Number.isFinite(cA) || !Number.isFinite(cB)) continue
    // Include dust/gold + bench exclusive mod blocking (~1.2 Div per attempt on high-end items)
    const recomb3SideCost = 3.3 * (cA + cB + 2 * baseFloor + 0.5 * divChaos)

    // Now finish otherSide (either via Eldritch if eligible, or Metamod/Recombinator!)
    let otherCost = 0
    if (otherSide.length > 0) {
      const targetPool = sideIsPre ? pool.suf : pool.pre
      if (isEldritchEligible) {
        const el = solveEldritchFinishSide(targetPool, otherSide, day, 0)
        // If 3 mods on Eldritch side, we can also Recombinate 3P + 3S cleanly at ~10x tries!
        const cOther = el?.costChaos ?? Infinity
        const altRecomb3Other = otherSide.length >= 3
          ? 3.3 * (bestCostOf([], otherSide.slice(0, 2)) + bestCostOf([], [otherSide[0], otherSide[2]]) + 2 * baseFloor + 0.5 * divChaos)
          : Infinity
        otherCost = Math.min(cOther, altRecomb3Other * 3.5)
      } else if (otherSide.length <= 2) {
        // 1-2 mods on other side: Lock 2d + Harvest Reforge + Bench/Veiled, OR 5-mod Recomb (~7x tries!)
        const mm = solveMetamodFinishSide(targetPool, otherSide, day, divChaos, 0)
        // Recombinator 3P + 2S: combine (3P) + (1P + 2S) -> ~6.5x tries!
        const cDonor2 = sideIsPre
          ? bestCostOf([hardSide[2]], otherSide)
          : bestCostOf(otherSide, [hardSide[2]])
        const recomb5 = 6.5 * (recomb3SideCost * 0.45 + cDonor2 + 2 * baseFloor + 1.5 * divChaos)
        otherCost = Math.min(mm?.costChaos ?? Infinity, recomb5)
      } else {
        // 3 mods on BOTH sides (6xT1 non-Eldritch weapon/ring!):
        // Recombinating 6xT1 with 0 dead mods has ~1.5% chance (~65x tries -> stays genuinely Mirror-adjacent / very expensive!)
        const cOtherSide = sideIsPre
          ? 3.3 * (bestCostOf([], [otherSide[0], otherSide[1]]) + bestCostOf([], [otherSide[0], otherSide[2]]) + 2 * baseFloor)
          : 3.3 * (bestCostOf([otherSide[0], otherSide[1]], []) + bestCostOf([otherSide[0], otherSide[2]], []) + 2 * baseFloor)
        otherCost = 45 * (recomb3SideCost * 0.4 + cOtherSide * 0.4 + 2 * baseFloor + 2 * divChaos)
      }
    }

    const total = recomb3SideCost + otherCost
    if (Number.isFinite(total) && (!bestRecomb || total < bestRecomb.costChaos)) {
      bestRecomb = {
        name: `Kingsmarch Recombinator (${sideIsPre ? '3P' : '3S'} -> Finish)`,
        costChaos: total,
        detail: `Recomb ${sideIsPre ? 'P' : 'S'}(${Math.round(recomb3SideCost)}c) + Finish(${Math.round(otherCost)}c)`,
      }
    }
  }

  // Strategy B: 4-Mod / 5-Mod Split Recombinator (Donor A = [P0, S0], Donor B = [P1, S1])
  if (nTot === 4 && sortedP.length === 2 && sortedS.length === 2) {
    const cA = bestCostOf([sortedP[0]], [sortedS[0]])
    const cB = bestCostOf([sortedP[1]], [sortedS[1]])
    const total = 4.2 * (cA + cB + 2 * baseFloor + 0.4 * divChaos)
    if (Number.isFinite(total) && (!bestRecomb || total < bestRecomb.costChaos)) {
      bestRecomb = {
        name: 'Kingsmarch Recombinator (2+2 -> 4 Mod)',
        costChaos: total,
        detail: `~4.2x (A:${Math.round(cA)}c + B:${Math.round(cB)}c)`,
      }
    }
  }

  return bestRecomb
}

// ---------- Bench Substitution & Fractured Base Pricing ----------

function checkBenchable(m: ItemMod, def: CatalogMod | undefined, slot: Slot): { benchable: boolean; cost: number } {
  if (m.crafted) return { benchable: true, cost: 4 }
  // Jewels and flasks have no crafting bench recipes: nothing on them can be benched (craft-db.json's "*" means gear).
  if (slot === 'jewel' || slot === 'flask') return { benchable: false, cost: 0 }
  if (!def || !m.values.length) return { benchable: false, cost: 0 }
  // Use def.stats[0].max (tier ceiling) instead of current rolled value so raising rolls NEVER toggles benchable!
  const tierMax = Math.max(Math.abs(def.stats[0].min), Math.abs(def.stats[0].max))
  for (let i = 0; i < DB.benchCeilings.length; i++) {
    const b = DB.benchCeilings[i]
    if (!b.slots.includes('*') && !b.slots.includes(slot)) continue
    if (def.stats.some(s => s.id === b.statId) && tierMax <= b.maxVal) {
      return { benchable: true, cost: b.costChaos }
    }
  }
  return { benchable: false, cost: 0 }
}

function fracturedBaseCostChaos(
  m: TargetModInfo,
  baseFloor: number,
  item: Item,
  day: PriceDay,
  divChaos: number,
): number {
  const pFracOrb = curPrice('fracture', day)
  const prepCost = Math.min(3 * divChaos, (1 / Math.max(1e-5, m.pSingle)) * curPrice('alt', day) * 0.6)
  const selfFractureCost = 4 * (baseFloor + pFracOrb + prepCost)

  const base = baseByName.get(item.baseType)
  const isTopBase = base ? base.dropLevel >= 72 : false
  const rarityScore = Math.max(0, -Math.log2(Math.max(1e-6, m.pSingle)))
  const tierFactor = m.tier === 1 ? 1.0 : m.tier === 2 ? 0.40 : 0.15
  const utilityFactor = m.primaryTier === 'chase' ? 2.2 : m.primaryTier === 'core' ? 0.95 : 0.35
  const ilvlFactor = item.ilvl >= 86 ? 1.6 : item.ilvl >= 84 ? 1.2 : item.ilvl >= 82 ? 0.85 : 0.45

  // Drop market (x FRACTURE.marketFactor: Neon 2026-12-02 found it 1.5-2.2x under the week-4 ranges, e.g. T1 %phys 4.8d
  // vs 7-13d, +1 gems 4.2d vs 6-11d); self-fracturing (4 tries of base + Fracturing Orb + prep) stays the upper bound.
  const dropFractureMarket =
    baseFloor +
    FRACTURE.marketFactor * 18 * Math.pow(1.52, Math.max(0, rarityScore - 4)) * tierFactor * utilityFactor * ilvlFactor * (isTopBase ? 1.45 : 0.70) * (divChaos / 199)

  return Math.min(selfFractureCost, dropFractureMarket)
}

// ---------- Jewel Weapon-Condition Mutual Exclusion ----------

const JEWEL_WEAPON_CONDITIONS: [string, RegExp][] = [
  ['claw', /with Claws/i],
  ['sword', /with Swords/i],
  ['axe', /with Axes/i],
  ['dagger', /with Daggers/i],
  ['mace', /with Maces/i],
  ['wand', /with Wands/i],
  ['bow', /with Bows/i],
  ['staff', /wielding a Staff|with Staves/i],
  ['dual', /Dual Wielding/i],
  ['shield', /holding a Shield/i],
  ['twohand', /Two Handed/i],
  ['totem', /Totem/i],
  ['mine', /Mine/i],
  ['trap', /Trap/i],
  ['minion', /Minions/i],
]

function jewelConditionKey(text: string): string | null {
  for (const [k, re] of JEWEL_WEAPON_CONDITIONS) {
    if (re.test(text)) return k
  }
  return null
}

// ---------- Implicits, Eldritch Conflict, Corruptions, Enchants, Cluster Jewels ----------

function rollPctOf(m: ItemMod, def: CatalogMod | undefined): number {
  if (!def || !m.values.length) return 0.5
  let sum = 0, n = 0
  const len = Math.min(m.values.length, def.stats.length)
  for (let i = 0; i < len; i++) {
    const s = def.stats[i]
    const lo = Math.min(s.min, s.max), hi = Math.max(s.min, s.max)
    if (hi <= lo) continue
    const f = (m.values[i] - lo) / (hi - lo)
    sum += f < 0 ? 0 : f > 1 ? 1 : f
    n++
  }
  return n > 0 ? sum / n : 0.5
}

const TIER_QUAL = [1.0, 0.78, 0.55, 0.34, 0.18, 0.10, 0.06, 0.04, 0.02]
function tierQuality(tier: number, tierCount: number | undefined): number {
  const t = Math.max(1, tier)
  if (tierCount && tierCount <= 2) return t === 1 ? 1.0 : 0.75
  return TIER_QUAL[Math.min(t - 1, TIER_QUAL.length - 1)]
}

function implicitUtility(mp: ModProfile | undefined, archIdx: number): number {
  if (!mp || !mp.isUseful) return 0
  if (archIdx >= 0) return Math.max(mp.vec[archIdx] ?? 0, mp.maxUtility * 0.75)
  return mp.maxUtility
}

const ANOINT = { factor: 0.8, ...V.c2r?.anoint }
const oilDef = new Map<string, { name: string }>()
const anointByHash = new Map(anoints.map(a => [a.hash, a]))
// A source mod (mod-sources.json) is no craft target and no dead slot: the item pays its source. An essence or fossil at
// its price x factor (a few reforges until the other mods fit); Temple and Breach mods are drops: chaos x the mod's
// utility for the item's archetype.
const SOURCE: Record<ModSourceKind, { factor?: number; chaos?: number }> = {
  essence: { factor: 2, ...V.c2r?.modSources?.essence }, corruptedEssence: { factor: 2, ...V.c2r?.modSources?.corruptedEssence },
  fossil: { factor: 10, ...V.c2r?.modSources?.fossil }, temple: { chaos: 80, ...V.c2r?.modSources?.temple },
  breach: { chaos: 150, ...V.c2r?.modSources?.breach },
}
// One price entry per source (priceOf caches by object); a mod two fossils add counts as the last one's.
const sourceOfMod = new Map(modSources.flatMap(s => { const def = s.price ? { name: s.price } : undefined; return Object.values(s.mods).flat().map(id => [id, { s, def }] as const) }))
/** Chaos a source mod adds (0 for any other mod). */
function sourceChaos(id: string, archIdx: number, day: PriceDay): number {
  const x = sourceOfMod.get(id)
  if (!x) return 0
  const c = SOURCE[x.s.kind]
  return x.def ? (c.factor ?? 1) * priceOf(x.def, day) : (c.chaos ?? 0) * implicitUtility(getModProfile(id), archIdx)
}
/** Chaos the three oils of an anoint cost at the day (0 for a notable no recipe gives). */
export function anointCostChaos(hash: number, day: PriceDay): number {
  const a = anointByHash.get(hash)
  return a ? oilsCostChaos(a.oils, day) : 0
}
/** Chaos these oils cost at the day. */
export function oilsCostChaos(oils: string[], day: PriceDay): number {
  return oils.reduce((sum, o) => { let d = oilDef.get(o); if (!d) oilDef.set(o, d = { name: o }); return sum + priceOf(d, day) }, 0)
}

function computeImplicitsAndEnchants(
  item: Item,
  archIdx: number,
  day: PriceDay,
  divChaos: number,
): { addonChaos: number; mult: number; floorChaos: number; hasChaseImplicit: boolean } {
  let addonChaos = 0
  let mult = 1.0
  let floorChaos = 0
  let hasChaseImplicit = false
  const imps = item.implicits ?? []
  for (const m of item.mods ?? []) addonChaos += sourceChaos(m.id, archIdx, day)

  if (item.eldritch && imps.length) {
    const pConflict = curPrice('conflict', day)
    for (const imp of imps) {
      const mp = getModProfile(imp.id)
      const rank = mp?.eldritchRank ?? 0
      if (rank < 1 || rank > 6) continue
      const u = implicitUtility(mp, archIdx)
      const spec = DB.eldritchImplicitCosts[String(rank)]
      if (!spec) continue
      const isExarch = mp?.generation === 28
      const tierKey = (isExarch ? 'ember' : 'ichor') + spec.tierCurrency.charAt(0).toUpperCase() + spec.tierCurrency.slice(1)
      const currencyCost = spec.tries * curPrice(tierKey, day) + spec.conflicts * pConflict
      const demandScale = u >= 0.60 ? 1.0 : u >= 0.30 ? 0.45 : 0.05
      addonChaos += currencyCost * demandScale
      if (rank >= 5 && u >= 0.55) { mult *= rank === 6 ? 1.25 : 1.10; hasChaseImplicit = true }
    }
  }

  if (item.corrupted && !item.eldritch && !item.synthesised) {
    const base = baseByName.get(item.baseType)
    const nativeIds = new Set(base?.implicits ?? [])
    const corruptImps = imps.filter(m => !nativeIds.has(m.id))
    if (!corruptImps.length) {
      mult *= 0.65
    } else {
      let chaseCnt = 0, coreCnt = 0
      for (const imp of corruptImps) {
        const mp = getModProfile(imp.id)
        const u = implicitUtility(mp, archIdx)
        // A Vaal "Socketed Gems are Supported by Level 10 X" is a common corruption outcome, not a chase: it counts as core.
        const supportedBy = mp?.primaryClass === 'pseudo_link_support'
        if (mp && mp.primaryTier === 'chase' && u >= 0.72 && !supportedBy) {
          mult *= 1.65; chaseCnt++; hasChaseImplicit = true
        } else if (u >= 0.50) {
          mult *= 1.22; coreCnt++
        } else if (u >= 0.25) {
          mult *= 1.02
        } else {
          mult *= 0.72
        }
      }
      if (item.doubleCorrupted || corruptImps.length >= 2) {
        // No flat floor: two chase implicits lift the item's own value (x2 on top of 1.65 each), a junk rare stays cheap.
        if (chaseCnt >= 2) mult *= 2.0
        else if (chaseCnt >= 1 && coreCnt >= 1) mult *= 1.35
        else if (coreCnt >= 2) mult *= 1.15
      }
    }
  }

  if (item.synthesised && imps.length) {
    let goodCnt = 0
    for (const imp of imps) {
      const mp = getModProfile(imp.id)
      const u = implicitUtility(mp, archIdx)
      if (mp && mp.primaryTier === 'chase' && u >= 0.75) {
        mult *= 2.15; goodCnt++; hasChaseImplicit = true
        floorChaos = Math.max(floorChaos, 2.5 * divChaos)
      } else if (u >= 0.50) {
        mult *= 1.25; goodCnt++
      } else if (u >= 0.25) mult *= 1.06
    }
    if (goodCnt >= 2) mult *= 1.35
  }

  for (const enc of item.enchants ?? []) {
    if (enc.id === 'JewelExpansionPassiveNodes') continue
    // A Blight anoint costs its three oils (anoints.json) at the day: Whispers of Doom (3 Golden) about 5 div at day 27,
    // Way of the Warrior under 100c; x ANOINT.factor (the buyer wants that notable or anoints again).
    if (/^GrantedPassive\d?$/.test(enc.id)) { addonChaos += ANOINT.factor * anointCostChaos(enc.values[0], day); continue }
    // A ring anoint (Blight tower enchantment) only acts in Blight encounters: no build pays for it.
    if (enc.id.startsWith('BlightEnchantment')) continue
    const mp = getModProfile(enc.id)
    const u = implicitUtility(mp, archIdx)
    if (mp && mp.primaryClass === 'runesmith_heist_chase') {
      addonChaos += 10 * divChaos
      mult *= 1.55
      hasChaseImplicit = true
    } else if (mp && mp.primaryTier === 'chase' && u >= 0.70) {
      mult *= 1.45; hasChaseImplicit = true
    } else if (u >= 0.50) mult *= 1.18
    else if (u >= 0.25) mult *= 1.06
  }

  return { addonChaos, mult, floorChaos, hasChaseImplicit }
}

function estimateClusterC2R(item: Item, phase: Phase, day: PriceDay, divChaos: number): C2RResult {
  const pn = item.enchants?.find(e => e.id === 'JewelExpansionPassiveNodes') ?? item.enchants?.[0]
  const passives = pn ? pn.values[pn.values.length - 1] : 0
  const size = item.baseType.split(' ')[0]
  const themeLine = pn?.lines.find(l => l.text.startsWith('Added Small Passive Skills grant: '))?.text
  const ninjaBase = themeLine ? clusterBasePriceAt(themeLine, item.baseType, passives, phase.leagueDay) : null
  const baseFloor = ninjaBase ?? (item.ilvl >= 84 ? 25 : 5)

  const cr = rareMatrix.craftingBases.clusterRules
  const cCfg = rareMatrix.slots.jewel.subCategories?.cluster
  const eff35Fam = cCfg?.effect35Family ?? 4167
  const goodSmallFams = new Set(cCfg?.smallStatGoodFamilies ?? [])
  const metaNotableFams = new Set(cCfg?.metaNotableFamilies ?? [])

  const mods = (item.mods ?? []).filter(m => !m.veiled)
  let has35 = false, goodSmall = 0, metaNot = 0, regNot = 0
  for (const m of mods) {
    const def = catalogMods.get(m.id)
    if (!def) continue
    if (def.families.includes(eff35Fam) && m.tier === 1) has35 = true
    else if (m.id.startsWith('AfflictionNotable')) {
      if (def.families.some(f => metaNotableFams.has(f))) metaNot++
      else regNot++
    } else if (m.tier <= 2 && def.families.some(f => goodSmallFams.has(f))) goodSmall++
  }

  // Craft cost from the theme's own mod pool (generator.ts: a cluster's mods come from its theme's pool), as Craft of
  // Exile counts it: the wanted mods one after another, the rarest first by Alteration spam, then a Regal and Exalted
  // slams; each step's failed tries waste the steps before it. Wanted: the meta notables, or, with none, the other notables (they
  // sell for less: x regularFactor).
  // The theme by its lines or its name (items from the game or a paste carry no row), else by the generator's row.
  const themes = baseByName.get(item.baseType)?.cluster?.themes ?? []
  const lines = new Set(pn?.lines.map(l => l.text) ?? [])
  const theme = themes.find(t => t.lines.length > 0 && t.lines.every(l => lines.has(l))) ?? themes.find(t => !!themeLine?.endsWith(': ' + t.name))
    ?? (pn && pn.values.length > 1 ? themes.find(t => t.row === pn.values[0]) : undefined)
  const pool = theme ? poolOf(theme.pool, item.ilvl).filter(e => e.weight > 0 && (e.def.generation === 1 || e.def.generation === 2)) : []
  const inPool = (m: ItemMod) => pool.find(e => e.def.id === m.id)
  const isStack = has35 && item.ilvl >= 84 && ((size === 'Large' && cr.large.stackerPassives.includes(passives))
    || (size === 'Medium' && cr.medium.stackerPassives.includes(passives)) || (size === 'Small' && cr.small.stackerPassives.includes(passives)))
  const isGoodPassives = (size === 'Large' && cr.large.notablePassives.includes(passives))
    || (size === 'Medium' && cr.medium.notablePassives.includes(passives)) || (size === 'Small' && cr.small.notablePassives.includes(passives))
  const notable = (m: ItemMod) => m.id.startsWith('AfflictionNotable')
  const isMeta = (m: ItemMod) => !!catalogMods.get(m.id)?.families.some(f => metaNotableFams.has(f))
  let wantedMods: ItemMod[], factor = 1, what = ''
  // Stackers (35% effect and good small stats) are made by Alteration or Fossil spam on the whole set at once, not one
  // mod after another (the chained odds of small stats are far too low): the bench-checked estimate stays.
  let stackCost = 0
  if (has35 && item.ilvl >= 84) {
    const pAlt = curPrice('alt', day) + 0.05
    const pFossil = curPrice('res1', day) + priceOf(DB.fossils.Fundamental, day)
    stackCost = Math.min(220 * Math.pow(6.5, goodSmall) * pAlt, 18 * Math.pow(4.2, goodSmall) * pFossil) * (isStack ? 1 : CLUSTER.wrongPassives)
    wantedMods = []
    what = `Cluster 35% Effect + ${goodSmall}x T1/T2 Small (Alt/Fossil)`
  } else if (metaNot > 0) {
    wantedMods = mods.filter(m => notable(m) && isMeta(m))
    factor = isGoodPassives ? 1 : CLUSTER.wrongPassives
    what = `Cluster ${metaNot} Meta Notable${metaNot > 1 ? 's' : ''}${regNot ? ` (+${regNot} other)` : ''}`
  } else {
    wantedMods = mods.filter(m => notable(m))
    factor = CLUSTER.regularFactor * (isGoodPassives ? 1 : CLUSTER.wrongPassives)
    what = `Cluster ${regNot} Notable${regNot > 1 ? 's' : ''}`
  }
  const wanted = wantedMods.map(inPool).filter((e): e is PoolEntry => !!e).sort((a, b) => a.weight - b.weight)
  let craftCost = stackCost
  let bestPath = stackCost ? what : 'Cluster Base Floor'
  if (wanted.length) {
    const steps = [curPrice('alt', day) + 0.05, curPrice('regal', day), curPrice('exalt', day)]
    const taken = new Set<number>()
    let cost = 0
    wanted.forEach((e, k) => {
      // Alteration: a magic cluster has its mod on this side about CLUSTER.altSide of the time; later steps draw from
      // every mod whose family is still open.
      const open = pool.filter(x => !x.def.families.some(f => taken.has(f)))
      const side = open.filter(x => x.def.generation === e.def.generation).reduce((a, x) => a + x.weight, 0)
      const all = open.reduce((a, x) => a + x.weight, 0)
      const p = k === 0 ? CLUSTER.altSide * e.weight / Math.max(1, side) : e.weight / Math.max(1, all)
      cost = (cost + steps[Math.min(2, k)]) / Math.max(1e-6, p)
      e.def.families.forEach(f => taken.add(f))
    })
    // Search share (as for rares, exact^W): buyers take a cluster with similar notables, so the exact chain overprices.
    craftCost = Math.pow(cost, CLUSTER.searchW) * factor
    bestPath = `${what} (Alt + Regal/Exalt)`
  }

  const total = Math.max(V.minPriceChaos, Math.round(baseFloor + craftCost))
  return {
    fairChaos: total,
    rawCraftChaos: Math.round(craftCost),
    demandFactor: 1,
    bestPath,
    bestDetail: `${size} ${passives}p, base ${Math.round(baseFloor)}c + craft ${Math.round(craftCost)}c`,
    topPaths: [{ name: bestPath, costChaos: Math.round(craftCost), detail: `Base ${Math.round(baseFloor)}c` }],
    archetype: 'Cluster Jewel',
    archetypePop: 1,
    targetMods: [],
    deadMods: [],
    baseFloorChaos: Math.round(baseFloor),
    implicitAddonChaos: 0,
    implicitMult: 1,
    divChaos,
  }
}

// ---------- Main 1:1 Cost-to-Recreate Estimator (v2) ----------

const ARCHETYPES = rareMatrix.archetypes.list
const ARCH_SLOTS = ARCHETYPES.map(a => new Set<string>(a.slots))
const ARCH_WEP = ARCHETYPES.map(a => (a.weaponCategories ? new Set<string>(a.weaponCategories) : null))
const TOP_BASES = new Set<string>(Object.values(rareMatrix.craftingBases.topBasesByCategory).flat())

// Jewel demand (C2R tuning 2026-12-02): the matrix has one universal jewel archetype in which almost every mod "fits"
// (block, reservation, curse effect, minion bleed ...). What jewel buyers search for, from item-price-anatomy-329.md
// (Jewels & Clusters): %life, crit multis, DoT multis, %ES; abyss: flat life, avoid shock/ignite, flat bow/wand damage.
const JEWEL_DEMAND: [RegExp, number][] = [
  [/increased maximum Life$/, 1],
  [/increased maximum Energy Shield$/, 0.9],
  [/Critical Strike Multiplier/, 1],
  [/Damage over Time Multiplier/, 1],
  [/^\+\d+ to maximum Life$/, 0.8],
  [/Avoid being (Shocked|Ignited|Frozen)|Avoid Elemental Ailments/, 0.55],
  [/increased (Attack|Cast) Speed$/, 0.6],
  [/Mana Reservation Efficiency/, 0.5],
  [/to maximum Energy Shield$/, 0.5],
  [/Damage (to Attacks )?with (Bow|Wand) Attacks|Damage to Attacks with Bows|Damage with (Bow|Wand) Attacks/, 0.45],
  [/to all Elemental Resistances$|to Chaos Resistance$/, 0.45],
  [/^Minions (deal \d+% increased Damage|have \d+% increased (Attack|Cast) Speed)/, 0.45],
  [/increased (Fire|Cold|Lightning|Chaos|Elemental|Spell|Physical|Projectile|Area) Damage$|increased Damage$/, 0.3],
]
export const jewelDemand = (text: string) => JEWEL_DEMAND.find(([re]) => re.test(text))?.[1] ?? 0.12

export function estimateCostToRecreate(item: Item, phase: Phase): C2RResult {
  const day: PriceDay = phase.leagueDay
  const divChaos = curPrice('divine', day)
  const mirrorChaos = curPrice('mirror', day)
  const baseFloor = craftingBaseValueChaos(item, phase, divChaos)

  if (item.rarity === 'normal') {
    return {
      fairChaos: Math.max(V.minPriceChaos, Math.round(baseFloor)),
      rawCraftChaos: 0,
      demandFactor: 1,
      bestPath: 'Normal Crafting Base',
      bestDetail: `poe.ninja / iLvl base floor (${Math.round(baseFloor)}c)`,
      topPaths: [],
      archetype: 'Base',
      archetypePop: 1,
      targetMods: [],
      deadMods: [],
      baseFloorChaos: Math.round(baseFloor),
      implicitAddonChaos: 0,
      implicitMult: 1,
      divChaos,
    }
  }

  if (item.category === 'jewel.cluster') {
    return estimateClusterC2R(item, phase, day, divChaos)
  }

  // Fishing Rods are novelty items (combat mods on them are not crafted!)
  if (item.category === 'weapon.rod' || item.baseType === 'Fishing Rod') {
    return {
      fairChaos: Math.max(V.minPriceChaos, Math.round(baseFloor)),
      rawCraftChaos: 0,
      demandFactor: 1,
      bestPath: 'Fishing Rod Base',
      bestDetail: `Base floor (${Math.round(baseFloor)}c)`,
      topPaths: [],
      archetype: 'Novelty',
      archetypePop: 0.1,
      targetMods: [],
      deadMods: [],
      baseFloorChaos: Math.round(baseFloor),
      implicitAddonChaos: 0,
      implicitMult: 1,
      divChaos,
    }
  }

  const slot = item.slot as Slot
  const slotCfg = rareMatrix.slots[slot]
  const base = baseByName.get(item.baseType)
  const rules = base ? affixRules(base.implicits) : { prefixes: 3, suffixes: 3, prefixEffect: 0, suffixEffect: 0 }
  const maxPre = item.rarity === 'magic' ? 1 : item.category?.startsWith('jewel') ? Math.min(2, rules.prefixes) : rules.prefixes
  const maxSuf = item.rarity === 'magic' ? 1 : item.category?.startsWith('jewel') ? Math.min(2, rules.suffixes) : rules.suffixes
  const isJewel = !!item.category?.startsWith('jewel')

  const pool = getCombinedPool(base, item.ilvl, item.influences)
  const rawMods = (item.mods ?? []).filter(m => !m.veiled && (m.kind === 'prefix' || m.kind === 'suffix'))

  // 1) Pick Best Archetype (Chase mods like +1 All Gems / Suppress / Influence Chase get 2.2x weight!)
  let bestArchIdx = -1
  let bestArchScore = -1
  for (let a = 0; a < ARCHETYPES.length; a++) {
    if (!ARCH_SLOTS[a].has(slot)) continue
    if (ARCH_WEP[a] && (!item.category || !ARCH_WEP[a]!.has(item.category))) continue
    let score = 0
    for (let i = 0; i < rawMods.length; i++) {
      const m = rawMods[i]
      const mp = getModProfile(m.id)
      if (!mp) continue
      const u = mp.vec[a]
      if (u <= 0) continue
      const def = catalogMods.get(m.id)
      const q = tierQuality(m.tier, m.tierCount ?? def?.tierCount)
      const chaseBoost = mp.primaryTier === 'chase' ? 2.2 : 1.0
      score += u * q * chaseBoost * (m.crafted ? 0.65 : 1.0)
    }
    score *= Math.pow(ARCHETYPES[a].popularity, 0.20)
    if (score > bestArchScore) {
      bestArchScore = score
      bestArchIdx = a
    }
  }
  const archName = bestArchIdx >= 0 ? ARCHETYPES[bestArchIdx].label : 'Generic'
  const archPop = bestArchIdx >= 0 ? ARCHETYPES[bestArchIdx].popularity : 0.5

  // 2) Jewel Weapon-Condition Mutual Exclusion: pick at most ONE weapon-condition group!
  let allowedJewelCondition: string | null = null
  if (isJewel) {
    const condScores = new Map<string, number>()
    for (const m of rawMods) {
      const ck = jewelConditionKey(m.lines.map(l => l.text).join(' '))
      if (!ck) continue
      const mp = getModProfile(m.id)
      const u = bestArchIdx >= 0 ? (mp?.vec[bestArchIdx] ?? 0) : (mp?.maxUtility ?? 0)
      condScores.set(ck, (condScores.get(ck) ?? 0) + u + 0.1)
    }
    let bestC = -1
    for (const [ck, sc] of condScores) {
      if (sc > bestC) { bestC = sc; allowedJewelCondition = ck }
    }
  }

  // 3) Classify each explicit mod: ONLY craft-worthy mods (T1–T3 + high utility, OR Chase Donor/Fracture) enter RNG craft targets!
  const targetMods: TargetModInfo[] = []
  const elevatedMods: TargetModInfo[] = []
  const deadMods: string[] = []
  let lowUsefulFillerScore = 0
  let preCount = 0, sufCount = 0
  let deadPre = 0, deadSuf = 0
  let nonTargetPre = 0, nonTargetSuf = 0
  let strongCount = 0, t12Count = 0, chaseCount = 0, t1Count = 0, sourceUtility = 0
  // Tier ceiling: per top-tier, uncrafted mod its utility per archetype (chase mods keep 0.85 of their best everywhere).
  const goodVecs: number[][] = [], goodText: string[] = []
  let readiness = 0
  let sumRollPct = 0
  let fracturedTarget: TargetModInfo | null = null

  for (let i = 0; i < rawMods.length; i++) {
    const m = rawMods[i]
    const def = catalogMods.get(m.id)
    const mp = getModProfile(m.id)
    const isPre = m.kind === 'prefix'
    if (isPre) preCount++; else sufCount++
    // A source mod the archetype wants counts as a strong mod for demand, but its cost is its source (sourceChaos), not a
    // pool search; one it does not want blocks the side like filler.
    if (sourceOfMod.has(m.id)) {
      const uSrc = bestArchIdx >= 0 ? mp?.vec[bestArchIdx] ?? 0 : mp?.maxUtility ?? 0
      if (uSrc >= 0.45) { strongCount++; sourceUtility += uSrc } else if (isPre) nonTargetPre++; else nonTargetSuf++
      continue
    }

    const modText = m.lines.map(l => l.text).join(' ')
    const jewelCond = isJewel ? jewelConditionKey(modText) : null
    const jewelConflict = isJewel && jewelCond !== null && jewelCond !== allowedJewelCondition

    const uArch = bestArchIdx >= 0 ? (mp?.vec[bestArchIdx] ?? 0) : (mp?.maxUtility ?? 0)
    // Chase universal mods (+1 All Skill Gems, Suppress, etc.) keep strong utility even if paired with generic mods
    const u = jewelConflict ? 0 : Math.max(uArch, mp && mp.primaryTier === 'chase' && mp.maxUtility >= 0.85 ? mp.maxUtility * 0.85 : 0)

    const tCount = m.tierCount ?? def?.tierCount ?? 6
    const rPct = rollPctOf(m, def)
    // Ready-to-wear score (gentle tier curve): mid-tier gear is bought, not crafted (see readyFloor below).
    if (!m.crafted && !jewelConflict && uArch >= 0.55) readiness += u * (1 - 0.85 * (tCount > 1 ? (m.tier - 1) / (tCount - 1) : 0))
    const maxCraftTier = tCount <= 2 ? 2 : 3
    const isCraftWorthyTier = m.tier <= maxCraftTier || m.crafted

    // Only T1-T3 useful mods (u >= 0.45) or chase fractures/donors are actual craft targets!
    // T4-T13 useful mods (e.g. T5 Fire Res, T7 Armour, T10 Evasion) are NEVER crafted with Metamods/Fossils!
    const isCraftTarget =
      !!def &&
      !jewelConflict &&
      ((u >= 0.45 && isCraftWorthyTier) ||
        (m.fractured && mp?.isFractureChase && m.tier <= 2) ||
        (item.rarity === 'magic' && u >= 0.40 && m.tier <= 2))

    if (!m.crafted && !jewelConflict && mp && m.tier <= goodTierOf(tCount)) {
      const floor = mp.primaryTier === 'chase' && mp.maxUtility >= 0.85 ? mp.maxUtility * 0.85 : 0
      goodVecs.push(Array.from(mp.vec, x => Math.max(x, floor))); goodText.push(`T${m.tier} ${m.lines[0]?.text ?? m.id}`)
    }
    if (!isCraftTarget) {
      if (isPre) nonTargetPre++; else nonTargetSuf++
      if (u >= 0.40 && !jewelConflict) {
        // Low-tier useful mod (T4+): tiny starter bonus, NOT an RNG craft target, but still occupies a slot!
        lowUsefulFillerScore += u * tierQuality(m.tier, tCount)
      } else {
        deadMods.push(`${m.lines[0]?.text ?? m.id} (T${m.tier})`)
        if (isPre) deadPre++; else deadSuf++
      }
      continue
    }

    const side = isPre ? pool.pre : pool.suf
    const statIds = def.stats.map(s => s.id)
    const bench = checkBenchable(m, def, slot)
    const isInfMod = pool.infModIds.has(m.id) || (def.tags ?? []).includes('influence_mod')
    const info: TargetModInfo = {
      id: m.id,
      name: m.name,
      kind: isPre ? 'prefix' : 'suffix',
      tier: m.tier,
      tierCount: tCount,
      utility: u,
      rollPct: rPct,
      pSingle: 0,
      tags: def.tags ?? [],
      statIds,
      primaryValue: Math.abs(m.values[0] ?? 0),
      maxStatValue: entryMaxVal(def),
      families: def.families,
      benchable: bench.benchable,
      benchCost: bench.cost,
      crafted: !!m.crafted,
      fractured: !!m.fractured,
      isInfluence: isInfMod,
      primaryTier: mp?.primaryTier ?? 'support',
      primaryClass: mp?.primaryClass ?? 'unknown',
      text: m.lines[0]?.text ?? m.id,
      archUtility: uArch,
    }
    // An elevated mod (Maven) is made as the influence mod it elevates, then Orb of Dominance (elevationAddon below).
    const elevBase = (def.tags ?? []).includes('elevated') ? catalogMods.get((def as CatalogMod & { elevates?: string[] }).elevates?.[0] ?? '') : undefined
    const probeInfo = elevBase ? { ...info, statIds: elevBase.stats.map(s => s.id), maxStatValue: entryMaxVal(elevBase), tier: elevBase.tier } : info
    const rSingle = sideHitProbability(side, [probeInfo], 1.0, [], false, false)
    info.pSingle = rSingle.prob > 0 ? rSingle.prob : 0.002
    if (elevBase) elevatedMods.push(info)

    targetMods.push(info)
    sumRollPct += rPct
    if (m.fractured) fracturedTarget = info
    if (!m.crafted) {
      strongCount++
      if (m.tier <= 2) t12Count++
      if (m.tier === 1) t1Count++
      if (info.primaryTier === 'chase' && u >= 0.65 && m.tier <= 2) chaseCount++
    }
  }

  const avgRollPct = targetMods.length > 0 ? sumRollPct / targetMods.length : 0.5
  const impRes = computeImplicitsAndEnchants(item, bestArchIdx, day, divChaos)
  const sixLinkAddon = item.sockets?.some(g => g.length >= 6) ? Math.round(1450 * curPrice('fusing', day)) : 0

  // ---- MAGIC Items (Flasks, Alt-Spam Crafting Donors, Adorned Corrupted Jewels) ----
  if (item.rarity === 'magic') {
    const preT = targetMods.filter(t => t.kind === 'prefix')
    const sufT = targetMods.filter(t => t.kind === 'suffix')
    const pAltClick = curPrice('alt', day) + 0.45 * curPrice('aug', day) + 0.06
    const rPre = sideHitProbability(pool.pre, preT, 1.0, [], false, isJewel)
    const rSuf = sideHitProbability(pool.suf, sufT, 1.0, [], false, isJewel)

    if (slot === 'flask' && targetMods.length >= 1) {
      const pHit = (preT.length ? rPre.prob : 1) * (sufT.length ? rSuf.prob : 1)
      const tries = pHit > 0 ? 1 / (pHit * (targetMods.length === 1 ? 0.72 : 0.85)) : 0
      const rawMagic = tries * pAltClick
      const dFac = targetMods.length === 2 && t12Count === 2 ? 0.95 : targetMods.length === 2 ? 0.45 : 0.12
      const val = Math.max(baseFloor, rawMagic * dFac * (0.88 + 0.24 * avgRollPct))
      return {
        fairChaos: Math.max(V.minPriceChaos, Math.round(val)),
        rawCraftChaos: Math.round(rawMagic),
        demandFactor: dFac,
        bestPath: `Alt+Aug Flask (~${Math.round(tries)} Alts)`,
        bestDetail: `p=${(pHit * 100).toFixed(2)}%, ~${Math.round(tries)} Alts`,
        topPaths: [{ name: 'Alt+Aug Flask', costChaos: Math.round(rawMagic), detail: `~${Math.round(tries)} Alts` }],
        archetype: archName,
        archetypePop: archPop,
        targetMods,
        deadMods,
        baseFloorChaos: Math.round(baseFloor),
        implicitAddonChaos: 0,
        implicitMult: 1,
        divChaos,
      }
    }

    if (slot === 'jewel' && item.corrupted && targetMods.length === 2 && t12Count === 2) {
      const pHit = rPre.prob * rSuf.prob
      const tries = pHit > 0 ? 1 / (pHit * 0.85) : 0
      const rawAdorned = Math.max(150, tries * pAltClick * 3.0)
      const finalAdorned = Math.round(rawAdorned * impRes.mult * (0.90 + 0.20 * avgRollPct))
      return {
        fairChaos: Math.max(V.minPriceChaos, finalAdorned),
        rawCraftChaos: Math.round(rawAdorned),
        demandFactor: 1.0,
        bestPath: `Adorned Magic Jewel (Alt+Aug + Vaal EV)`,
        bestDetail: `~${Math.round(tries)} Alts × Vaal EV × imp(${impRes.mult.toFixed(2)}x)`,
        topPaths: [{ name: 'Alt+Aug + Vaal EV', costChaos: Math.round(rawAdorned), detail: `~${Math.round(tries)} Alts` }],
        archetype: archName,
        archetypePop: archPop,
        targetMods,
        deadMods,
        baseFloorChaos: Math.round(baseFloor),
        implicitAddonChaos: 0,
        implicitMult: impRes.mult,
        divChaos,
      }
    }

    // Alt-Spam Crafting Donors (+1 All Skill Gems Amulet, Merciless Spine Bow, etc.)
    const donor = targetMods.find(t => t.tier === 1 && getModProfile(t.id)?.isDonorClass && t.pSingle <= 0.015)
    if (!item.corrupted && !item.mirrored && donor) {
      const tries = 1 / (donor.pSingle * 0.72)
      const cleanMult = rawMods.length === 1 ? 1.15 : deadMods.length === 0 ? 1.35 : 0.72
      const rawMagic = tries * pAltClick * cleanMult
      const capped = rawMagic > 15 * divChaos ? 15 * divChaos * (1 + Math.log(rawMagic / (15 * divChaos))) : rawMagic
      const total = Math.max(baseFloor + capped * (0.92 + 0.16 * avgRollPct), baseFloor)
      return {
        fairChaos: Math.max(V.minPriceChaos, Math.round(total)),
        rawCraftChaos: Math.round(rawMagic),
        demandFactor: cleanMult,
        bestPath: `Alt-Spam Donor (~${Math.round(tries)} Alts)`,
        bestDetail: `1-in-${Math.round(1 / donor.pSingle)} (${donor.text})`,
        topPaths: [{ name: 'Alt-Spam Donor', costChaos: Math.round(rawMagic), detail: `~${Math.round(tries)} Alts` }],
        archetype: archName,
        archetypePop: archPop,
        targetMods,
        deadMods,
        baseFloorChaos: Math.round(baseFloor),
        implicitAddonChaos: 0,
        implicitMult: 1,
        divChaos,
      }
    }

    // Magic alt target (2026-12-02): a magic item with demanded mods is what an alt-spammer sells (jewel pairs, ring /
    // amulet / weapon / quiver bases with one or two top mods). Nobody alt-spams for two mods at once: the rarer one is
    // hit by Alt, the other added by Aug / Harvest augment, so the tries ADD up: sum(1 / (p_i * 0.72)) Alt clicks.
    // Reduced in log space by the demand share (as for rares): value = (tries * alt click)^W * rolls.
    if (!item.corrupted && !item.mirrored && targetMods.length >= 1) {
      let mS = 0, mWS = 0, pHit = 1, tries = 0
      const ws: number[] = []
      for (const t of targetMods) {
        const w = isJewel ? jewelDemand(t.text) : Math.min(1, Math.max(0, ((t.primaryTier === 'chase' ? t.utility : (t.archUtility ?? t.utility)) - 0.4) / 0.35))
        const sI = -Math.log(Math.min(0.5, Math.max(1e-6, t.pSingle)))
        mS += sI; mWS += w * sI; pHit *= t.pSingle; ws.push(+w.toFixed(2))
        tries += 1 / (Math.max(1e-6, t.pSingle) * 0.72)
      }
      const W = mS ? mWS / mS : 0
      const exact = tries * pAltClick
      const val = exact > 1 ? Math.exp(Math.log(exact) * W) * (0.88 + 0.24 * avgRollPct) : 0
      if (val > baseFloor + 1) {
        const fmt = (x: number) => (x >= divChaos ? `${(x / divChaos).toFixed(2)}d` : `${Math.round(x)}c`)
        return {
          fairChaos: Math.max(V.minPriceChaos, Math.round(val)),
          rawCraftChaos: Math.round(exact),
          demandFactor: +W.toFixed(3),
          bestPath: `Alt+Aug target (~${Math.round(tries)} Alts)`,
          bestDetail: `${targetMods.length} target mod(s), ${pAltClick.toFixed(2)}c/click`,
          topPaths: [{ name: 'Alt+Aug target', costChaos: Math.round(exact), detail: `~${Math.round(tries)} Alts` }],
          archetype: archName,
          archetypePop: archPop,
          targetMods,
          deadMods,
          baseFloorChaos: Math.round(baseFloor),
          implicitAddonChaos: 0,
          implicitMult: 1,
          divChaos,
          formula: [
            `exact alt cost = sum of 1 / (p_i * 0.72) = ${Math.round(tries)} tries * ${pAltClick.toFixed(2)}c = ${fmt(exact)}`,
            `demand share W = ${W.toFixed(3)} (weights ${ws.join(', ')}) -> exact^W = ${fmt(Math.exp(Math.log(exact) * W))}`,
            `* rolls ${(0.88 + 0.24 * avgRollPct).toFixed(3)} = ${fmt(val)} (base floor ${fmt(baseFloor)})`,
          ],
        }
      }
    }

    return {
      fairChaos: Math.max(V.minPriceChaos, Math.round(baseFloor)),
      rawCraftChaos: 0,
      demandFactor: 0.1,
      bestPath: 'Magic Base Floor',
      bestDetail: `Base ${Math.round(baseFloor)}c`,
      topPaths: [],
      archetype: archName,
      archetypePop: archPop,
      targetMods,
      deadMods,
      baseFloorChaos: Math.round(baseFloor),
      implicitAddonChaos: 0,
      implicitMult: 1,
      divChaos,
    }
  }

  // ---- RARE Items: Evaluate ALL 11 Real 3.29 Craft Paths! ----
  const essSlot = weaponEssenceSlot(item.category, slot)
  const infCount = item.influences ? Object.keys(item.influences).length : 0
  const isEldritchEligible = !item.influences && !item.synthesised && ['body', 'helmet', 'gloves', 'boots'].includes(slot)
  const avgPreSlots = isJewel ? 1.7 : Math.min(maxPre, 2.35)
  const avgSufSlots = isJewel ? 1.7 : Math.min(maxSuf, 2.35)

  const naturalTargets = targetMods.filter(t => !t.crafted)
  const craftedBenchFee = targetMods.filter(t => t.crafted).reduce((s, t) => s + t.benchCost, 0)

  const decompositions: { targets: TargetModInfo[]; benchFee: number; benchNote: string }[] = [
    { targets: naturalTargets, benchFee: craftedBenchFee, benchNote: craftedBenchFee ? ' + Bench' : '' },
  ]
  if (craftedBenchFee === 0 && naturalTargets.length >= 2) {
    const benchCands = naturalTargets
      .filter(t => t.benchable && !t.fractured)
      .sort((a, b) => a.pSingle - b.pSingle)
    if (benchCands.length > 0) {
      const sub = benchCands[0]
      decompositions.push({
        targets: naturalTargets.filter(t => t !== sub),
        benchFee: sub.benchCost,
        benchNote: ` + Bench(${sub.primaryClass})`,
      })
    }
  }

  const allQuotes: CraftPathQuote[] = []
  // Orb of Dominance (Neon research 2026-12-02): it elevates one influence mod half the time and takes one away the other
  // half, so an elevated mod costs about 2 x (Orb of Dominance + making the lost influence mod again), each.
  const elevationAddon = elevatedMods.reduce((a, t) => a + 2 * (curPrice('dominance', day) + curPrice('exalt', day) / Math.max(0.02, t.pSingle)), 0)
  // An unrevealed Veiled mod is a Veiled Exalted Orb on top (the buyer unveils it, Jun's choice of three): recreating the
  // item costs that orb once per veiled mod (LocalExile has no Veiled Orbs yet: the unplayable surcharge).
  const veiledCount = (item.mods ?? []).filter(m => m.veiled).length
  const veiledAddon = veiledCount * curPrice('veiledExalt', day) * LXF.veiledChaos
  const doubleInfAddon = (infCount >= 2 ? curPrice('awakener', day) + 60 : 0) + elevationAddon + veiledAddon

  for (const dec of decompositions) {
    const tAll = dec.targets
    const tPre = tAll.filter(t => t.kind === 'prefix')
    const tSuf = tAll.filter(t => t.kind === 'suffix')

    if (tAll.length === 0) {
      allQuotes.push({ name: 'Ground Drop / Bench Only', costChaos: dec.benchFee, detail: 'No craft targets' })
      continue
    }

    // Paths 1–5: Direct Spam (Alt+Regal, Chaos, Essence, 1–2 Socket Fossils, Harvest Reforge)
    if (!fracturedTarget) {
      const direct = solveDirectSpam(pool, tPre, tSuf, essSlot, day, avgPreSlots, avgSufSlots, dec.benchFee, isJewel)
      for (const q of direct) {
        allQuotes.push({
          name: q.name + (dec.benchNote && !q.name.includes('Bench') ? dec.benchNote : ''),
          costChaos: q.costChaos + doubleInfAddon,
          detail: q.detail,
        })
      }
    }

    // Path 6: Deterministic +2 Gem Craft (Alt + Cannot Roll Attack + Harvest Augment <Elem>)
    if (!fracturedTarget && !isJewel) {
      const p2 = solvePlus2GemCraft(pool, tPre, tSuf, day, divChaos, dec.benchFee)
      if (p2) allQuotes.push(p2)
    }

    // Path 7: Split-Side Metamod (Pre->Lock 2d->Suf, and Suf->Lock 2d->Pre)
    if (!isJewel && tPre.length >= 1 && tSuf.length >= 1 && !fracturedTarget) {
      const preQ = solveDirectSpam(pool, tPre, [], essSlot, day, avgPreSlots, avgSufSlots, 0, false).sort((a, b) => a.costChaos - b.costChaos)[0]
      if (preQ) {
        const sufFin = solveMetamodFinishSide(pool.suf, tSuf, day, divChaos, dec.benchFee)
        if (sufFin) {
          allQuotes.push({
            name: `Split [P->S]: ${preQ.name} -> ${sufFin.name}`,
            costChaos: preQ.costChaos + sufFin.costChaos + doubleInfAddon,
            detail: `P(${Math.round(preQ.costChaos)}c) + S(${Math.round(sufFin.costChaos)}c)`,
          })
        }
      }
      const sufQ = solveDirectSpam(pool, [], tSuf, essSlot, day, avgPreSlots, avgSufSlots, 0, false).sort((a, b) => a.costChaos - b.costChaos)[0]
      if (sufQ) {
        const preFin = solveMetamodFinishSide(pool.pre, tPre, day, divChaos, dec.benchFee)
        if (preFin) {
          allQuotes.push({
            name: `Split [S->P]: ${sufQ.name} -> ${preFin.name}`,
            costChaos: sufQ.costChaos + preFin.costChaos + doubleInfAddon,
            detail: `S(${Math.round(sufQ.costChaos)}c) + P(${Math.round(preFin.costChaos)}c)`,
          })
        }
      }
    }

    // Path 8: Eldritch Split-Side Craft (ONLY non-influenced Body/Helmet/Gloves/Boots!)
    if (isEldritchEligible && tPre.length >= 1 && tSuf.length >= 1 && !fracturedTarget) {
      const preQ = solveDirectSpam(pool, tPre, [], essSlot, day, avgPreSlots, avgSufSlots, 0, false).sort((a, b) => a.costChaos - b.costChaos)[0]
      if (preQ) {
        const elSuf = solveEldritchFinishSide(pool.suf, tSuf, day, dec.benchFee)
        if (elSuf) {
          allQuotes.push({
            name: `Eldritch [P->S]: ${preQ.name} -> ${elSuf.name}`,
            costChaos: preQ.costChaos + elSuf.costChaos,
            detail: `P(${Math.round(preQ.costChaos)}c) + Eldritch S(${Math.round(elSuf.costChaos)}c)`,
          })
        }
      }
      const sufQ = solveDirectSpam(pool, [], tSuf, essSlot, day, avgPreSlots, avgSufSlots, 0, false).sort((a, b) => a.costChaos - b.costChaos)[0]
      if (sufQ) {
        const elPre = solveEldritchFinishSide(pool.pre, tPre, day, dec.benchFee)
        if (elPre) {
          allQuotes.push({
            name: `Eldritch [S->P]: ${sufQ.name} -> ${elPre.name}`,
            costChaos: sufQ.costChaos + elPre.costChaos,
            detail: `S(${Math.round(sufQ.costChaos)}c) + Eldritch P(${Math.round(elPre.costChaos)}c)`,
          })
        }
      }
    }

    // Path 9: Fractured Base + Essence/Fossil/Harvest/Eldritch/Metamod Finish
    const fracCandidates: TargetModInfo[] = fracturedTarget
      ? [fracturedTarget]
      : (!item.influences && !item.synthesised && !isJewel && tAll.length >= 3)
        ? [[...tAll].sort((a, b) => a.pSingle - b.pSingle)[0]]
        : []

    for (const fm of fracCandidates) {
      const fBaseCost = fracturedBaseCostChaos(fm, baseFloor, item, day, divChaos)
      const remPre = fm.kind === 'prefix' ? tPre.filter(x => x !== fm) : tPre
      const remSuf = fm.kind === 'suffix' ? tSuf.filter(x => x !== fm) : tSuf
      const kPre = fm.kind === 'prefix' ? Math.max(0.8, avgPreSlots - 0.9) : avgPreSlots
      const kSuf = fm.kind === 'suffix' ? Math.max(0.8, avgSufSlots - 0.9) : avgSufSlots

      let bestFinish: CraftPathQuote | null = null
      const remDirect = solveDirectSpam(pool, remPre, remSuf, essSlot, day, kPre, kSuf, dec.benchFee, isJewel)
      if (remDirect.length) bestFinish = remDirect.sort((a, b) => a.costChaos - b.costChaos)[0]

      if (!isJewel && remPre.length >= 1 && remSuf.length >= 1) {
        const fracIsPre = fm.kind === 'prefix'
        const side1Q = fracIsPre
          ? solveDirectSpam(pool, remPre, [], essSlot, day, kPre, kSuf, 0, false).sort((a, b) => a.costChaos - b.costChaos)[0]
          : solveDirectSpam(pool, [], remSuf, essSlot, day, kPre, kSuf, 0, false).sort((a, b) => a.costChaos - b.costChaos)[0]
        if (side1Q) {
          const s2Side = fracIsPre ? pool.suf : pool.pre
          const s2Rem = fracIsPre ? remSuf : remPre
          const s2Meta = solveMetamodFinishSide(s2Side, s2Rem, day, divChaos, dec.benchFee)
          const s2Eld = isEldritchEligible ? solveEldritchFinishSide(s2Side, s2Rem, day, dec.benchFee) : null
          const s2Best = [s2Meta, s2Eld].filter((x): x is CraftPathQuote => !!x).sort((a, b) => a.costChaos - b.costChaos)[0]
          if (s2Best && (!bestFinish || side1Q.costChaos + s2Best.costChaos < bestFinish.costChaos)) {
            bestFinish = {
              name: `${side1Q.name} -> ${s2Best.name}`,
              costChaos: side1Q.costChaos + s2Best.costChaos,
              detail: `Side1(${Math.round(side1Q.costChaos)}c) + Side2(${Math.round(s2Best.costChaos)}c)`,
            }
          }
        }
      }

      if (bestFinish) {
        const equivMult = fracturedTarget ? 1.0 : 1.05
        allQuotes.push({
          name: `Fractured (${fm.primaryClass} T${fm.tier}) + ${bestFinish.name}`,
          costChaos: (fBaseCost + bestFinish.costChaos) * equivMult,
          detail: `FracBase(${Math.round(fBaseCost)}c) + Finish(${Math.round(bestFinish.costChaos)}c)`,
        })
      }
    }

    // Path 10: Awakener's Orb (Double-Influenced Items — e.g. Tailwind+Elusive Boots, Explode+Frenzy Mirror Body!)
    if (infCount >= 2 && tAll.filter(t => t.isInfluence).length >= 2) {
      const infMods = tAll.filter(t => t.isInfluence).slice(0, 2)
      const pAwak = curPrice('awakener', day) * LXF.awakenerOrb // drop-only in LocalExile
      const pAltClick = curPrice('alt', day) + 0.45 * curPrice('aug', day) + 0.06
      const donor1Cost = Math.min(4 * divChaos, (1 / Math.max(1e-4, infMods[0].pSingle * 0.72)) * pAltClick) + 30
      const donor2Cost = Math.min(4 * divChaos, (1 / Math.max(1e-4, infMods[1].pSingle * 0.72)) * pAltClick) + baseFloor
      const awakBaseCost = pAwak + donor1Cost + donor2Cost

      const remAll = tAll.filter(t => !infMods.includes(t))
      const remPre = remAll.filter(t => t.kind === 'prefix')
      const remSuf = remAll.filter(t => t.kind === 'suffix')

      if (remAll.length === 0) {
        allQuotes.push({
          name: "Awakener's Orb (2 Inf Mods)",
          costChaos: awakBaseCost + dec.benchFee,
          detail: `Awak(${Math.round(pAwak)}c) + Donors(${Math.round(donor1Cost + donor2Cost)}c)`,
        })
      } else if (remPre.length === 0 || remSuf.length === 0) {
        // Classic Tailwind (S) + Elusive (P) + MS + Life (both P): Lock Suf 2d + Veiled Chaos (MS) + Bench Life!
        const remSide = remPre.length > 0 ? pool.pre : pool.suf
        const remList = remPre.length > 0 ? remPre : remSuf
        const fin = solveMetamodFinishSide(remSide, remList, day, divChaos, dec.benchFee)
        // If 2 remaining prefixes on Boots (MS + Life): Lock 2d + Veiled Chaos (MS ~35%) + Bench Life is ~6 Div!
        const bootsVeilLife =
          slot === 'boots' && remPre.length === 2 && remPre.some(m => m.primaryClass === 'boots_ms') && remPre.some(m => m.primaryClass === 'life_flat')
            ? 3.2 * (2 * divChaos + curPrice('veiledChaos', day)) * LXF.veiledChaos + 4
            : Infinity
        const finCost = Math.min(fin?.costChaos ?? Infinity, bootsVeilLife)
        if (Number.isFinite(finCost)) {
          allQuotes.push({
            name: bootsVeilLife < (fin?.costChaos ?? Infinity)
              ? "Awakener's Orb -> Lock 2d + Veiled MS + Bench Life"
              : `Awakener's Orb -> ${fin!.name}`,
            costChaos: awakBaseCost + finCost,
            detail: `Awak(${Math.round(awakBaseCost)}c) + Finish(${Math.round(finCost)}c)`,
          })
        }
      } else {
        // 6xT1 Double-Influenced Mirror Body / Weapon: both sides need T1 mods after Awakener's Orb!
        // Real craft requires Lock+Harvest/Hinekora's Lock/Meta-Exalt -> hundreds to 1,000+ Divines!
        const finPre = solveMetamodFinishSide(pool.pre, remPre, day, divChaos, 0)
        const finSuf = solveMetamodFinishSide(pool.suf, remSuf, day, divChaos, dec.benchFee)
        const pBoth = sideHitProbability(pool.pre, remPre, 1.5).prob * sideHitProbability(pool.suf, remSuf, 1.5).prob
        const finCost = Math.min(
          pBoth > 0 ? awakBaseCost / pBoth : Infinity,
          (finPre && finSuf) ? awakBaseCost + (finPre.costChaos + finSuf.costChaos) * 4.0 : Infinity,
        )
        if (Number.isFinite(finCost)) {
          allQuotes.push({
            name: "Awakener's Orb + Endgame Metamod/Lock Finish",
            costChaos: finCost,
            detail: `Awak(${Math.round(awakBaseCost)}c) + 2-side T1 finish`,
          })
        }
      }
    }

    // Path 11: Kingsmarch Recombinator (non-double-influenced, non-synth, non-fractured, >= 4 target mods!)
    if (infCount <= 1 && !item.synthesised && !fracturedTarget && !isJewel && tAll.length >= 4) {
      const rec = solveKingsmarchRecombinator(pool, tPre, tSuf, essSlot, day, baseFloor, divChaos, isEldritchEligible, false)
      if (rec) allQuotes.push(rec)
    }
  }

  allQuotes.sort((a, b) => a.costChaos - b.costChaos)
  const bestQuote = allQuotes[0] ?? { name: 'Ground Drop / Junk', costChaos: 0, detail: 'No craft-worthy mods' }
  const exactCraftChaos = Number.isFinite(bestQuote.costChaos) ? bestQuote.costChaos : 0

  // ---------- Buyer search set (demand tuning 2026-12-02) ----------
  // The path cost is for the EXACT combination of all target mods. A buyer only searches for the mods their build
  // needs: off-archetype chase mods, support mods and T3 filler are a bonus, not a requirement. Each target mod gets a
  // demand weight w in [0,1]; the exact cost is reduced in log space by the rarity share of the non-demanded mods:
  //   searchCost = exactCost ^ W,  W = sum(w_i * s_i) / sum(s_i),  s_i = -ln(pSingle_i)
  // Crafted and fractured mods keep w = 1 (their cost is not rarity). All demanded -> W = 1 -> unchanged.
  const DEM = { tier: [1, 1, 1, 1] as number[], coreTier: [1, 1, 0.8, 0.65, 0.5] as number[], interchangeable: 0.85, support: 0.5, fitLo: 0.40, fitSpan: 0.35, jewelSearch: 3, jewelTail: 0.5, gearSearch: 5, gearTail: 0.5 }
  let sumS = 0, sumWS = 0
  // Jewel coherence: crit multis and DoT multis serve different builds (DoT does not crit). The smaller group of the
  // two counts 0.3; a jewel without %life / %ES (non-abyss) counts 0.8 overall.
  let jewelCritSum = 0, jewelDotSum = 0, jewelHasLife = false
  if (isJewel) for (const t of targetMods) {
    if (/Critical Strike Multiplier/.test(t.text)) jewelCritSum += t.utility
    if (/Damage over Time Multiplier/.test(t.text)) jewelDotSum += t.utility
    if (/increased maximum (Life|Energy Shield)$/.test(t.text)) jewelHasLife = true
  }
  const jewelMinor = jewelCritSum && jewelDotSum ? (jewelCritSum >= jewelDotSum ? /Damage over Time Multiplier/ : /Critical Strike Multiplier/) : null
  const jewelLifeMult = isJewel && item.category !== 'jewel.abyss' && !jewelHasLife ? 0.8 : 1
  for (const t of targetMods) {
    const sI = -Math.log(Math.min(0.5, Math.max(1e-6, t.pSingle)))
    let w = 1
    if (isJewel && !t.crafted && !t.fractured) {
      w = jewelDemand(t.text) * jewelLifeMult * (jewelMinor && jewelMinor.test(t.text) ? 0.3 : 1)
    } else if (!t.crafted && !t.fractured) {
      // Chase mods (gem levels, suppress, DoT multi, crit multi ...) always have buyers, whatever archetype the item
      // was matched to: their fit uses the full utility. Core/support mods only count for the matched archetype.
      const uFit = t.primaryTier === 'chase' ? t.utility : (t.archUtility ?? t.utility)
      const fit = Math.min(1, Math.max(0, (uFit - DEM.fitLo) / DEM.fitSpan))
      const pt = t.primaryTier === 'support' ? DEM.support : t.primaryTier === 'junk' ? 0 : 1
      // Non-chase mods: buyers search pseudo totals (total life, total res) and take any decent tier; many items
      // qualify, so a T2/T3 core mod is a weak filter. Single resistances / attributes are interchangeable.
      // Chase mods keep full weight at any tier (a T3 tri-ele bow is still searched by its mods).
      const tq = t.primaryTier === 'chase' ? 1 : (DEM.coreTier[Math.min(4, Math.max(1, t.tier))] ?? 0.25)
      const swap = t.primaryTier !== 'chase' && /to (Fire|Cold|Lightning) Resistance$|^\+\d+ to (Strength|Dexterity|Intelligence)$/.test(t.text) ? DEM.interchangeable : 1
      w = Math.min(1, fit * pt * tq * swap)
    }
    ;(t as TargetModInfo & { demandWeight?: number; __s?: number }).demandWeight = w
    ;(t as TargetModInfo & { __s?: number }).__s = sI
  }
  // Jewels have a single universal archetype (every mod "fits"); a jewel buyer searches for at most 3 mods
  // (e.g. life + matching crit multi + res). Beyond the 3 most demanded mods each further mod counts DEM.jewelTail^rank.
  // Rank by what a buyer filters on first (weight x utility), then by rarity (keeps the dearer mod in the search).
  const ranked = [...targetMods].sort((a, b) => ((b as any).demandWeight * b.utility - (a as any).demandWeight * a.utility) || ((b as any).__s - (a as any).__s))
  // Gear (2026-12-02): a buyer searches at most gearSearch mods besides chase mods; each further non-chase mod counts
  // gearTail^k on items with at most one chase mod (6xT1 quivers without a chase mod reached the 0.85 Mirror soft cap;
  // a 3-chase mirror body is searched by all its mods). The mirror check uses the share
  // before this tail (a mirror buyer wants every mod).
  let sumWSFull = 0
  ranked.forEach((t, rank) => {
    const tt = t as TargetModInfo & { demandWeight: number; __s: number }
    if (isJewel && rank >= DEM.jewelSearch && !tt.crafted && !tt.fractured) tt.demandWeight *= Math.pow(DEM.jewelTail, rank - DEM.jewelSearch + 1)
    sumWSFull += tt.demandWeight * tt.__s
    if (!isJewel && chaseCount <= 1 && rank >= DEM.gearSearch && !tt.crafted && !tt.fractured && tt.primaryTier !== 'chase') tt.demandWeight *= Math.pow(DEM.gearTail, rank - DEM.gearSearch + 1)
    tt.demandWeight = +tt.demandWeight.toFixed(2)
    sumS += tt.__s; sumWS += tt.demandWeight * tt.__s
  })
  const searchShare = sumS > 0 ? sumWS / sumS : 1
  const searchShareFull = sumS > 0 ? sumWSFull / sumS : 1
  let rawCraftChaos = exactCraftChaos > 1 ? Math.exp(Math.log(exactCraftChaos) * searchShare) : exactCraftChaos

  // ---------- Demand / Ground-Drop Supply Curve (Strictly Monotonic in sumUtility!) ----------
  // Using sumUtility (NOT avgUtility) guarantees swapping a useful mod for junk ALWAYS decreases price!
  const sumUtility =
    targetMods.reduce((s, t) => s + t.utility * tierQuality(t.tier, t.tierCount) * (t.crafted ? 0.65 : 1.0), 0) +
    0.15 * lowUsefulFillerScore + sourceUtility

  let demandFactor = 0
  if (targetMods.length === 0) {
    demandFactor = 0
  } else if (strongCount === 0 && !fracturedTarget) {
    demandFactor = Math.min(0.06, 0.02 * sumUtility)
  } else if (strongCount === 1 && !fracturedTarget) {
    demandFactor = chaseCount >= 1 ? 0.35 + 0.12 * sumUtility : 0.08 + 0.08 * Math.min(1.5, sumUtility)
  } else if (strongCount === 2 && !fracturedTarget) {
    demandFactor = 0.22 + 0.18 * Math.min(2.0, sumUtility)
  } else if (strongCount === 3) {
    demandFactor = 0.45 + 0.14 * Math.min(3.0, sumUtility)
  } else if (strongCount === 4) {
    demandFactor = 0.68 + 0.09 * Math.min(4.0, sumUtility)
  } else {
    demandFactor = 0.85 + 0.06 * Math.min(5.0, sumUtility)
  }

  demandFactor *= 0.72 + 0.36 * Math.pow(Math.min(1, archPop), 0.35)

  let build: C2RResult['build']
  // The item sells to the build group that wants it most against what that group usually wears (all builds, or one
  // archetype's): a +1 minion wand to minion builds, whatever archetype C2R matched it to above (+1 All Spell: spell crit).
  if (BUILD.enabled && targetMods.length) {
    const ids = targetMods.map(t => t.id)
    for (const key of buildKeysOf(item)) {
      const ref = buildDemand.slots[key]?.ref
      if (!ref) continue
      const score = buildScore(key, ids)
      const mult = Math.min(BUILD.max, Math.max(BUILD.min, Math.pow(score / ref, BUILD.exp)))
      if (!build || mult > build.mult) build = { key, score: +score.toFixed(3), ref, mult: +mult.toFixed(3) }
    }
    if (build) {
      for (const t of targetMods) t.buildShare = buildShareOf(build.key, t.id) ?? 0
      demandFactor *= build.mult
    }
  }
  const slotBuyers = targetMods.length ? slotBuyersOf(item.slot) : null
  if (slotBuyers) demandFactor *= slotBuyers.mult

  // Dead-mod / full-side brick penalty (any non-target/low-tier filler occupying the 3rd slot blocks bench/metamod!)
  const sideBrick = (full: boolean, nonTarget: number) =>
    full && nonTarget >= 1 ? (isEldritchEligible ? (nonTarget >= 2 ? 0.52 : 0.72) : (nonTarget >= 2 ? 0.42 : 0.62)) : 1
  const brickPre = sideBrick(preCount >= maxPre, nonTargetPre) * Math.pow(0.95, deadPre)
  const brickSuf = sideBrick(sufCount >= maxSuf, nonTargetSuf) * Math.pow(0.95, deadSuf)
  // Craft half (Neon 2026-12-02 Q5): all target mods on one side, only filler on the other. The good side is worth its
  // clean price less the clean-up (Prefixes/Suffixes Cannot Be Changed + Scour, ~2.1 Div): straight when the other side has
  // an open slot or takes Eldritch Annuls, half of it when both sides are full (one Annul, 50% to hit filler). The
  // percent brick stays as the floor (cheap halves are worn, not cleaned) and for mixed sides.
  const tgtPreN = targetMods.filter(t => t.kind === 'prefix').length, tgtSufN = targetMods.filter(t => t.kind === 'suffix').length
  const halfSide: 'prefix' | 'suffix' | null = isJewel || item.corrupted || item.mirrored ? null
    : tgtPreN >= 2 && tgtSufN === 0 && nonTargetSuf >= 1 ? 'prefix'
      : tgtSufN >= 2 && tgtPreN === 0 && nonTargetPre >= 1 ? 'suffix' : null
  const brickOther = halfSide === 'prefix' ? brickSuf : halfSide === 'suffix' ? brickPre : 1
  const brickFactor = halfSide ? brickPre * brickSuf / brickOther : brickPre * brickSuf

  // Base desirability & monotonic iLvl craftability bonus
  const isTopBase = TOP_BASES.has(item.baseType) || (base ? base.dropLevel >= 73 : false)
  const baseDesirability = isTopBase ? 1.12 : (base && base.dropLevel < 55 && !isJewel && slot !== 'ring' && slot !== 'amulet' && slot !== 'belt' ? 0.55 : 0.90)
  const ilvlBonus = item.ilvl >= 86 ? 1.08 : item.ilvl >= 84 ? 1.04 : item.ilvl >= 82 ? 1.01 : 1.0

  // Roll quality within tier (guarantees "all rolls max" strictly improves value!)
  const rollFactor = 0.86 + 0.28 * avgRollPct

  // Mirror-tier eligibility check (true 6xT1 non-Eldritch Weapons / Influenced / Synth keep full exponential craft cost!)
  // Mirror tier (tightened 2026-12-02): near-perfect, not merely "6 useful T1/T2 mods": at most one T2, two or more
  // chase mods, and every mod one a buyer searches for (search share W >= 0.95).
  const isTrueMirrorCandidate =
    strongCount >= maxPre + maxSuf &&
    t1Count >= maxPre + maxSuf - 1 &&
    chaseCount >= 2 &&
    searchShareFull >= 0.95 &&
    deadMods.length === 0 &&
    !isEldritchEligible &&
    !isJewel &&
    (slot === 'weapon' || infCount >= 1 || !!item.synthesised)
  // A mirror buyer wants every mod: no search tail.
  if (isTrueMirrorCandidate && exactCraftChaos > 1) rawCraftChaos = Math.exp(Math.log(exactCraftChaos) * searchShareFull)

  // Craft-Byproduct Subsidization (real PoE crafting economics):
  // When crafting a non-Mirror 4-5 mod item whose strict all-T1 Craft-of-Exile cost exceeds ~5 Div,
  // crafters sell near-miss T1/T2 outcomes along the way, pulling net market price below strict single-target EV!
  let netCraftChaos = rawCraftChaos
  if (!isTrueMirrorCandidate) {
    // Jewels (2026-12-02: 2.5d ^0.48 -> 1.5d ^0.42): 4-mod crit/life jewels sat at 26-40d (corridor 5-15d). Their exact
    // craft cost (thousands of Div, Chaos/Harvest only: no bench, no metamods) is far from what they trade at.
    const knee = isJewel ? 1.5 * divChaos : 5.0 * divChaos
    const exp = isJewel ? 0.42 : 0.60
    if (netCraftChaos > knee) {
      netCraftChaos = knee * Math.pow(netCraftChaos / knee, exp)
    }
  }

  let craftMarketChaos = netCraftChaos * demandFactor * brickFactor * baseDesirability * ilvlBonus * rollFactor
  const steps: C2RResult['steps'] = {
    exact: Math.round(exactCraftChaos), search: Math.round(rawCraftChaos), damped: Math.round(netCraftChaos), searchShare: +searchShare.toFixed(3),
    demand: +demandFactor.toFixed(3), brick: +brickFactor.toFixed(3), base: baseDesirability, ilvl: ilvlBonus, rolls: +rollFactor.toFixed(3), market: Math.round(craftMarketChaos),
  }

  // Craft payoff (fun first, 2026-12-02): crafting must pay. A finished item with 3+ strong mods that a buyer searches for
  // (search share >= minSearchShare), on an open (unbricked) base, sells for at least premium x what crafting the
  // searched mods costs, damped softly (knee 12d, ^0.75: the byproduct damping above is the live market, where buying
  // beats crafting), but at most maxLift x the market price: the craft estimate is rough, and buying upgrades is the other
  // half of the progression (a flat ceiling instead squeezed +2 amulets onto +1 amulets). The lift fades from maxLift at
  // a search cost of fadeDiv[0] to none at fadeDiv[1] (log scale): such items come from luck, not from targeted crafts.
  let payoffFloor = 0
  if (!isJewel && strongCount >= 3 && searchShare >= PAYOFF.minSearchShare && brickFactor >= 0.95 && rawCraftChaos > 0) {
    const knee = PAYOFF.kneeDiv * divChaos
    const soft = rawCraftChaos > knee ? knee * Math.pow(rawCraftChaos / knee, PAYOFF.exp) : rawCraftChaos
    const premium = PAYOFF.premium[Math.min(2, strongCount - 3)]
    const [f0, f1] = PAYOFF.fadeDiv.map(d => d * divChaos)
    const fade = rawCraftChaos <= f0 ? 0 : rawCraftChaos >= f1 ? 1 : Math.log(rawCraftChaos / f0) / Math.log(f1 / f0)
    payoffFloor = Math.min(premium * soft * rollFactor, (PAYOFF.maxLift - (PAYOFF.maxLift - 1) * fade) * craftMarketChaos)
  }

  const __f: string[] = []
  const __c = (x: number) => (x >= divChaos ? `${(x / divChaos).toFixed(2)}d` : `${Math.round(x)}c`)
  if (veiledCount) __f.push(`unrevealed veiled ${veiledCount}: Veiled Exalted Orb, + ${__c(veiledAddon)} on every path`)
  if (elevatedMods.length) __f.push(`elevated ${elevatedMods.length}: Orb of Dominance 50/50, + ${__c(elevationAddon)} on every path`)
  __f.push(`exact craft = ${__c(exactCraftChaos)} (cheapest of ${allQuotes.length} paths: ${bestQuote.name})`)
  const __lx = offLocalExileSteps(bestQuote.name)
  if (__lx.length) __f.push(`not craftable in LocalExile yet: ${__lx.join(', ')} (priced x${LX_SURCHARGE})`)
  __f.push(`buyer search share W = ${searchShare.toFixed(3)} (mod weights ${targetMods.map(t => (t as TargetModInfo & { demandWeight?: number }).demandWeight).join(', ')}) -> search cost = exact^W = ${__c(rawCraftChaos)}`)
  if (netCraftChaos !== rawCraftChaos) __f.push(`byproduct damping: knee ${__c(isJewel ? 1.5 * divChaos : 5 * divChaos)} * (raw/knee)^${isJewel ? 0.42 : 0.60} = ${__c(netCraftChaos)}`)
  else if (isTrueMirrorCandidate) __f.push('mirror candidate: no byproduct damping')
  __f.push(`demand = ${demandFactor.toFixed(3)} (strong ${strongCount}, chase ${chaseCount}, sumUtility ${sumUtility.toFixed(2)}, archetype "${archName}" pop ${archPop.toFixed(2)})`)
  if (build) __f.push(`build demand (best of ${buildKeysOf(item).length} tables: ${build.key}): top-3 share ${build.score} / ref ${build.ref} -> ^${BUILD.exp} in [${BUILD.min}, ${BUILD.max}] = x${build.mult} (in demand above)`)
  if (slotBuyers && slotBuyers.mult < 1) __f.push(`slot buyers: ${(100 * slotBuyers.share).toFixed(0)}% of builds wear a rare ${item.slot} / ref ${100 * SLOT_BUYERS.refShare}% -> ^${SLOT_BUYERS.exp} = x${slotBuyers.mult.toFixed(3)} (in demand above)`)
  __f.push(`market = ${__c(netCraftChaos)} * demand ${demandFactor.toFixed(3)} * brick ${brickFactor.toFixed(3)} * base ${baseDesirability.toFixed(2)} * ilvl ${ilvlBonus.toFixed(2)} * rolls ${rollFactor.toFixed(3)} = ${__c(craftMarketChaos)}`)
  if (payoffFloor > craftMarketChaos) {
    __f.push(`craft payoff: min(${PAYOFF.premium[Math.min(2, strongCount - 3)]} * soft(search ${__c(rawCraftChaos)}, knee ${PAYOFF.kneeDiv}d ^${PAYOFF.exp}) * rolls, lift up to ${PAYOFF.maxLift} fading ${PAYOFF.fadeDiv.join('-')}d * market) = ${__c(payoffFloor)}`)
    craftMarketChaos = payoffFloor
  }
  if (halfSide) {
    const otherFull = halfSide === 'prefix' ? sufCount >= maxSuf : preCount >= maxPre
    const cleanUp = 2.1 * divChaos * (otherFull && isEldritchEligible ? LXF.eldritchSides : 1)
    const clean = Math.max(0, craftMarketChaos - cleanUp)
    const halfValue = otherFull && !isEldritchEligible ? 0.5 * clean : clean
    const brickValue = craftMarketChaos * brickOther
    const v = Math.max(halfValue, brickValue)
    __f.push(`craft half (${halfSide}es): clean ${__c(craftMarketChaos)} - clean-up ${__c(cleanUp)}${otherFull && !isEldritchEligible ? ' x 0.5 (both sides full)' : ''} = ${__c(halfValue)}, brick ${brickOther.toFixed(3)} = ${__c(brickValue)} -> ${__c(v)}`)
    craftMarketChaos = v
  }
  // Ready-to-wear floor (2026-12-02, replaces the starter fallback): nobody crafts T3-T6 life/res gear, it is bought for
  // the time it saves (poe-ninja-329-macro-analysis.md: starter items 5-30c, chaos-anchored). readiness = sum over the
  // archetype's mods of utility * (1 - 0.85 * tier rank). Floor = 1.7 * readiness^2.31, at most 60c; not jewels/flasks.
  if (!isJewel && slot !== 'flask' && readiness > 0) {
    const readyFloor = Math.min(60, 1.7 * Math.pow(readiness, 2.31))
    if (readyFloor > craftMarketChaos) {
      craftMarketChaos = readyFloor
      __f.push(`ready-to-wear floor: 1.7 * readiness ${readiness.toFixed(2)}^2.31 (max 60c) = ${__c(readyFloor)}`)
    }
  }

  // Tier ceiling (valuation.json c2r.tierCeiling): few good mods, few Divines, however wanted one of them is.
  let ceiling: C2RResult['ceiling']
  // Trinkets sell on one heist currency mod; a half-finished craft base (halfSide) sells to crafters for its done side.
  const ceilingExempt = isJewel || slot === 'flask' || slot === 'trinket' || !!halfSide || isTrueMirrorCandidate || sourceUtility > 0 || veiledCount > 0 || elevatedMods.length > 0 ||
    (fracturedTarget !== null && fracturedTarget.tier <= 2 && !!getModProfile(fracturedTarget.id)?.isFractureChase) ||
    (impRes.hasChaseImplicit && !item.corrupted) || targetMods.some(t => t.isInfluence && t.primaryTier === 'chase')
  // Good mods for the buyer they suit best: the archetype in which most of them are useful (a minion ring is judged by
  // minion builds, whatever archetype C2R priced it for).
  let goodCount = 0, goodArch = -1
  for (let a = 0; a < (goodVecs[0]?.length ?? 0); a++) { const k = goodVecs.filter(v => v[a] >= CEIL.goodUtility).length; if (k > goodCount) { goodCount = k; goodArch = a } }
  const goodList = goodArch < 0 ? '' : goodText.filter((_, i) => goodVecs[i][goodArch] >= CEIL.goodUtility).join(', ')
  if (CEIL.enabled && !ceilingExempt && goodCount < CEIL.ceilingDiv.length) {
    const cap = CEIL.ceilingDiv[goodCount] * divChaos
    ceiling = { good: goodCount, capChaos: Math.round(cap), applied: craftMarketChaos > cap }
    if (ceiling.applied) {
      __f.push(`tier ceiling: ${goodCount} good mod${goodCount === 1 ? '' : 's'}${goodArch >= 0 ? ` for ${ARCHETYPES[goodArch].label} (${goodList})` : ''} -> at most ${CEIL.ceilingDiv[goodCount]}d = ${__c(cap)} (was ${__c(craftMarketChaos)})`)
      craftMarketChaos = cap
    }
  }

  // High-tier Fractured item floor (e.g. Fractured T1 Suppress Body with junk rolled mods -> 2-15 Div!)
  let fracFloor = 0
  if (fracturedTarget && !item.corrupted && !item.mirrored && fracturedTarget.tier <= 2 && getModProfile(fracturedTarget.id)?.isFractureChase) {
    fracFloor = fracturedBaseCostChaos(fracturedTarget, baseFloor, item, day, divChaos) * 0.90
  }

  // Missing required stat cap (Boots without Movement Speed — ONLY bypassed if item has an actual chase influence/fracture/synth/eldritch mod!)
  // A chase implicit makes the item a crafting base only while the missing stat can still be added: a corrupted item
  // never gets it (Vengeance Stride, corrupted +2 Curse / +1 Socketed Gems, no movement speed: was 10 Div).
  const hasRealSpecialMod =
    !!fracturedTarget ||
    (impRes.hasChaseImplicit && !item.corrupted) ||
    targetMods.some(t => t.isInfluence && t.primaryTier === 'chase')
  let lockedWithoutReq = false
  if (slotCfg?.requiredStatClasses?.length && !hasRealSpecialMod) {
    const hasReq = targetMods.some(t => slotCfg.requiredStatClasses!.some(rc => getModProfile(t.id)?.classes.includes(rc)))
    if (!hasReq) {
      craftMarketChaos = Math.min(craftMarketChaos, slotCfg.missingRequiredCapChaos ?? 6)
      lockedWithoutReq = !!item.corrupted
      __f.push(`missing required stat (${slotCfg.requiredStatClasses.join('/')}): capped at ${__c(craftMarketChaos)}`)
    }
  }

  // Eldritch implicits CANNOT be transferred off a junk base -> cap implicit addon smoothly by item quality!
  const cappedImpAddon = item.eldritch
    ? Math.min(impRes.addonChaos, Math.max(15, (craftMarketChaos + baseFloor) * (impRes.hasChaseImplicit ? 1.65 : 0.75)))
    : impRes.addonChaos

  // Apply Implicits / Corruptions / Enchants + 6L
  let totalChaos = (craftMarketChaos + sixLinkAddon) * impRes.mult + cappedImpAddon

  const softCap = isTrueMirrorCandidate ? 1.30 * mirrorChaos : isJewel ? 45 * divChaos : 0.85 * mirrorChaos
  if (sixLinkAddon || impRes.mult !== 1 || cappedImpAddon) __f.push(`(market ${__c(craftMarketChaos)} + 6L ${__c(sixLinkAddon)}) * implicit ${impRes.mult.toFixed(2)} + implicit addon ${__c(cappedImpAddon)} = ${__c(totalChaos)}`)
  if (totalChaos > softCap) { totalChaos = softCap; __f.push(`soft cap ${isTrueMirrorCandidate ? '1.30 Mirror' : isJewel ? '45 Div (jewel)' : '0.85 Mirror'} = ${__c(softCap)}`) }

  // Corrupted and missing the slot's required stat: the item is final and nobody's upgrade, its implicits included.
  let impFloor = impRes.floorChaos
  if (lockedWithoutReq) {
    const cap = slotCfg?.missingRequiredCapChaos ?? 6
    if (totalChaos > cap || impFloor > 0) __f.push(`corrupted without required stat: total capped at ${__c(cap)}, no implicit floor`)
    totalChaos = Math.min(totalChaos, cap)
    impFloor = 0
  }

  const finalChaos = Math.max(V.minPriceChaos, Math.round(Math.max(totalChaos, baseFloor, fracFloor, impFloor)))
  __f.push(`final = max(${__c(totalChaos)}, base floor ${__c(baseFloor)}, fracture floor ${__c(fracFloor)}, implicit floor ${__c(impFloor)}, min ${V.minPriceChaos}c) = ${__c(finalChaos)}`)

  return {
    fairChaos: finalChaos,
    rawCraftChaos: Math.round(rawCraftChaos),
    demandFactor: +demandFactor.toFixed(3),
    bestPath: bestQuote.name,
    bestDetail: bestQuote.detail,
    localExileSteps: offLocalExileSteps(bestQuote.name),
    topPaths: allQuotes.slice(0, 3).map(q => ({ ...q, costChaos: Math.round(q.costChaos) })),
    archetype: archName,
    archetypePop: archPop,
    targetMods,
    deadMods,
    baseFloorChaos: Math.round(baseFloor),
    implicitAddonChaos: Math.round(impRes.addonChaos),
    implicitMult: +impRes.mult.toFixed(2),
    divChaos,
    build,
    steps,
    ceiling,
    formula: __f,
  }
}
