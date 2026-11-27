// Item tags (ADR 0008): what Buyer Types and the supply feedback read an item by. Mod tags come from the Item Catalog
// (LocalExile); a mod the catalog has no tags for (e.g. from a Content Pack) gets tags derived from its stat text and is
// reported by the simulation. Item-level tags describe the item itself (rarity:*, slot:*, influenced, ...).
import { catalogMods, catalogUniques } from '../catalog.ts'
import { hasStrongCoreAffix } from '../valuation.ts'
import type { Item, ItemMod } from '../types.ts'

/** Stat text -> tags, for mods without catalog tags. Order does not matter; every match adds its tags. */
export const TEXT_TAGS: [RegExp, string[]][] = [
  [/maximum life|life regenerat|life leech|to maximum life/i, ['life', 'resource']],
  [/maximum mana|mana regenerat/i, ['mana', 'resource']],
  [/energy shield/i, ['energy_shield', 'defences']],
  [/\barmour\b/i, ['armour', 'defences']],
  [/evasion/i, ['evasion', 'defences']],
  [/resistance/i, ['resistance']],
  [/movement speed|attack speed|cast speed/i, ['speed']],
  [/fire/i, ['fire', 'elemental']], [/cold/i, ['cold', 'elemental']], [/lightning/i, ['lightning', 'elemental']],
  [/chaos/i, ['chaos']], [/critical/i, ['critical']], [/physical damage/i, ['physical_damage', 'damage', 'physical']],
  [/spell|cast/i, ['caster']], [/attack/i, ['attack']], [/minion/i, ['minion']], [/aura/i, ['aura']], [/curse/i, ['curse']],
  [/strength|dexterity|intelligence|all attributes/i, ['attribute']], [/level of .*gems/i, ['gem']],
  [/damage/i, ['damage']],
]

/** Mod ids not in the Item Catalog (e.g. from a Content Pack) whose tags were derived from text; the simulation warns. */
export const untaggedMods = new Set<string>()

const derivedTags = new Map<string, string[]>()
export function modTags(m: ItemMod): string[] {
  const def = catalogMods.get(m.id)
  if (def?.tags.length) return def.tags
  if (m.veiled) return [] // an unrevealed Veiled affix says nothing yet
  let t = derivedTags.get(m.id)
  if (!t) {
    const text = m.lines.map(l => l.text).join('\n'), s = new Set<string>()
    for (const [re, tags] of TEXT_TAGS) if (re.test(text)) tags.forEach(x => s.add(x))
    t = [...s]
    derivedTags.set(m.id, t)
    if (!def) untaggedMods.add(m.id)
  }
  return t
}

/** Uniques rarer than this drop weight (lowest quarter of the catalog) are "rare_unique"; encounter-only ones too. */
const uniqueWeights = catalogUniques.map(u => u.weight).filter((w): w is number => w != null).sort((a, b) => a - b)
export const RARE_UNIQUE_WEIGHT = uniqueWeights[Math.floor(uniqueWeights.length / 4)] ?? 0
const uniqueWeight = new Map(catalogUniques.map(u => [u.name, u.weight]))

/** item: item-level tags; mods: each explicit mod's tags; all: both (for require / exclude). */
export interface ItemTags { item: Set<string>; mods: string[][]; all: Set<string> }
const cache = new WeakMap<Item, ItemTags>()

export function itemTags(item: Item): ItemTags {
  let t = cache.get(item)
  if (t) return t
  const rarity = item.rarity ?? 'rare', s = new Set<string>([`rarity:${rarity}`, `slot:${item.slot}`])
  if (item.ilvl >= 82) s.add('ilvl:82+')
  if (item.influences && Object.keys(item.influences).length) s.add('influenced')
  if (item.fractured) s.add('fractured')
  if (item.corrupted) s.add('corrupted')
  if (item.foulborn) s.add('foulborn')
  if (item.synthesised) s.add('synthesised')
  if (item.eldritch) s.add('eldritch')
  if (rarity === 'normal' || rarity === 'magic') s.add('crafting_base')
  if (rarity === 'unique') { const w = uniqueWeight.get(item.name); if (w == null || w <= RARE_UNIQUE_WEIGHT) s.add('rare_unique') }
  if (rarity === 'rare' && hasStrongCoreAffix(item)) s.add('strong')
  const mods = (item.mods ?? []).map(modTags)
  const all = new Set(s)
  for (const m of mods) for (const x of m) all.add(x)
  t = { item: s, mods, all }
  cache.set(item, t)
  return t
}
