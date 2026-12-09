// Build-backed Aurabots loaded from offline data/aurabots.json (compiled from
// pobarchives-allflame-3.29.json + poe-fashion.json + LocalExile 3.29.3c client.db).
// No hardcoded auraEffect or priceDiv: Aura Effect is derived from tree + ascendancy +
// masteries + gear + clusters + linked Generosity, and priceDiv follows from strength.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import type { GiveSpec } from './item-spec.ts'

export type BotRole = 'damage' | 'defense' | 'utility'
export type BotStage = 'Mid maps' | 'Late maps' | 'Endgame'

export interface BotAuraDetail {
  id: string
  name: string
  slot: string
  gemLevel: number
  effectiveLevel: number
  quality: number
  supportEffectPct: number
  perAuraEffectPct: number
  totalAuraEffectPct: number
}

export interface BotGemSpec {
  name: string
  level: number
  quality: number
  isSupport: boolean
  auraId?: string
}

export interface BotEquipmentSpec {
  slot: string
  label: string
  spec: GiveSpec
  anointNodeId?: number
  gemGroups: BotGemSpec[][]
}

export interface BotJewelSpec {
  socketNodeId: number
  parentSocketNodeId?: number
  label: string
  isCluster: boolean
  spec: GiveSpec
}

export interface BotMtxPiece {
  slot: number
  slotLabel: string
  name: string
  hash: number
  recordId: number
}

export interface BotMtxCombo {
  id: string
  title: string
  author: string
  theme: string
  url: string
  pieces: BotMtxPiece[]
}

export interface BotAscendancyBonus {
  id: string
  label: string
  strengthWeight: number
}

export interface BotAuraEffectBreakdown {
  tree: number
  ascendancy: number
  anoint: number
  mastery: number
  gear: number
  clusters: number
  allyBase: number
  base: number
  average: number
}

export interface BotBuildRecord {
  id: string
  name: string
  role: BotRole
  stage: BotStage
  cls: string
  ascendancy: string
  level: number
  build: { id: string; title: string; url: string; treeNodeCount: number; sourceNodeCount: number }
  passives: number[]
  ascendancyNodes: number[]
  ascendancyBonuses: BotAscendancyBonus[]
  masteries: [number, number][]
  equipment: BotEquipmentSpec[]
  jewels: BotJewelSpec[]
  auras: BotAuraDetail[]
  auraEffectBreakdown: BotAuraEffectBreakdown
  mtx: BotMtxCombo
}

export interface AuraBot {
  id: string
  name: string
  cls: string
  ascendancy: string
  level: number
  role: BotRole
  stage: BotStage
  /** Aura ids in GrantedEffects format (derived strictly from the build's active gem groups). */
  auras: string[]
  auraDetails: BotAuraDetail[]
  /** Average effective Aura Effect % derived from tree, ascendancy, masteries, gear, clusters & Generosity. */
  auraEffect: number
  auraEffectBreakdown: BotAuraEffectBreakdown
  ascendancyBonuses: string[]
  build: { id: string; title: string; url: string; treeNodeCount: number }
  mtx: { id: string; title: string; author: string; theme: string; url: string; pieceCount: number }
  strength: number
  /** Derived 30-minute rental price in Divines (from strength & stage, never hardcoded). */
  priceDiv: number
}

/** Primary 50% reservation combat/defense/haste auras weigh 1.0; single purities and flat utility auras weigh 0.65. */
const SECONDARY_AURAS = new Set([
  'PurityOfFire', 'PurityOfIce', 'PurityOfLightning', 'Precision', 'Vitality', 'Clarity',
])

export function auraWeight(auraId: string): number {
  return SECONDARY_AURAS.has(auraId) ? 0.65 : 1.0
}

export const STAGE_PRICE_FACTOR: Record<BotStage, number> = {
  'Mid maps': 0.85,
  'Late maps': 1.0,
  'Endgame': 1.15,
}

/** Pricing constant: Divines per 30-min unit of weighted strength at Late maps (M=1.0). */
export const DIV_PER_STRENGTH = 0.055

/** Transparent strength score from actual derived aura levels, aura effects, and active LocalExile party ascendancies. */
export function botStrength(bot: Pick<BotBuildRecord, 'auras' | 'ascendancyBonuses'>): {
  aurasScore: number
  ascendancyScore: number
  total: number
} {
  let aurasScore = 0
  for (const a of bot.auras) {
    const levelFactor = Math.max(0.7, 1 + 0.04 * (a.effectiveLevel - 20))
    const effectFactor = 1 + a.totalAuraEffectPct / 100
    aurasScore += auraWeight(a.id) * levelFactor * effectFactor
  }
  const ascendancyScore = bot.ascendancyBonuses.reduce((s, b) => s + b.strengthWeight, 0)
  return {
    aurasScore: +aurasScore.toFixed(2),
    ascendancyScore: +ascendancyScore.toFixed(2),
    total: +(aurasScore + ascendancyScore).toFixed(2),
  }
}

/** Derived 30-minute rental price in Divines, rounded to 0.05 div (minimum 0.10 div). */
export function botPriceDiv(bot: Pick<BotBuildRecord, 'auras' | 'ascendancyBonuses' | 'stage'>): number {
  const { total } = botStrength(bot)
  const raw = DIV_PER_STRENGTH * total * (STAGE_PRICE_FACTOR[bot.stage] ?? 1)
  return Math.max(0.1, Math.round(raw * 20) / 20)
}

interface AuraBotsFile {
  source: string
  clientVersion: string
  generatedAt: string
  bots: BotBuildRecord[]
}

const raw = JSON.parse(readFileSync(join(DATA_DIR, 'aurabots.json'), 'utf8')) as AuraBotsFile
export const AURA_BOT_BUILDS: readonly BotBuildRecord[] = raw.bots
const buildById = new Map(raw.bots.map(b => [b.id, b]))

export const AURA_BOTS: AuraBot[] = raw.bots.map(b => {
  const strength = botStrength(b).total
  return {
    id: b.id,
    name: b.name,
    cls: b.cls,
    ascendancy: b.ascendancy,
    level: b.level,
    role: b.role,
    stage: b.stage,
    auras: b.auras.map(a => a.id),
    auraDetails: b.auras,
    auraEffect: b.auraEffectBreakdown.average,
    auraEffectBreakdown: b.auraEffectBreakdown,
    ascendancyBonuses: b.ascendancyBonuses.map(x => x.label),
    build: { id: b.build.id, title: b.build.title, url: b.build.url, treeNodeCount: b.build.treeNodeCount },
    mtx: { id: b.mtx.id, title: b.mtx.title, author: b.mtx.author, theme: b.mtx.theme, url: b.mtx.url, pieceCount: b.mtx.pieces.length },
    strength,
    priceDiv: botPriceDiv(b),
  }
})

/** Full build + equipment + tree + ascendancy + MTX payload sent to le-trade-bridge on rent. */
export function botBridgePayload(botId: string) {
  const b = buildById.get(botId)
  if (!b) return null
  return {
    name: b.name,
    class: b.cls,
    ascendancy: b.ascendancy,
    level: b.level,
    stage: b.stage,
    buildId: b.build.id,
    passives: b.passives,
    ascendancyNodes: b.ascendancyNodes,
    masteries: b.masteries.map(([node, effect]) => ({ node, effect })),
    equipment: b.equipment.map(e => ({
      slot: e.slot,
      spec: e.spec,
      ...(e.anointNodeId !== undefined ? { anointNodeId: e.anointNodeId } : {}),
      gemGroups: e.gemGroups.map(g => g.map(m => ({ name: m.name, level: m.level, quality: m.quality, isSupport: m.isSupport }))),
    })),
    jewels: b.jewels.map(j => ({
      socketNodeId: j.socketNodeId,
      ...(j.parentSocketNodeId !== undefined ? { parentSocketNodeId: j.parentSocketNodeId } : {}),
      isCluster: j.isCluster,
      spec: j.spec,
    })),
    auras: b.auras.map(a => ({ id: a.id, level: a.effectiveLevel, effectPct: a.totalAuraEffectPct })),
    mtx: b.mtx.pieces.map(p => ({ slot: p.slot, name: p.name, hash: p.hash, recordId: p.recordId })),
  }
}
