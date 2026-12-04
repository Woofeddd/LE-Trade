// Maps: 3.29's generic map keys (Map (Tier 1) .. Map (Tier 16)), named by tier only (the Atlas picks the layout), and
// Valdo Maps (tier 17, from Valdo's Puzzle Box) with a foil unique as their reward. A fun-league price, not a market one:
// a map costs 1c at tier 1 up to 5c at tier 16; a Valdo Map costs what its reward unique costs.
import { randomUUID } from 'node:crypto'
import { MAP_PROPERTY_STATS, baseByName, computeStats } from './catalog.ts'
import { generateUnique, poolOf, rareName, rollMod } from './generator.ts'
import type { Rng } from './rng.ts'
import type { Item, ItemMod, Phase } from './types.ts'

const VALDO = 'Valdo Map'
/** Share of listed maps that are Valdo Maps. */
const VALDO_SHARE = 0.04

/** 1c at tier 1 up to 5c at tier 16 (whole chaos). */
export const mapTierPrice = (tier: number) => Math.round(1 + 4 * (Math.min(16, Math.max(1, tier)) - 1) / 15)

/** A map's price: its tier's, or for a Valdo Map its reward unique's (`price` values the unique). */
export function mapPrice(item: Item, price: (unique: Item) => number): number {
  return item.map?.reward ? price(item.map.reward) : mapTierPrice(item.map?.tier ?? 1)
}

/** A listed map: tier by the league phase's item levels (late league, high tiers), Normal, Magic or Rare. */
export function generateMap(rng: Rng, phase: Phase): Item | null {
  if (rng.next() < VALDO_SHARE) return valdoMap(rng, phase)
  // Tiers players run by the league day: up to tier 5 on day 1, 16 from day 12; the rest a few tiers below.
  const top = Math.min(16, 4 + phase.leagueDay)
  const tier = Math.max(1, top - rng.int(0, 5))
  const base = baseByName.get(`Map (Tier ${tier})`)
  if (!base) return null
  const r = rng.next(), rarity = r < 0.25 ? 'normal' : r < 0.5 ? 'magic' : 'rare'
  const item = mapItem(rarity === 'rare' ? rareName(rng, base) : base.name, base.name, tier, rarity)
  rollMapMods(rng, item, base.pool, rarity === 'normal' ? [0, 0] : rarity === 'magic' ? [rng.int(0, 1), 1] : [rng.int(2, 3), rng.int(2, 3)])
  if (rarity === 'rare' && rng.next() < 0.3) item.corrupted = true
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
