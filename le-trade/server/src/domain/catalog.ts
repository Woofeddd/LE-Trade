// Item catalog (ADR 0003): 3.29 bases, mods, pools and stat descriptions imported from LocalExile
// (npm run import:items). Renders mod lines like the game and computes an item's properties and searchable stats.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import type { Item, ItemMod, ModLine } from './types.ts'

const dir = join(DATA_DIR, 'items')
const load = <T>(f: string): T => JSON.parse(readFileSync(join(dir, f), 'utf8')) as T

export interface CatalogBase {
  id: string; name: string; class: string; category: string; w: number; h: number; dropLevel: number
  req: { str: number; dex: number; int: number }; sockets: number; quality: boolean; implicits: string[]
  icon: string; tags: string[]
  /** Pool keys: influence name -> pool, bench crafts, corruption implicits. */
  influence?: Record<string, string>; crafted?: string; corrupted?: string; eldritch?: string
  enchant?: string; synth?: string
  /** Kingsmarch runesmithing enchants (weapons; one- or two-handed pool). */
  rune?: string
  /** Cluster jewel: passive count range and themes (enchant lines, trade id, explicit pool with the theme's notables). */
  cluster?: { size: string; min: number; max: number; passivesTrade: string | null; socketsTrade: string | null; socketMod: string | null; themes: { name: string; tag: string; row: number; lines: string[]; trade: string | null; pool: string }[] }
  pool: string
  armour?: { ar: [number, number]; ev: [number, number]; es: [number, number]; ward: [number, number] }
  block?: number
  weapon?: { crit: number; aps: number; min: number; max: number; range: number }
}
export interface CatalogMod {
  id: string; name: string; generation: number; level: number; tier: number; tierCount?: number; families: number[]; tags: string[]
  stats: { id: string; min: number; max: number }[]
  /** Per description: trade stat id and "average the two values" for each of its lines. */
  lines: { desc: number; trade: (string | null)[]; avg: boolean[] }[]
  /** Text before every line (Eldritch Presence implicits). */
  prefix?: string
}
interface Desc { stats: string[]; variants: { when: string[]; text: string; handlers: [string, number][] }[] }
/** A unique item (LocalExile world.db): fixed mods, optional random roll groups and variants. */
export interface CatalogUnique {
  name: string; base: string; baseId: string; category: string; w: number; h: number; icon: string; level: number; dropLevel: number
  corrupted: boolean
  implicits: { mod: string; ranges?: Record<string, [number, number]> }[]
  mods: { mod: string; ranges?: Record<string, [number, number]> }[]
  groups?: { count: number; options: { mod: string; weight: number }[] }[]
  variants?: { name: string; weight: number; mods: string[] }[]
  /** Mutated mods its Foulborn version can carry. */
  foulborn?: string[]
  /** Mutated mod -> the unique mod it replaces (same family or stat); the others replace a random mod. */
  foulbornReplaces?: Record<string, string>
  /** Relative drop weight (lower = rarer); null for encounter-only uniques. */
  weight: number | null
}
export interface StatGroup { id: string; label: string; entries: { id: string; text: string; type: string }[] }

export const catalogBases = load<CatalogBase[]>('bases.json')
export const catalogMods = new Map(load<CatalogMod[]>('mods.json').map(m => [m.id, m]))
// Mods nothing rolls by weight (Delve fossil-only mods) that farmers force onto items: items/extra-mods.json.
try { for (const m of load<{ mods: CatalogMod[] }>('extra-mods.json').mods) if (!catalogMods.has(m.id)) catalogMods.set(m.id, m) } catch { /* none */ }
export const pools = load<Record<string, { mod: string; weight: number }[]>>('pools.json')
const descs = load<Desc[]>('descs.json')
export const searchStats = load<StatGroup[]>('stats.json')
export const baseByName = new Map(catalogBases.map(b => [b.name, b]))
export const catalogUniques = load<CatalogUnique[]>('uniques.json')
/** Unrevealed Veiled affixes (generic + one per Syndicate member), client.db mod ids and their trade ids. */
/** Words.dat words (rare names: list 1 prefix, list 2 suffix with a leading space) with spawn weights by item tag. */
export const rareWords = load<{ list: number; key: number; text: string; spawn?: [string, number][] }[]>('words.json')
export const veiledMods =load<{ id: string; name: string; generation: number; trade: string | null }[]>('veiled.json')
export const uniqueByName = new Map(catalogUniques.map(u => [u.name, u]))

/** Ascendancy notables by passive hash (Forbidden Flame / Flesh: unique_jewel_grants_notable_hash_part_1). */
export const ascendancyNotables = load<{ name: string; hash: number; ascendancy: string }[]>('forbidden.json')
const passiveName = new Map(ascendancyNotables.map(p => [p.hash, p.name]))

// ---------- mod lines ----------
function holds(cond: string, v: number): boolean {
  if (cond === '#') return true
  if (cond.startsWith('!')) return v !== Number(cond.slice(1))
  const [a, b] = cond.split('|')
  if (b === undefined) return v === Number(a)
  return (a === '#' || v >= Number(a)) && (b === '#' || v <= Number(b))
}

const HANDLERS: Record<string, (v: number) => number> = {
  negate: v => -v,
  divide_by_one_hundred: v => v / 100, divide_by_one_hundred_2dp_if_required: v => v / 100,
  per_minute_to_per_second: v => v / 60, per_minute_to_per_second_2dp_if_required: v => v / 60,
  milliseconds_to_seconds: v => v / 1000, divide_by_one_thousand: v => v / 1000,
  locations_to_metres: v => v / 10, divide_by_five: v => v / 5, double: v => v * 2,
  divide_by_ten_1dp_if_required: v => v / 10, negate_and_double: v => -2 * v, times_twenty: v => v * 20,
  deciseconds_to_seconds: v => v / 10, divide_by_twelve: v => v / 12, divide_by_twenty: v => v / 20, divide_by_three: v => v / 3,
  times_one_point_five: v => v * 1.5, plus_two_hundred: v => v + 200, old_leech_percent: v => v / 5, old_leech_permyriad: v => v / 500,
}
/** Decimals the game shows after a handler (default: up to 2). */
const DECIMALS: Record<string, number> = { per_minute_to_per_second: 1, divide_by_ten_1dp_if_required: 1, milliseconds_to_seconds: 2 }
const fmt = (v: number, spec: string, dp = 2) => {
  const f = 10 ** dp
  const r = Math.round(v * f) / f
  return (spec.includes('+') && r > 0 ? '+' : '') + String(r)
}

/** The in-game lines of a mod with rolled values (one per stat in mod order), each with its trade stat id and value. */
export function renderMod(def: CatalogMod, values: number[]): ModLine[] {
  const valueOf = (stat: string) => { const i = def.stats.findIndex(s => s.id === stat); return i >= 0 ? values[i] : 0 }
  const out: ModLine[] = []
  for (const l of def.lines) {
    const d = descs[l.desc]
    const vals = d.stats.map(valueOf)
    // A stat at 0 is not shown in game (the other minion counts of a "+1 to maximum number of Spectres" mod).
    if (vals.length && vals.every(v => v === 0)) continue
    const variant = d.variants.find(v => v.when.every((c, i) => holds(c, vals[i])))
    if (!variant) continue
    const shown = vals.slice()
    const dps: number[] = vals.map(() => 2)
    for (const [h, n] of variant.handlers) if (HANDLERS[h]) { shown[n - 1] = HANDLERS[h](shown[n - 1]); if (DECIMALS[h] !== undefined) dps[n - 1] = DECIMALS[h] }
    const BREAK = String.fromCharCode(92) + 'n'
    variant.text.split(BREAK).forEach((part, pi) => {
      let next = 0
      const used: number[] = []
      const text = part.replace(/\{(\d*)(?::([^}]*))?\}/g, (_m, idx: string, spec = '') => {
        const i = idx === '' ? next++ : Number(idx)
        used.push(shown[i])
        if (variant.handlers.some(([h, n]) => h === 'passive_hash' && n === i + 1)) return passiveName.get(vals[i]) ?? String(vals[i])
        return fmt(shown[i], spec, dps[i])
      })
      // Trade value: "Adds # to #" is searched by the average; "reduced" lines count as negative.
      let value = used.length > 1 && l.avg[pi] ? (used[0] + used[1]) / 2 : used[0]
      if (value !== undefined && variant.handlers.some(([h]) => h === 'negate') && /reduced|less/.test(part)) value = -value
      const trade = l.trade[pi]
      out.push({ text: (def.prefix ?? '') + text, ...(trade ? { trade } : {}), ...(value !== undefined ? { value: Math.round(value * 100) / 100 } : {}) })
    })
  }
  return out
}

// ---------- properties ----------
const sum = (mods: ItemMod[], stat: string) => {
  let t = 0
  for (const m of mods) {
    const def = catalogMods.get(m.id)
    if (!def) continue
    def.stats.forEach((s, i) => { if (s.id === stat) t += m.values[i] })
  }
  return t
}

/** Armour/evasion/ES/ward/block and weapon damage of an item after its local mods and quality (as on the trade site). */
export function computeProps(item: Item, base: CatalogBase): NonNullable<Item['props']> {
  const all = [...(item.implicits ?? []), ...(item.mods ?? [])]
  const s = (id: string) => sum(all, id)
  const q = item.quality ?? 0
  const props: NonNullable<Item['props']> = {}
  if (base.armour) {
    // Base defences roll within the base's range; basePercentile (0-100) places the roll (older items: top of the range).
    const pct = item.basePercentile ?? 100
    const roll = (r: [number, number]) => Math.round(r[0] + (r[1] - r[0]) * pct / 100)
    const inc = (own: string) => 100 + s(own) + q
    const arInc = inc('local_physical_damage_reduction_rating_+%') + s('local_armour_and_evasion_+%') + s('local_armour_and_energy_shield_+%') + s('local_armour_and_evasion_and_energy_shield_+%')
    const evInc = inc('local_evasion_rating_+%') + s('local_armour_and_evasion_+%') + s('local_evasion_and_energy_shield_+%') + s('local_armour_and_evasion_and_energy_shield_+%')
    const esInc = inc('local_energy_shield_+%') + s('local_armour_and_energy_shield_+%') + s('local_evasion_and_energy_shield_+%') + s('local_armour_and_evasion_and_energy_shield_+%')
    const ar = Math.round((roll(base.armour.ar) + s('local_base_physical_damage_reduction_rating')) * arInc / 100)
    const ev = Math.round((roll(base.armour.ev) + s('local_base_evasion_rating')) * evInc / 100)
    const es = Math.round((roll(base.armour.es) + s('local_energy_shield')) * esInc / 100)
    const ward = Math.round((roll(base.armour.ward) + s('local_ward')) * inc('local_ward_+%') / 100)
    if (ar) props.ar = ar
    if (ev) props.ev = ev
    if (es) props.es = es
    if (ward) props.ward = ward
  }
  if (base.block) props.block = base.block + s('local_additional_block_chance_%')
  if (base.weapon) {
    const w = base.weapon
    const pInc = (100 + s('local_physical_damage_+%') + q) / 100
    const pmin = Math.round((w.min + s('local_minimum_added_physical_damage')) * pInc)
    const pmax = Math.round((w.max + s('local_maximum_added_physical_damage')) * pInc)
    const ele: [number, number, string][] = []
    for (const e of ['fire', 'cold', 'lightning']) {
      const lo = s(`local_minimum_added_${e}_damage`), hi = s(`local_maximum_added_${e}_damage`)
      if (hi) ele.push([lo, hi, e])
    }
    const cmin = s('local_minimum_added_chaos_damage'), cmax = s('local_maximum_added_chaos_damage')
    const aps = Math.round(w.aps * (100 + s('local_attack_speed_+%'))) / 100
    const crit = Math.round(w.crit * (100 + s('local_critical_strike_chance_+%'))) / 100
    const pdps = Math.round((pmin + pmax) / 2 * aps * 10) / 10
    const edps = Math.round(ele.reduce((t, [a, b]) => t + (a + b) / 2, 0) * aps * 10) / 10
    const cdps = Math.round((cmin + cmax) / 2 * aps * 10) / 10
    Object.assign(props, { pmin, pmax, ele, ...(cmax ? { chaos: [cmin, cmax] as [number, number] } : {}), aps, crit, range: w.range, pdps, edps, dps: Math.round((pdps + edps + cdps) * 10) / 10 })
  }
  return props
}

// ---------- searchable stats of an item ----------
const ID = (n: string) => `explicit.stat_${n}`
const PSEUDO: [string, [string, number][]][] = [
  ['pseudo.pseudo_total_life', [[ID('3299347043'), 1], [ID('4080418644'), 0.5], [ID('1379411836'), 0.5], [ID('538848803'), 0.5], [ID('1535626285'), 0.5]]],
  ['pseudo.pseudo_total_mana', [[ID('1050105434'), 1], [ID('328541901'), 0.5], [ID('1379411836'), 0.5], [ID('1535626285'), 0.5], [ID('2300185227'), 0.5]]],
  ['pseudo.pseudo_total_energy_shield', [[ID('3489782002'), 1]]],
  ['pseudo.pseudo_total_strength', [[ID('4080418644'), 1], [ID('1379411836'), 1], [ID('538848803'), 1], [ID('1535626285'), 1]]],
  ['pseudo.pseudo_total_dexterity', [[ID('3261801346'), 1], [ID('1379411836'), 1], [ID('538848803'), 1], [ID('2300185227'), 1]]],
  ['pseudo.pseudo_total_intelligence', [[ID('328541901'), 1], [ID('1379411836'), 1], [ID('1535626285'), 1], [ID('2300185227'), 1]]],
  ['pseudo.pseudo_total_all_attributes', [[ID('1379411836'), 1]]],
  ['pseudo.pseudo_total_fire_resistance', [[ID('3372524247'), 1], [ID('2901986750'), 1], [ID('2915988346'), 1], [ID('3441501978'), 1]]],
  ['pseudo.pseudo_total_cold_resistance', [[ID('4220027924'), 1], [ID('2901986750'), 1], [ID('2915988346'), 1], [ID('4277795662'), 1]]],
  ['pseudo.pseudo_total_lightning_resistance', [[ID('1671376347'), 1], [ID('2901986750'), 1], [ID('3441501978'), 1], [ID('4277795662'), 1]]],
  ['pseudo.pseudo_total_all_elemental_resistances', [[ID('2901986750'), 1]]],
  ['pseudo.pseudo_increased_rarity', [[ID('3917489142'), 1]]],
  ['pseudo.pseudo_total_chaos_resistance', [[ID('2923486259'), 1]]],
  ['pseudo.pseudo_total_elemental_resistance', [[ID('3372524247'), 1], [ID('4220027924'), 1], [ID('1671376347'), 1], [ID('2901986750'), 3], [ID('2915988346'), 2], [ID('3441501978'), 2], [ID('4277795662'), 2]]],
  ['pseudo.pseudo_total_resistance', [[ID('3372524247'), 1], [ID('4220027924'), 1], [ID('1671376347'), 1], [ID('2901986750'), 3], [ID('2915988346'), 2], [ID('3441501978'), 2], [ID('4277795662'), 2], [ID('2923486259'), 1]]],
]

/** Every pseudo stat computeStats can fill in. */
export const pseudoIds = new Set<string>(['pseudo.pseudo_count_elemental_resistances','pseudo.pseudo_count_resistances','pseudo.pseudo_increased_rarity','pseudo.pseudo_number_of_affix_mods','pseudo.pseudo_number_of_empty_affix_mods','pseudo.pseudo_number_of_empty_prefix_mods','pseudo.pseudo_number_of_empty_suffix_mods','pseudo.pseudo_number_of_prefix_mods','pseudo.pseudo_number_of_suffix_mods','pseudo.pseudo_total_all_attributes','pseudo.pseudo_total_all_elemental_resistances','pseudo.pseudo_total_chaos_resistance','pseudo.pseudo_total_cold_resistance','pseudo.pseudo_total_dexterity','pseudo.pseudo_total_elemental_resistance','pseudo.pseudo_total_energy_shield','pseudo.pseudo_total_fire_resistance','pseudo.pseudo_total_intelligence','pseudo.pseudo_total_life','pseudo.pseudo_total_lightning_resistance','pseudo.pseudo_total_mana','pseudo.pseudo_total_resistance','pseudo.pseudo_total_strength'])

/** Map of trade stat id -> value for search: explicit and implicit lines plus pseudo totals. */
export function computeStats(item: Item): Record<string, number> {
  const out: Record<string, number> = {}
  const add = (id: string, v: number) => { out[id] = Math.round(((out[id] ?? 0) + v) * 100) / 100 }
  const both = new Map<string, number>() // explicit+implicit by stat hash, for pseudo totals
  for (const [section, list] of [['implicit', item.implicits ?? []], ['explicit', item.mods ?? []], ['enchant', item.enchants ?? []]] as const) {
    for (const m of list) for (const l of m.lines) {
      if (!l.trade || l.value === undefined) continue
      add(l.trade, l.value)
      const hash = l.trade.slice(l.trade.indexOf('.') + 1)
      both.set(hash, (both.get(hash) ?? 0) + l.value)
      void section
    }
  }
  for (const [pid, parts] of PSEUDO) {
    let t = 0
    for (const [id, f] of parts) t += (both.get(id.slice(id.indexOf('.') + 1)) ?? 0) * f
    if (t) add(pid, Math.floor(t))
  }
  const ele = ['3372524247', '4220027924', '1671376347'].filter(h => both.has(h)).length
  if (ele) add('pseudo.pseudo_count_elemental_resistances', ele)
  const res = ele + (both.has('2923486259') ? 1 : 0)
  if (res) add('pseudo.pseudo_count_resistances', res)
  const ms = item.mods ?? []
  const pre = ms.filter(m => m.kind === 'prefix').length, suf = ms.filter(m => m.kind === 'suffix').length
  if (item.rarity !== 'unique') {
    const cap = item.rarity === 'normal' ? 0 : item.rarity === 'magic' ? 1 : 3
    add('pseudo.pseudo_number_of_prefix_mods', pre); add('pseudo.pseudo_number_of_suffix_mods', suf)
    add('pseudo.pseudo_number_of_affix_mods', pre + suf)
    add('pseudo.pseudo_number_of_empty_prefix_mods', cap - pre); add('pseudo.pseudo_number_of_empty_suffix_mods', cap - suf)
    add('pseudo.pseudo_number_of_empty_affix_mods', 2 * cap - pre - suf)
  }
  return out
}

/** Legacy items (before the catalog) carry `affixes` with a "#" text instead of mods. */
export function explicitLines(item: Item): string[] {
  if (item.mods) return item.mods.filter(m => !m.fractured && !m.crafted && !m.veiled && !m.mutated).flatMap(m => m.lines.map(l => l.text))
  if (item.rarity === 'unique') return item.variant ? [item.variant] : [] // legacy unique (price only)
  return (item.affixes ?? []).map(a => a.text.replace('#', String(a.value)))
}
export const fracturedLines = (item: Item) => (item.mods ?? []).filter(m => m.fractured).flatMap(m => m.lines.map(l => l.text))
export const craftedLines = (item: Item) => (item.mods ?? []).filter(m => m.crafted).flatMap(m => m.lines.map(l => l.text))
export const mutatedLines = (item: Item) => (item.mods ?? []).filter(m => m.mutated).flatMap(m => m.lines.map(l => l.text))
export const veiledLines = (item: Item) => (item.mods ?? []).filter(m => m.veiled).map(m => m.name)
export const enchantLines = (item: Item) => (item.enchants ?? []).flatMap(m => m.lines.map(l => l.text))
export function implicitLines(item: Item): string[] {
  return (item.implicits ?? []).flatMap(m => m.lines.map(l => l.text))
}
