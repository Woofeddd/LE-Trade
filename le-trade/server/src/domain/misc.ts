// Non-equipment items LocalExile makes and drops (items/misc.json, scripts/import-misc.ts): corpses, embers, incubators,
// wombgifts, charms, charts, map fragments, Maven's invitations, memories, blueprints, logbooks, Chronicles, Inscribed
// Ultimatums, Sanctum research and relics. Each has a chaos price per league day (Faustus's exchange, poe.ninja Allflame,
// a Covens snapshot, or an estimate), so every one of them is priced. Listed on the trade site (generation.json miscShare),
// sold from the Merchant Tab, and made in game by the le-trade-bridge mod (SpecItems.cs, by the group's `kind`).
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { league } from './league.ts'
import type { Rng } from './rng.ts'
import type { Item, Phase } from './types.ts'

export interface MiscGroup { key: string; category: string; label: string; kind: string }
export interface MiscEntry {
  id: string; name: string; unique?: string; group: string; w: number; h: number; icon: string; ilvl: number
  src: 'exchange' | 'allflame' | 'covens' | 'estimate'
  /** Change points [day, chaos, day, chaos ...]. */
  price: number[]
}
interface MiscData { days: number; groups: MiscGroup[]; items: MiscEntry[]; blight: { blighted: number[][]; ravaged: number[][] } }

export const miscData = JSON.parse(readFileSync(join(DATA_DIR, 'items', 'misc.json'), 'utf8')) as MiscData
const groupByKey = new Map(miscData.groups.map(g => [g.key, g]))
export const miscGroup = (key: string) => groupByKey.get(key)
const byKey = new Map(miscData.items.map(e => [`${e.id}|${e.unique ?? ''}`, e]))
/** The entry of a game item: its base id, and a unique relic's name. */
export const miscEntry = (baseId: string, unique?: string | null) => byKey.get(`${baseId}|${unique ?? ''}`)
export const miscBaseIds = new Set(miscData.items.map(e => e.id))

/** The value of change points at a (fractional) league day: the last change at or before it. */
export function pointsAt(points: number[], day: number): number {
  let v = points[1] ?? 0
  for (let i = 0; i < points.length && points[i] <= day; i += 2) v = points[i + 1]
  return v
}

/** Chaos price of an entry on a league day, with the league's own roll of it (league.ts priceFactor). */
export const entryPrice = (e: MiscEntry, day: number) => pointsAt(e.price, day) * league().priceFactor(e.unique ?? e.name)

/** A misc item's price; null for an item that is not one. */
export function miscPrice(item: Item, day: number): number | null {
  const e = item.misc && miscEntry(item.misc.base, item.rarity === 'unique' ? item.name : undefined)
  return e ? entryPrice(e, day) : null
}

/** The LE.trade Item of an entry. */
export function miscItem(e: MiscEntry, id: string = randomUUID(), ilvl = e.ilvl): Item {
  const g = groupByKey.get(e.group)!
  const rarity = e.unique ? 'unique' : g.kind === 'magic' ? 'magic' : 'normal'
  return { id, name: e.unique ?? e.name, baseType: e.name, slot: 'misc', rarity, category: g.category, class: g.label,
    ilvl, w: e.w, h: e.h, meta: false, icon: e.icon, misc: { group: e.group, base: e.id } }
}

/** A listed misc item: a group at random, then within it the cheap ones more often (weight 1 / sqrt(price)). */
export function generateMisc(rng: Rng, phase: Phase): Item | null {
  const g = rng.pick(miscData.groups)
  const e = rng.weighted(miscData.items.filter(x => x.group === g.key), x => 1 / Math.sqrt(Math.max(1, entryPrice(x, phase.leagueDay))))
  return e ? miscItem(e) : null
}

/** A Blighted (or Blight-ravaged) map's price at a tier (1-16) on a league day; null without data. */
export function blightedMapPrice(tier: number, ravaged: boolean, day: number): number | null {
  const p = (ravaged ? miscData.blight.ravaged : miscData.blight.blighted)[Math.min(16, Math.max(1, tier)) - 1]
  return p ? pointsAt(p, day) : null
}
