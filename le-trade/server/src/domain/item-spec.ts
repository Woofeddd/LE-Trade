// P5 step 1: an LE.trade item as LocalExile's /item_give spec (Agents/docs/dev/item-crafter.md in LocalExile),
// the JSON waypoint-tools and the le-trade-bridge mod build the in-game item from.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { baseByName, catalogUniques } from './catalog.ts'
import { miscGroup } from './misc.ts'
import type { Item, ItemMod } from './types.ts'

export interface GiveSpecMod { id: string; section: 'implicit' | 'explicit' | 'enchant'; values: number[] }
export interface GiveSpec {
  base: string
  rarity: 'normal' | 'magic' | 'rare' | 'unique'
  itemLevel: number
  quality: number
  identified: boolean
  states?: string[]
  fractured?: number
  /** Rare name: Words.dat keys [prefix, suffix]. */
  name?: [number, number]
  sockets?: string
  /** Sockets past the base's capacity or on a base without any, and Abyssal ones (A): a bugged item (specials.ts).
   *  Needs LocalExile's le-trade-patch anySockets (an older server ignores it and refuses such sockets). */
  anySockets?: true
  mods: GiveSpecMod[]
  /** Uniques: the unique's name, which /item_give cannot set; the le-trade-bridge mod does (P5 step 4). */
  unique?: string
  /** Gems: /item_give refuses them; the le-trade-bridge mod makes the gem by its name (variant), level and quality. */
  gem?: { name: string; level: number; quality: number }
  /** Non-equipment items (misc.ts): the le-trade-bridge mod makes them by `kind` (SpecItems.cs). `seed`: their rolled contents
   *  (a logbook's areas, a Chronicle's rooms, a relic's mods) come from LocalExile's own rolls with this seed, so every
   *  build of the same listing gives the same item. `unique`: a unique relic's name. */
  misc?: { kind: string; seed: number }
  /** A Blighted or Blight-ravaged map (maps.ts): the bridge adds the blight implicit (BlightChests.MakeBlightedMap). */
  blight?: 'blighted' | 'ravaged'
  /** An Originator influenced map (maps.ts): the bridge adds the MapZanaInfluenced implicit. */
  originator?: true
  /** A unique map (maps.ts): the bridge makes LocalExile's named map of this name. */
  uniqueMap?: string
}

const words = JSON.parse(readFileSync(join(DATA_DIR, 'items', 'words.json'), 'utf8')) as { list: number; key: number; text: string }[]
const wordKey = [new Map<string, number>(), new Map<string, number>()]
for (const w of words) { const t = w.text.trim(); if (!wordKey[w.list - 1]?.has(t)) wordKey[w.list - 1]?.set(t, w.key) } // suffix words start with a space

const INFLUENCES = ['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord']
const uniqueBase = new Map(catalogUniques.map(u => [u.name, u.baseId]))

export class SpecError extends Error {}

const modOf = (m: ItemMod, section: GiveSpecMod['section']): GiveSpecMod => ({ id: m.id, section, values: [...m.values] })
/** A listing's 31-bit seed from its id (FNV-1a). */
const seedOf = (id: string) => { let h = 0x811c9dc5; for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193); return (h >>> 0) & 0x7fffffff }

/** Rare name "Dire Abyss" → its two word keys, if both words are known. */
export function rareNameKeys(name: string): [number, number] | undefined {
  const i = name.indexOf(' ')
  if (i < 0) return undefined
  const a = wordKey[0].get(name.slice(0, i)), b = wordKey[1].get(name.slice(i + 1))
  return a !== undefined && b !== undefined ? [a, b] : undefined
}

export function toGiveSpec(item: Item): GiveSpec {
  if (item.rarity === 'gem') return {
    base: item.baseType, rarity: 'normal', itemLevel: 1, quality: item.quality ?? 0, identified: true, mods: [],
    ...(item.corrupted ? { states: ['corrupted'] } : {}), gem: { name: item.name, level: item.gem?.level ?? 1, quality: item.quality ?? 0 },
  }
  if (item.misc) {
    const kind = miscGroup(item.misc.group)?.kind
    if (!kind) throw new SpecError(`unknown item group "${item.misc.group}"`)
    return {
      base: item.misc.base, rarity: item.rarity === 'unique' ? 'unique' : 'normal', itemLevel: Math.max(1, Math.min(100, item.ilvl)),
      quality: 0, identified: true, mods: [], misc: { kind, seed: seedOf(item.id) },
      ...(item.rarity === 'unique' ? { unique: item.name } : {}),
    }
  }
  const rarity = (item.rarity ?? (item.slot === 'unique' ? 'unique' : 'rare')) as GiveSpec['rarity']
  if (item.category === 'map' && rarity === 'unique') {
    const base = baseByName.get(item.baseType)?.id
    if (!base) throw new SpecError(`unknown base "${item.baseType}"`)
    return { base, rarity, itemLevel: Math.max(1, Math.min(100, item.ilvl)), quality: 0, identified: true, mods: [], uniqueMap: item.name, ...(item.corrupted ? { states: ['corrupted'] } : {}) }
  }
  const plainName = item.name.replace(/^Foulborn /, '')
  const base = rarity === 'unique' ? uniqueBase.get(plainName) ?? baseByName.get(item.baseType)?.id : baseByName.get(item.baseType)?.id
  if (!base) throw new SpecError(`unknown base "${item.baseType}"`)

  // Fractured mods must be the first explicits: /item_give fractures the first n.
  const explicits = (item.mods ?? []).slice().sort((a, b) => Number(!!b.fractured) - Number(!!a.fractured))
  const mods: GiveSpecMod[] = [
    ...(item.enchants ?? []).map(m => modOf(m, 'enchant')),
    ...(item.implicits ?? []).map(m => modOf(m, 'implicit')),
    ...explicits.map(m => modOf(m, m.kind === 'implicit' ? 'implicit' : 'explicit')),
  ]
  const states = [
    ...(item.corrupted ? ['corrupted'] : []),
    ...(item.mirrored ? ['mirrored'] : []),
    ...(item.split ? ['split'] : []),
    ...(item.synthesised ? ['synthesised'] : []),
    ...INFLUENCES.filter(i => item.influences?.[i]),
  ]
  const fractured = explicits.filter(m => m.fractured).length
  const spec: GiveSpec = {
    base, rarity, itemLevel: Math.max(1, Math.min(100, item.ilvl)), quality: item.quality ?? 0, identified: item.identified !== false, mods,
    ...(states.length ? { states } : {}),
    ...(fractured ? { fractured } : {}),
    // No sockets on the item = none, not the base's default.
    sockets: (item.sockets ?? []).join(' '),
    ...(item.special?.kind === 'bugged' && (item.sockets ?? []).length ? { anySockets: true as const } : {}),
  }
  if (item.map?.blight) spec.blight = item.map.blight
  if (item.map?.originator) spec.originator = true
  if (rarity === 'rare') { const n = rareNameKeys(item.name); if (n) spec.name = n }
  if (rarity === 'unique') spec.unique = plainName
  return spec
}
