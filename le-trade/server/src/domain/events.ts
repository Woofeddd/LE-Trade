// Market events (events.json): news that moves part of the market for a while — a streamer's build spikes a unique, a
// nerf crashes one, a farming strategy floods one, a meta shift makes gear of one kind sell. An event's effect rises to
// its peak and fades back; Fair Value (Market.fairValue), buyer demand (buyers.ts demand hook) and supply (Market's
// restock) read it. Events are kept with the market (meta table) so a restart goes on with them.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { catalogUniques } from './catalog.ts'
import { ninja, seriesAt, uniquesAt } from './ninja.ts'
import { itemTags } from './agents/tags.ts'
import type { Rng } from './rng.ts'
import type { Item } from './types.ts'

interface KindDef {
  label: string; weight: number; target: 'unique' | 'gem' | 'tag'; minChaos?: number; maxChaos?: number; tags?: string[]
  hours: [number, number]; priceFactor: [number, number]; demandFactor: [number, number]; supplyFactor: number; headlines: string[]
}
interface EventTable { enabled: boolean; meanHoursBetween: number; maxActive: number; riseShare: number; kinds: Record<string, KindDef> }
export const eventTable = JSON.parse(readFileSync(join(DATA_DIR, 'events.json'), 'utf8')) as EventTable

export interface MarketEvent {
  id: string; kind: string; label: string; headline: string
  target: { type: 'unique' | 'gem' | 'tag'; name: string; base?: string }
  start: number; end: number
  /** At the peak: Fair Value, buyer demand and listed supply factors. */
  price: number; demand: number; supply: number
}
export interface EventState { events: MarketEvent[]; nextAt: number }

const HOUR = 3_600_000

export class MarketEvents {
  state: EventState
  constructor(state?: EventState) { this.state = state ?? { events: [], nextAt: 0 } }

  /** Active ones now (and the last few that ended, for the news list). */
  active(now: number): MarketEvent[] { return this.state.events.filter(e => e.start <= now && e.end > now) }
  recent(now: number, hours = 48): MarketEvent[] { return this.state.events.filter(e => e.end > now - hours * HOUR).sort((a, b) => b.start - a.start) }

  /** How far into its effect an event is: 0 before and after, 1 at the peak; rises over riseShare, then fades. */
  private strength(e: MarketEvent, now: number): number {
    if (now <= e.start || now >= e.end) return 0
    const t = (now - e.start) / (e.end - e.start), rise = Math.max(0.01, eventTable.riseShare)
    return t < rise ? t / rise : 1 - (t - rise) / (1 - rise)
  }
  /** A factor at an event's strength: log-linear from 1 to its peak. */
  private at(peak: number, s: number): number { return Math.exp(Math.log(peak) * s) }

  private matches(e: MarketEvent, item: Item): boolean {
    if (e.target.type === 'unique') return item.rarity === 'unique' && item.name.replace(/^Foulborn /, '') === e.target.name
    if (e.target.type === 'gem') return item.rarity === 'gem' && item.name === e.target.name
    return item.rarity === 'rare' && itemTags(item).mods.some(m => m.includes(e.target.name))
  }

  private factor(item: Item, now: number, pick: (e: MarketEvent) => number): number {
    if (!this.state.events.length) return 1
    let f = 1
    for (const e of this.state.events) {
      const s = this.strength(e, now)
      if (s > 0 && this.matches(e, item)) f *= this.at(pick(e), s)
    }
    return f
  }
  priceFactor(item: Item, now: number): number { return this.factor(item, now, e => e.price) }
  demandFactor(item: Item, now: number): number { return this.factor(item, now, e => e.demand) }

  /** The events whose extra supply is due: each with how many listings of its target an ordinary restock adds now. */
  floods(now: number): { e: MarketEvent; extra: number }[] {
    return this.state.events.filter(e => e.supply > 1).map(e => ({ e, extra: this.at(e.supply, this.strength(e, now)) - 1 })).filter(x => x.extra > 0.01)
  }

  /** Starts a new event when one is due; returns it. `day`: the league day (prices of the targets). */
  maybeStart(rng: Rng, now: number, day: number, force?: string): MarketEvent | null {
    if (!eventTable.enabled && !force) return null
    this.state.events = this.state.events.filter(e => e.end > now - 72 * HOUR)
    if (!force) {
      if (this.state.nextAt === 0) this.state.nextAt = now + rng.exp(eventTable.meanHoursBetween) * HOUR
      if (now < this.state.nextAt) return null
      this.state.nextAt = now + rng.exp(eventTable.meanHoursBetween) * HOUR
      if (this.active(now).length >= eventTable.maxActive) return null
    }
    const kinds = Object.entries(eventTable.kinds)
    const chosen = force ? kinds.find(([k]) => k === force) : rng.weighted(kinds, ([, k]) => k.weight)
    if (!chosen) return null
    const [kind, def] = chosen
    const busy = new Set(this.active(now).map(e => e.target.name))
    const target = pickTarget(rng, def, day, busy)
    if (!target) return null
    const between = (r: [number, number]) => r[0] + (r[1] - r[0]) * rng.next()
    const label = target.type === 'tag' ? tagLabel(target.name) : target.name
    const e: MarketEvent = {
      id: `${now.toString(36)}-${Math.floor(rng.next() * 1e6).toString(36)}`, kind, label: def.label,
      headline: rng.pick(def.headlines).replaceAll('{name}', label), target,
      start: now, end: now + between(def.hours) * HOUR,
      price: between(def.priceFactor), demand: between(def.demandFactor), supply: def.supplyFactor,
    }
    this.state.events.push(e)
    return e
  }
}

const TAG_LABELS: Record<string, string> = { energy_shield: 'Energy shield', caster: 'Spell caster', attack: 'Attack', critical: 'Critical strike', speed: 'Speed', life: 'Life-stacking' }
const tagLabel = (t: string) => TAG_LABELS[t] ?? t.charAt(0).toUpperCase() + t.slice(1).replaceAll('_', ' ')

function pickTarget(rng: Rng, def: KindDef, day: number, busy: Set<string>): MarketEvent['target'] | null {
  if (def.target === 'tag') {
    const tags = (def.tags ?? []).filter(t => !busy.has(t))
    return tags.length ? { type: 'tag', name: rng.pick(tags) } : null
  }
  const lo = def.minChaos ?? 0, hi = def.maxChaos ?? Infinity
  if (def.target === 'gem') {
    const names = [...new Set((ninja?.gems ?? []).filter(g => { const p = seriesAt(g.prices, day); return p != null && p >= lo && p <= hi }).map(g => g.name))].filter(n => !busy.has(n))
    return names.length ? { type: 'gem', name: rng.pick(names) } : null
  }
  // Uniques the Item Catalog has (so copies can be listed), priced at this day; dearer ones a little more often.
  const known = new Set(catalogUniques.map(u => u.name))
  const options = uniquesAt(day).filter(x => x.price >= lo && x.price <= hi && known.has(x.u.name) && !busy.has(x.u.name))
  const o = rng.weighted(options, x => Math.pow(x.price, 0.3))
  return o ? { type: 'unique', name: o.u.name, base: o.u.base } : null
}
