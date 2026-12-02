// Farmers (farmers.json): players who run one kind of content and list what it drops — Heist replicas and experimented
// bases, Delve and Abyss uniques, pinnacle boss uniques, timeless jewels, Blight uniques, minion gear — and crafters, from
// hobby crafters to mirror-tier ones, whose rares are the best of many they made. A share of the market's new listings
// comes from them; their listings carry the farmer's label.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { baseByName, catalogUniques } from './catalog.ts'
import { addInfluence, elevate, generateForced, generateItem, perfectRolls, rollUnique, synthesise, withMod } from './generator.ts'
import { rollCollectorValue } from './reasons.ts'
import { overfill } from './specials.ts'
import { generateStageRare } from './stage-gen.ts'
import { envInt, listWeight } from './data.ts'
import { uniquesAt } from './ninja.ts'
import { league } from './league.ts'
import { fairValueChaos } from './valuation.ts'
import type { Rng } from './rng.ts'
import type { Item, Phase } from './types.ts'

type Source =
  | { kind: 'unique'; names: string[]; pick?: 'dear'; unid?: boolean; bulk?: [number, number]; weight: number }
  | { kind: 'base'; names: string[]; rarity?: 'rare'; weight: number }
  | { kind: 'rare'; category: string; mods?: string[]; tries?: number; ilvl?: [number, number]; influence?: boolean; perfect?: boolean
      unid?: boolean; bulk?: [number, number]; overfill?: { chance: number; n: [number, number]; label: string }; weight: number }
  | { kind: 'crafted'; skill: string; weight: number }
interface Crafting {
  /** Stage the crafter makes (stages.json) and how many of them it makes per one kept; without: best of `tries` random rares. */
  stage?: string; stageTries?: number
  tries: number; influenceChance?: number; fracturedChance?: number; ilvl?: [number, number]; perfect?: boolean; markup: [number, number]; minDivines?: [number, number]
  /** Of the influenced ones, how many carry a second influence. */
  doubleInfluenceChance?: number
  /** How many are synthesised instead (with synthImplicits [min, max] implicits); they are never influenced. */
  synthesisedChance?: number; synthImplicits?: [number, number]
  /** The asking floor goes from minDivines up to this many Mirrors of Kalandra; priceSkew > 1 keeps most near the low end. */
  upToMirrors?: number; priceSkew?: number
  /** Maven's Orb: how many of the influence mods get elevated (relative weights by count, "1": 0.65 ...); the item is made
   *  influenced first if it is not. */
  elevate?: Record<string, number>
}
interface FarmerDef { id: string; label: string; weight: number; fromDay?: number; items: Source[] }
interface FarmerTable { share: number; crafting: Record<string, Crafting>; farmers: FarmerDef[] }
export const farmerTable = JSON.parse(readFileSync(join(DATA_DIR, 'farmers.json'), 'utf8')) as FarmerTable
// The mod's settings: LE_FARMER_PERCENT = share of listings (%), LE_CRAFTER_PERCENT = crafters' weights (% of farmers.json).
{
  const share = envInt('LE_FARMER_PERCENT', 0, 100), crafters = envInt('LE_CRAFTER_PERCENT', 0, 1000)
  if (share !== undefined) farmerTable.share = share / 100
  if (crafters !== undefined) for (const f of farmerTable.farmers) if (f.items.every(s => s.kind === 'crafted')) f.weight *= crafters / 100
}

export interface FarmedItem { item: Item; farmer: string; label: string; markup: number; minDivines?: number; upToMirrors?: number; towardTop?: number
  /** More copies the seller lists in bulk beside `item`, at its price (unidentified gambles). */
  extra?: Item[] }

export const farmerLabel = (id: string | undefined) => farmerTable.farmers.find(f => f.id === id)?.label

/** One listing of a farmer (null when its pick cannot be made, e.g. a unique missing from the catalog). */
export function farmItem(rng: Rng, phase: Phase, effort = 1): FarmedItem | null {
  const tries = (n: number) => Math.max(1, Math.round(n * effort))
  const day = phase.leagueDay
  const f = rng.weighted(farmerTable.farmers, x => (x.fromDay !== undefined && day < x.fromDay ? 0 : x.weight))
  const src = f && rng.weighted(f.items, x => x.weight)
  if (!f || !src) return null
  let markup = 1, minDivines = 0
  let item: Item | null = null
  const bulk = 'bulk' in src && src.bulk ? rng.int(src.bulk[0], src.bulk[1]) - 1 : 0
  if (src.kind === 'unique') {
    // Gambles (unidentified, often in bulk): every copy is one of the unique's own variants, its rolls hidden.
    const one = () => { const it = unique(rng, phase, src.names, src.pick); if (it && src.unid) { it.identified = false; it.gamble = true } return it }
    item = one()
    // Bulk is for cheap gambles: a dear unique is listed one or two at a time (100c of copies at most, beyond the first).
    const copies = item ? Math.min(bulk, Math.floor(100 / Math.max(1, fairValueChaos(item, phase)))) : 0
    if (item && copies > 0) {
      const name = item.name.replace(/^Foulborn /, '')
      const extra = Array.from({ length: copies }, () => { const it = unique(rng, phase, [name]); if (it && src.unid) { it.identified = false; it.gamble = true } return it }).filter((x): x is Item => !!x)
      return { item, farmer: f.id, label: f.label, markup, extra }
    }
  }
  else if (src.kind === 'base') {
    // Bases players chase (specials.json premiumBases) turn up less often.
    const base = baseByName.get(rng.weighted(src.names, n => listWeight(n)) ?? rng.pick(src.names))
    if (base) item = generateForced(rng, phase, { category: base.category, base: base.name, ilvl: rng.int(83, 86), normal: src.rarity !== 'rare', magic: false })
  } else if (src.kind === 'rare') item = bestOf(rng, phase, tries(src.tries ?? 1), () => {
    const it = generateForced(rng, phase, { category: src.category, ilvl: src.ilvl ? rng.int(src.ilvl[0], src.ilvl[1]) : rng.int(Math.max(phase.minIlvl, 75), 86), normal: false, magic: false })
    for (const m of src.mods ?? []) withMod(rng, it, m)
    return it
  }, src.influence ? 1 : 0, 0, src.perfect)
  if (src.kind === 'rare' && item) {
    // A share made past what the base can hold (overfill: a 5- or 6-affix abyss jewel), labelled as bugged.
    if (src.overfill && rng.next() < src.overfill.chance) overfill(rng, item, rng.int(src.overfill.n[0], src.overfill.n[1]), src.overfill.label)
    if (src.unid) item.identified = false
    if (bulk > 0) {
      const extra: Item[] = []
      for (let i = 0; i < bulk; i++) {
        const it = generateForced(rng, phase, { category: src.category, base: item.baseType, ilvl: item.ilvl, normal: false, magic: false })
        if (src.unid) it.identified = false
        extra.push(it)
      }
      return { item, farmer: f.id, label: f.label, markup, extra }
    }
  }
  if (src.kind === 'crafted') {
    const c = farmerTable.crafting[src.skill]
    if (!c) return null
    // A crafter works on one kind of item at a time: the category of a first try.
    const first = generateItem(rng, phase)
    const category = first.category ?? ''
    if (!category || first.rarity === 'unique' || category === 'flask' || category === 'jewel.cluster') return null
    // A crafter with a stage (stages.json) makes items of that stage, best of a few (stageTries); else best of `tries`
    // random rares (the old way: hundreds of valuations for one mirror-tier listing).
    const make = c.stage
      ? () => generateStageRare(rng, c.stage!, phase, category) ?? generateForced(rng, phase, { category, ilvl: 84, normal: false, magic: false })
      : () => generateForced(rng, phase, {
        category, ilvl: c.ilvl ? rng.int(c.ilvl[0], c.ilvl[1]) : rng.int(Math.max(phase.minIlvl, 75), 86), normal: false, magic: false,
      })
    item = bestOf(rng, phase, c.stage ? Math.max(1, Math.round((c.stageTries ?? 2) * Math.max(effort, 0.5))) : tries(c.tries), make,
      c.influenceChance ?? 0, c.fracturedChance ?? 0, c.perfect)
    if (item) finish(rng, item, c)
    markup = c.markup[0] + (c.markup[1] - c.markup[0]) * rng.next()
    let towardTop = 0
    if (c.minDivines && c.minDivines[1] > 0) minDivines = Math.round(c.minDivines[0] + (c.minDivines[1] - c.minDivines[0]) * rng.next())
    if (minDivines && c.upToMirrors) towardTop = Math.pow(rng.next(), c.priceSkew ?? 1)
    return item ? { item, farmer: f.id, label: f.label, markup, ...(minDivines ? { minDivines } : {}), ...(c.upToMirrors ? { upToMirrors: c.upToMirrors, towardTop } : {}) } : null
  }
  return item ? { item, farmer: f.id, label: f.label, markup, ...(minDivines ? { minDivines } : {}) } : null
}

/** A crafter's last steps (crafting.synthesisedChance / doubleInfluenceChance): a synthesised base, or a second influence. */
function finish(rng: Rng, item: Item, c: Crafting): void {
  if (c.synthesisedChance && rng.next() < c.synthesisedChance) {
    const [lo, hi] = c.synthImplicits ?? [1, 3]
    if (synthesise(rng, item, rng.int(lo, hi))) { if (c.perfect) perfectRolls(item); return }
  }
  // Influence wanted but none was made: the crafter exalts one in (a Conqueror's / Shaper's / Elder Exalted Orb).
  if (!item.influences && c.influenceChance && rng.next() < c.influenceChance * 0.5) addInfluence(rng, item)
  if (item.influences && Object.keys(item.influences).length === 1 && c.doubleInfluenceChance && rng.next() < c.doubleInfluenceChance) addInfluence(rng, item)
  if (c.perfect) perfectRolls(item)
  // Maven's Orb: one to three influence mods elevated (an influence is exalted in first when there is none).
  if (c.elevate) {
    if (!item.influences) addInfluence(rng, item)
    const counts = Object.keys(c.elevate)
    const n = Number(rng.weighted(counts, k => c.elevate![k]) ?? 1)
    if (item.influences && elevate(rng, item, n) < n) addInfluence(rng, item) && elevate(rng, item, n)
  }
  rollCollectorValue(rng, item)
}

/** The best of `tries` made items by Fair Value; with influenceChance / fracturedChance it keeps an influenced /
 *  fractured one when it made any (a crafter who works on such bases). */
function bestOf(rng: Rng, phase: Phase, tries: number, make: () => Item, influenceChance: number, fracturedChance: number, perfect?: boolean): Item | null {
  const wantInfluence = rng.next() < influenceChance, wantFractured = rng.next() < fracturedChance
  let best: Item | null = null, bestValue = -1, bestPreferred = false
  for (let i = 0; i < Math.max(1, tries); i++) {
    const it = make()
    if (it.rarity !== 'rare' || it.identified === false) continue
    const preferred = (!wantInfluence || !!it.influences) && (!wantFractured || !!it.fractured)
    const v = fairValueChaos(it, phase)
    if ((preferred && !bestPreferred) || (preferred === bestPreferred && v > bestValue)) { best = it; bestValue = v; bestPreferred = preferred }
  }
  return best && perfect ? perfectRolls(best) : best
}

function unique(rng: Rng, phase: Phase, names: string[], pick?: 'dear'): Item | null {
  // Only uniques that have turned up by this league day (league.ts): no Mageblood gambles on day 1.
  const L = league()
  const seen = names.filter(n => catalogUniques.some(u => u.name === n && L.uniqueAvailability(u.name, u.weight, phase.leagueDay) > 0.3))
  if (!seen.length) return null
  names = seen
  let name: string
  if (pick === 'dear') {
    const price = new Map(uniquesAt(phase.leagueDay).map(x => [x.u.name, x.price]))
    name = rng.weighted(names, n => Math.sqrt(price.get(n) ?? 1)) ?? rng.pick(names)
  } else name = rng.pick(names)
  const options = catalogUniques.filter(u => u.name === name)
  return options.length ? rollUnique(rng, rng.pick(options), phase) : null
}
