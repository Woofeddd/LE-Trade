// Any league day as a League Phase (dev / tests): the named phases of phases.json are anchors at their leagueDay; a day
// between two of them gets every number interpolated linearly (ilvls rounded, category maps key by key, default 1).
// Outside the anchors the first / last phase holds. Range lookups keyed by phase (uniqueRangesDiv) use the phase before.
import { phaseTable } from './data.ts'
import type { Phase } from './types.ts'

const anchors = () => [...phaseTable.phases].sort((a, b) => a.leagueDay - b.leagueDay)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
function lerpMap(a: Record<string, number> | undefined, b: Record<string, number> | undefined, t: number): Record<string, number> | undefined {
  if (!a && !b) return undefined
  const out: Record<string, number> = {}
  for (const k of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) out[k] = lerp(a?.[k] ?? 1, b?.[k] ?? 1, t)
  return out
}

/** "day:12", "12" or a phase id -> the phase, or undefined if neither. */
export function resolvePhase(id: string | number): Phase | undefined {
  const named = typeof id === 'string' ? phaseTable.phases.find(p => p.id === id) : undefined
  if (named) return named
  const day = Number(typeof id === 'string' ? id.replace(/^day:?/i, '') : id)
  return Number.isFinite(day) && day > 0 ? phaseAt(day) : undefined
}

/** The League Phase at a (fractional) league day. */
export function phaseAt(day: number): Phase {
  const a = anchors()
  let lo = a[0], hi = a[a.length - 1]
  for (let i = 0; i < a.length; i++) { if (a[i].leagueDay <= day) lo = a[i]; if (a[i].leagueDay >= day) { hi = a[i]; break } }
  if (day >= hi.leagueDay) lo = hi
  const t = hi.leagueDay === lo.leagueDay ? 0 : (day - lo.leagueDay) / (hi.leagueDay - lo.leagueDay)
  const p: Phase = { ...lo }
  for (const k of Object.keys(lo) as (keyof Phase)[]) {
    const x = lo[k], y = hi[k]
    if (typeof x === 'number' && typeof y === 'number') (p as any)[k] = lerp(x, y, t)
  }
  p.minIlvl = Math.round(p.minIlvl); p.maxIlvl = Math.round(p.maxIlvl); p.stockSize = Math.round(p.stockSize)
  p.categoryPriceScale = lerpMap(lo.categoryPriceScale, hi.categoryPriceScale, t)
  p.categorySupply = lerpMap(lo.categorySupply, hi.categorySupply, t)
  const d = Math.round(day * 100) / 100
  return { ...p, id: `day:${d}`, label: `Day ${d}`, leagueDay: day, rangeId: lo.id }
}
