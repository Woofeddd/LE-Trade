import type { DayCurve } from '../data.ts'

/** Value of a [day, value] curve at a league day: linear between points, flat outside. */
export function atDay(curve: DayCurve, day: number): number {
  if (!curve.length) return 0
  if (day <= curve[0][0]) return curve[0][1]
  for (let i = 1; i < curve.length; i++) if (day <= curve[i][0]) {
    const [d0, v0] = curve[i - 1], [d1, v1] = curve[i]
    return v0 + (v1 - v0) * (day - d0) / (d1 - d0)
  }
  return curve[curve.length - 1][1]
}
