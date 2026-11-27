// Build Demand (rares): what an item is worth to the builds that would wear it, as players search the trade site —
// totals (life, resistances, energy shield, spell suppression), key mods (+gem levels, movement speed, critical strike
// multiplier) and, for weapons, damage per second. Each Build Profile (builds.json) weighs features per slot against
// what a great item of that slot has ("reference"); the item's value is its best profile's, plus a share of the next
// ones (more builds want it, so it sells easier and dearer).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import type { Item, Slot } from './types.ts'

export interface BuildProfile {
  id: string; label: string
  /** Slots this build buys rares for. */
  slots: Slot[]
  /** Feature weights, by feature name (see FEATURES). A slot's own weights ("bySlot") replace them there. */
  weights: Record<string, number>
  bySlot?: Partial<Record<Slot, Record<string, number>>>
  /** Item classes (weapons) the build uses; unset: every class of its slots. */
  classes?: string[]
  /** How many players play builds like it (multiplies its value). */
  popularity: number
}
export interface BuildTable {
  /** Per slot: the value of a feature that a great item of that slot has (a feature at its reference counts 1). */
  reference: Record<string, Partial<Record<Slot, number>>>
  /** Per weapon class: references for damage per second (pdps, edps) and spell weapons. */
  weaponReference: Record<string, Record<string, number>>
  /** A feature above its reference counts up to this much (great rolls). */
  overCap: number
  /** How a feature's share of its reference grows its value: share^curve (above 1: only high values matter). */
  curve: number
  /** price = baseChaos[slot] * score^exponent */
  exponent: number
  baseChaos: Partial<Record<Slot, number>>
  /** The second and third best profiles add this share of their value. */
  breadth: number[]
  profiles: BuildProfile[]
}
export const buildTable = JSON.parse(readFileSync(join(DATA_DIR, 'builds.json'), 'utf8')) as BuildTable

const H = (h: string) => h
/** Features by trade stat hash (summed over implicit, explicit, crafted and fractured lines). */
const STAT_FEATURES: Record<string, string[]> = {
  lifePct: [H('983749596')],
  esPct: [H('2482852589')],
  ms: [H('2250533757')],
  suppress: [H('3680664274')],
  gemAll: [H('4283407333')],
  gemSpell: [H('124131830')],
  gemElementSpell: ['2254480358', '591105508', '1545858329', '4226189338', '1600707273'],
  gemMinion: [H('2162097452')],
  gemPhys: [H('619213329')],
  gemSocketed: [H('2843100721')],
  critMulti: [H('3556824919')],
  critChance: ['587431675', '2375316951'],
  atkSpeed: ['681332047', '210067635'],
  castSpeed: [H('2891184298')],
  spellDmg: [H('2974417149')],
  dotMulti: [H('3988349707')],
  minionDmg: [H('1589917703')],
  eleAtk: [H('387439868')],
  accuracy: ['803737631', '691932474'],
  rarity: [H('3917489142')],
  lifeRegen: ['3325883026', '44972811'],
  leech: ['3593843976', '55876295'],
  fireDmg: ['3962278098'], coldDmg: ['3291658075'], lightningDmg: ['2231156303'],
  spectreCount: ['125218179'], zombieCount: ['966747987'], gemSpectre: ['3235814433'],
}
const PSEUDO: Record<string, string> = {
  life: 'pseudo.pseudo_total_life', res: 'pseudo.pseudo_total_elemental_resistance', chaosRes: 'pseudo.pseudo_total_chaos_resistance',
  str: 'pseudo.pseudo_total_strength', dex: 'pseudo.pseudo_total_dexterity', int: 'pseudo.pseudo_total_intelligence',
  esFlat: 'pseudo.pseudo_total_energy_shield', mana: 'pseudo.pseudo_total_mana',
}
const ARMOUR_SLOTS = new Set<Slot>(['boots', 'gloves', 'helmet', 'body', 'shield'])

/** The features of a rare (absent ones are 0). */
export function featuresOf(item: Item): Record<string, number> {
  const byHash = new Map<string, number>()
  for (const [id, v] of Object.entries(item.stats ?? {})) {
    if (id.startsWith('pseudo.')) continue
    const h = id.slice(id.indexOf('_') + 1)
    byHash.set(h, (byHash.get(h) ?? 0) + v)
  }
  const f: Record<string, number> = {}
  for (const [name, hashes] of Object.entries(STAT_FEATURES)) {
    let v = 0
    for (const h of hashes) v += byHash.get(h) ?? 0
    if (v) f[name] = v
  }
  for (const [name, id] of Object.entries(PSEUDO)) if (item.stats?.[id]) f[name] = item.stats[id]
  f.attr = (f.str ?? 0) + (f.dex ?? 0) + (f.int ?? 0)
  f.eleDmg = Math.max(f.fireDmg ?? 0, f.coldDmg ?? 0, f.lightningDmg ?? 0)
  // Defences of an armour piece: its totals (base and local mods), as the trade site shows them.
  if (ARMOUR_SLOTS.has(item.slot as Slot)) {
    if (item.props?.es) f.es = item.props.es
    if (item.props?.ar) f.ar = item.props.ar
    if (item.props?.ev) f.ev = item.props.ev
  } else if (f.esFlat) f.es = f.esFlat
  if (item.slot === 'weapon' && item.props) {
    if (item.props.pdps) f.pdps = item.props.pdps
    if (item.props.edps) f.edps = item.props.edps
    if (item.props.crit) f.baseCrit = item.props.crit
  }
  return f
}

/** What a feature at this value is worth against a great item of the slot (0 .. overCap^curve). */
function share(table: BuildTable, feature: string, value: number, item: Item): number {
  const ref = item.slot === 'weapon'
    ? (table.weaponReference[item.class ?? '']?.[feature] ?? table.reference[feature]?.weapon)
    : table.reference[feature]?.[item.slot as Slot]
  if (!ref || !value) return 0
  // A negative value (a Reflected item's negated mod) costs as much as the same positive one is worth.
  const x = Math.pow(Math.min(table.overCap, Math.abs(value) / ref), table.curve)
  return value < 0 ? -x : x
}

/** Each profile's score for the item (0 for profiles that do not buy its slot or class). */
export function profileScores(item: Item, table = buildTable, features = featuresOf(item)): { id: string; label: string; score: number }[] {
  const slot = item.slot as Slot
  return table.profiles.map(p => {
    if (!p.slots.includes(slot) || (p.classes && slot === 'weapon' && !p.classes.includes(item.class ?? ''))) return { id: p.id, label: p.label, score: 0 }
    const w = p.bySlot?.[slot] ?? p.weights
    let s = 0
    for (const [feature, weight] of Object.entries(w)) s += weight * share(table, feature, features[feature] ?? 0, item)
    return { id: p.id, label: p.label, score: Math.max(0, s) * p.popularity }
  })
}

/** The rare's price before item-wide factors (influence, item level, corruption ...), in chaos at price scale 1. */
export function buildValueChaos(item: Item, table = buildTable): { chaos: number; best?: string } {
  const base = table.baseChaos[item.slot as Slot]
  if (!base) return { chaos: 0 }
  const scores = profileScores(item, table).filter(s => s.score > 0).sort((a, b) => b.score - a.score)
  if (!scores.length) return { chaos: 0 }
  let chaos = 0
  scores.slice(0, 1 + table.breadth.length).forEach((s, i) => { chaos += (i === 0 ? 1 : table.breadth[i - 1]) * base * Math.pow(s.score, table.exponent) })
  return { chaos, best: scores[0].label }
}
