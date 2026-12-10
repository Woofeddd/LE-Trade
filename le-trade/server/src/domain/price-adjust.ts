// Manual price factors (the in-game price menu, LECE): per item group (category prefix, e.g. "armour" or
// "armour.helmet", longest match wins) and per item name. They multiply the Fair Value, so new listings and repricing follow.
import { categoryFactor } from './valuation.ts'
import type { Item } from './types.ts'

export interface PriceAdjust { groups: Record<string, number>; items: Record<string, number> }

let current: PriceAdjust = { groups: {}, items: {} }

export function priceAdjust(): PriceAdjust { return current }
export function setPriceAdjust(a: PriceAdjust): void { current = a }

/** The factor for this item: its name's (else its base's) times its group's (1 when none is set). */
export function adjustFactor(item: Item): number {
  const own = current.items[item.name.replace(/^Foulborn /, '')] ?? current.items[item.baseType] ?? 1
  return own * categoryFactor(current.groups, item.category)
}

/** Validates a factor table from outside (the API): finite factors in [0.05, 20], at most 2000 entries; null when bad. */
export function parsePriceAdjust(x: unknown): PriceAdjust | null {
  const table = (t: unknown): Record<string, number> | null => {
    if (t == null) return {}
    if (typeof t !== 'object' || Array.isArray(t)) return null
    const e = Object.entries(t as Record<string, unknown>)
    if (e.length > 2000) return null
    const out: Record<string, number> = {}
    for (const [k, v] of e) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0.05 || v > 20 || !k || k.length > 200) return null
      if (v !== 1) out[k] = v
    }
    return out
  }
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null
  const g = table((x as any).groups), i = table((x as any).items)
  return g && i ? { groups: g, items: i } : null
}
