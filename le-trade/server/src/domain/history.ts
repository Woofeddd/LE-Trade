// Price history: what sold for how much, per item kind and hour (the sales of every kind: simulated buyers, Listings,
// Profiles, the game). Kept in the database beside the market, a week by default (LE_HISTORY_DAYS).
import type { DatabaseSync } from 'node:sqlite'
import type { Item } from './types.ts'

const HOUR = 3_600_000

/** The kinds an item's sales count in: a unique or gem by name, a rare by its base and its item class. */
export function historyKeys(item: Item): string[] {
  const name = item.name.replace(/^Foulborn /, '')
  if (item.rarity === 'unique') return [`unique:${name}`]
  if (item.rarity === 'gem') return [`gem:${item.name}`]
  if (item.rarity === 'normal' || item.rarity === 'magic') return [`base:${item.baseType}`]
  return [`rare:${item.baseType}`, ...(item.class ? [`class:${item.class}`] : [])]
}
/** The key the site shows for an item (its first). */
export const historyKey = (item: Item) => historyKeys(item)[0]
export function historyLabel(key: string): string {
  const [kind, ...rest] = key.split(':'), name = rest.join(':')
  return kind === 'rare' ? `Rare ${name}` : kind === 'class' ? `Rare ${/s$/.test(name) ? name : `${name}s`}` : kind === 'base' ? `${name} (base)` : name
}

export interface HistoryPoint { t: number; n: number; avg: number; min: number; max: number }

export class PriceHistory {
  private keepDays = Math.max(1, Number(process.env.LE_HISTORY_DAYS ?? 7) || 7)
  private lastPrune = 0
  constructor(private db: DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS price_history (key TEXT NOT NULL, hour INTEGER NOT NULL, n INTEGER NOT NULL, sum REAL NOT NULL, min REAL NOT NULL, max REAL NOT NULL, PRIMARY KEY (key, hour))')
  }

  record(item: Item, priceChaos: number, at = Date.now()): void {
    if (!(priceChaos > 0)) return
    const hour = Math.floor(at / HOUR)
    const up = this.db.prepare(`INSERT INTO price_history (key, hour, n, sum, min, max) VALUES (?, ?, 1, ?, ?, ?)
      ON CONFLICT(key, hour) DO UPDATE SET n = n + 1, sum = sum + excluded.sum, min = MIN(min, excluded.min), max = MAX(max, excluded.max)`)
    for (const k of historyKeys(item)) up.run(k, hour, priceChaos, priceChaos, priceChaos)
    if (at - this.lastPrune > 6 * HOUR) {
      this.lastPrune = at
      this.db.prepare('DELETE FROM price_history WHERE hour < ?').run(hour - this.keepDays * 24)
    }
  }

  /** Forgets every point (a new league). */
  clear(): void { this.db.exec('DELETE FROM price_history') }

  /** Hourly points of a key over the last `hours`, oldest first. */
  series(key: string, hours = 168, now = Date.now()): HistoryPoint[] {
    const from = Math.floor(now / HOUR) - hours
    const rows = this.db.prepare('SELECT hour, n, sum, min, max FROM price_history WHERE key = ? AND hour >= ? ORDER BY hour').all(key, from) as
      { hour: number; n: number; sum: number; min: number; max: number }[]
    return rows.map(r => ({ t: r.hour * HOUR, n: r.n, avg: Math.round(r.sum / r.n * 10) / 10, min: r.min, max: r.max }))
  }
}
