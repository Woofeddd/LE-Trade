// Hybrid Offline Valuation Engine for Normal Crafting Bases, Crafting Magics & Rares (PoE 3.29.3).
// Driven by data/rare-matrix.json + local 3.29.3 catalog (bases.json, mods.json, pools.json).
// Implements docs/neon-rare-valuation-design.md: O(mods * K) runtime, zero hot-path allocations.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { affixRules, baseByName, catalogBases, catalogMods, pools, type CatalogBase, type CatalogMod } from './catalog.ts'
import { specialsTable, valuation as V } from './data.ts'
import { basePriceAt, clusterBasePriceAt, ninja, seriesAt } from './ninja.ts'
import type { Item, ItemMod, Phase, Slot } from './types.ts'

// ---------- Matrix JSON Types ----------

interface StatClassRule {
  id: string
  tier: 'chase' | 'core' | 'support' | 'junk'
  match: {
    families?: number[]
    statIds?: string[]
    statIdPatterns?: string[]
    requirePositive?: boolean
    requireMaxAtMost?: number
  }
}

interface ArchetypeDef {
  id: string
  label: string
  popularity: number
  slots: Slot[]
  weaponCategories?: string[]
  weights: Record<string, number>
}

interface ComboDef {
  id: string
  requireFamilies?: number[]
  requireClasses?: string[]
  minMatchingMods?: number
  maxTier: number
  factor: number
}

interface SlotConfig {
  categories: string[]
  magicOnly?: boolean
  alwaysCorrupted?: boolean
  eldritchFixable: boolean
  requiredStatClasses?: string[]
  missingRequiredCapChaos?: number
  goodFamilies?: { chase?: number[]; good?: number[]; support?: number[] }
  trashFamilies?: number[]
  specialFishingFamilies?: number[]
  subCategories?: {
    cluster?: {
      effect35Family: number
      smallStatGoodFamilies: number[]
      smallStatTrashFamilies: number[]
      metaNotableFamilies: number[]
    }
  }
  combos?: ComboDef[]
  openAffix: {
    shadowPrefix: number
    shadowSuffix: number
    metamodHalf: boolean
    fullPrefixBrickFactor?: number
  }
  calibration: {
    baseChaos: number
    gamma: number
    kneeDiv: number
    maxDiv: number
  }
}

interface RareMatrix {
  statClasses: {
    rules: StatClassRule[]
    poisonClassIds: string[]
    poisonFamilies: number[]
    hybridSecondLineFactor: number
    usefulThreshold: number
    deadThresholdPerArchetype: number
    strongThresholdPerArchetype: number
  }
  archetypes: {
    breadthWeights: number[]
    list: ArchetypeDef[]
  }
  slots: Record<string, SlotConfig>
  craftingBases: {
    ilvlBreakpoints: { minIlvl: number; factor: number }[]
    overQuality: {
      appliesToSlots: string[]
      minQuality: number
      factorPerPointOver20: number
      extraTopBaseMultiplierAt28Plus: number
      highBasePercentileThreshold: number
      highBasePercentileBonus: number
    }
    nonSplitMultiplierOnPremium: number
    topBasesByCategory: Record<string, string[]>
    fracturedRules: {
      maxTierForHighValue: number
      tier2Factor: number
      chaseClasses: string[]
      /** Least Week-4 value of an item with a fractured chase mod (hybridBaseFairValue): baseChaos x factors, at most maxDivines. */
      floor: { baseChaos: number; maxDivines: number; ilvlFactors: { minIlvl: number; factor: number }[]; topBaseFactor: number; otherBaseFactor: number; topBaseMinDropLevel: number; surprisalDivisor: number; rarityRange: [number, number]; fallbackChaos: number }
    }
    magicDonorRules: {
      kAlt: number
      clean1ModFactor: number
      synergistic2ModFactor: number
      junkSecondModFactor: number
      minExpectedAltCountToTrigger: number
      donorStatClasses: string[]
      adornedMagicJewel: {
        requireCorrupted: boolean
        requireUsefulMods: number
        minModUtility: number
        baseMultiplier: number
      }
    }
    clusterRules: {
      large: { notablePassives: number[]; stackerPassives: number[]; stackerMinIlvl: number; wrongPassivePenalty: number }
      medium: { notablePassives: number[]; stackerPassives: number[]; stackerMinIlvl: number; wrongPassivePenalty: number }
      small: { notablePassives: number[]; stackerPassives: number[]; stackerMinIlvl: number }
    }
  }
  openAffixRules: {
    minStrongModsForShadowBench: number
    brickFactors: {
      oneDeadOnFullSide: number
      oneDeadOnFullRingPrefix: number
      twoPlusDeadOnFullSide: number
      bothSidesFullThreePlusDead: number
      eldritchFixableMitigation: number
    }
    craftHalfRule: {
      minStrongModsOnHalf: number
      metaCostDivines: number
    }
    cleanMultimodBase: {
      maxTrashMods: number
      minOpenSlots: number
      minChaseOrT1Count: number
      bonusFactor: number
    }
  }
  phaseScaling: {
    starterThresholdChaos: number
    endgameThresholdDivines: number
    starterScaleByPhase: Record<string, number>
  }
  /** High-end lift for rares (user 2026-12-02 "highend anpassen"): above kneeDivines (Week-4 Divines) the value is
   *  multiplied by (value / knee)^exponent, at most maxFactor. enabled: false switches it off. */
  highEnd?: { enabled: boolean; kneeDivines: number; exponent: number; maxFactor: number }
  /** Mirror-tier rares (mirrorTierChaos): Mirrors of Kalandra for all tier 1 / one mod short. */
  mirrorTier?: {
    allTier1Mirrors: number
    oneShortMirrors: number
    minChaseMods: number
    minChaseUtility: number
    excludeSlots: string[]
    requireWeaponOrSpecialBase?: boolean
    heistExperimentalBases?: string[]
    _note?: string
  }
  implicitRules?: {
    nativeImplicit: {
      maxBonusFraction: number
      rollWeightBase: number
      rollWeightSpread: number
    }
    vaalCorruption: {
      noImplicitBrickFactor: number
      chaseThreshold: number
      coreThreshold: number
      supportThreshold: number
      singleChaseFactor: number
      singleCoreFactor: number
      singleSupportFactor: number
      singleJunkFactor: number
      doubleChaseSynergy: number
      doubleChaseGoodSynergy: number
      doubleGoodSynergy: number
      doubleChaseMinBaseChaosForFloor: number
      doubleChaseFloorDivines: number
      adornedCorruptChaseBonus: number
    }
    eldritch: {
      rankMultipliers: number[]
      junkRankMultipliers: number[]
    }
    synthesised: {
      chaseFactor: number
      coreFactor: number
      supportFactor: number
      junkFactor: number
      multiGoodSynergy: number
      chaseBaseFloorDivines: number
    }
    enchantAndRune: {
      runesmithChaseFactor: number
      chaseFactor: number
      coreFactor: number
      supportFactor: number
      junkFactor: number
    }
  }
}

export const rareMatrix = JSON.parse(readFileSync(join(DATA_DIR, 'rare-matrix.json'), 'utf8')) as RareMatrix

// ---------- Startup Precomputation (~20-40ms once) ----------

const K = rareMatrix.archetypes.list.length
const ARCHETYPES = rareMatrix.archetypes.list
const BREADTH = rareMatrix.archetypes.breadthWeights
const POISON_CLASSES = new Set(rareMatrix.statClasses.poisonClassIds)
const POISON_FAMILIES = new Set(rareMatrix.statClasses.poisonFamilies)
const DONOR_CLASSES = new Set(rareMatrix.craftingBases.magicDonorRules.donorStatClasses)
const FRACTURE_CHASE_CLASSES = new Set(rareMatrix.craftingBases.fracturedRules.chaseClasses)
const CLUSTER_CFG = rareMatrix.slots.jewel.subCategories?.cluster
const CLUSTER_EFFECT_35_FAM = CLUSTER_CFG?.effect35Family ?? 4167
const CLUSTER_SMALL_GOOD = new Set(CLUSTER_CFG?.smallStatGoodFamilies ?? [])
const CLUSTER_META_NOTABLES = new Set(CLUSTER_CFG?.metaNotableFamilies ?? [])

// Pre-compile stat class rules for fast startup resolution
interface CompiledRule {
  id: string
  tier: StatClassRule['tier']
  families?: Set<number>
  statIds?: Set<string>
  patterns?: RegExp[]
  requirePositive?: boolean
  requireMaxAtMost?: number
}

const COMPILED_RULES: CompiledRule[] = rareMatrix.statClasses.rules.map(r => ({
  id: r.id,
  tier: r.tier,
  families: r.match.families ? new Set(r.match.families) : undefined,
  statIds: r.match.statIds ? new Set(r.match.statIds) : undefined,
  patterns: r.match.statIdPatterns ? r.match.statIdPatterns.map(p => new RegExp(p)) : undefined,
  requirePositive: r.match.requirePositive,
  requireMaxAtMost: r.match.requireMaxAtMost,
}))

// Fast archetype eligibility masks
const ARCH_SLOTS: Set<string>[] = ARCHETYPES.map(a => new Set(a.slots))
const ARCH_WEAPON_CATS: (Set<string> | null)[] = ARCHETYPES.map(a => (a.weaponCategories ? new Set(a.weaponCategories) : null))
const ARCH_POP = Float64Array.from(ARCHETYPES.map(a => a.popularity))

// Top base whitelist
const TOP_BASES = new Set<string>()
for (const list of Object.values(rareMatrix.craftingBases.topBasesByCategory)) {
  for (const name of list) TOP_BASES.add(name)
}
const MIRROR_HEIST_BASES = new Set<string>(rareMatrix.mirrorTier?.heistExperimentalBases ?? [])

// Precomputed Mod Profile (independent of pool; covers ALL generations: P/S, Native/Vaal/Eldritch/Synth Implicits, Enchants, Runesmithing)
export interface ModProfile {
  vec: Float32Array
  maxUtility: number
  isUseful: boolean
  primaryClass: string
  primaryTier: StatClassRule['tier']
  classes: string[]
  isDonorClass: boolean
  isFractureChase: boolean
  families: number[]
  isNotable: boolean
  generation: number
  /** Exact Eldritch rank 1..6 (1=Lesser .. 6=Perfect/Conflict) parsed from mod ID suffix for gen 28/29; 0 otherwise. */
  eldritchRank: number
}

const ZERO_VEC = new Float32Array(K)
const EMPTY_PROFILE: ModProfile = {
  vec: ZERO_VEC,
  maxUtility: 0,
  isUseful: false,
  primaryClass: 'junk',
  primaryTier: 'junk',
  classes: [],
  isDonorClass: false,
  isFractureChase: false,
  families: [],
  isNotable: false,
  generation: 0,
  eldritchRank: 0,
}

const CLASS_TIER_MAP = new Map<string, StatClassRule['tier']>(COMPILED_RULES.map(r => [r.id, r.tier]))
const TIER_RANK: Record<StatClassRule['tier'], number> = { chase: 3, core: 2, support: 1, junk: 0 }

function classifyStat(stat: { id: string; min: number; max: number }, def: CatalogMod): CompiledRule | null {
  for (const r of COMPILED_RULES) {
    let hit = false
    if (r.statIds && r.statIds.has(stat.id)) hit = true
    if (!hit && r.patterns) {
      for (let i = 0; i < r.patterns.length; i++) {
        if (r.patterns[i].test(stat.id)) { hit = true; break }
      }
    }
    if (!hit && r.families && !r.statIds && !r.patterns) {
      for (let i = 0; i < def.families.length; i++) {
        if (r.families.has(def.families[i])) { hit = true; break }
      }
    }
    if (!hit) continue
    if (r.requirePositive && stat.max <= 0) continue
    if (r.requireMaxAtMost !== undefined && stat.max > r.requireMaxAtMost) continue
    return r
  }
  return null
}

const modProfiles = new Map<string, ModProfile>()
const HYBRID_SECOND = rareMatrix.statClasses.hybridSecondLineFactor
const USEFUL_THRESHOLD = rareMatrix.statClasses.usefulThreshold

for (const [id, def] of catalogMods) {
  let eldritchRank = 0
  if (def.generation === 28 || def.generation === 29) {
    const c = id.charCodeAt(id.length - 1) - 48
    if (c >= 1 && c <= 6) eldritchRank = c
  }

  let poisoned = false
  for (let i = 0; i < def.families.length; i++) {
    if (POISON_FAMILIES.has(def.families[i])) { poisoned = true; break }
  }
  const matchedClasses: string[] = []
  let bestTier: StatClassRule['tier'] = 'junk'
  if (!poisoned) {
    for (let i = 0; i < def.stats.length; i++) {
      const rule = classifyStat(def.stats[i], def)
      if (!rule) continue
      if (POISON_CLASSES.has(rule.id)) { poisoned = true; break }
      if (rule.tier !== 'junk') {
        if (!matchedClasses.includes(rule.id)) matchedClasses.push(rule.id)
        if (TIER_RANK[rule.tier] > TIER_RANK[bestTier]) bestTier = rule.tier
      }
    }
  }
  if (poisoned || matchedClasses.length === 0) {
    modProfiles.set(id, {
      ...EMPTY_PROFILE,
      families: def.families,
      isNotable: id.startsWith('AfflictionNotable'),
      generation: def.generation,
      eldritchRank,
    })
    continue
  }

  const vec = new Float32Array(K)
  let maxUtility = 0
  let primaryClass = matchedClasses[0]
  let primaryScore = -1

  for (let b = 0; b < K; b++) {
    const wMap = ARCHETYPES[b].weights
    let w1 = 0, w2 = 0
    for (let i = 0; i < matchedClasses.length; i++) {
      const c = matchedClasses[i]
      const w = wMap[c] ?? 0
      if (w > w1) { w2 = w1; w1 = w }
      else if (w > w2) { w2 = w }
      if (w > primaryScore) { primaryScore = w; primaryClass = c }
    }
    const v = Math.min(1.0, w1 + (w2 > 0 ? HYBRID_SECOND * w2 : 0))
    vec[b] = v
    if (v > maxUtility) maxUtility = v
  }

  const primaryTier = CLASS_TIER_MAP.get(primaryClass) ?? bestTier
  const effectiveTier = TIER_RANK[bestTier] > TIER_RANK[primaryTier] ? bestTier : primaryTier

  let isDonor = false
  let isFracChase = false
  for (let i = 0; i < matchedClasses.length; i++) {
    if (DONOR_CLASSES.has(matchedClasses[i])) isDonor = true
    if (FRACTURE_CHASE_CLASSES.has(matchedClasses[i])) isFracChase = true
  }

  modProfiles.set(id, {
    vec,
    maxUtility,
    isUseful: maxUtility >= USEFUL_THRESHOLD,
    primaryClass,
    primaryTier: effectiveTier,
    classes: matchedClasses,
    isDonorClass: isDonor,
    isFractureChase: isFracChase,
    families: def.families,
    isNotable: id.startsWith('AfflictionNotable'),
    generation: def.generation,
    eldritchRank,
  })
}

/** A rare buyers look for (agents/tags.ts 'strong'): an explicit, not crafted mod of tier 1-2 in a chase or core stat class. */
export function hasStrongMod(item: Item): boolean {
  for (const m of item.mods ?? []) {
    if (m.crafted || m.veiled || m.tier < 1 || m.tier > 2) continue
    const p = modProfiles.get(m.id)
    if (p && p.isUseful && (p.primaryTier === 'chase' || p.primaryTier === 'core')) return true
  }
  return false
}

/** Whether a mod carries real utility (>= 0.35 on at least one archetype). Used by reasons.ts. */
export function isModUseful(modId: string): boolean {
  return modProfiles.get(modId)?.isUseful ?? false
}

/** Returns the precomputed ModProfile for any catalog mod (explicit, implicit, corruption, eldritch, synth, enchant, rune). */
export function getModProfile(modId: string): ModProfile | undefined {
  return modProfiles.get(modId)
}

// Per-pool orthogonal rarity surprisal I(m, pool), T1 scarcity iTop & exact hit probability p(m | pool)
interface PoolModRarity {
  surprisal: number
  iTop: number
  pMod: number
}

const poolRarity = new Map<string, Map<string, PoolModRarity>>()

for (const [poolKey, entries] of Object.entries(pools)) {
  if (!entries.length) continue
  let totalPreW = 0, totalSufW = 0
  const famSumPre = new Map<number, number>()
  const famCntPre = new Map<number, number>()
  const famSumSuf = new Map<number, number>()
  const famCntSuf = new Map<number, number>()

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (e.weight <= 0) continue
    const def = catalogMods.get(e.mod)
    if (!def || (def.generation !== 1 && def.generation !== 2)) continue
    const isPre = def.generation === 1
    if (isPre) totalPreW += e.weight
    else totalSufW += e.weight
    const f = def.families[0]
    if (f !== undefined) {
      const sm = isPre ? famSumPre : famSumSuf
      const cm = isPre ? famCntPre : famCntSuf
      sm.set(f, (sm.get(f) ?? 0) + e.weight)
      cm.set(f, (cm.get(f) ?? 0) + 1)
    }
  }

  const mMap = new Map<string, PoolModRarity>()
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (e.weight <= 0) continue
    const def = catalogMods.get(e.mod)
    if (!def || (def.generation !== 1 && def.generation !== 2)) continue
    const isPre = def.generation === 1
    const sideTotal = isPre ? totalPreW : totalSufW
    if (sideTotal <= 0) continue
    const f = def.families[0]
    const famW = f !== undefined ? ((isPre ? famSumPre.get(f) : famSumSuf.get(f)) ?? e.weight) : e.weight
    const famN = f !== undefined ? ((isPre ? famCntPre.get(f) : famCntSuf.get(f)) ?? 1) : 1

    const pMod = e.weight / sideTotal
    const pFam = famW / sideTotal
    const iFam = Math.min(10, Math.max(0, -Math.log2(Math.max(1e-9, pFam))))
    const tier = e.tier ?? def.tier
    const avgW = famW / Math.max(1, famN)
    const iTop = tier === 1 && avgW > e.weight ? Math.min(2.5, Math.max(0, Math.log2(avgW / e.weight))) : 0
    mMap.set(e.mod, { surprisal: Math.min(10, iFam + iTop), iTop, pMod })
  }
  poolRarity.set(poolKey, mMap)
}

// Precomputed category dropLevel rank for heuristic normal base fallback
const baseDropRank = new Map<string, number>()
for (const b of catalogBases) {
  const rank = catalogBases.filter(x => x.category === b.category && x.dropLevel > b.dropLevel).length
  baseDropRank.set(b.name, rank)
}

// ---------- Fast Runtime Helpers (Zero Hot-Path Allocations) ----------

const TIER_BASE = [1.0, 0.78, 0.55, 0.32, 0.16, 0.08, 0.05, 0.03, 0.02]
const COMBO_MULT = [1.0, 1.0, 1.0, 1.35, 1.9, 2.6, 3.2]
const DIV_W4_REF = seriesAt(ninja?.currency.divine, 27) ?? 193

function tierQuality(tier: number, tierCount: number | undefined): number {
  const t = Math.max(1, tier)
  if (tierCount && tierCount <= 2) return t === 1 ? 1.0 : 0.75
  return TIER_BASE[Math.min(t - 1, TIER_BASE.length - 1)]
}

function rollPctOf(m: ItemMod, def: CatalogMod | undefined): number {
  if (!def || !m.values.length) return 0.5
  let sum = 0, n = 0
  const len = Math.min(m.values.length, def.stats.length)
  for (let i = 0; i < len; i++) {
    const s = def.stats[i]
    const lo = Math.min(s.min, s.max), hi = Math.max(s.min, s.max)
    if (hi <= lo) continue
    const frac = (m.values[i] - lo) / (hi - lo)
    sum += frac < 0 ? 0 : frac > 1 ? 1 : frac
    n++
  }
  return n > 0 ? sum / n : 0.5
}

function getPoolRarity(base: CatalogBase | undefined, modId: string, item: Item): PoolModRarity | undefined {
  if (!base) return undefined
  const hit = poolRarity.get(base.pool)?.get(modId)
  if (hit) return hit
  if (item.influences && base.influence) {
    for (const inf in item.influences) {
      const pk = base.influence[inf]
      if (!pk) continue
      const ih = poolRarity.get(pk)?.get(modId)
      if (ih) return ih
    }
  }
  return undefined
}

/** Crafting Base floor value (Normal / non-corrupted Magic & Rare) at the phase's league day. */
export function craftingBaseValueChaos(item: Item, phase: Phase, divChaos: number): number {
  if (item.corrupted || item.mirrored) return 0
  const infKeys = item.influences ? Object.keys(item.influences) : []
  const ninjaBase = basePriceAt(item.baseType, infKeys, item.ilvl, phase.leagueDay)
  let baseVal = 0
  if (ninjaBase != null && ninjaBase > 0) {
    baseVal = ninjaBase
  } else {
    const base = baseByName.get(item.baseType)
    const prem = specialsTable.premiumBases[item.baseType]
    if (prem && prem.minDivines != null) {
      baseVal = prem.minDivines * divChaos
    } else if (base && base.dropLevel >= 60) {
      const bp = rareMatrix.craftingBases.ilvlBreakpoints.find(x => item.ilvl >= x.minIlvl)
      const f = bp?.factor ?? 0
      const rank = baseDropRank.get(item.baseType) ?? 99
      const rf = rank === 0 ? 1.5 : rank === 1 ? 1.25 : rank === 2 ? 1.1 : 0.6
      const topMult = TOP_BASES.has(item.baseType) ? 1.6 : 1.0
      const baseScale = item.ilvl >= 82 ? (divChaos / DIV_W4_REF) : starterScaleAtDay(phase.leagueDay)
      baseVal = 4 * f * rf * topMult * baseScale
    }
    // poe.ninja prices item level 82-86 only. Below that an estimate stands in, but a lower item level is never worth
    // more than poe.ninja's item level 82 (a Manifold Ring at 77 was 3 Div by estimate, at 86 by poe.ninja 1 Div).
    if (item.ilvl < 82) {
      const at82 = basePriceAt(item.baseType, infKeys, 82, phase.leagueDay)
      if (at82 != null && at82 > 0) baseVal = Math.min(baseVal, at82)
    }
  }

  // Over-quality & high base percentile multipliers on top bases
  const oq = rareMatrix.craftingBases.overQuality
  if ((item.quality ?? 0) >= oq.minQuality && oq.appliesToSlots.includes(item.slot)) {
    baseVal *= 1 + ((item.quality ?? 20) - 20) * oq.factorPerPointOver20
    if ((item.quality ?? 0) >= 28 && TOP_BASES.has(item.baseType)) {
      baseVal = Math.max(baseVal, 25 * (divChaos / DIV_W4_REF)) * oq.extraTopBaseMultiplierAt28Plus
    }
  }
  if ((item.basePercentile ?? 0) >= oq.highBasePercentileThreshold && TOP_BASES.has(item.baseType) && item.ilvl >= 85) {
    baseVal *= oq.highBasePercentileBonus
  }
  if (item.split && baseVal > 0) {
    baseVal *= 0.65
  } else if (ninjaBase == null && !item.split && specialsTable.premiumBases[item.baseType] && item.ilvl >= 84) {
    baseVal *= rareMatrix.craftingBases.nonSplitMultiplierOnPremium
  }

  // Synthesised chase implicit crafting base floor (e.g. +1 Max Charge / Explode / % Attr uncorrupted base)
  if (item.synthesised && item.implicits?.length) {
    const sr = rareMatrix.implicitRules?.synthesised
    const floorDiv = sr?.chaseBaseFloorDivines ?? 2.0
    let chaseSynth = 0
    for (let i = 0; i < item.implicits.length; i++) {
      const mp = modProfiles.get(item.implicits[i].id)
      if (mp && mp.primaryTier === 'chase' && mp.maxUtility >= 0.75) chaseSynth++
    }
    if (chaseSynth > 0) {
      const synthFloor = floorDiv * divChaos * (chaseSynth >= 2 ? 2.5 : 1.0)
      if (synthFloor > baseVal) baseVal = synthFloor
    }
  }
  return baseVal
}

/** Segmented league-day scaling: starter rares decay over time; endgame rares & top magics track Divine inflation. */
function segmentPhaseScale(w4Chaos: number, phase: Phase, divChaos: number): number {
  const ps = rareMatrix.phaseScaling
  const starterScale = starterScaleAtDay(phase.leagueDay)
  const endgameScale = divChaos / DIV_W4_REF
  const lo = ps.starterThresholdChaos
  const hi = ps.endgameThresholdDivines * DIV_W4_REF
  if (w4Chaos <= lo) return starterScale
  if (w4Chaos >= hi) return endgameScale
  const t = (Math.log(w4Chaos) - Math.log(lo)) / Math.max(1e-6, Math.log(hi) - Math.log(lo))
  return Math.exp(Math.log(starterScale) * (1 - t) + Math.log(endgameScale) * t)
}

/** The high-end lift (rare-matrix.json highEnd) on a Week-4 value: 1 up to the knee, then (value / knee)^exponent, capped.
 *  The holdouts put rares worth about 6-20 Divines at Week 4 1.2-1.5x too low; the lift is smooth, so the order of
 *  items never changes. */
export function highEndFactor(w4Chaos: number): number {
  const h = rareMatrix.highEnd
  if (!h?.enabled) return 1
  const knee = h.kneeDivines * DIV_W4_REF
  if (w4Chaos <= knee) return 1
  return Math.min(h.maxFactor, Math.pow(w4Chaos / knee, h.exponent))
}

function starterScaleAtDay(day: number): number {
  const s = rareMatrix.phaseScaling.starterScaleByPhase
  const d1 = s.day1 ?? 2.5, w1 = s.week1 ?? 1.2, w4 = s.week4 ?? 1.0, late = s.late ?? 0.55
  if (day <= 1) return d1
  if (day <= 6) return d1 + ((w1 - d1) * (day - 1)) / 5
  if (day <= 27) return w1 + ((w4 - w1) * (day - 6)) / 21
  if (day <= 70) return w4 + ((late - w4) * (day - 27)) / 43
  return late
}

// Reusable scratch buffers (zero allocations per item)
const modProfilesBuf: (ModProfile | undefined)[] = new Array(16)
const modQualBuf = new Float64Array(16)
const modSurpBuf = new Float64Array(16)
const modKindBuf = new Uint8Array(16) // 1 = prefix, 2 = suffix
const modTierBuf = new Uint8Array(16)

function softLogCompress(vRaw: number, kneeChaos: number, maxChaos: number): number {
  if (vRaw <= kneeChaos) return Math.min(vRaw, maxChaos)
  const compressed = kneeChaos * (1 + Math.log(vRaw / kneeChaos))
  return Math.min(compressed, maxChaos)
}

function hardSynergyFactor(
  slotCfg: SlotConfig,
  archIdx: number,
  modCount: number,
  onlySide: 0 | 1 | 2,
): number {
  const combos = slotCfg.combos
  if (!combos || !combos.length) return 1
  let factor = 1
  for (let c = 0; c < combos.length; c++) {
    const combo = combos[c]
    let ok = true
    if (combo.requireFamilies) {
      for (let f = 0; f < combo.requireFamilies.length; f++) {
        const reqFam = combo.requireFamilies[f]
        let found = false
        for (let i = 0; i < modCount; i++) {
          if (onlySide && modKindBuf[i] !== onlySide) continue
          if (modTierBuf[i] > combo.maxTier) continue
          const mp = modProfilesBuf[i]
          if (mp && mp.vec[archIdx] >= 0.349 && mp.families.includes(reqFam)) { found = true; break }
        }
        if (!found) { ok = false; break }
      }
    }
    if (ok && combo.requireClasses) {
      let totalHits = 0
      for (let ci = 0; ci < combo.requireClasses.length; ci++) {
        const reqCls = combo.requireClasses[ci]
        let clsHits = 0
        for (let i = 0; i < modCount; i++) {
          if (onlySide && modKindBuf[i] !== onlySide) continue
          if (modTierBuf[i] > combo.maxTier) continue
          const mp = modProfilesBuf[i]
          if (mp && mp.vec[archIdx] >= 0.349 && mp.classes.includes(reqCls)) clsHits++
        }
        if (clsHits === 0) { ok = false; break }
        totalHits += clsHits
      }
      if (ok && combo.minMatchingMods && totalHits < combo.minMatchingMods) ok = false
    }
    if (ok) factor = Math.max(factor, combo.factor)
  }
  return Math.min(6.0, factor)
}

function softWeaponOrDefenceBonus(item: Item, archIdx: number): number {
  const p = item.props
  if (!p) return 0
  if (item.slot === 'weapon') {
    const is2H = item.category === 'weapon.bow' || item.category === 'weapon.twoaxe'
      || item.category === 'weapon.twosword' || item.category === 'weapon.twomace'
      || item.category === 'weapon.staff' || item.category === 'weapon.warstaff'
    if (archIdx === 2 && p.pdps) {
      // physAttack
      const ref = is2H ? 580 : 340
      if (p.pdps > ref) return 0.95 * Math.log(1 + (p.pdps / ref - 1) * 2.5)
    } else if (archIdx === 3 && p.edps) {
      // eleAttack
      const ref = is2H ? 680 : 420
      if (p.edps > ref) return 0.95 * Math.log(1 + (p.edps / ref - 1) * 2.5)
    }
  } else if (item.slot === 'body') {
    if (archIdx === 1 && p.es && p.es > 520) return 0.9 * Math.log(1 + (p.es / 520 - 1) * 2.2)
    if (archIdx === 7 && p.ar && p.ar > 2200) return 0.7 * Math.log(1 + (p.ar / 2200 - 1) * 2.0)
  } else if (item.slot === 'shield') {
    if (archIdx === 1 && p.es && p.es > 280) return 0.8 * Math.log(1 + (p.es / 280 - 1) * 2.2)
  } else if (item.slot === 'helmet') {
    if (archIdx === 1 && p.es && p.es > 260) return 0.7 * Math.log(1 + (p.es / 260 - 1) * 2.0)
  }
  return 0
}

/** Evaluates a set of pre-buffered explicit mods across all eligible archetypes (Week-4 chaos baseline). */
function evaluateArchetypesW4(
  item: Item,
  slotCfg: SlotConfig,
  modCount: number,
  maxPre: number,
  maxSuf: number,
  preCount: number,
  sufCount: number,
  onlySide: 0 | 1 | 2,
  mirrorChaosW4: number,
): number {
  const slot = item.slot as Slot
  const isWeapon = slot === 'weapon'
  const cat = item.category ?? ''
  const deadThresh = rareMatrix.statClasses.deadThresholdPerArchetype
  const strongThresh = rareMatrix.statClasses.strongThresholdPerArchetype
  const bfCfg = rareMatrix.openAffixRules.brickFactors
  const canModify = !item.corrupted && !item.mirrored
  const hasInf = !!item.influences && Object.keys(item.influences).length > 0
  const isEldritchFixable = canModify && slotCfg.eldritchFixable && !hasInf

  const { baseChaos, gamma, kneeDiv, maxDiv } = slotCfg.calibration
  const kneeChaos = kneeDiv * DIV_W4_REF
  const maxChaos = Math.min(maxDiv * DIV_W4_REF, 0.9 * mirrorChaosW4)

  let top0 = 0, top1 = 0, top2 = 0
  let bestArch = -1, bestStrong = 0, bestStrongT1 = 0, bestDead = 0

  for (let b = 0; b < K; b++) {
    if (!ARCH_SLOTS[b].has(slot)) continue
    if (isWeapon && ARCH_WEAPON_CATS[b] && !ARCH_WEAPON_CATS[b]!.has(cat)) continue

    let sum = 0
    let strongCount = 0
    let strongT1Count = 0
    let deadCount = 0
    let deadPre = 0
    let deadSuf = 0
    let strongOnSide = 0

    for (let i = 0; i < modCount; i++) {
      const kind = modKindBuf[i]
      if (onlySide && kind !== onlySide) continue
      const mp = modProfilesBuf[i]
      const q = modQualBuf[i]
      const u = mp ? mp.vec[b] : 0
      const rawUq = u * q
      const c = rawUq * (1 + 0.10 * modSurpBuf[i])
      // Dead mods (rawUq < deadThresh) NEVER add positive score on ANY slot — ensures removing a dead mod
      // or swapping a useful mod for a dead mod is strictly monotonic across all slots (not just Jewels).
      if (rawUq >= deadThresh) sum += c
      if (c >= strongThresh) {
        strongCount++
        if (modTierBuf[i] === 1) strongT1Count++
        if (onlySide) strongOnSide++
      } else if (rawUq < deadThresh) {
        deadCount++
        if (kind === 1) deadPre++
        else deadSuf++
      }
    }

    // Craft-half evaluation requires at least 3 strong mods on the evaluated side
    if (onlySide && strongOnSide < rareMatrix.openAffixRules.craftHalfRule.minStrongModsOnHalf) continue
    if (sum <= 0.05) continue

    // Shadow benchcraft for open slots (only when >= 2 strong mods and craftable)
    if (onlySide) {
      // Craft-half assumes buyer locks this finished 3-mod side (2.5 Div metamod, deducted outside) and finishes ~2 solid mods on the other side
      sum += isWeapon ? 2.1 : 1.75
    } else if (canModify && strongCount >= rareMatrix.openAffixRules.minStrongModsForShadowBench) {
      if (preCount < maxPre) sum += slotCfg.openAffix.shadowPrefix
      if (sufCount < maxSuf) sum += slotCfg.openAffix.shadowSuffix
    }

    // Soft uncapped Weapon DPS / Armour ES bonus
    sum += softWeaponOrDefenceBonus(item, b)

    // Combo multiplier * Hard synergy (capped at 10.0 for chase combos like +2 Gems / Triple-T1)
    const effectiveStrong = onlySide ? Math.min(5, strongCount + 1) : strongCount
    const cMult = COMBO_MULT[Math.min(effectiveStrong, COMBO_MULT.length - 1)]
    const hSyn = hardSynergyFactor(slotCfg, b, modCount, onlySide)
    const mSyn = Math.min(10.0, cMult * hSyn)

    // Brick factor per archetype (skipped during half-only evaluation)
    let brickFactor = 1.0
    if (!onlySide && item.rarity === 'rare' && slot !== 'jewel' && slot !== 'trinket') {
      const fullPre = preCount >= maxPre
      const fullSuf = sufCount >= maxSuf
      if (fullPre && fullSuf && deadCount >= 3) {
        brickFactor = bfCfg.bothSidesFullThreePlusDead
      } else if ((fullPre && deadPre >= 2) || (fullSuf && deadSuf >= 2)) {
        brickFactor = bfCfg.twoPlusDeadOnFullSide
      } else if (fullPre && deadPre >= 1 && slotCfg.openAffix.fullPrefixBrickFactor) {
        brickFactor = slotCfg.openAffix.fullPrefixBrickFactor
      } else if ((fullPre && deadPre >= 1) || (fullSuf && deadSuf >= 1)) {
        brickFactor = bfCfg.oneDeadOnFullSide
      }
      if (brickFactor < 1 && isEldritchFixable) {
        // Non-influenced Helmet/Body/Gloves/Boots can be fixed via Eldritch Annul/Chaos (softer penalty than rings/weapons)
        brickFactor = 1 - (1 - brickFactor) * 0.7
      }
    }

    // Clean multimod / recombinator base bonus (rare with 0 trash & >= 3 open slots & >= 2 strong T1 mods)
    let cleanBonus = 1.0
    const openSlots = (maxPre - preCount) + (maxSuf - sufCount)
    const cm = rareMatrix.openAffixRules.cleanMultimodBase
    if (!onlySide && canModify && item.rarity === 'rare' && slot !== 'jewel' && deadCount <= cm.maxTrashMods && openSlots >= cm.minOpenSlots && strongT1Count >= cm.minChaseOrT1Count) {
      cleanBonus = cm.bonusFactor
    }

    const v = baseChaos * ARCH_POP[b] * Math.pow(sum, gamma) * mSyn * brickFactor * cleanBonus
    if (v > top0) { top2 = top1; top1 = top0; top0 = v; bestArch = b; bestStrong = strongCount; bestStrongT1 = strongT1Count; bestDead = deadCount }
    else if (v > top1) { top2 = top1; top1 = v }
    else if (v > top2) { top2 = v }
  }

  if (onlySide === 0) { lastBestArchIdx = bestArch; lastBestStrong = bestStrong; lastBestStrongT1 = bestStrongT1; lastBestDead = bestDead }
  if (top0 <= 0) return 0
  const vRaw = top0 * (BREADTH[0] ?? 1) + top1 * (BREADTH[1] ?? 0.2) + top2 * (BREADTH[2] ?? 0.08)
  return softLogCompress(vRaw, kneeChaos, maxChaos)
}

let lastBestArchIdx = -1
/** Strong, strong tier-1 and dead mods of the winning archetype of the last full (not half) evaluation. */
let lastBestStrong = 0, lastBestStrongT1 = 0, lastBestDead = 0

/** The price-check overlay's breakdown of a rare: its hybrid value and the winning archetype with its strong, strong
 *  tier-1 and dead mods (the state the last full evaluation leaves). */
export function hybridExplain(item: Item, phase: Phase): { value: number; archetype: string | null; strong: number; strongT1: number; dead: number } {
  lastBestArchIdx = -1; lastBestStrong = 0; lastBestStrongT1 = 0; lastBestDead = 0
  const value = hybridBaseFairValue(item, phase)
  const a = lastBestArchIdx >= 0 ? ARCHETYPES[lastBestArchIdx] : undefined
  return { value, archetype: a?.label ?? null, strong: lastBestStrong, strongT1: lastBestStrongT1, dead: lastBestDead }
}

/** Utility of an implicit/enchant mod against the winning archetype (with 0.85x cross-build floor for universal chase implicits). */
function implicitUtility(mp: ModProfile | undefined, archIdx: number): number {
  if (!mp) return 0
  const aU = archIdx >= 0 && archIdx < K ? mp.vec[archIdx] : 0
  const mU = mp.maxUtility * 0.85
  return aU > mU ? aU : mU
}

/** Content-based Week-4 multiplier & floor for Native Implicits, Vaal/Double Corruptions, Eldritch Rank 1..6, Synthesis, and Enchants/Runesmithing. */
function applyImplicitsAndEnchantsW4(
  item: Item,
  base: CatalogBase | undefined,
  bestArchIdx: number,
  vW4: number,
): number {
  const ir = rareMatrix.implicitRules
  const implicits = item.implicits ?? []
  const nativeIds = base?.implicits

  // 1) Vaal Corruption & Double Corruption (skip always-corrupted slots like Thief's Trinket which cannot roll Vaal implicits)
  if (item.corrupted && !rareMatrix.slots[item.slot]?.alwaysCorrupted) {
    const vc = ir?.vaalCorruption
    const chaseThr = vc?.chaseThreshold ?? 0.75
    const coreThr = vc?.coreThreshold ?? 0.50
    const supThr = vc?.supportThreshold ?? 0.25

    let vaalCount = 0
    let chaseCount = 0
    let coreCount = 0
    let supCount = 0
    let junkCount = 0

    for (let i = 0; i < implicits.length; i++) {
      const imp = implicits[i]
      const mp = modProfiles.get(imp.id)
      const isNative = nativeIds ? nativeIds.includes(imp.id) : false
      const isVaal = mp?.generation === 5 || (!isNative && !item.eldritch && !item.synthesised)
      if (!isVaal) continue
      vaalCount++
      const u = implicitUtility(mp, bestArchIdx)
      if (mp && mp.primaryTier === 'chase' && u >= chaseThr) chaseCount++
      else if (u >= coreThr) coreCount++
      else if (u >= supThr) supCount++
      else junkCount++
    }

    if (vaalCount === 0) {
      // Corrupted without hitting a Vaal implicit (no-change / brick / white sockets)
      vW4 *= vc?.noImplicitBrickFactor ?? 0.78
    } else if (vaalCount === 1 && !item.doubleCorrupted) {
      if (chaseCount >= 1) vW4 *= vc?.singleChaseFactor ?? 1.75
      else if (coreCount >= 1) vW4 *= vc?.singleCoreFactor ?? 1.20
      else if (supCount >= 1) vW4 *= vc?.singleSupportFactor ?? 0.92
      else vW4 *= vc?.singleJunkFactor ?? 0.72
    } else {
      // Double Corruption (2+ Vaal implicits)
      const cF = vc?.singleChaseFactor ?? 1.75
      const gF = vc?.singleCoreFactor ?? 1.20
      if (chaseCount >= 2) {
        const minBase = vc?.doubleChaseMinBaseChaosForFloor ?? 35
        const preV = vW4
        vW4 *= cF * cF * (vc?.doubleChaseSynergy ?? 1.65)
        if (preV >= minBase) {
          const floorW4 = (vc?.doubleChaseFloorDivines ?? 3.0) * DIV_W4_REF
          if (vW4 < floorW4) vW4 = floorW4
        }
      } else if (chaseCount === 1 && coreCount >= 1) {
        vW4 *= cF * gF * (vc?.doubleChaseGoodSynergy ?? 1.25)
      } else if (chaseCount === 1) {
        vW4 *= cF * 0.90
      } else if (coreCount >= 2) {
        vW4 *= gF * gF * (vc?.doubleGoodSynergy ?? 1.15)
      } else if (coreCount === 1) {
        vW4 *= gF * 0.92
      } else if (supCount >= 1) {
        vW4 *= vc?.singleSupportFactor ?? 0.92
      } else {
        vW4 *= 0.68
      }
    }
  }

  // 2) Eldritch Implicits (Searing Exarch gen 28 / Eater of Worlds gen 29) — exact rank 1..6 (Lesser..Perfect)
  if (item.eldritch && implicits.length) {
    const er = ir?.eldritch
    const goodMults = er?.rankMultipliers ?? [1.0, 1.04, 1.10, 1.18, 1.32, 1.52, 1.80]
    const junkMults = er?.junkRankMultipliers ?? [1.0, 1.0, 1.0, 1.01, 1.02, 1.03, 1.05]
    for (let i = 0; i < implicits.length; i++) {
      const imp = implicits[i]
      const mp = modProfiles.get(imp.id)
      const rank = mp && mp.eldritchRank > 0 ? mp.eldritchRank : Math.max(1, Math.min(6, imp.tier || 1))
      const u = implicitUtility(mp, bestArchIdx)
      const gM = goodMults[rank] ?? 1.0
      const jM = junkMults[rank] ?? 1.0
      // Smooth interpolation by implicit utility (chase T6 -> 1.80x, core T6 -> ~1.58x, junk T6 -> 1.05x)
      const tierBoost = mp?.primaryTier === 'chase' ? Math.min(1.0, u * 1.05) : u * 0.80
      vW4 *= jM + (gM - jM) * tierBoost
    }
  }

  // 3) Synthesised Implicits (1–3 Synthesis implicits)
  if (item.synthesised && implicits.length) {
    const sr = ir?.synthesised
    let goodCount = 0
    for (let i = 0; i < implicits.length; i++) {
      const imp = implicits[i]
      const mp = modProfiles.get(imp.id)
      const u = implicitUtility(mp, bestArchIdx)
      if (mp && mp.primaryTier === 'chase' && u >= 0.75) {
        vW4 *= sr?.chaseFactor ?? 2.20
        goodCount++
      } else if (u >= 0.50) {
        vW4 *= sr?.coreFactor ?? 1.25
        goodCount++
      } else if (u >= 0.25) {
        vW4 *= sr?.supportFactor ?? 1.06
      } else {
        vW4 *= sr?.junkFactor ?? 1.01
      }
    }
    if (goodCount >= 2) vW4 *= sr?.multiGoodSynergy ?? 1.35
  }

  // 4) Native Base Implicits (non-corrupted / non-eldritch / non-synthesised items worth keeping as rares)
  if (!item.corrupted && !item.eldritch && !item.synthesised && implicits.length && vW4 >= 20) {
    const ni = ir?.nativeImplicit
    const maxB = ni?.maxBonusFraction ?? 0.08
    const rBase = ni?.rollWeightBase ?? 0.8
    const rSpread = ni?.rollWeightSpread ?? 0.2
    let bestNativeBonus = 0
    for (let i = 0; i < implicits.length; i++) {
      const imp = implicits[i]
      const mp = modProfiles.get(imp.id)
      if (!mp || !mp.isUseful) continue
      const u = implicitUtility(mp, bestArchIdx)
      const def = catalogMods.get(imp.id)
      const rPct = rollPctOf(imp, def)
      const bonus = maxB * u * (rBase + rSpread * rPct)
      if (bonus > bestNativeBonus) bestNativeBonus = bonus
    }
    if (bestNativeBonus > 0) vW4 *= 1 + bestNativeBonus
  }

  // 5) Labyrinth / Heist Enchants & Kingsmarch Runesmithing Enchants (excluding Cluster passive count)
  const enchants = item.enchants
  if (enchants && enchants.length) {
    const en = ir?.enchantAndRune
    for (let i = 0; i < enchants.length; i++) {
      const enc = enchants[i]
      if (enc.id === 'JewelExpansionPassiveNodes') continue
      const mp = modProfiles.get(enc.id)
      const u = implicitUtility(mp, bestArchIdx)
      if (mp && mp.primaryClass === 'runesmith_heist_chase') {
        vW4 *= en?.runesmithChaseFactor ?? 1.85
      } else if (mp && mp.primaryTier === 'chase' && u >= 0.70) {
        vW4 *= en?.chaseFactor ?? 1.55
      } else if (u >= 0.50) {
        vW4 *= en?.coreFactor ?? 1.20
      } else if (u >= 0.25) {
        vW4 *= en?.supportFactor ?? 1.08
      } else {
        vW4 *= en?.junkFactor ?? 1.0
      }
    }
  }

  return vW4
}

/** Evaluates a Cluster Jewel using poe.ninja enchant base + 35% Effect / Meta Notables + passive count rules. */
function evaluateClusterJewel(item: Item, phase: Phase, divChaos: number): number {
  const pn = item.enchants?.find(e => e.id === 'JewelExpansionPassiveNodes') ?? item.enchants?.[0]
  const passives = pn ? pn.values[pn.values.length - 1] : 0
  const size = item.baseType.split(' ')[0]
  const themeLine = pn?.lines.find(l => l.text.startsWith('Added Small Passive Skills grant: '))?.text
  const ninjaBase = themeLine ? clusterBasePriceAt(themeLine, item.baseType, passives, phase.leagueDay) : null

  const mods = (item.mods ?? []).filter(m => !m.veiled)
  let has35Effect = false
  let goodSmallT1 = 0
  let metaNotables = 0
  let regNotables = 0

  for (let i = 0; i < mods.length; i++) {
    const m = mods[i]
    const def = catalogMods.get(m.id)
    if (!def) continue
    if (def.families.includes(CLUSTER_EFFECT_35_FAM) && m.tier === 1) has35Effect = true
    else if (m.id.startsWith('AfflictionNotable')) {
      if (def.families.some(f => CLUSTER_META_NOTABLES.has(f))) metaNotables++
      else regNotables++
    } else if (m.tier <= 2 && def.families.some(f => CLUSTER_SMALL_GOOD.has(f))) {
      goodSmallT1++
    }
  }

  const cr = rareMatrix.craftingBases.clusterRules
  let w4Val = 0
  if (has35Effect && item.ilvl >= 84) {
    const isStackerPassives = (size === 'Large' && cr.large.stackerPassives.includes(passives))
      || (size === 'Medium' && cr.medium.stackerPassives.includes(passives))
      || (size === 'Small' && cr.small.stackerPassives.includes(passives))
    const baseStack = size === 'Large' ? 180 : size === 'Medium' ? 100 : 80
    w4Val = baseStack * Math.pow(3.2, goodSmallT1) * (isStackerPassives ? 1.0 : 0.3)
  } else {
    const isGoodNotablePassives = (size === 'Large' && cr.large.notablePassives.includes(passives))
      || (size === 'Medium' && cr.medium.notablePassives.includes(passives))
      || (size === 'Small' && cr.small.notablePassives.includes(passives))
    const notableMult = Math.pow(9, metaNotables) * Math.pow(3.2, regNotables)
    const passivePenalty = isGoodNotablePassives ? 1.5 : (size === 'Large' ? cr.large.wrongPassivePenalty : cr.medium.wrongPassivePenalty)
    w4Val = 2.0 * notableMult * passivePenalty
  }

  const scaled = w4Val * segmentPhaseScale(w4Val, phase, divChaos)
  return Math.max(V.minPriceChaos, Math.round((ninjaBase ?? 0) + scaled))
}

/** Fair Value of Normal, Magic and Rare items (Uniques and Gems are priced in valuation.ts). */
export function hybridBaseFairValue(item: Item, phase: Phase): number {
  const divChaos = seriesAt(ninja?.currency.divine, phase.leagueDay) ?? DIV_W4_REF
  const mirrorChaos = seriesAt(ninja?.currency.mirror, phase.leagueDay) ?? divChaos * 900
  const mirrorChaosW4 = seriesAt(ninja?.currency.mirror, 27) ?? DIV_W4_REF * 900

  const baseFloor = craftingBaseValueChaos(item, phase, divChaos)
  if (item.rarity === 'normal') return Math.max(V.minPriceChaos, Math.round(baseFloor))
  if (item.category === 'jewel.cluster') return evaluateClusterJewel(item, phase, divChaos)

  const slot = item.slot as Slot
  const slotCfg = rareMatrix.slots[slot]
  if (!slotCfg) return Math.max(V.minPriceChaos, Math.round(baseFloor))

  const base = baseByName.get(item.baseType)
  const rules = base ? affixRules(base.implicits) : { prefixes: 3, suffixes: 3, prefixEffect: 0, suffixEffect: 0 }
  const maxPre = item.rarity === 'magic' ? 1 : item.category?.startsWith('jewel') ? Math.min(2, rules.prefixes) : rules.prefixes
  const maxSuf = item.rarity === 'magic' ? 1 : item.category?.startsWith('jewel') ? Math.min(2, rules.suffixes) : rules.suffixes

  const rawMods = item.mods ?? []
  let modCount = 0
  let preCount = 0
  let sufCount = 0
  let hasT1ChaseFracture = false
  let fractureFloorW4 = 0

  for (let i = 0; i < rawMods.length && modCount < 16; i++) {
    const m = rawMods[i]
    if (m.veiled) continue
    const def = catalogMods.get(m.id)
    const mp = modProfiles.get(m.id)
    const pr = getPoolRarity(base, m.id, item)
    const q = tierQuality(m.tier, m.tierCount ?? def?.tierCount) * (0.75 + 0.25 * rollPctOf(m, def)) * (m.crafted ? 0.60 : 1.0)
    modProfilesBuf[modCount] = mp
    modQualBuf[modCount] = q
    modSurpBuf[modCount] = pr?.surprisal ?? 1.5
    modKindBuf[modCount] = m.kind === 'prefix' ? 1 : 2
    modTierBuf[modCount] = m.tier
    if (m.kind === 'prefix') preCount++
    else sufCount++
    if (m.fractured && m.tier <= 2 && mp?.isFractureChase) {
      hasT1ChaseFracture = true
      if (!item.corrupted && !item.mirrored) {
        const fr = rareMatrix.craftingBases.fracturedRules, ff = fr.floor
        const isTop = TOP_BASES.has(item.baseType) || (base ? base.dropLevel >= ff.topBaseMinDropLevel : false)
        const ilvlMult = ff.ilvlFactors.find(x => item.ilvl >= x.minIlvl)?.factor ?? 0
        const tierMult = m.tier === 1 ? 1.0 : fr.tier2Factor
        const rarityBoost = pr ? Math.min(ff.rarityRange[1], Math.max(ff.rarityRange[0], pr.surprisal / ff.surprisalDivisor)) : 1.0
        const baseMult = isTop ? ff.topBaseFactor : ff.otherBaseFactor
        const fFloor = Math.min(ff.maxDivines * DIV_W4_REF, ff.baseChaos * ilvlMult * tierMult * rarityBoost * baseMult)
        if (fFloor > fractureFloorW4) fractureFloorW4 = fFloor
      }
    }
    modCount++
  }

  // ---- Magic items: Flasks, Adorned Jewels & Alt-Spam Crafting Donors ----
  if (item.rarity === 'magic') {
    if (slot === 'flask') {
      const w4Flask = evaluateArchetypesW4(item, slotCfg, modCount, 1, 1, preCount, sufCount, 0, mirrorChaosW4)
      const scaled = w4Flask * segmentPhaseScale(w4Flask, phase, divChaos)
      return Math.max(V.minPriceChaos, Math.round(Math.max(baseFloor, scaled)))
    }

    let magicVal = 0
    // Corrupted Magic Jewels (The Adorned) — also rewards Chase Vaal Corruptions (e.g. CB Immune, 2% Reservation Efficiency)
    if (slot === 'jewel') {
      const ad = rareMatrix.craftingBases.magicDonorRules.adornedMagicJewel
      if (item.corrupted && modCount === 2) {
        const m0 = modProfilesBuf[0], m1 = modProfilesBuf[1]
        if (m0 && m1 && m0.maxUtility >= ad.minModUtility && m1.maxUtility >= ad.minModUtility && modTierBuf[0] <= 2 && modTierBuf[1] <= 2) {
          let w4Adorned = 180 * ad.baseMultiplier
          const imps = item.implicits ?? []
          for (let i = 0; i < imps.length; i++) {
            const impMp = modProfiles.get(imps[i].id)
            if (impMp && impMp.primaryTier === 'chase' && impMp.maxUtility >= 0.75) {
              w4Adorned *= rareMatrix.implicitRules?.vaalCorruption.adornedCorruptChaseBonus ?? 1.8
              break
            }
          }
          magicVal = Math.max(magicVal, w4Adorned * segmentPhaseScale(w4Adorned, phase, divChaos))
        }
      }
    }

    // Alt-Spam / Imprint / Recombinator Donors (e.g. Magic +1 All Gems Amulet, Merciless Spine Bow)
    const md = rareMatrix.craftingBases.magicDonorRules
    if (!item.corrupted && !item.mirrored && base && modCount >= 1) {
      const altCostW4 = 0.24 // Chaos per Alteration+Augmentation+rolling effort at Week 4
      for (let i = 0; i < rawMods.length; i++) {
        const m = rawMods[i]
        if (m.crafted || m.veiled || m.tier !== 1) continue
        const mp = modProfiles.get(m.id)
        if (!mp || !mp.isDonorClass) continue
        const pr = getPoolRarity(base, m.id, item)
        if (!pr || pr.pMod <= 0) continue
        const expectedAlts = 1 / pr.pMod
        if (expectedAlts < md.minExpectedAltCountToTrigger) continue

        let cleanFactor = md.clean1ModFactor
        if (modCount >= 2) {
          const otherIdx = i === 0 ? 1 : 0
          const otherMp = modProfilesBuf[otherIdx]
          const otherGood = otherMp && otherMp.maxUtility >= 0.55 && modTierBuf[otherIdx] <= 2
          cleanFactor = otherGood ? md.synergistic2ModFactor : md.junkSecondModFactor
        }
        // Within-family T1 scarcity (iTop) rewards ultra-rare T1 Recombinator/Imprint donors like Merciless (w=25)
        const topScarcityMult = 1 + 1.15 * pr.iTop
        const rawDonorW4 = 0.85 * expectedAlts * altCostW4 * cleanFactor * topScarcityMult
        const cappedDonorW4 = softLogCompress(rawDonorW4, 15 * DIV_W4_REF, 60 * DIV_W4_REF)
        const donorScaled = baseFloor + cappedDonorW4 * segmentPhaseScale(cappedDonorW4, phase, divChaos)
        if (donorScaled > magicVal) magicVal = donorScaled
      }
    }

    // Also compute normal archetype rolled value (usually low for magic unless exceptional)
    const w4Rolled = evaluateArchetypesW4(item, slotCfg, modCount, 1, 1, preCount, sufCount, 0, mirrorChaosW4) * 0.5
    const rolledScaled = w4Rolled * segmentPhaseScale(w4Rolled, phase, divChaos)
    return Math.max(V.minPriceChaos, Math.round(Math.max(baseFloor, magicVal, rolledScaled)))
  }

  // ---- Rare items ----
  lastBestArchIdx = -1
  const vFullW4 = evaluateArchetypesW4(item, slotCfg, modCount, maxPre, maxSuf, preCount, sufCount, 0, mirrorChaosW4)
  const bestArchIdx = lastBestArchIdx

  // Craft-Half Valuation (3 strong Prefixes OR 3 strong Suffixes anchored to 2.5 Div metamod cost)
  let vHalfW4 = 0
  if (!item.corrupted && !item.mirrored && slotCfg.openAffix.metamodHalf) {
    const metaCostW4 = rareMatrix.openAffixRules.craftHalfRule.metaCostDivines * DIV_W4_REF
    if (preCount >= 3) {
      const vp = evaluateArchetypesW4(item, slotCfg, modCount, maxPre, maxSuf, preCount, sufCount, 1, mirrorChaosW4)
      if (vp - metaCostW4 > vHalfW4) vHalfW4 = vp - metaCostW4
    }
    if (sufCount >= 3) {
      const vs = evaluateArchetypesW4(item, slotCfg, modCount, maxPre, maxSuf, preCount, sufCount, 2, mirrorChaosW4)
      if (vs - metaCostW4 > vHalfW4) vHalfW4 = vs - metaCostW4
    }
  }

  let vW4 = Math.max(vFullW4, vHalfW4)

  // Item-wide modifiers (computed on Week-4 baseline before segmented phase scaling)
  const X = V as any
  if (item.meta || TOP_BASES.has(item.baseType) || V.metaBases.includes(item.baseType)) vW4 *= 1.25
  if (item.influences) vW4 *= Math.pow(X.influenceFactor ?? 1.4, Object.keys(item.influences).length)
  if (item.fractured && hasT1ChaseFracture) vW4 = Math.max(vW4 * (X.fracturedFactor ?? 1.3), fractureFloorW4 || rareMatrix.craftingBases.fracturedRules.floor.fallbackChaos)
  vW4 = applyImplicitsAndEnchantsW4(item, base, bestArchIdx, vW4)
  if (item.veiled) vW4 *= X.veiledFactor ?? 1.4

  // 6-Link floor/bonus on 6-socket body/2H
  if (item.sockets && item.sockets.some(g => g.length >= 6)) vW4 += 180

  // Missing required stat cap (e.g. Boots without Movement Speed, when not a special craft base)
  if (slotCfg.requiredStatClasses?.length && !item.influences && !item.fractured && !item.eldritch && !item.synthesised) {
    let hasReq = false
    for (let i = 0; i < modCount; i++) {
      const mp = modProfilesBuf[i]
      if (mp && slotCfg.requiredStatClasses.some(c => mp.classes.includes(c))) { hasReq = true; break }
    }
    if (!hasReq) vW4 = Math.min(vW4, slotCfg.missingRequiredCapChaos ?? 6)
  }

  vW4 *= highEndFactor(vW4)

  // Segmented League-Day Scaling + hard mirror cap + Crafting Base Floor
  let vScaled = vW4 * segmentPhaseScale(vW4, phase, divChaos)
  vScaled = Math.min(vScaled, 0.9 * mirrorChaos)
  vScaled = Math.max(vScaled, mirrorTierChaos(item, slot, modCount, maxPre, maxSuf, preCount, sufCount, mirrorChaos))
  return Math.max(V.minPriceChaos, Math.round(Math.max(vScaled, baseFloor)))
}

/**
 * The best of the best (user, 2026-12-01: "die best of the best, nicht irgendwelche rares mit 3-4 guten mods"): a rare
 * whose every affix slot holds a strong mod for its best archetype, none dead, all or all but one of them tier 1, is
 * priced in Mirrors of Kalandra, not Divines — gated to Weapons or Influenced/Synthesised/Heist-Experimental bases
 * with >= minChaseMods chase mods (plain Eldritch-craftable armour stays on the Divine curve).
 */
function mirrorTierChaos(item: Item, currentSlot: string, modCount: number, maxPre: number, maxSuf: number, preCount: number, sufCount: number, mirrorChaos: number): number {
  const mt = rareMatrix.mirrorTier
  if (!mt || lastBestArchIdx < 0 || mt.excludeSlots.includes(currentSlot)) return 0
  if (mt.requireWeaponOrSpecialBase) {
    const hasInf = !!item.influences && Object.keys(item.influences).length > 0
    const isSpecialBase = currentSlot === 'weapon' || hasInf || !!item.synthesised || MIRROR_HEIST_BASES.has(item.baseType)
    if (!isSpecialBase) return 0
  }
  if (preCount < maxPre || sufCount < maxSuf || modCount !== maxPre + maxSuf) return 0
  if (lastBestDead > 0 || lastBestStrong < modCount) return 0
  // Chase content, not filler: every mod at least a core stat class (life, resistances, attributes ...; no mana, accuracy,
  // evasion ...), at least minChaseMods of them chase (gem levels, crit multi, suppression, max res ...).
  let t1 = 0, chase = 0
  for (let i = 0; i < modCount; i++) {
    const tier = modProfilesBuf[i]?.primaryTier
    if (tier !== 'chase' && tier !== 'core') return 0
    // A chase mod counts only if it matters to the item's best archetype (a crit multi next to a DoT multi and wand
    // attack speed is no build).
    if (tier === 'chase' && (modProfilesBuf[i]?.vec[lastBestArchIdx] ?? 0) >= mt.minChaseUtility) chase++
    if (modTierBuf[i] === 1) t1++
  }
  if (chase < mt.minChaseMods) return 0
  const short = modCount - Math.min(t1, lastBestStrongT1 + (modCount - lastBestStrong))
  if (short <= 0) return mt.allTier1Mirrors * mirrorChaos
  if (short === 1) return mt.oneShortMirrors * mirrorChaos
  return 0
}
