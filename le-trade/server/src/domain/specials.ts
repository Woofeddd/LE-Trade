// Special listings (specials.json): sought-after bases with a price floor, alternate-art copies, Reflecting Mist items
// and "bugged" items (something the game should never have made). They are rare on purpose; each one carries a label
// the site shows, a Fair Value factor (valuation.ts) and a floor in divines (Market.fairValue).
import { baseByName, catalogBases, catalogMods, pools } from './catalog.ts'
import { effectOf } from './catalog.ts'
import { addInfluence, poolOf, refresh, rerender, rollMod, rulesOf, synthesise, withMod } from './generator.ts'
import { specialsTable, type SpecialsTable } from './data.ts'
import type { Rng } from './rng.ts'
import type { Item, ItemMod } from './types.ts'

export const specials: SpecialsTable = specialsTable

type Range = [number, number]
const lerp = (rng: Rng, r: Range) => r[0] + (r[1] - r[0]) * rng.next()
/** Mostly near the low end, sometimes far up (log-uniform). */
const skewed = (rng: Rng, r: Range) => (r[0] > 0 && r[1] > r[0] ? r[0] * Math.pow(r[1] / r[0], rng.next() ** 2) : lerp(rng, r))

/** How often a base is listed against others (1 = as usual). */
export { listWeight } from './data.ts'

/** The least an item is worth, in divines: its special's floor, a premium base, a Delve-only mod. */
export function floorDivines(item: Item): number {
  let f = item.special?.minDivines ?? 0
  const pb = specials.premiumBases[item.baseType]
  if (pb?.minDivines && item.rarity !== 'unique' && item.rarity !== 'gem' && !item.corrupted && !item.mirrored) f = Math.max(f, pb.minDivines)
  for (const m of item.mods ?? []) f = Math.max(f, specials.modFloors[m.id] ?? 0)
  return f
}

/** Maybe turns a freshly generated listing into a special one (in place). */
export function applySpecials(rng: Rng, item: Item): void {
  if (item.rarity === 'gem') return
  const A = specials.altArt, R = specials.reflected, B = specials.bugged
  if (A.chance > 0 && A.rarities.includes(item.rarity ?? '') && rng.next() < A.chance) {
    item.altArt = true
    item.special = { kind: 'altArt', label: A.label, factor: lerp(rng, A.factor), minDivines: Math.round(skewed(rng, A.minDivines)) }
    return
  }
  if (R.chance > 0 && reflectable(item) && rng.next() < R.chance) { reflect(rng, item); return }
  if (B.chance > 0 && rng.next() < B.chance) bug(rng, item)
}

const reflectable = (it: Item) => it.rarity === 'rare' && (it.slot === 'ring' || it.slot === 'amulet') && it.identified !== false
  && !it.influences && !it.synthesised && !it.veiled && !it.fractured && !it.corrupted && !it.mirrored && !!it.mods?.length

/** Reflecting Mist: every explicit mod's magnitude raised, each one positive or negative; the item is Mirrored. */
export function reflect(rng: Rng, item: Item): Item {
  const R = specials.reflected
  const mods = (item.mods ?? []).filter(m => !m.veiled)
  let signs = mods.map(() => (rng.next() < R.negativeChance ? -1 : 1))
  // Heavily skewed against an all-positive / all-negative result.
  for (let t = 0; t < 5 && mods.length > 1 && signs.every(x => x === signs[0]) && rng.next() >= R.keepUniformChance; t++) signs = mods.map(() => (rng.next() < R.negativeChance ? -1 : 1))
  const rules = rulesOf(item)
  mods.forEach((m, i) => {
    const f = lerp(rng, R.magnitude) * signs[i]
    m.values = m.values.map(v => Math.trunc(v * f))
    const lines = rerender(m, m.values, rules)
    if (lines) m.lines = lines
  })
  item.mirrored = true
  item.special = { kind: 'reflected', label: R.label }
  return refresh(item)
}

const BUG_SLOTS: Record<string, (it: Item) => boolean> = {
  abyssSocket: it => (it.slot === 'ring' || it.slot === 'amulet' || (it.slot === 'belt' && it.baseType !== 'Stygian Vise')) && !it.sockets?.includes('A'),
  wrongBase: it => !!it.mods && it.rarity !== 'unique' && it.slot !== 'jewel' && it.slot !== 'flask',
  legacyRoll: it => !!it.mods?.some(m => !m.veiled && m.values.some(v => v > 0)),
  extraAffix: it => it.rarity === 'rare' && !!it.mods && it.slot !== 'jewel' && !!baseByName.get(it.baseType)?.pool,
  influencedSynthesised: it => it.rarity === 'rare' && !!baseByName.get(it.baseType)?.synth && !!Object.keys(baseByName.get(it.baseType)?.influence ?? {}).length,
  fracturedInfluenced: it => it.rarity === 'rare' && !!it.mods && it.mods.length >= 4 && !it.fractured && !!Object.keys(baseByName.get(it.baseType)?.influence ?? {}).length,
  extraSockets: it => { const b = baseByName.get(it.baseType); return !!b?.sockets && b.sockets < 6 && (b.sockets ?? 0) >= 1 },
}

/** Something the game should never have made (specials.bugged.kinds). */
export function bug(rng: Rng, item: Item, kind?: string): Item | null {
  const B = specials.bugged
  const k = kind ?? rng.weighted(Object.keys(B.kinds).filter(x => BUG_SLOTS[x]?.(item)), x => B.kinds[x] ?? 0)
  if (!k || !BUG_SLOTS[k]?.(item)) return null
  let ok = false
  if (k === 'abyssSocket') { item.sockets = [...(item.sockets ?? []), 'A']; ok = true }
  else if (k === 'wrongBase') ok = foreignMod(rng, item)
  else if (k === 'legacyRoll') {
    const m = rng.pick((item.mods ?? []).filter(x => !x.veiled && x.values.some(v => v > 0)))
    const def = catalogMods.get(m.id)
    const f = 1 + lerp(rng, B.overRoll)
    m.values = m.values.map((v, i) => { const top = Math.max(def?.stats[i]?.min ?? v, def?.stats[i]?.max ?? v); return v > 0 ? Math.max(v + 1, Math.round(top * f)) : v })
    const lines = rerender(m, m.values, rulesOf(item))
    if (lines) { m.lines = lines; ok = true }
  } else if (k === 'extraAffix') ok = extraAffix(rng, item)
  else if (k === 'influencedSynthesised') {
    const n = rng.int(1, 3)
    ok = !!(item.influences || addInfluence(rng, item)) && !!synthesise(rng, item, n, true)
  } else if (k === 'fracturedInfluenced') {
    if (!item.influences) addInfluence(rng, item)
    const m = rng.pick((item.mods ?? []).filter(x => !x.veiled && !x.crafted))
    if (item.influences && m) {
      m.fractured = true
      m.lines = m.lines.map(l => (l.trade ? { ...l, trade: 'fractured' + l.trade.slice(l.trade.indexOf('.')) } : l))
      item.fractured = true; ok = true
    }
  } else if (k === 'extraSockets') {
    const b = baseByName.get(item.baseType)!
    const n = Math.min(6, (b.sockets ?? 1) + rng.int(1, 2))
    item.sockets = [Array.from({ length: n }, () => rng.pick(['R', 'G', 'B'])).join('')]
    ok = true
  }
  if (!ok) return null
  item.special = { kind: 'bugged', bug: k, label: B.labels[k] ?? 'Bugged', factor: lerp(rng, B.factor), minDivines: Math.round(skewed(rng, B.minDivines)) }
  return refresh(item)
}

/** More affixes than the item can hold (an abyss jewel with 5 or 6): `n` more, labelled as a bugged item. */
export function overfill(rng: Rng, item: Item, n: number, label = 'Bugged: more affixes than it can hold'): Item | null {
  let added = 0
  for (let i = 0; i < n; i++) if (extraAffix(rng, item)) added++
  if (!added) return null
  const B = specials.bugged
  item.special = { kind: 'bugged', bug: 'overfilled', label, factor: lerp(rng, B.factor), minDivines: Math.round(skewed(rng, B.minDivines)) }
  return refresh(item)
}

/** A mod from another item class's pool (e.g. minion gem levels on a ring). */
function foreignMod(rng: Rng, item: Item): boolean {
  const own = baseByName.get(item.baseType)
  const ownIds = new Set((pools[own?.pool ?? ''] ?? []).map(x => x.mod))
  const fams = new Set((item.mods ?? []).flatMap(m => catalogMods.get(m.id)?.families ?? []))
  const others = catalogBases.filter(b => b.pool && b.category !== own?.category && !b.category.startsWith('jewel') && b.category !== 'flask' && b.dropLevel >= 50)
  for (let t = 0; t < 8; t++) {
    const b = rng.pick(others)
    const e = rng.weighted(poolOf(b.pool, item.ilvl).filter(x => !ownIds.has(x.def.id) && !x.def.families.some(f => fams.has(f)) && !x.def.tags.includes('influence_mod')), x => x.weight)
    if (e && withMod(rng, item, e.def.id)) return true
  }
  return false
}

/** One prefix or suffix more than the base allows (a 4-mod Simplex, a 4-prefix ring). */
function extraAffix(rng: Rng, item: Item): boolean {
  const base = baseByName.get(item.baseType)!
  const rules = rulesOf(item), pre = rules.prefixes, suf = rules.suffixes
  const fams = new Set((item.mods ?? []).flatMap(m => catalogMods.get(m.id)?.families ?? []))
  const gen = rng.next() < 0.5 ? 1 : 2
  const e = rng.weighted(poolOf(base.pool, item.ilvl).filter(x => x.def.generation === gen && !x.def.families.some(f => fams.has(f))), x => x.weight)
  if (!e) return false
  const mods = item.mods!
  const kind: ItemMod['kind'] = gen === 1 ? 'prefix' : 'suffix', cap = gen === 1 ? pre : suf
  // Fill that side past its cap.
  let fill = Math.max(1, cap - mods.filter(m => m.kind === kind).length + 1)
  for (let x: typeof e | undefined = e; x && fill > 0; fill--) {
    x.def.families.forEach(f => fams.add(f)); mods.push(rollMod(rng, x.def, kind, undefined, effectOf(rules, kind)))
    x = rng.weighted(poolOf(base.pool, item.ilvl).filter(y => y.def.generation === gen && !y.def.families.some(f => fams.has(f))), y => y.weight)
  }
  mods.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'prefix' ? -1 : 1))
  return true
}
