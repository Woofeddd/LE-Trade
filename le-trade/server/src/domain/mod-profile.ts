// Mod profiles from data/rare-matrix.json: what each catalog mod is worth to which build archetype (stat classes,
// utility vector), used by every pricing model and by reasons.ts / agents/tags.ts / price-check.ts; and the crafting-base
// floor value of a white base. Used by Cost-to-Recreate (valuation-c2r.ts), the listing reasons and the stage generator.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { baseByName, catalogBases, catalogMods, type CatalogMod } from './catalog.ts'
import { specialsTable } from './data.ts'
import { wornTopBases } from './usage.ts'
import { basePriceAt, ninja, seriesAt } from './ninja.ts'
import type { Item, Phase, Slot } from './types.ts'

// ---------- Matrix JSON Types ----------

export interface StatClassRule {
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

export interface ArchetypeDef {
  id: string
  label: string
  popularity: number
  slots: Slot[]
  weaponCategories?: string[]
  weights: Record<string, number>
}

export interface ComboDef {
  id: string
  requireFamilies?: number[]
  requireClasses?: string[]
  minMatchingMods?: number
  maxTier: number
  factor: number
}

export interface SlotConfig {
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

export interface RareMatrix {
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

export const K = rareMatrix.archetypes.list.length
export const ARCHETYPES = rareMatrix.archetypes.list
const POISON_CLASSES = new Set(rareMatrix.statClasses.poisonClassIds)
const POISON_FAMILIES = new Set(rareMatrix.statClasses.poisonFamilies)
const DONOR_CLASSES = new Set(rareMatrix.craftingBases.magicDonorRules.donorStatClasses)
const FRACTURE_CHASE_CLASSES = new Set(rareMatrix.craftingBases.fracturedRules.chaseClasses)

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

// Top bases: the ones real builds wear (usage.ts, at least topBaseShare of the category's worn rares); the hand list
// (rare-matrix.json topBasesByCategory) only for categories builds wear too few rares of (flasks, maces, daggers ...).
const worn = wornTopBases()
export const TOP_BASES = new Set<string>(worn.bases)
for (const [category, list] of Object.entries(rareMatrix.craftingBases.topBasesByCategory)) {
  if (!worn.categories.has(category)) for (const name of list) TOP_BASES.add(name)
}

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

/** Every catalog mod's profile, by mod id. */
export const modProfiles: ReadonlyMap<string, ModProfile> = new Map<string, ModProfile>()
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
    (modProfiles as Map<string, ModProfile>).set(id, {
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

  (modProfiles as Map<string, ModProfile>).set(id, {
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

// Precomputed category dropLevel rank for heuristic normal base fallback
const baseDropRank = new Map<string, number>()
for (const b of catalogBases) {
  const rank = catalogBases.filter(x => x.category === b.category && x.dropLevel > b.dropLevel).length
  baseDropRank.set(b.name, rank)
}

/** Divine in chaos at Week 4 (league day 27): the matrix's chaos values are Week-4 chaos. */
export const DIV_W4_REF = seriesAt(ninja?.currency.divine, 27) ?? 193

/** Crafting Base floor value (Normal / non-corrupted Magic & Rare) at the phase's league day. */
export function craftingBaseValueChaos(item: Item, phase: Phase, divChaos: number): number {
  if (item.corrupted || item.mirrored) return 0
  const infKeys = item.influences ? Object.keys(item.influences) : []
  const ninjaBase = basePriceAt(item.baseType, infKeys, item.ilvl, phase.leagueDay)
  const prem = specialsTable.premiumBases[item.baseType]
  let baseVal = 0
  if (ninjaBase != null && ninjaBase > 0) {
    baseVal = ninjaBase
  } else {
    const base = baseByName.get(item.baseType)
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
      // A Talisman's price is its enchantment, which is the same at any item level.
      if (at82 != null && at82 > 0) baseVal = baseByName.get(item.baseType)?.enchants ? at82 : Math.min(baseVal, at82)
    }
  }
  if (prem?.minDivines != null) baseVal = Math.max(baseVal, prem.minDivines * divChaos)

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

/** rare-matrix.json phaseScaling.starterScaleByPhase at a league day: how much a starter item is worth against Week 4. */
export function starterScaleAtDay(day: number): number {
  const s = rareMatrix.phaseScaling.starterScaleByPhase
  const d1 = s.day1 ?? 2.5, w1 = s.week1 ?? 1.2, w4 = s.week4 ?? 1.0, late = s.late ?? 0.55
  if (day <= 1) return d1
  if (day <= 6) return d1 + ((w1 - d1) * (day - 1)) / 5
  if (day <= 27) return w1 + ((w4 - w1) * (day - 6)) / 21
  if (day <= 70) return w4 + ((late - w4) * (day - 27)) / 43
  return late
}
