// Rare & Crafting-Magic valuation benchmark suite (3.29.3 catalog, 100% offline).
// Builds real 3.29 catalog items (bases.json, mods.json, pools.json), measures current fairValueChaos()
// against 3.29.3 target price corridors, checks economic invariants (open > bricked, combos, craft-halves,
// magic base floor), reports league-day progression (uniques, rares, crafting magics) and throughput.
// Run from le-trade/server: npx tsx scripts/bench-rare-valuation.ts [--json]

import { performance } from 'node:perf_hooks'
import {
  affixRules, baseByName, catalogBases, catalogMods, catalogUniques,
  computeProps, computeStats, renderMod, withEffect,
  type CatalogBase, type CatalogMod,
} from '../src/domain/catalog.ts'
import { phaseTable } from '../src/domain/data.ts'
import { poolOf, sectionLines, slotOf, type PoolEntry } from '../src/domain/generator.ts'
import { League, setLeague } from '../src/domain/league.ts'
import { basePriceAt, ninja, seriesAt } from '../src/domain/ninja.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
import type { Item, ItemMod, Phase } from '../src/domain/types.ts'

// Deterministic league seed so unique/rare league factors stay reproducible across runs.
setLeague(new League(1))

const PHASES = ['day1', 'week1', 'week4', 'late'].map(id => {
  const p = phaseTable.phases.find(x => x.id === id)
  if (!p) throw new Error(`Missing phase ${id}`)
  return p
})
const WEEK4 = PHASES.find(p => p.id === 'week4')!
const DIV_W4 = seriesAt(ninja?.currency.divine, WEEK4.leagueDay) ?? 193

type RollPos = 'low' | 'mid' | 'high'
interface ModSpec {
  label: string
  match: (e: PoolEntry) => boolean
  /** 1 = best available tier matching `match`, 2 = second best, -1 = worst (lowest tier). */
  tierRank?: number
  roll?: RollPos
}

/** Picks a base by preferred names, falling back to the highest dropLevel base in `category`. */
function pickBase(names: string[], fallbackCategory?: string): CatalogBase {
  for (const n of names) {
    const b = baseByName.get(n)
    if (b) return b
  }
  if (fallbackCategory) {
    const cands = catalogBases.filter(b => b.category === fallbackCategory && b.rare !== false)
      .sort((a, b) => b.dropLevel - a.dropLevel)
    if (cands.length) return cands[0]
  }
  throw new Error(`Could not find base in [${names.join(', ')}] (fallback: ${fallbackCategory ?? 'none'})`)
}

/** Deterministic roll of a catalog mod at low/mid/high inside its stat range. */
function makeMod(def: CatalogMod, kind: ItemMod['kind'], tierInfo?: { tier?: number; tierCount?: number }, effect = 0, roll: RollPos = 'mid'): ItemMod {
  const frac = roll === 'low' ? 0.15 : roll === 'high' ? 0.85 : 0.55
  const values = def.stats.map(s => {
    const lo = Math.min(s.min, s.max), hi = Math.max(s.min, s.max)
    return Math.round(lo + (hi - lo) * frac)
  })
  const t = tierInfo?.tier ?? def.tier
  const tc = tierInfo?.tier ? tierInfo.tierCount : def.tierCount
  return {
    id: def.id, name: def.name, kind, tier: t, ...(tc ? { tierCount: tc } : {}),
    level: def.level, values,
    lines: sectionLines(renderMod(def, withEffect(values, effect)), kind),
  }
}

const hasStat = (statId: string) => (e: PoolEntry) => e.def.stats.some(s => s.id === statId)
const hasStatLike = (re: RegExp) => (e: PoolEntry) => e.def.stats.some(s => re.test(s.id))
const isGen = (gen: 1 | 2) => (e: PoolEntry) => e.def.generation === gen
const allOf = (...fns: ((e: PoolEntry) => boolean)[]) => (e: PoolEntry) => fns.every(f => f(e))

/** Selects a concrete mod from a base's pool by rank (1 = highest ilvl/best tier, -1 = worst tier). */
function pickPoolMod(pool: PoolEntry[], usedFamilies: Set<number>, spec: ModSpec): PoolEntry {
  const hits = pool
    .filter(e => !e.def.families.some(f => usedFamilies.has(f)) && spec.match(e))
    .sort((a, b) => {
      const ta = a.tier ?? a.def.tier ?? 99, tb = b.tier ?? b.def.tier ?? 99
      if (ta !== tb) return ta - tb
      return b.def.level - a.def.level
    })
  if (!hits.length) throw new Error(`No pool mod found for "${spec.label}"`)
  const rank = spec.tierRank ?? 1
  const idx = rank < 0 ? Math.max(0, hits.length + rank) : Math.min(hits.length - 1, rank - 1)
  return hits[idx]
}

interface BuildItemOpts {
  id: string
  name: string
  base: CatalogBase
  rarity: 'normal' | 'magic' | 'rare'
  ilvl: number
  mods: ModSpec[]
  quality?: number
  sockets?: string[]
  corrupted?: boolean
}

function buildCatalogItem(opts: BuildItemOpts): Item {
  const { base, ilvl, rarity } = opts
  const rules = affixRules(base.implicits)
  const implicits = base.implicits
    .map(id => catalogMods.get(id))
    .filter((d): d is CatalogMod => !!d)
    .map(d => makeMod(d, 'implicit', undefined, 0, 'mid'))

  const pool = poolOf(base.pool, ilvl)
  const usedFamilies = new Set<number>()
  const rolled: ItemMod[] = []
  for (const spec of opts.mods) {
    const entry = pickPoolMod(pool, usedFamilies, spec)
    entry.def.families.forEach(f => usedFamilies.add(f))
    const kind = entry.def.generation === 1 ? 'prefix' : 'suffix'
    const eff = kind === 'prefix' ? rules.prefixEffect : rules.suffixEffect
    rolled.push(makeMod(entry.def, kind, entry, eff, spec.roll ?? 'mid'))
  }

  const sideLimit = (n: number) => (rarity === 'normal' ? 0 : rarity === 'magic' ? Math.min(1, n) : base.category.startsWith('jewel') ? Math.min(2, n) : n)
  const preCount = rolled.filter(m => m.kind === 'prefix').length
  const sufCount = rolled.filter(m => m.kind === 'suffix').length
  if (preCount > sideLimit(rules.prefixes) || sufCount > sideLimit(rules.suffixes)) {
    throw new Error(`Illegal affix counts on ${opts.id}: ${preCount}P/${sufCount}S exceeds ${sideLimit(rules.prefixes)}P/${sideLimit(rules.suffixes)}S`)
  }

  const item: Item = {
    id: opts.id,
    name: opts.name,
    baseType: base.name,
    class: base.class,
    category: base.category,
    slot: slotOf(base.category),
    rarity,
    ilvl,
    w: base.w,
    h: base.h,
    meta: false,
    implicits,
    mods: rolled,
    ...(opts.quality !== undefined ? { quality: opts.quality } : base.quality ? { quality: 20 } : {}),
    ...(opts.sockets ? { sockets: opts.sockets } : {}),
    ...(opts.corrupted ? { corrupted: true } : {}),
    ...(base.armour ? { basePercentile: 65 } : {}),
  }
  item.props = computeProps(item, base)
  item.stats = computeStats(item)
  return item
}

function buildCatalogUnique(name: string): Item | null {
  const u = catalogUniques.find(x => x.name === name)
  if (!u) return null
  const base = baseByName.get(u.base)
  const implicits = u.implicits
    .map(r => catalogMods.get(r.mod))
    .filter((d): d is CatalogMod => !!d)
    .map(d => makeMod(d, 'implicit', undefined, 0, 'mid'))
  const mods = u.mods
    .map(r => catalogMods.get(r.mod))
    .filter((d): d is CatalogMod => !!d)
    .map(d => makeMod(d, 'prefix', undefined, 0, 'mid'))
  const item: Item = {
    id: `unique-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    name: u.name,
    baseType: u.base,
    class: base?.class,
    category: u.category,
    slot: 'unique',
    rarity: 'unique',
    ilvl: Math.max(75, u.dropLevel),
    w: u.w,
    h: u.h,
    meta: false,
    implicits,
    mods,
    ...(u.corrupted ? { corrupted: true } : {}),
  }
  if (base) item.props = computeProps(item, base)
  item.stats = computeStats(item)
  return item
}

// ---------- Benchmark Catalog Cases ----------

interface BenchCase {
  id: string
  group: 'A:JunkVsOpen' | 'B:OpenSlot' | 'C:Combos' | 'D:CraftHalves' | 'E:CraftingMagics' | 'F:Starter'
  label: string
  /** Estimated Week-4 (Day 27, 1 Div ~ 193c) reference corridor in chaos [min, max]. */
  targetW4: [number, number]
  /** True for poe.ninja reference items (not counted in estimated corridor accuracy). */
  referenceOnly?: boolean
  item: Item
}

const ringBase = pickBase(['Amethyst Ring', 'Two-Stone Ring', 'Ruby Ring'], 'accessory.ring')
const amuletBase = pickBase(['Turquoise Amulet', 'Citrine Amulet', 'Jade Amulet'], 'accessory.amulet')
const evaBootsBase = pickBase(['Velour Boots', 'Slink Boots', 'Stealth Boots'], 'armour.boots')
const esBodyBase = pickBase(['Twilight Regalia', 'Vaal Regalia', 'Necrotic Armour'], 'armour.chest')
const bowBase = pickBase(['Spine Bow', 'Thicket Bow', 'Imperial Bow'], 'weapon.bow')
const jewelBase = pickBase(['Crimson Jewel', 'Viridian Jewel', 'Cobalt Jewel'], 'jewel')
const flaskBase = pickBase(['Quicksilver Flask', 'Granite Flask', 'Jade Flask'], 'flask')

// Find a real top crafting base that actually has a poe.ninja base price at week 4 (> 20c).
const topCraftBase = (() => {
  const ranked = catalogBases
    .filter(b => b.rare !== false && !b.category.startsWith('jewel') && b.category !== 'flask')
    .map(b => ({ b, p: basePriceAt(b.name, [], 86, WEEK4.leagueDay) ?? 0 }))
    .filter(x => x.p >= 20)
    .sort((a, b) => b.p - a.p)
  // Pick a solid mid-high crafting base (not a 50k outlier if a ~50-500c base exists).
  const mid = ranked.find(x => x.p >= 40 && x.p <= 1000) ?? ranked[0]
  return mid?.b ?? esBodyBase
})()
const topCraftBaseNinjaW4 = basePriceAt(topCraftBase.name, [], 86, WEEK4.leagueDay) ?? 40

// Reusable mod matchers (resolved against real 3.29 pool entries).
const M_LIFE = allOf(isGen(1), hasStat('base_maximum_life'), e => e.def.stats.length === 1)
const M_FIRE_RES = allOf(isGen(2), hasStat('base_fire_damage_resistance_%'))
const M_COLD_RES = allOf(isGen(2), hasStat('base_cold_damage_resistance_%'))
const M_LIGHT_RES = allOf(isGen(2), hasStat('base_lightning_damage_resistance_%'))
const M_CHAOS_RES = allOf(isGen(2), hasStat('base_chaos_damage_resistance_%'))
const M_ALL_RES = allOf(isGen(2), hasStat('base_resist_all_elements_%'))
const M_MANA = allOf(isGen(1), hasStat('base_maximum_mana'))
const M_MS = allOf(isGen(1), hasStat('base_movement_velocity_+%'))
const M_SUPPRESS = allOf(isGen(2), hasStat('base_spell_suppression_chance_%'))
const M_LIGHT_RADIUS = hasStatLike(/light_radius/)
const M_REFLECT = hasStatLike(/reflect.*damage|thorns/)
const M_STUN_REC = hasStatLike(/stun_recovery/)
const M_LIFE_REGEN = allOf(isGen(2), hasStatLike(/life_regeneration/))
const M_ACC = allOf(isGen(2), hasStatLike(/accuracy_rating/))
const M_RARITY = hasStatLike(/item_found_rarity/)
const M_GEM_ALL = allOf(isGen(1), hasStat('all_skill_gem_level_+'))
const M_GEM_COLD = allOf(isGen(1), hasStatLike(/cold_skill_gem_level_\+|cold_gem_level_\+/))
const M_CRIT_MULTI = allOf(isGen(2), hasStatLike(/critical_strike_multiplier/))
const M_ES_FLAT = allOf(isGen(1), hasStat('local_energy_shield'), e => e.def.stats.length === 1)
const M_ES_PCT = allOf(isGen(1), hasStat('local_energy_shield_+%'), e => e.def.stats.length === 1)
const M_ES_HYBRID = allOf(isGen(1), hasStat('local_energy_shield_+%'), hasStatLike(/stun_recovery/))
const M_INT = allOf(isGen(2), hasStat('additional_intelligence'))
const M_BOW_FIRE = allOf(isGen(1), hasStat('local_minimum_added_fire_damage'))
const M_BOW_COLD = allOf(isGen(1), hasStat('local_minimum_added_cold_damage'))
const M_BOW_LIGHT = allOf(isGen(1), hasStat('local_minimum_added_lightning_damage'))
const M_BOW_PHYS_PCT = allOf(isGen(1), hasStat('local_physical_damage_+%'), e => e.def.stats.length === 1)
const M_BOW_AS = allOf(isGen(2), hasStat('local_attack_speed_+%'))
const M_BOW_CRIT = allOf(isGen(2), hasStat('local_critical_strike_chance_+%'))
const M_JEWEL_LIFE = allOf(isGen(1), hasStat('maximum_life_+%'))
const M_JEWEL_CRIT_COLD = allOf(isGen(1), hasStat('cold_critical_strike_multiplier_+'))
const M_JEWEL_CRIT_GLOBAL = allOf(isGen(2), hasStat('base_critical_strike_multiplier_+'))
const M_JEWEL_CRIT_ELE = allOf(isGen(2), hasStat('elemental_critical_strike_multiplier_+'))
const M_JEWEL_ALL_RES = allOf(isGen(2), hasStat('base_resist_all_elements_%'))
const M_FLASK_EFFECT = allOf(isGen(1), e => e.def.stats.some(s => s.id === 'local_flask_effect_+%' && s.max > 0))
const M_FLASK_MS = allOf(isGen(2), hasStat('local_flask_movement_speed_+%_while_healing'))

const CASES: BenchCase[] = [
  // --- A: T1-Schrott vs. Offen ---
  {
    id: 'ring-t1-junk-bricked',
    group: 'A:JunkVsOpen',
    label: 'Ring: T2 Life + 80% Res + 3x T1-Schrott (Mana, Rarity, LightRad; 3P/3S voll)',
    targetW4: [5, 25],
    item: buildCatalogItem({
      id: 'ring-t1-junk-bricked', name: 'Bricked Junk Ring', base: ringBase, rarity: 'rare', ilvl: 85,
      mods: [
        { label: 'T2 Life', match: M_LIFE, tierRank: 2 },
        { label: 'T1 Mana (Prefix fill)', match: M_MANA, tierRank: 1 },
        { label: 'T1 Rarity Prefix (Prefix fill)', match: allOf(isGen(1), M_RARITY), tierRank: 1 },
        { label: 'T2 Fire Res', match: M_FIRE_RES, tierRank: 2 },
        { label: 'T2 Cold Res', match: M_COLD_RES, tierRank: 2 },
        { label: 'T1 Light Radius/Acc (Suffix fill)', match: M_LIGHT_RADIUS, tierRank: 1 },
      ],
    }),
  },
  {
    id: 'ring-open-prefix-suffix',
    group: 'A:JunkVsOpen',
    label: 'Ring: T2 Life + 80% Res + Open Prefix + Open Suffix',
    targetW4: [30, 80],
    item: buildCatalogItem({
      id: 'ring-open-prefix-suffix', name: 'Clean Open Ring', base: ringBase, rarity: 'rare', ilvl: 85,
      mods: [
        { label: 'T2 Life', match: M_LIFE, tierRank: 2 },
        { label: 'T2 Fire Res', match: M_FIRE_RES, tierRank: 2 },
        { label: 'T2 Cold Res', match: M_COLD_RES, tierRank: 2 },
      ],
    }),
  },
  {
    id: 'ring-incompatible-mix',
    group: 'A:JunkVsOpen',
    label: 'Ring: Gemixter Schrott (T1 Mana + T1 Rarity + T1 LightRad + T1 ManaOnKill + Low Acc)',
    targetW4: [1, 10],
    item: buildCatalogItem({
      id: 'ring-incompatible-mix', name: 'Mixed Junk Ring', base: ringBase, rarity: 'rare', ilvl: 85,
      mods: [
        { label: 'T1 Mana', match: M_MANA, tierRank: 1 },
        { label: 'T1 Rarity Prefix', match: allOf(isGen(1), M_RARITY), tierRank: 1 },
        { label: 'T1 Light Radius', match: M_LIGHT_RADIUS, tierRank: 1 },
        { label: 'T1 Mana on Kill', match: allOf(isGen(2), hasStat('base_mana_gained_on_enemy_death')), tierRank: 1 },
        { label: 'Low Acc', match: M_ACC, tierRank: -1 },
      ],
    }),
  },

  // --- B: Leerer Slot > Mittelmaessiger/Schlechter Slot ---
  {
    id: 'ring-top-open-prefix',
    group: 'B:OpenSlot',
    label: 'Amethyst Ring: T1 Life + T1 Chaos/Fire/Light Res + OPEN Prefix',
    targetW4: [750, 1600],
    item: buildCatalogItem({
      id: 'ring-top-open-prefix', name: 'Top Open-Prefix Ring', base: ringBase, rarity: 'rare', ilvl: 84,
      mods: [
        { label: 'T1 Life', match: M_LIFE, tierRank: 1, roll: 'high' },
        { label: 'T1 Chaos Res', match: M_CHAOS_RES, tierRank: 1, roll: 'high' },
        { label: 'T1 Fire Res', match: M_FIRE_RES, tierRank: 1, roll: 'high' },
        { label: 'T1 Light Res', match: M_LIGHT_RES, tierRank: 1, roll: 'high' },
      ],
    }),
  },
  {
    id: 'ring-top-bricked-prefixes',
    group: 'B:OpenSlot',
    label: 'Amethyst Ring: wie oben, aber Prefixe VOLL mit T6 Mana + Low Rarity',
    targetW4: [280, 620],
    item: buildCatalogItem({
      id: 'ring-top-bricked-prefixes', name: 'Top Bricked-Prefix Ring', base: ringBase, rarity: 'rare', ilvl: 84,
      mods: [
        { label: 'T1 Life', match: M_LIFE, tierRank: 1, roll: 'high' },
        { label: 'Low Mana (Prefix block)', match: M_MANA, tierRank: -2, roll: 'low' },
        { label: 'Low Rarity (Prefix block)', match: allOf(isGen(1), M_RARITY), tierRank: -1, roll: 'low' },
        { label: 'T1 Chaos Res', match: M_CHAOS_RES, tierRank: 1, roll: 'high' },
        { label: 'T1 Fire Res', match: M_FIRE_RES, tierRank: 1, roll: 'high' },
        { label: 'T1 Light Res', match: M_LIGHT_RES, tierRank: 1, roll: 'high' },
      ],
    }),
  },
  {
    id: 'boots-open-prefix',
    group: 'B:OpenSlot',
    label: 'Boots: T1 35% MS + T1 Suppress + T1 Fire + T2 Chaos + OPEN Prefix',
    targetW4: [600, 1500],
    item: buildCatalogItem({
      id: 'boots-open-prefix', name: 'Open-Prefix Suppress Boots', base: evaBootsBase, rarity: 'rare', ilvl: 86,
      mods: [
        { label: 'T1 MS', match: M_MS, tierRank: 1, roll: 'high' },
        { label: 'T1 Suppress', match: M_SUPPRESS, tierRank: 1, roll: 'high' },
        { label: 'T1 Fire Res', match: M_FIRE_RES, tierRank: 1, roll: 'mid' },
        { label: 'T2 Chaos Res', match: M_CHAOS_RES, tierRank: 2, roll: 'mid' },
      ],
    }),
  },
  {
    id: 'boots-bricked-prefix',
    group: 'B:OpenSlot',
    label: 'Boots: wie oben, aber Prefixe VOLL mit Low Evasion + Low Hybrid/Rarity',
    targetW4: [180, 500],
    item: buildCatalogItem({
      id: 'boots-bricked-prefix', name: 'Bricked-Prefix Suppress Boots', base: evaBootsBase, rarity: 'rare', ilvl: 86,
      mods: [
        { label: 'T1 MS', match: M_MS, tierRank: 1, roll: 'high' },
        { label: 'Low Flat Evasion (Prefix block)', match: allOf(isGen(1), hasStatLike(/local_base_evasion_rating|base_maximum_mana/)), tierRank: -1, roll: 'low' },
        { label: 'Low Prefix Junk', match: allOf(isGen(1), hasStatLike(/evasion_rating_\+%|rarity|reflect|mana/)), tierRank: -1, roll: 'low' },
        { label: 'T1 Suppress', match: M_SUPPRESS, tierRank: 1, roll: 'high' },
        { label: 'T1 Fire Res', match: M_FIRE_RES, tierRank: 1, roll: 'mid' },
        { label: 'T2 Chaos Res', match: M_CHAOS_RES, tierRank: 2, roll: 'mid' },
      ],
    }),
  },

  // --- C: Kombis & Synergien ---
  {
    id: 'amulet-plus1-caster',
    group: 'C:Combos',
    label: 'Amulet: +1 All Gems + T2 Crit Multi + T2 Life + Open Prefix',
    targetW4: [350, 1200],
    item: buildCatalogItem({
      id: 'amulet-plus1-caster', name: '+1 Caster Amulet', base: amuletBase, rarity: 'rare', ilvl: 84,
      mods: [
        { label: '+1 All Skill Gems', match: M_GEM_ALL, tierRank: 1 },
        { label: 'T2 Life', match: M_LIFE, tierRank: 2 },
        { label: 'T2 Crit Multi', match: M_CRIT_MULTI, tierRank: 2 },
        { label: 'T2 Fire Res', match: M_FIRE_RES, tierRank: 2 },
      ],
    }),
  },
  {
    id: 'amulet-plus2-caster',
    group: 'C:Combos',
    label: 'Amulet: +1 All Gems + +1 Cold Gems (+2!) + T2 Crit Multi + T2 Life',
    targetW4: [2900, 8500],
    item: buildCatalogItem({
      id: 'amulet-plus2-caster', name: '+2 Cold Caster Amulet', base: amuletBase, rarity: 'rare', ilvl: 84,
      mods: [
        { label: '+1 All Skill Gems', match: M_GEM_ALL, tierRank: 1 },
        { label: '+1 Cold Skill Gems', match: M_GEM_COLD, tierRank: 1 },
        { label: 'T2 Life', match: M_LIFE, tierRank: 2 },
        { label: 'T2 Crit Multi', match: M_CRIT_MULTI, tierRank: 2 },
        { label: 'T2 Fire Res', match: M_FIRE_RES, tierRank: 2 },
      ],
    }),
  },
  {
    id: 'boots-endgame-suppress',
    group: 'C:Combos',
    label: 'Boots Endgame: T1 35% MS + T1 Suppress + T1 Life + T2 Chaos + T2 Fire',
    targetW4: [950, 2400],
    item: buildCatalogItem({
      id: 'boots-endgame-suppress', name: 'Endgame Suppress Boots', base: evaBootsBase, rarity: 'rare', ilvl: 86,
      mods: [
        { label: 'T1 MS', match: M_MS, tierRank: 1, roll: 'high' },
        { label: 'T1 Life', match: M_LIFE, tierRank: 1, roll: 'high' },
        { label: 'T1 Suppress', match: M_SUPPRESS, tierRank: 1, roll: 'high' },
        { label: 'T2 Chaos Res', match: M_CHAOS_RES, tierRank: 2, roll: 'mid' },
        { label: 'T2 Fire Res', match: M_FIRE_RES, tierRank: 2, roll: 'mid' },
      ],
    }),
  },
  {
    id: 'body-triple-t1-es',
    group: 'C:Combos',
    label: 'ES Body: Triple-T1 ES (Flat + % + Hybrid) + T2 Int + T2 Fire Res',
    targetW4: [1500, 5000],
    item: buildCatalogItem({
      id: 'body-triple-t1-es', name: 'Triple-T1 ES Regalia', base: esBodyBase, rarity: 'rare', ilvl: 86,
      sockets: ['BBBBBB'],
      mods: [
        { label: 'T1 Flat ES', match: M_ES_FLAT, tierRank: 1, roll: 'high' },
        { label: 'T1 %ES', match: allOf(M_ES_PCT, e => e.def.stats.length === 1), tierRank: 1, roll: 'high' },
        { label: 'T1 Hybrid ES', match: M_ES_HYBRID, tierRank: 1, roll: 'high' },
        { label: 'T2 Int', match: M_INT, tierRank: 2, roll: 'mid' },
        { label: 'T2 Fire Res', match: M_FIRE_RES, tierRank: 2, roll: 'mid' },
      ],
    }),
  },
  {
    id: 'jewel-4mod-crit-life',
    group: 'C:Combos',
    label: 'Jewel: T1 7% Life + Cold Crit Multi + Global Crit Multi + All Res (2P/2S)',
    targetW4: [950, 2900],
    item: buildCatalogItem({
      id: 'jewel-4mod-crit-life', name: 'Endgame Global+Cold Crit Life Jewel', base: jewelBase, rarity: 'rare', ilvl: 84,
      mods: [
        { label: 'T1 %Life', match: M_JEWEL_LIFE, tierRank: 1, roll: 'high' },
        { label: 'Cold Crit Multi (Prefix)', match: M_JEWEL_CRIT_COLD, tierRank: 1, roll: 'high' },
        { label: 'Global Crit Multi (Suffix)', match: M_JEWEL_CRIT_GLOBAL, tierRank: 1, roll: 'high' },
        { label: 'All Res (Suffix)', match: M_JEWEL_ALL_RES, tierRank: 1, roll: 'high' },
      ],
    }),
  },
  {
    id: 'jewel-4mod-ele-crit-life',
    group: 'C:Combos',
    label: 'Jewel: T1 7% Life + Cold Crit Multi + Ele Crit Multi + All Res (2P/2S)',
    targetW4: [950, 2900],
    item: buildCatalogItem({
      id: 'jewel-4mod-ele-crit-life', name: 'Endgame Ele+Cold Crit Life Jewel', base: jewelBase, rarity: 'rare', ilvl: 84,
      mods: [
        { label: 'T1 %Life', match: M_JEWEL_LIFE, tierRank: 1, roll: 'high' },
        { label: 'Cold Crit Multi (Prefix)', match: M_JEWEL_CRIT_COLD, tierRank: 1, roll: 'high' },
        { label: 'Elemental Crit Multi (Suffix)', match: M_JEWEL_CRIT_ELE, tierRank: 1, roll: 'high' },
        { label: 'All Res (Suffix)', match: M_JEWEL_ALL_RES, tierRank: 1, roll: 'high' },
      ],
    }),
  },

  // --- D: Craft-Haelften & High-End Weapons ---
  {
    id: 'bow-mid-edps',
    group: 'D:CraftHalves',
    label: 'Spine Bow Midgame: T3/T3/T3 Ele (~800 eDPS) + T3 Attack Speed',
    targetW4: [180, 650],
    item: buildCatalogItem({
      id: 'bow-mid-edps', name: 'Midgame Ele Spine Bow', base: bowBase, rarity: 'rare', ilvl: 86,
      mods: [
        { label: 'T3 Fire', match: M_BOW_FIRE, tierRank: 3, roll: 'mid' },
        { label: 'T3 Cold', match: M_BOW_COLD, tierRank: 3, roll: 'mid' },
        { label: 'T3 Lightning', match: M_BOW_LIGHT, tierRank: 3, roll: 'mid' },
        { label: 'T3 Attack Speed', match: M_BOW_AS, tierRank: 3, roll: 'mid' },
      ],
    }),
  },
  {
    id: 'bow-triple-t1-ele-junk-suf',
    group: 'D:CraftHalves',
    label: 'Spine Bow Craft-Haelfte: Triple-T1 Ele (~1100+ eDPS) + 3x Schrott-Suffixe',
    targetW4: [2900, 6800],
    item: buildCatalogItem({
      id: 'bow-triple-t1-ele-junk-suf', name: 'Triple-T1 Prefix Spine Bow', base: bowBase, rarity: 'rare', ilvl: 86,
      mods: [
        { label: 'T1 Fire', match: M_BOW_FIRE, tierRank: 1, roll: 'high' },
        { label: 'T1 Cold', match: M_BOW_COLD, tierRank: 1, roll: 'high' },
        { label: 'T1 Lightning', match: M_BOW_LIGHT, tierRank: 1, roll: 'high' },
        { label: 'Low Stun/Light', match: allOf(isGen(2), hasStatLike(/stun|light_radius|reduced_attribute/)), tierRank: -1, roll: 'low' },
        { label: 'Low Acc', match: M_ACC, tierRank: -1, roll: 'low' },
        { label: 'Low Res/Attr', match: allOf(isGen(2), hasStatLike(/resistance|dexterity|strength/)), tierRank: -1, roll: 'low' },
      ],
    }),
  },
  {
    id: 'bow-triple-t1-ele-finished',
    group: 'D:CraftHalves',
    label: 'Spine Bow Endgame: Triple-T1 Ele + T1 AS + T1 Crit + Open Suffix',
    targetW4: [7500, 16000],
    item: buildCatalogItem({
      id: 'bow-triple-t1-ele-finished', name: 'Endgame Ele Spine Bow', base: bowBase, rarity: 'rare', ilvl: 86,
      sockets: ['GGGGGG'],
      mods: [
        { label: 'T1 Fire', match: M_BOW_FIRE, tierRank: 1, roll: 'high' },
        { label: 'T1 Cold', match: M_BOW_COLD, tierRank: 1, roll: 'high' },
        { label: 'T1 Lightning', match: M_BOW_LIGHT, tierRank: 1, roll: 'high' },
        { label: 'T1 Attack Speed', match: M_BOW_AS, tierRank: 1, roll: 'high' },
        { label: 'T1 Crit Chance', match: M_BOW_CRIT, tierRank: 1, roll: 'high' },
      ],
    }),
  },

  // --- E: Crafting Magics & Endgame Flasks ---
  {
    id: 'magic-amulet-plus1-all',
    group: 'E:CraftingMagics',
    label: 'Crafting Magic: Amulet ilvl 84 mit NUR +1 All Skill Gems (Alt-Donor)',
    targetW4: [200, 600],
    item: buildCatalogItem({
      id: 'magic-amulet-plus1-all', name: 'Exalted Turquoise Amulet', base: amuletBase, rarity: 'magic', ilvl: 84,
      mods: [{ label: '+1 All Skill Gems', match: M_GEM_ALL, tierRank: 1 }],
    }),
  },
  {
    id: 'magic-bow-merciless',
    group: 'E:CraftingMagics',
    label: 'Crafting Magic: Spine Bow ilvl 86 mit NUR Merciless T1 %Phys (Weight 25)',
    targetW4: [1000, 3000],
    item: buildCatalogItem({
      id: 'magic-bow-merciless', name: 'Merciless Spine Bow', base: bowBase, rarity: 'magic', ilvl: 86,
      mods: [{ label: 'T1 %Phys (Merciless)', match: M_BOW_PHYS_PCT, tierRank: 1, roll: 'high' }],
    }),
  },
  {
    id: 'normal-top-craft-base',
    group: 'E:CraftingMagics',
    label: `Normal Top-Base: ${topCraftBase.name} ilvl 86 (poe.ninja Referenz ~${Math.round(topCraftBaseNinjaW4)}c)`,
    targetW4: [Math.round(topCraftBaseNinjaW4 * 0.8), Math.round(topCraftBaseNinjaW4 * 1.3)],
    referenceOnly: true,
    item: buildCatalogItem({
      id: 'normal-top-craft-base', name: topCraftBase.name, base: topCraftBase, rarity: 'normal', ilvl: 86,
      mods: [],
    }),
  },
  {
    id: 'magic-top-craft-base-junk',
    group: 'E:CraftingMagics',
    label: `Magic Top-Base: ${topCraftBase.name} ilvl 86 mit 1 Junk-Mod (darf >= Normal sein)`,
    targetW4: [Math.round(topCraftBaseNinjaW4 * 0.8), Math.round(topCraftBaseNinjaW4 * 1.3)],
    item: buildCatalogItem({
      id: 'magic-top-craft-base-junk', name: `Magic ${topCraftBase.name}`, base: topCraftBase, rarity: 'magic', ilvl: 86,
      mods: [{ label: 'Low Suffix', match: isGen(2), tierRank: -1, roll: 'low' }],
    }),
  },
  {
    id: 'magic-flask-endgame',
    group: 'E:CraftingMagics',
    label: 'Crafting Magic Flask: Quicksilver ilvl 85 (T1 Effect + T1 Move Speed)',
    targetW4: [150, 600],
    item: buildCatalogItem({
      id: 'magic-flask-endgame', name: 'Abecedarian Quicksilver Flask of the Cheetah', base: flaskBase, rarity: 'magic', ilvl: 85,
      mods: [
        { label: 'T1 Increased Effect', match: M_FLASK_EFFECT, tierRank: 1, roll: 'high' },
        { label: 'T1 Movement Speed', match: M_FLASK_MS, tierRank: 1, roll: 'high' },
      ],
    }),
  },

  // --- F: Starter-Rare ---
  {
    id: 'boots-starter',
    group: 'F:Starter',
    label: 'Starter Boots: T4 20% MS + T4 Life (~80) + T4 Fire + T4 Cold (ilvl 75)',
    targetW4: [2, 12],
    item: buildCatalogItem({
      id: 'boots-starter', name: 'Starter Boots', base: evaBootsBase, rarity: 'rare', ilvl: 75,
      mods: [
        { label: 'T4 MS', match: M_MS, tierRank: 3, roll: 'mid' },
        { label: 'T4 Life', match: M_LIFE, tierRank: 4, roll: 'mid' },
        { label: 'T4 Fire Res', match: M_FIRE_RES, tierRank: 3, roll: 'mid' },
        { label: 'T4 Cold Res', match: M_COLD_RES, tierRank: 3, roll: 'mid' },
      ],
    }),
  },
]

// ---------- Evaluation & Metrics ----------

const byId = new Map(CASES.map(c => [c.id, c]))
const valW4 = new Map<string, number>()
for (const c of CASES) valW4.set(c.id, fairValueChaos(c.item, WEEK4))

/** Distance factor from [lo, hi]: 1.0 if inside target band, >1 if outside. */
function bandFactor(actual: number, [lo, hi]: [number, number]): number {
  const a = Math.max(0.5, actual)
  if (a >= lo && a <= hi) return 1
  return a < lo ? lo / a : a / hi
}

const rows = CASES.map(c => {
  const actual = valW4.get(c.id)!
  const mid = Math.sqrt(c.targetW4[0] * c.targetW4[1])
  const bf = bandFactor(actual, c.targetW4)
  const midErr = Math.max(actual, 0.5) / mid
  return {
    id: c.id,
    group: c.group,
    label: c.label,
    referenceOnly: !!c.referenceOnly,
    actualChaos: actual,
    actualDiv: +(actual / DIV_W4).toFixed(2),
    targetChaos: c.targetW4,
    bandFactor: +bf.toFixed(2),
    ratioToMid: +midErr.toFixed(2),
    passBand: bf <= 1.25,
    severeOutlier: bf > 3.0,
  }
})

// Economic invariants (must hold for any sustainable pricing engine).
interface Invariant { name: string; pass: boolean; detail: string }
const v = (id: string) => valW4.get(id)!
const invariants: Invariant[] = [
  {
    name: 'Open Ring > Bricked T1-Junk Ring',
    pass: v('ring-open-prefix-suffix') > v('ring-t1-junk-bricked'),
    detail: `open=${v('ring-open-prefix-suffix')}c vs bricked=${v('ring-t1-junk-bricked')}c`,
  },
  {
    name: 'Top Ring Open Prefix >= 1.4x Bricked Prefix',
    pass: v('ring-top-open-prefix') >= v('ring-top-bricked-prefixes') * 1.4,
    detail: `open=${v('ring-top-open-prefix')}c vs bricked=${v('ring-top-bricked-prefixes')}c`,
  },
  {
    name: 'Suppress Boots Open Prefix >= 1.3x Bricked Prefix',
    pass: v('boots-open-prefix') >= v('boots-bricked-prefix') * 1.3,
    detail: `open=${v('boots-open-prefix')}c vs bricked=${v('boots-bricked-prefix')}c`,
  },
  {
    name: '+2 Caster Amulet >= 3.0x (+1 Caster Amulet)',
    pass: v('amulet-plus2-caster') >= v('amulet-plus1-caster') * 3.0,
    detail: `+2=${v('amulet-plus2-caster')}c vs +1=${v('amulet-plus1-caster')}c`,
  },
  {
    name: 'Triple-T1 Ele Bow (Junk Suf) >= 3.0x Midgame Ele Bow',
    pass: v('bow-triple-t1-ele-junk-suf') >= v('bow-mid-edps') * 3.0,
    detail: `tripleT1=${v('bow-triple-t1-ele-junk-suf')}c vs mid=${v('bow-mid-edps')}c`,
  },
  {
    name: 'Finished Endgame Bow >= 1.8x Triple-T1 Prefix-Only Bow',
    pass: v('bow-triple-t1-ele-finished') >= v('bow-triple-t1-ele-junk-suf') * 1.8,
    detail: `finished=${v('bow-triple-t1-ele-finished')}c vs prefixOnly=${v('bow-triple-t1-ele-junk-suf')}c`,
  },
  {
    name: '4-Mod Crit/Life Jewels (Global & Ele) >= 2 Div und konsistent (Ratio <= 2.5x)',
    pass: v('jewel-4mod-crit-life') >= DIV_W4 * 2
      && v('jewel-4mod-ele-crit-life') >= DIV_W4 * 2
      && Math.max(v('jewel-4mod-crit-life'), v('jewel-4mod-ele-crit-life')) / Math.max(1, Math.min(v('jewel-4mod-crit-life'), v('jewel-4mod-ele-crit-life'))) <= 2.5,
    detail: `global+cold=${v('jewel-4mod-crit-life')}c vs ele+cold=${v('jewel-4mod-ele-crit-life')}c`,
  },
  {
    name: 'Magic Top Base >= 0.9x Normal Top Base (base floor)',
    pass: v('magic-top-craft-base-junk') >= v('normal-top-craft-base') * 0.9,
    detail: `magic=${v('magic-top-craft-base-junk')}c vs normal=${v('normal-top-craft-base')}c`,
  },
  {
    name: 'Magic Merciless Bow >= 4 Div (~772c)',
    pass: v('magic-bow-merciless') >= DIV_W4 * 4,
    detail: `merciless=${v('magic-bow-merciless')}c`,
  },
  {
    name: 'Endgame Utility Flask >= 100c',
    pass: v('magic-flask-endgame') >= 100,
    detail: `flask=${v('magic-flask-endgame')}c`,
  },
]

// ---------- League-Day Progression (Uniques, Rares, Crafting Magics) ----------

const uniqueNames = ["Berek's Respite", "Ryslatha's Coil", 'Headhunter', 'Mageblood']
const progressionItems: { kind: 'Unique' | 'Rare' | 'Magic'; label: string; item: Item }[] = [
  ...uniqueNames.map(n => buildCatalogUnique(n)).filter((x): x is Item => !!x).map(item => ({
    kind: 'Unique' as const, label: item.name, item,
  })),
  { kind: 'Rare', label: 'Starter Boots (MS+Life+Res)', item: byId.get('boots-starter')!.item },
  { kind: 'Rare', label: 'Midgame Open Ring (Life+Res)', item: byId.get('ring-open-prefix-suffix')!.item },
  { kind: 'Rare', label: '+2 Cold Caster Amulet', item: byId.get('amulet-plus2-caster')!.item },
  { kind: 'Rare', label: 'Triple-T1 Ele Bow (Craft Half)', item: byId.get('bow-triple-t1-ele-junk-suf')!.item },
  { kind: 'Magic', label: 'Magic +1 All Skill Gems Amulet', item: byId.get('magic-amulet-plus1-all')!.item },
  { kind: 'Magic', label: 'Magic Merciless Spine Bow', item: byId.get('magic-bow-merciless')!.item },
  { kind: 'Magic', label: `Magic ${topCraftBase.name} (ilvl 86)`, item: byId.get('magic-top-craft-base-junk')!.item },
  { kind: 'Magic', label: 'Magic Quicksilver (T1 Eff+MS)', item: byId.get('magic-flask-endgame')!.item },
]

const progression = progressionItems.map(entry => {
  const byPhase: Record<string, { chaos: number; div: number }> = {}
  for (const p of PHASES) {
    const d = seriesAt(ninja?.currency.divine, p.leagueDay) ?? 180
    const c = fairValueChaos(entry.item, p)
    byPhase[p.id] = { chaos: c, div: +(c / d).toFixed(2) }
  }
  return { kind: entry.kind, label: entry.label, byPhase }
})

// ---------- Throughput Micro-Benchmark ----------

const ITER = 20_000
const itemsOnly = CASES.map(c => c.item)
// Warmup
for (let i = 0; i < 1000; i++) fairValueChaos(itemsOnly[i % itemsOnly.length], WEEK4)
const t0 = performance.now()
let sink = 0
for (let i = 0; i < ITER; i++) sink += fairValueChaos(itemsOnly[i % itemsOnly.length], WEEK4)
const elapsedMs = performance.now() - t0
const usPerItem = (elapsedMs * 1000) / ITER

// Aggregate accuracy stats (excluding poe.ninja reference-only items)
const scoredRows = rows.filter(r => !r.referenceOnly)
const sortedBf = scoredRows.map(r => r.bandFactor).sort((a, b) => a - b)
const medianBandFactor = sortedBf[Math.floor(sortedBf.length / 2)]
const logRmse = Math.sqrt(scoredRows.reduce((s, r) => s + Math.log(r.bandFactor) ** 2, 0) / scoredRows.length)
const outliers = scoredRows.filter(r => r.severeOutlier).length
const passedBands = scoredRows.filter(r => r.passBand).length
const passedInv = invariants.filter(i => i.pass).length

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({
    divineW4: DIV_W4,
    summary: {
      cases: scoredRows.length,
      passedBands,
      severeOutliers: outliers,
      medianBandFactor: +medianBandFactor.toFixed(2),
      logRmse: +logRmse.toFixed(3),
      invariantsPassed: `${passedInv}/${invariants.length}`,
      throughput: { iterations: ITER, elapsedMs: +elapsedMs.toFixed(1), usPerItem: +usPerItem.toFixed(2), evalsPerSec: Math.round((ITER / elapsedMs) * 1000), sink },
    },
    rows,
    invariants,
    progression,
  }, null, 2))
  process.exit(0)
}

// Human-readable report
const fmtC = (c: number, d: number) => (c >= d * 0.9 ? `${Math.round(c)}c (${(c / d).toFixed(1)}d)` : `${Math.round(c)}c`)

console.log(`=== LE.trade Rare & Magic Valuation Benchmark (Week 4 = Day ${WEEK4.leagueDay}, 1 Div = ${DIV_W4}c) ===\n`)
console.log(`${'ID'.padEnd(28)} ${'Ist (W4)'.padEnd(18)} ${'Richtwert (geschaetzt)'.padEnd(22)} ${'Abw.'.padEnd(7)} Status`)
console.log('-'.repeat(88))
for (const r of rows) {
  const status = r.referenceOnly ? 'REF' : r.passBand ? 'OK' : r.severeOutlier ? 'OUTLIER' : 'OFF'
  console.log(
    `${r.id.padEnd(28)} ${fmtC(r.actualChaos, DIV_W4).padEnd(18)} ` +
    `${`${r.targetChaos[0]}-${r.targetChaos[1]}c`.padEnd(22)} ${`${r.bandFactor}x`.padEnd(7)} ${status}`,
  )
}

console.log(`\nRichtwerte (geschaetzt, ohne REF): ${passedBands}/${scoredRows.length} im Korridor | ${outliers} Ausreisser (>3x) | Median-Faktor=${medianBandFactor.toFixed(2)}x | Log-RMSE=${logRmse.toFixed(3)}`)

console.log(`\n=== Oekonomische Invarianten (primaere Messlatte: ${passedInv}/${invariants.length} bestanden) ===`)
for (const inv of invariants) {
  console.log(`  [${inv.pass ? 'PASS' : 'FAIL'}] ${inv.name} (${inv.detail})`)
}

if (process.argv.includes('--mods')) {
  console.log('\n=== Gebaute Benchmark-Items (Audit: Basis, iLvl, P/S, Mods) ===')
  for (const c of CASES) {
    const ms = c.item.mods ?? []
    const pre = ms.filter(m => m.kind === 'prefix').length
    const suf = ms.filter(m => m.kind === 'suffix').length
    console.log(`- ${c.id} [${c.item.rarity} ${c.item.baseType}, ilvl ${c.item.ilvl}, ${pre}P/${suf}S]`)
    for (const m of ms) {
      console.log(`    ${m.kind[0].toUpperCase()} T${m.tier} ${m.id}: ${m.lines.map(l => l.text).join(' / ')}`)
    }
  }
}

console.log('\n=== Liga-Tag-Preisverlauf (Ist-Stand LE.trade) ===')
const divByPhase = Object.fromEntries(PHASES.map(p => [p.id, seriesAt(ninja?.currency.divine, p.leagueDay) ?? 180]))
console.log(`${'Typ'.padEnd(7)} ${'Item'.padEnd(36)} ${'Day 1 (83.5c/d)'.padEnd(17)} ${'Week 1 (122c/d)'.padEnd(17)} ${'Week 4 (193c/d)'.padEnd(17)} Late (370c/d)`)
console.log('-'.repeat(114))
for (const p of progression) {
  console.log(
    `${p.kind.padEnd(7)} ${p.label.slice(0, 35).padEnd(36)} ` +
    `${fmtC(p.byPhase.day1.chaos, divByPhase.day1).padEnd(17)} ` +
    `${fmtC(p.byPhase.week1.chaos, divByPhase.week1).padEnd(17)} ` +
    `${fmtC(p.byPhase.week4.chaos, divByPhase.week4).padEnd(17)} ` +
    `${fmtC(p.byPhase.late.chaos, divByPhase.late)}`,
  )
}

console.log(`\n=== Performance (${ITER.toLocaleString()} Aufrufe fairValueChaos) ===`)
console.log(`  Gesamt: ${elapsedMs.toFixed(1)} ms | ${usPerItem.toFixed(2)} us/Item | ${Math.round((ITER / elapsedMs) * 1000).toLocaleString()} Items/Sek (sink=${sink})`)
