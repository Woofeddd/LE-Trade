// The Services tab's data (server/src/api/services.ts) and its actions; carried out in game by the le-trade-bridge mod.
import { api } from '../../shared/api'
import { session, toast } from '../../shared/session'
import { trServiceError } from '../../i18n/server'

export interface WantedMod { trade: string; text: string; min: number }
export interface Candidate { itemId: number; name: string; where: string }
export type JobStatus = 'accepted' | 'done' | 'failed' | null
export type BotRole = 'damage' | 'defense' | 'utility' | 'link' | 'curse' | 'mf'
export interface BotSupportGem { id: string; name: string; slot: string; gemLevel: number; quality: number }
export interface BotAuraDetail {
  id: string; name: string; slot: string; gemLevel: number; effectiveLevel: number; quality: number
  supportEffectPct: number; perAuraEffectPct: number; totalAuraEffectPct: number
}
export interface BotAuraEffectBreakdown {
  tree: number; ascendancy: number; anoint: number; mastery: number; gear: number; clusters: number
  allyBase: number; base: number; average: number
}
export interface Bot {
  id: string; name: string; cls: string; ascendancy: string; level: number; role: BotRole; stage: string
  auras: string[]; auraDetails: BotAuraDetail[]
  links: BotSupportGem[]; curses: BotSupportGem[]; mf: { iir: number; iiq: number }
  auraEffect: number; auraEffectBreakdown: BotAuraEffectBreakdown
  ascendancyBonuses: string[]
  build: { id: string; title: string; url: string; treeNodeCount: number }
  mtx: { id: string; title: string; author: string; theme: string; url: string; pieceCount: number }
  strength: number; priceDiv: number; priceChaos: number
}
export interface Wanted { id: string; buyer: string; slot: string; base?: string; mods: WantedMod[]; payChaos: number; expiresAt: number; candidates: Candidate[] }
export interface Bulk { id: string; buyer: string; what: string; amount: number; eachChaos: number; marketEachChaos: number; expiresAt: number; have: number }
export interface Craft { id: string; client: string; slot: string; base: string; ilvl: number; mods: WantedMod[]; rewardChaos: number; minutes: number; expiresAt: number; status: JobStatus; due: number | null; candidates: Candidate[] }
export interface Boss { id: string; client: string; boss: string; key: string; keyChaos: number; rewardChaos: number; expiresAt: number; status: JobStatus; due: number | null; note: string | null }
export interface Svc {
  character: string; divineChaos: number; maxBots: number; botMinutes: number; maxBossJobs: number
  bots: Bot[]; myBots: { botId: string; name: string; until: number }[]
  wanted: Wanted[]; bulk: Bulk[]; crafts: Craft[]; bosses: Boss[]
  history: { id: string; kind: string; status: 'done' | 'failed'; at: number; note: string | null; job: { boss?: string; base?: string; slot?: string; what?: string } }[]
}

const url = (path: string) => `/api/le/profiles/${encodeURIComponent(session.profile)}/services${path}`
export const load = () => api<Svc>('GET', url(''))

/** Runs an action; toasts its message or its error. True when it went through. */
export async function act(path: string, body: unknown = {}): Promise<boolean> {
  try {
    const r = await api<{ message?: string }>('POST', url(path), body)
    if (r.message) toast(r.message, 'success', 5000)
    return true
  } catch (e) {
    toast(trServiceError((e as Error).message), 'error', 6000)
    return false
  }
}

export const minutesLeft = (t: number) => Math.max(0, Math.ceil((t - Date.now()) / 60_000))
/** "PurityOfElements" -> "Purity Of Elements". */
export const auraName = (id: string) => id.replace(/([a-z])([A-Z])/g, '$1 $2')
