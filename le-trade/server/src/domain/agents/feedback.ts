// Supply feedback, stage 2 of ADR 0008: what Buyer Types bought steers what the generator lists, damped like a cobweb
// market with smoothing. Cells are "slot:<slot>" and "<slot>|<mod tag>": generic strings, so Content Pack slots and tags
// join without code. Every cycle: demand (sales since the last cycle) is smoothed (EMA), supply (listed generated
// Offers) is counted; a cell's weight moves toward (relative demand / relative supply)^elasticity, at most maxStep per cycle.
// Weights multiply generation (slot, affix by tag); weight^scarcityExponent multiplies Fair Value. feedback.json.
import { feedbackTable, type FeedbackTable } from '../data.ts'
import type { CatalogMod } from '../catalog.ts'
import type { Item } from '../types.ts'
import { itemTags } from './tags.ts'

export interface FeedbackState {
  demand: Record<string, number>; supply: Record<string, number>; weight: Record<string, number>
  pending: Record<string, number>; lastCycle: number; cycles: number
  /** The weights before the last cycle: scarcity moves from these to `weight` over the next cycle (living market). */
  prev?: Record<string, number>
}

const clamp = (x: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, x))
const slotCell = (slot: string) => `slot:${slot}`
const tagCell = (slot: string, tag: string) => `${slot}|${tag}`

/** The cells an item counts in: its slot, and its slot with each of its mods' tags (each tag once). */
export function cellsOf(item: Item): string[] {
  if (item.rarity === 'unique' || item.rarity === 'gem') return [] // uniques and gems: own supply model (league.ts, poe.ninja)
  const t = itemTags(item), tags = new Set<string>()
  for (const m of t.mods) for (const x of m) tags.add(x)
  return [slotCell(item.slot), ...[...tags].map(x => tagCell(item.slot, x))]
}

export class SupplyFeedback {
  state: FeedbackState
  /** Bumped on every cycle so the generator can cache its weights. */
  version = 0
  constructor(public cfg: FeedbackTable = feedbackTable, state?: FeedbackState) {
    this.state = state ?? SupplyFeedback.empty(0)
  }
  static empty(now: number): FeedbackState { return { demand: {}, supply: {}, weight: {}, pending: {}, lastCycle: now, cycles: 0 } }
  reset(now = Date.now()): void { this.state = SupplyFeedback.empty(now); this.version++ }

  /** A simulated buyer bought this item. */
  recordSale(item: Item): void {
    if (!this.cfg.enabled) return
    for (const c of cellsOf(item)) this.state.pending[c] = (this.state.pending[c] ?? 0) + 1
  }

  /** Whether a cycle is due at `now`. */
  due(now: number): boolean { return this.cfg.enabled && now - this.state.lastCycle >= this.cfg.cycleMinutes * 60_000 }

  /** One cycle: `listed` are the generated Offers' items now on the market. */
  cycle(listed: Iterable<Item>, now: number): void {
    const s = this.state, { alpha } = this.cfg
    // What scarcity read until now (the blend at this moment), so the new weights take over without a jump.
    const prevWeights: Record<string, number> = {}
    for (const c of Object.keys(s.weight)) prevWeights[c] = this.weightAt(c, now) ?? s.weight[c]
    const supplyNow: Record<string, number> = {}
    for (const it of listed) for (const c of cellsOf(it)) supplyNow[c] = (supplyNow[c] ?? 0) + 1
    const cells = new Set([...Object.keys(supplyNow), ...Object.keys(s.pending), ...Object.keys(s.demand)])
    for (const c of cells) {
      const d = s.pending[c] ?? 0, n = supplyNow[c] ?? 0
      s.demand[c] = s.demand[c] === undefined ? d : alpha * d + (1 - alpha) * s.demand[c]
      s.supply[c] = n // supply is counted, not guessed: only demand (noisy sales) is smoothed
    }
    // Relative to the cell's group: slot cells against all slots, tag cells against the other tags of the same slot.
    const groups = new Map<string, string[]>()
    for (const c of cells) { const g = c.startsWith('slot:') ? 'slot' : c.slice(0, c.indexOf('|')); (groups.get(g) ?? groups.set(g, []).get(g)!).push(c) }
    for (const group of groups.values()) {
      const md = group.reduce((a, c) => a + s.demand[c], 0) / group.length
      const ms = group.reduce((a, c) => a + s.supply[c], 0) / group.length
      if (md <= 0 || ms <= 0) continue
      for (const c of group) {
        const relD = (s.demand[c] + this.cfg.minDemand) / (md + this.cfg.minDemand)
        const relS = (s.supply[c] + this.cfg.minDemand) / (ms + this.cfg.minDemand)
        const target = clamp(Math.pow(relD / relS, this.cfg.elasticity), this.cfg.weightClamp)
        const w = s.weight[c] ?? 1
        s.weight[c] = clamp(w * clamp(target / w, [1 - this.cfg.maxStep, 1 + this.cfg.maxStep]), this.cfg.weightClamp)
      }
    }
    s.pending = {}
    s.prev = prevWeights
    s.lastCycle = now
    s.cycles++
    this.version++
    this.affixCache.clear()
  }

  slotWeight(slot: string): number { return this.state.weight[slotCell(slot)] ?? 1 }

  private affixCache = new Map<string, number>()
  /** Generation weight of an affix on a slot: geometric mean of its tags' cell weights (1 if none known). */
  affixWeight(slot: string, def: CatalogMod): number {
    const key = slot + '|' + def.id
    let w = this.affixCache.get(key)
    if (w === undefined) {
      let log = 0, n = 0
      for (const t of def.tags) { const x = this.state.weight[tagCell(slot, t)]; if (x !== undefined) { log += Math.log(x); n++ } }
      w = n ? Math.exp(log / n) : 1
      this.affixCache.set(key, w)
    }
    return w
  }

  /** Scarcity factor on Fair Value: (slot weight x mean tag weight)^scarcityExponent, clamped. */
  /** A cell's weight at `now`, for Fair Value: log-linear from the weight before the last cycle to the new one over one
   *  cycle, so oversupply lowers prices gradually instead of in a step every cycleMinutes. */
  weightAt(cell: string, now?: number): number | undefined {
    const w = this.state.weight[cell]
    const p = this.state.prev?.[cell] ?? (w === undefined ? undefined : 1)
    if (w === undefined || p === undefined || now === undefined) return w
    const t = Math.min(1, Math.max(0, (now - this.state.lastCycle) / (this.cfg.cycleMinutes * 60_000)))
    return Math.exp(Math.log(p) + (Math.log(w) - Math.log(p)) * t)
  }

  scarcity(item: Item, now?: number): number {
    const cells = cellsOf(item)
    if (!cells.length) return 1
    let log = 0, n = 0
    for (const c of cells.slice(1)) { const x = this.weightAt(c, now); if (x !== undefined) { log += Math.log(x); n++ } }
    const w = (this.weightAt(cells[0], now) ?? 1) * (n ? Math.exp(log / n) : 1)
    return clamp(Math.pow(w, this.cfg.scarcityExponent), this.cfg.scarcityClamp)
  }
}
