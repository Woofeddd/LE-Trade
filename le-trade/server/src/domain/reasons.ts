// Why a player lists an item (curation.json). Real listings above a few chaos have something going for them: tier-1
// affixes, a good fracture, synthesis or Eldritch implicits, a corruption, an influence, a Recombinator-only mod, a high
// item level crafting base ... An item without one is rarely listed, and never for much. Boots sell with movement speed.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { catalogMods } from './catalog.ts'
import { specialsTable, valuation as V } from './data.ts'
import { isModUseful } from './valuation-hybrid.ts'
import type { Rng } from './rng.ts'
import type { Item, ItemMod } from './types.ts'

type Range = [number, number]
interface Curation {
  minChaos: number; noReasonReroll: number; noReasonCapChaos: number
  tier1Count: number; goodTier: number; goodModsCount: number; goodModsTight: number; fracturedTier: number; eldritchTier: number
  craftBaseIlvl: number; keyMods: string[]; bootsNoMsReroll: number; bootsNoMsCapChaos: number; noReasonKeepShare?: number; bootsExcusedReroll?: number; gambleFactor?: number; bootsAddMs?: number
  forSale?: { armourAboveDivines: number; armourSlots: string[]; quality: Record<string, number>; colouredAboveDivines: number; sockets: Range }
  value: {
    maxFactor: number; tier1: number; tier1PerExtra: number; fractured: number; synthesised: number; doubleCorrupted: number
    recombined: number; doubleInfluenced: number; veiled: number
    elevated: { perMod: number; minDivines: Range[] }
    qualityPerPointOver20?: number
    combo: { comboMods: number; comboTier: number; factor: number; minDivines: Range }
    foil: { factor: Range; minDivines: Range }
    influencedUnique: { factor: Range; minDivines: Range }
  }
}
export const curation = JSON.parse(readFileSync(join(DATA_DIR, 'curation.json'), 'utf8')) as Curation
{ // The mod's setting: LE_REASON_MIN_CHAOS (0 = every listing goes, reasons or not).
  const n = Number(process.env.LE_REASON_MIN_CHAOS)
  if (process.env.LE_REASON_MIN_CHAOS && Number.isFinite(n) && n >= 0) curation.minChaos = n
}

export type Reason = 'tier1' | 'goodMods' | 'keyMod' | 'fractured' | 'synthesised' | 'eldritch' | 'corrupted' | 'doubleCorrupted'
  | 'recombined' | 'influenced' | 'doubleInfluenced' | 'veiled' | 'craftBase' | 'premiumBase' | 'special' | 'combo' | 'elevated'

const explicit = (it: Item) => (it.mods ?? []).filter(m => !m.crafted && !m.veiled)
const hybridModel = () => (V as any).rareModel === 'hybrid'
const usefulExplicit = (it: Item) => (hybridModel() ? explicit(it).filter(m => isModUseful(m.id)) : explicit(it))
const tierAtMost = (m: ItemMod, t: number) => m.tier > 0 && m.tier <= t
const isMs = (m: ItemMod) => m.id.startsWith('MovementVelocity') || (catalogMods.get(m.id)?.stats.some(s => s.id === 'base_movement_velocity_+%') ?? false)

/** The reasons a Normal/Magic/Rare item is worth listing (uniques and gems have their market price). */
export function reasonsOf(it: Item): Reason[] {
  if (it.rarity === 'unique' || it.rarity === 'gem') return []
  const C = curation, out: Reason[] = []
  const ex = explicit(it)
  const uex = usefulExplicit(it)
  const t1 = uex.filter(m => m.tier === 1).length
  if (t1 >= C.tier1Count) out.push('tier1')
  if (uex.filter(m => tierAtMost(m, C.goodTier)).length >= C.goodModsCount || uex.filter(m => tierAtMost(m, 2)).length >= C.goodModsTight) out.push('goodMods')
  if (ex.some(m => C.keyMods.some(k => m.id.includes(k)) && tierAtMost(m, 3))) out.push('keyMod')
  if (ex.some(m => m.fractured && tierAtMost(m, C.fracturedTier))) out.push('fractured')
  if (it.synthesised) out.push('synthesised')
  if (it.eldritch && (it.implicits ?? []).some(m => tierAtMost(m, C.eldritchTier))) out.push('eldritch')
  if (it.corrupted && it.rarity === 'rare' && (it.implicits?.length ?? 0) > 0 && !it.synthesised && !it.eldritch) out.push('corrupted')
  if (it.doubleCorrupted) out.push('doubleCorrupted')
  if (ex.some(m => m.id.startsWith('RecombinatorSpecial'))) out.push('recombined')
  const inf = Object.keys(it.influences ?? {}).length
  if (inf >= 1) out.push('influenced')
  if (inf >= 2) out.push('doubleInfluenced')
  if (it.veiled) out.push('veiled')
  if ((it.rarity === 'normal' || it.rarity === 'magic') && it.ilvl >= C.craftBaseIlvl) out.push('craftBase')
  if (specialsTable.premiumBases[it.baseType]) out.push('premiumBase')
  if (it.special) out.push('special')
  if (isCombo(it)) out.push('combo')
  if (elevatedCount(it)) out.push('elevated')
  return out
}

/** Elevated influence mods (Maven's Orb) on the item. */
export const elevatedCount = (it: Item) => (it.mods ?? []).filter(m => catalogMods.get(m.id)?.tags.includes('elevated')).length

/** Double-synthesised or double-corrupted with good affixes: a showpiece. */
export function isCombo(it: Item): boolean {
  const c = curation.value.combo
  const good = explicit(it).filter(m => tierAtMost(m, c.comboTier)).length >= c.comboMods
  return good && ((it.synthesised && (it.implicits?.length ?? 0) >= 2 && !!it.corrupted) || (!!it.doubleCorrupted && it.rarity === 'rare'))
}

const isBoots = (it: Item) => it.slot === 'boots' || it.category === 'armour.boots'
/** Magic or rare boots without movement speed (a seller would rather add it). */
export const needsMovementSpeed = (it: Item) => isBoots(it) && (it.rarity === 'rare' || it.rarity === 'magic') && !it.corrupted && !it.mirrored
  && it.identified !== false && !explicit(it).some(isMs)
const bootsExcused = (r: Reason[]) => r.some(x => x === 'influenced' || x === 'fractured' || x === 'synthesised' || x === 'eldritch' || x === 'craftBase' || x === 'special' || x === 'recombined')

/** Fair Value after the item's reasons: factors for what players pay extra for, a cap when nothing explains the price. */
export function valueWithReasons(it: Item, value: number): number {
  if (it.rarity === 'gem' || it.identified === false) return value
  const V = curation.value
  // Quality past 20 (catalysts, the Hillock): a share of the value per point.
  if ((it.quality ?? 0) > 20) value *= 1 + ((it.quality ?? 0) - 20) * (V.qualityPerPointOver20 ?? 0)
  if (it.rarity === 'unique') {
    let f = 1
    if (it.foil) f *= it.foilFactor ?? 1
    if (it.influences && Object.keys(it.influences).length) f *= it.influencedFactor ?? 1
    return value * f
  }
  const r = reasonsOf(it)
  // rareModel "hybrid" prices the mods itself: tier-1 and good mods, fractures, influences, combos, the open affixes and
  // boots without movement speed. Reasons then decide only whether an item is listed (wouldList), not its price; what
  // hybrid does not see stays: synthesis implicits, double corruption, Recombinator, Veiled and Elevated mods.
  if (hybridModel()) {
    let f = 1
    if (r.includes('synthesised')) f *= curation.value.synthesised
    if (r.includes('doubleCorrupted')) f *= curation.value.doubleCorrupted
    if (r.includes('recombined')) f *= curation.value.recombined
    if (r.includes('veiled')) f *= curation.value.veiled
    if (r.includes('elevated')) f *= Math.pow(curation.value.elevated.perMod, elevatedCount(it))
    return value * Math.min(f, curation.value.maxFactor)
  }
  if (isBoots(it) && !explicit(it).some(isMs) && !bootsExcused(r)) value = Math.min(value, curation.bootsNoMsCapChaos)
  if (!r.length) return keepsValue(it) ? value : Math.min(value, curation.noReasonCapChaos)
  let f = 1
  const t1 = usefulExplicit(it).filter(m => m.tier === 1).length
  if (r.includes('tier1')) f *= V.tier1 + V.tier1PerExtra * Math.max(0, t1 - curation.tier1Count)
  if (r.includes('fractured')) f *= V.fractured
  if (r.includes('synthesised')) f *= V.synthesised
  if (r.includes('doubleCorrupted')) f *= V.doubleCorrupted
  if (r.includes('recombined')) f *= V.recombined
  if (r.includes('doubleInfluenced')) f *= V.doubleInfluenced
  if (r.includes('veiled')) f *= V.veiled
  if (r.includes('combo')) f *= V.combo.factor
  if (r.includes('elevated')) f *= Math.pow(V.elevated.perMod, elevatedCount(it))
  return value * Math.min(f, V.maxFactor)
}

/** The least an item is worth for its reasons, in divines (Market.fairValue applies it). */
export function reasonFloorDivines(it: Item): number {
  let f = 0
  if (it.rarity === 'unique') {
    if (it.foil) f = Math.max(f, it.foilMinDivines ?? 0)
    if (it.influences && Object.keys(it.influences).length) f = Math.max(f, it.influencedMinDivines ?? 0)
  } else {
    if (it.comboMinDivines && isCombo(it)) f = Math.max(f, it.comboMinDivines)
    if (it.elevatedMinDivines && elevatedCount(it)) f = Math.max(f, it.elevatedMinDivines)
  }
  return f
}

/** A seller gets a dear item ready (curation.json forSale): armour worth `armourAboveDivines` fully linked and
 *  qualitied, gear worth `colouredAboveDivines` with 3-6 coloured sockets. `maxSockets`: what the base holds. Returns
 *  whether the item changed (its value is then worked out again). */
export function prepareForSale(rng: Rng, it: Item, valueDivines: number, maxSockets: number, req: { str: number; dex: number; int: number }): boolean {
  const F = curation.forSale
  if (!F || it.corrupted || it.mirrored || it.identified === false || it.rarity === 'gem') return false
  let changed = false
  const armour = F.armourSlots.includes(it.slot) || (it.rarity === 'unique' && /^armour\.(chest|helmet|gloves|boots|shield)/.test(it.category ?? ''))
  // Abyssal sockets (A) are left out: they are never linked or coloured.
  if ((it.sockets ?? []).some(g => g.includes('A'))) return false
  if (maxSockets > 0 && valueDivines >= F.colouredAboveDivines) {
    const now = (it.sockets ?? []).join('')
    const want = Math.min(maxSockets, Math.max(now.length, rng.int(F.sockets[0], F.sockets[1])))
    const r = req.str + 12, g = req.dex + 12, b = req.int + 12
    const colour = () => { const v = rng.next() * (r + g + b); return v < r ? 'R' : v < r + g ? 'G' : 'B' }
    let s = now.replace(/W/g, () => colour())
    while (s.length < want) s += colour()
    if (s !== now) { it.sockets = [s]; changed = true }
  }
  if (armour && valueDivines >= F.armourAboveDivines) {
    const all = (it.sockets ?? []).join('')
    if (all.length > 1 && (it.sockets?.length ?? 0) > 1) { it.sockets = [all]; changed = true }
    if (it.quality !== undefined) {
      const q = Number(rng.weighted(Object.keys(F.quality), k => F.quality[k]) ?? 20)
      if (q !== it.quality) { it.quality = q; changed = true }
    }
  }
  return changed
}

/** Whether a seller would list this item at all (curation.json): something worth asking for, boots with movement speed. */
export function wouldList(rng: Rng, it: Item, fairChaos: number): boolean {
  if (it.rarity === 'unique' || it.rarity === 'gem' || it.identified === false) return true
  const r = reasonsOf(it)
  if (isBoots(it) && it.rarity !== 'normal' && !explicit(it).some(isMs)
    && rng.next() < (bootsExcused(r) ? curation.bootsExcusedReroll ?? 0 : curation.bootsNoMsReroll)) return false
  if (curation.minChaos > 0 && fairChaos >= curation.minChaos && !r.length && rng.next() < curation.noReasonReroll) return false
  return true
}

/** The share of reasonless items whose seller sees something the reasons do not (curation.json noReasonKeepShare). */
export const keepsValue = (it: Item) => unitOf(it.id) < (curation.noReasonKeepShare ?? 0)

/** A stable number in [0, 1) for an item (its id): the same item always gets the same answer. */
function unitOf(id: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0) / 4294967296
}

const lerp = (rng: Rng, r: Range) => r[0] + (r[1] - r[0]) * rng.next()
/** Rolls the collector numbers of a foil or influenced unique, and of a combo rare (kept on the item). */
export function rollCollectorValue(rng: Rng, it: Item): void {
  const V = curation.value
  if (it.foil && it.foilFactor === undefined) { it.foilFactor = lerp(rng, V.foil.factor); it.foilMinDivines = Math.round(lerp(rng, V.foil.minDivines)) }
  if (it.rarity === 'unique' && it.influences && it.influencedFactor === undefined) {
    it.influencedFactor = lerp(rng, V.influencedUnique.factor); it.influencedMinDivines = Math.round(lerp(rng, V.influencedUnique.minDivines))
  }
  if (it.rarity === 'rare' && it.comboMinDivines === undefined && isCombo(it)) it.comboMinDivines = Math.round(lerp(rng, V.combo.minDivines))
  const el = elevatedCount(it)
  if (el && it.rarity === 'rare') it.elevatedMinDivines = Math.round(lerp(rng, V.elevated.minDivines[Math.min(el, V.elevated.minDivines.length) - 1]))
}
