// Maps: 3.29's generic map keys (Map (Tier 1) .. Map (Tier 16)), named by tier only (the Atlas picks the layout),
// Valdo Maps (tier 17, from Valdo's Puzzle Box) with a foil unique as their reward, Nightmare Maps (tier 17), Originator
// influenced maps (tier 16 and Nightmare; corrupted ones up to 8 mods) and the unique maps (items/unique-maps.json, from
// client.db UniqueMaps with their tier). A fun-league price, not a market one: a map costs 1c at tier 1 up to 5c at tier
// 16; a Valdo Map costs what its reward unique costs. A share of the generic maps are Blighted or Blight-ravaged, at what
// poe.ninja's Allflame dump priced them by tier (misc.ts).
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { MAP_PROPERTY_STATS, baseByName, computeStats } from './catalog.ts'
import { generateUnique, poolOf, rareName, rollMod } from './generator.ts'
import { blightedMapPrice, pointsAt } from './misc.ts'
import type { Rng } from './rng.ts'
import type { Item, ItemMod, Phase } from './types.ts'

const VALDO = 'Valdo Map', NIGHTMARE = 'Nightmare Map'
/** Shares of listed maps: Valdo Maps, Nightmare Maps, unique maps; the rest are generic tier 1-16 maps. */
const VALDO_SHARE = 0.04, NIGHTMARE_SHARE = 0.04, UNIQUE_SHARE = 0.06
/** Share of the generic maps that are Blighted; of those from tier 14 on, the share that are Blight-ravaged. */
const BLIGHT_SHARE = 0.1, RAVAGED_SHARE = 0.25
/** Share of tier 16 and Nightmare Maps that are Originator influenced; of those corrupted, the share with 8 mods. */
const ORIGINATOR_SHARE = 0.3, EIGHT_MOD_SHARE = 0.5
/** Share of the generic maps at a uniform tier 1-16 (every tier is for sale); the rest near the tiers the league day runs. */
const ANY_TIER_SHARE = 0.6

export const uniqueMaps = JSON.parse(readFileSync(join(DATA_DIR, 'items', 'unique-maps.json'), 'utf8')) as { name: string; tier: number; icon: string }[]

/** 1c at tier 1 up to 5c at tier 16 (whole chaos). */
export const mapTierPrice = (tier: number) => Math.round(1 + 4 * (Math.min(16, Math.max(1, tier)) - 1) / 15)
/** Daily Nightmare Map (tier 17) chaos prices from poe.ninja Allflame (change points [day, chaos, ...], 30c-95c). */
const NIGHTMARE_PRICES = [
  0, 35, 2, 40, 3, 32, 4, 33, 6, 35, 7, 34, 8, 30, 10, 33, 11, 36, 12, 39, 13, 40, 14, 42, 15, 43, 16, 40,
  18, 38, 19, 40, 20, 45, 21, 46, 22, 50, 23, 45, 24, 47, 25, 50, 26, 52, 27, 54, 28, 55, 30, 60, 32, 62,
  33, 65, 34, 68, 35, 60, 36, 54, 37, 50, 38, 49, 39, 50, 40, 52, 41, 55, 42, 54, 43, 55, 44, 50, 45, 58,
  46, 65, 47, 70, 48, 75, 49, 79, 50, 90, 53, 95, 55, 94, 56, 90, 59, 95, 60, 90, 61, 88, 62, 90, 64, 84,
  65, 77, 66, 75, 70, 67, 71, 65, 72, 50, 73, 49, 74, 45, 76, 40, 77, 44, 79, 45, 80, 41, 81, 40, 82, 45,
  83, 40, 84, 45, 86, 47, 87, 45, 88, 50, 89, 49, 90, 50, 93, 45, 94, 44, 95, 41, 96, 40, 98, 39, 100, 40,
  104, 35, 105, 30, 106, 44, 107, 45, 108, 50, 109, 55, 110, 57,
]
/** Fun-league fallback price of a Nightmare Map (day 0), Originator influence (x the map's price), a unique map. */
export const NIGHTMARE_PRICE = NIGHTMARE_PRICES[1]!
export const nightmareMapPrice = (day: number): number => pointsAt(NIGHTMARE_PRICES, day) || NIGHTMARE_PRICE
const ORIGINATOR_FACTOR = 3, EIGHT_MOD_FACTOR = 2
export const NIGHTMARE_MAP_ID = 'Metadata/Items/Maps/MapKeyNightmareBoss'
const uniqueMapPrice = (tier: number) => 4 + tier

/** A map's price: its tier's, a Blighted map's by its tier on the league day, a Nightmare or unique map's, x more for
 *  Originator influence and 8 mods; a Valdo Map its reward unique's (`price` values the unique). */
export function mapPrice(item: Item, price: (unique: Item) => number, day = 0): number {
  const m = item.map
  if (m?.reward) return price(m.reward)
  if (m?.blight) return blightedMapPrice(m.tier, m.blight === 'ravaged', day) ?? mapTierPrice(m.tier)
  const base = item.rarity === 'unique' ? uniqueMapPrice(m?.tier ?? 1) : item.baseType === NIGHTMARE ? nightmareMapPrice(day) : mapTierPrice(m?.tier ?? 1)
  return base * (m?.originator ? ORIGINATOR_FACTOR : 1) * ((item.mods?.length ?? 0) > 6 ? EIGHT_MOD_FACTOR : 1)
}

/** A listed map: any tier 1-16 (more of the tiers the league day runs), Normal, Magic or Rare; or a special one. */
export function generateMap(rng: Rng, phase: Phase): Item | null {
  const r0 = rng.next()
  if (r0 < VALDO_SHARE) return valdoMap(rng, phase)
  if (r0 < VALDO_SHARE + NIGHTMARE_SHARE) return rolledMap(rng, NIGHTMARE, 17)
  if (r0 < VALDO_SHARE + NIGHTMARE_SHARE + UNIQUE_SHARE) return uniqueMap(rng)
  // Tiers players run by the league day: up to tier 5 on day 1, 16 from day 12; the rest a few tiers below.
  const top = Math.min(16, 4 + phase.leagueDay)
  const tier = rng.next() < ANY_TIER_SHARE ? rng.int(1, 16) : Math.max(1, top - rng.int(0, 5))
  return rolledMap(rng, `Map (Tier ${tier})`, tier)
}

/** A generic or Nightmare Map: Normal, Magic or Rare, some corrupted, Blighted (generic) or Originator influenced (16, 17). */
function rolledMap(rng: Rng, baseType: string, tier: number): Item | null {
  const base = baseByName.get(baseType)
  if (!base) return null
  const r = rng.next(), rarity = r < 0.25 ? 'normal' : r < 0.5 ? 'magic' : 'rare'
  const item = mapItem(rarity === 'rare' ? rareName(rng, base) : base.name, base.name, tier, rarity)
  const corrupted = rarity === 'rare' && rng.next() < 0.3
  const originator = tier >= 16 && rng.next() < ORIGINATOR_SHARE
  // A corrupted Originator map can have 4 prefixes and 4 suffixes (a Vaal Orb on an influenced map).
  const eight = originator && corrupted && rng.next() < EIGHT_MOD_SHARE
  rollMapMods(rng, item, base.pool, rarity === 'normal' ? [0, 0] : rarity === 'magic' ? [rng.int(0, 1), 1] : eight ? [4, 4] : [rng.int(2, 3), rng.int(2, 3)])
  if (corrupted) item.corrupted = true
  if (originator) item.map!.originator = true
  // Blighted: the bridge makes it so in game (BlightChests.MakeBlightedMap); shown as a property line (item-json.ts).
  else if (tier <= 16 && rng.next() < BLIGHT_SHARE) item.map!.blight = tier >= 14 && rng.next() < RAVAGED_SHARE ? 'ravaged' : 'blighted'
  item.stats = computeStats(item)
  return item
}

/** A unique map (Mao Kun, Vaults of Atziri ...): its own tier, on that tier's map key; the bridge builds it as LocalExile's
 *  named map (no rolled mods, as LocalExile makes them). */
function uniqueMap(rng: Rng): Item | null {
  const u = uniqueMaps[rng.int(0, uniqueMaps.length - 1)]
  const baseType = `Map (Tier ${Math.min(16, u.tier)})`
  if (!baseByName.has(baseType)) return null
  const item = { ...mapItem(u.name, baseType, u.tier, 'normal'), rarity: 'unique' as const, icon: u.icon }
  if (rng.next() < 0.2) item.corrupted = true
  item.stats = computeStats(item)
  return item
}

/** A Valdo Map: rare, six mods, a reward unique (shown as a foil, priced as the unique). */
function valdoMap(rng: Rng, phase: Phase): Item | null {
  const base = baseByName.get(VALDO), reward = generateUnique(rng, phase)
  if (!base || !reward) return null
  const item = mapItem(rareName(rng, base), VALDO, 17, 'rare')
  item.map = { tier: 17, reward: { ...reward, foil: undefined, foilFactor: undefined, foilMinDivines: undefined } }
  rollMapMods(rng, item, base.pool, [3, 3])
  item.stats = computeStats(item)
  return item
}

function mapItem(name: string, baseType: string, tier: number, rarity: 'normal' | 'magic' | 'rare'): Item {
  const base = baseByName.get(baseType)!
  return { id: randomUUID(), name, baseType, slot: 'map', rarity, category: 'map', class: base.class, ilvl: 67 + tier, w: 1, h: 1, meta: false, icon: base.icon, map: { tier } }
}

/** [prefixes, suffixes] from the map pool onto `item`, one mod per family. */
function rollMapMods(rng: Rng, item: Item, pool: string | undefined, [pre, suf]: [number, number]): void {
  const entries = poolOf(pool, item.ilvl)
  const mods: ItemMod[] = [], families = new Set<number>(), map = item.map!
  for (const [gen, n] of [[1, pre], [2, suf]] as const) {
    for (let i = 0; i < n; i++) {
      const e = rng.weighted(entries.filter(x => x.def.generation === gen && !x.def.families.some(f => families.has(f))), x => x.weight)
      if (!e) break
      e.def.families.forEach(f => families.add(f))
      const mod = rollMod(rng, e.def, gen === 1 ? 'prefix' : 'suffix', e)
      // Its Item Quantity / Rarity / Pack Size add up on the map (shown as properties, as in the game).
      for (const [k, stat] of Object.entries(MAP_PROPERTY_STATS) as [keyof typeof MAP_PROPERTY_STATS, string][]) {
        const i = e.def.stats.findIndex(s => s.id === stat)
        if (i >= 0) map[k] = (map[k] ?? 0) + mod.values[i]!
      }
      mods.push(mod)
    }
  }
  item.mods = mods
}
