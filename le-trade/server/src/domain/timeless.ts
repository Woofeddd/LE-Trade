// Timeless (Legion) jewels: what a jewel does to the passives in its radius, so LE.trade can price it by its effect.
// A port of LocalExile's TimelessJewelEngine.cs (the rules and TinyMT32 RNG reverse engineered by Vilsol/timeless-jewels),
// on the 3.29 client's tables from items/timeless.json (scripts/import-timeless.ts). Checked node by node against
// LocalExile's own engine (scripts/check-timeless.ts).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import { renderStats, type Desc } from './catalog.ts'

interface Skill { id: string; name: string; version: number; types: number[]; stats: string[]; min: number[]; max: number[]; weight: number; conqueror: number; conquerorVersion: number; randomMin: number; randomMax: number }
interface Addition { id: string; version: number; types: number[]; stats: string[]; min: number[]; max: number[]; weight: number }
interface Version { replaceSmallAttribute: boolean; replaceSmallNormal: boolean; minAddSmallAttribute: number; maxAddSmallAttribute: number; minAddSmallNormal: number; maxAddSmallNormal: number; minAddNotable: number; maxAddNotable: number; notableWeight: number }
export interface TimelessNode { name: string; type: number; stats: [string, number][]; x: number; y: number }
export interface TimelessJewelDef { name: string; version: number; faction: string; minSeed: number; maxSeed: number; displayMultiplier: number; conquerors: { name: string; index: number; version: number }[] }

const T = JSON.parse(readFileSync(join(DATA_DIR, 'items', 'timeless.json'), 'utf8')) as {
  radius: number; jewels: TimelessJewelDef[]; versions: Record<string, Version>; skills: Skill[]; additions: Addition[]
  nodes: Record<string, TimelessNode>; sockets: Record<string, { x: number; y: number }>; descs: Desc[]
}
export const timelessJewels = T.jewels
export const timelessNodes = T.nodes
export const timelessByName = new Map(T.jewels.map(j => [j.name, j]))
/** In-game lines of passive / alternate stats (the client's passive and general stat descriptions). */
export const timelessText = (stats: [string, number][]) => renderStats(stats, T.descs)
/** The keystones and notables in a socket's radius, nearest first: how a player tells sockets apart. */
export function socketLandmarks(socket: number, n = 3): string[] {
  const c = T.sockets[socket]
  if (!c) return []
  return nodesNear(socket).map(id => T.nodes[id]).filter(x => x.type >= 3).map(x => [x.name, (x.x - c.x) ** 2 + (x.y - c.y) ** 2] as const).sort((a, b) => a[1] - b[1]).slice(0, n).map(x => x[0])
}

const byType = <X extends { version: number; types: number[] }>(rows: X[]) => {
  const m = new Map<string, X[]>()
  for (const r of rows) for (const t of r.types) { const k = `${r.version}|${t}`; if (!m.has(k)) m.set(k, []); m.get(k)!.push(r) }
  return m
}
const skillsBy = byType(T.skills), additionsBy = byType(T.additions)
const keystones = new Map<string, Skill>()
for (const s of T.skills) if (s.types.includes(4)) { const k = `${s.version}|${s.conqueror}|${s.conquerorVersion}`; if (!keystones.has(k)) keystones.set(k, s) }

// ---- TinyMT32 as the client seeds it (graph id, then the jewel's seed); all arithmetic is unsigned 32-bit ----
const u = (x: number) => x >>> 0
class TinyMt32 {
  s = [0x40336050, 0xCFA3723C, 0x3CAC5F6F, 0x3793FDFF]
  constructor(graphId: number, seed: number) {
    const s = this.s
    const alpha = (v: number) => u(Math.imul(u(v ^ (v >>> 27)), 0x19660D))
    const bravo = (v: number) => u(Math.imul(u(v ^ (v >>> 27)), 0x5D588B65))
    let i = 1
    for (let k = 0; k < 2; k++) {
      let r = alpha(u(s[i % 4] ^ s[(i + 1) % 4] ^ s[(i + 3) % 4]))
      s[(i + 1) % 4] = u(s[(i + 1) % 4] + r)
      r = u(r + (k === 0 ? graphId : seed) + i)
      s[(i + 2) % 4] = u(s[(i + 2) % 4] + r)
      s[i % 4] = r
      i = (i + 1) % 4
    }
    for (let k = 0; k < 5; k++) {
      let r = alpha(u(s[i % 4] ^ s[(i + 1) % 4] ^ s[(i + 3) % 4]))
      s[(i + 1) % 4] = u(s[(i + 1) % 4] + r)
      r = u(r + i)
      s[(i + 2) % 4] = u(s[(i + 2) % 4] + r)
      s[i % 4] = r
      i = (i + 1) % 4
    }
    for (let k = 0; k < 4; k++) {
      let r = bravo(u(s[i % 4] + s[(i + 1) % 4] + s[(i + 3) % 4]))
      s[(i + 1) % 4] = u(s[(i + 1) % 4] ^ r)
      r = u(r - i)
      s[(i + 2) % 4] = u(s[(i + 2) % 4] ^ r)
      s[i % 4] = r
      i = (i + 1) % 4
    }
    for (let k = 0; k < 8; k++) this.next()
  }
  next() {
    const s = this.s
    let a = s[3]
    let b = u(u(u(s[0] & 0x7FFFFFFF) ^ s[1]) ^ s[2])
    a = u(a ^ u(a << 1))
    b = u(b ^ u((b >>> 1) ^ a))
    s[0] = s[1]
    s[1] = s[2]
    s[2] = u(a ^ u(b << 10))
    s[3] = b
    const m = u(-(b & 1))
    s[1] = u(s[1] ^ (m & 0x8F7011EE))
    s[2] = u(s[2] ^ (m & 0xFC78FF1F))
  }
  uint() {
    this.next()
    const s = this.s
    const b = u(s[0] + (s[2] >>> 8))
    const a = u(s[3] ^ b)
    return u(a ^ (u(-(b & 1)) & 0x3793FDFF))
  }
  single(exclusiveMax: number) { return exclusiveMax === 0 ? 0 : this.uint() % u(exclusiveMax) }
  range(min: number, max: number) {
    const a = u(min + 0x80000000), b = u(max + 0x80000000)
    return u(this.single(u(b - a + 1)) + a + 0x80000000)
  }
}

export interface Alternate { replaces: boolean; name: string; stats: [string, number][] }
export interface TimelessSpec { version: number; seed: number; conqueror: number; conquerorVersion: number }

const rollStats = (rng: TinyMt32, keys: string[], min: number[], max: number[], limit: number): [string, number][] => {
  const out: [string, number][] = []
  const n = Math.min(keys.length, min.length, max.length, limit)
  for (let i = 0; i < n; i++) out.push([keys[i], max[i] > min[i] ? rng.range(min[i], max[i]) | 0 : min[i]])
  return out
}
function pickAddition(rng: TinyMt32, version: number, type: number): Addition | null {
  const c = additionsBy.get(`${version}|${type}`)
  if (!c?.length) return null
  let total = 0
  for (const x of c) total = u(total + x.weight)
  if (total === 0) return null
  let roll = rng.single(total)
  for (const x of c) { if (u(x.weight) > roll) return x; roll = u(roll - x.weight) }
  return null
}
function rollAdditions(rng: TinyMt32, version: number, type: number, min: number, max: number): [string, number][] {
  const count = max > min ? rng.range(min, max) : min
  const out: [string, number][] = []
  for (let i = 0; i < count; i++) {
    let a: Addition | null = null
    for (let t = 0; t < 64 && !a; t++) a = pickAddition(rng, version, type)
    if (!a) break
    out.push(...rollStats(rng, a.stats, a.min, a.max, 2))
  }
  return out
}
const additionRange = (v: Version, type: number): [number, number] =>
  type === 1 ? [v.minAddSmallAttribute, v.maxAddSmallAttribute] : type === 3 ? [v.minAddNotable, v.maxAddNotable] : [v.minAddSmallNormal, v.maxAddSmallNormal]

/** The alternate version of a passive under this jewel, or null when the jewel leaves it alone. */
export function alternateOf(graphId: number, node: { type: number }, spec: TimelessSpec): Alternate | null {
  const v = T.versions[spec.version]
  if (!v) return null
  const type = node.type
  if (type === 4) {
    const k = keystones.get(`${spec.version}|${spec.conqueror}|${spec.conquerorVersion}`) ?? keystones.get(`${spec.version}|${spec.conqueror}|0`)
    if (!k?.stats.length) return null
    return { replaces: true, name: k.name, stats: [[k.stats[0], k.min[0]]] }
  }
  const replace = type === 3 ? v.notableWeight >= 100 || (v.notableWeight > 0 && new TinyMt32(graphId, spec.seed).range(0, 100) < v.notableWeight)
    : type === 1 ? v.replaceSmallAttribute : v.replaceSmallNormal
  const rng = new TinyMt32(graphId, spec.seed)
  if (type === 3) rng.range(0, 100) // notable pre-roll
  const [min, max] = additionRange(v, type)
  if (!replace) return { replaces: false, name: '', stats: rollAdditions(rng, spec.version, type, min, max) }
  const c = skillsBy.get(`${spec.version}|${type}`)
  if (!c?.length) return null
  let picked: Skill | null = null, cum = 0
  for (const x of c) { cum = u(cum + x.weight); if (cum > 0 && rng.single(cum) < u(x.weight)) picked = x }
  if (!picked) return null
  const stats = rollStats(rng, picked.stats, picked.min, picked.max, 4)
  stats.push(...rollAdditions(rng, spec.version, type, min + picked.randomMin, max + picked.randomMax))
  return { replaces: true, name: picked.name, stats }
}

/** Conquerable passives within the jewel radius of a socket (the client: distance squared <= radius squared). */
const inRadius = new Map<number, number[]>()
export function nodesNear(socket: number): number[] {
  const hit = inRadius.get(socket)
  if (hit) return hit
  const c = T.sockets[socket]
  const r2 = T.radius * T.radius
  const ids = c ? Object.entries(T.nodes).filter(([, n]) => (n.x - c.x) ** 2 + (n.y - c.y) ** 2 <= r2).map(([id]) => Number(id)) : []
  inRadius.set(socket, ids)
  return ids
}

/** Everything a jewel does when socketed here: each conquered passive and its alternate. */
export function effectsAt(socket: number, spec: TimelessSpec): { node: number; original: TimelessNode; alt: Alternate }[] {
  const out: { node: number; original: TimelessNode; alt: Alternate }[] = []
  for (const id of nodesNear(socket)) { const n = T.nodes[id]; const alt = alternateOf(id, n, spec); if (alt) out.push({ node: id, original: n, alt }) }
  return out
}

/** Non-keystone stat totals a seed gives on these passives: a replaced passive loses its own stats (they count
 *  against the seed); the keystone depends on the conqueror only. */
export function timelessTotals(nodes: number[], spec: TimelessSpec): Map<string, number> {
  const t = new Map<string, number>()
  for (const id of nodes) {
    const n = T.nodes[id]
    if (!n || n.type === 4) continue
    const a = alternateOf(id, n, spec)
    if (!a) continue
    if (a.replaces) for (const [s, v] of n.stats) t.set(s, (t.get(s) ?? 0) - v)
    for (const [s, v] of a.stats) t.set(s, (t.get(s) ?? 0) + v)
  }
  return t
}

// ---- Value: how this seed compares, on each scraped build's passives, with random seeds (timeless-demand.json) ----
interface DemandProfile { socket: number; nodes: number[]; q: number[]; chosen: number; chosenPct: number }
interface JewelDemand { builds: number; conquerors: Record<string, number>; weights: Record<string, number>; scale: Record<string, number>; profiles: DemandProfile[] }
const D = JSON.parse(readFileSync(join(DATA_DIR, 'timeless-demand.json'), 'utf8')) as { samples: number; quantiles: number[]; jewels: Record<string, JewelDemand> }

/** The jewel's spec from its mod (values: tree version, seed, conqueror index, radius, ...), or null. */
export function timelessSpecOf(item: { name: string; mods?: { id: string; values: number[] }[] }): (TimelessSpec & { jewel: TimelessJewelDef; conquerorName: string }) | null {
  const jewel = timelessByName.get(item.name)
  const m = item.mods?.find(x => x.id.startsWith('UniqueJewelAlternateTreeInRadius'))
  if (!jewel || !m) return null
  const c = jewel.conquerors.find(x => x.index === m.values[2]) ?? jewel.conquerors[0]
  return { version: jewel.version, seed: m.values[1], conqueror: c.index, conquerorVersion: c.version, jewel, conquerorName: c.name }
}

/** Where a fit sits among the random seeds' fits on this profile (quantile points; above the best sample: 1 - 0.5/n). */
function percentileOf(fit: number, p: DemandProfile): number {
  const Q = D.quantiles
  if (fit <= p.q[0]) return Q[0] * (p.q[0] > 0 ? Math.max(0, fit) / p.q[0] : 0)
  for (let i = 1; i < Q.length; i++) if (fit <= p.q[i]) return Q[i - 1] + (Q[i] - Q[i - 1]) * (fit - p.q[i - 1]) / Math.max(1e-9, p.q[i] - p.q[i - 1])
  return 1 - 0.5 / D.samples
}

export interface JewelDemandScored extends JewelDemand { seedMatters: boolean; scoreQ?: number[] }

/** How well a seed fits the scraped builds: the sum over their profiles of -log10(1 - percentile among random seeds on
 *  the build's own passives). Also the best profile and how many profiles rank it in their top 5%. */
export function seedScore(spec: TimelessSpec, d: JewelDemand): { score: number; buyers: number; best: { socket: number; percentile: number; nodes: number[] } | null } {
  let score = 0, buyers = 0
  let best: { socket: number; percentile: number; nodes: number[] } | null = null
  for (const p of d.profiles) {
    let fit = 0
    for (const [s, v] of timelessTotals(p.nodes, spec)) if (d.weights[s]) fit += d.weights[s] * v / d.scale[s]
    const pct = percentileOf(fit, p)
    if (!best || pct > best.percentile) best = { socket: p.socket, percentile: +pct.toFixed(4), nodes: p.nodes }
    if (pct >= 0.95) buyers++
    score += -Math.log10(Math.max(1e-6, 1 - pct))
  }
  return { score, buyers, best }
}
export const SCORE_Q = [0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.98, 0.99, 0.995, 0.998, 0.999]

export interface TimelessValue {
  factor: number; seedFactor: number; conquerorFactor: number; conquerorShare: number
  /** Where the seed's score sits among random seeds (timeless-demand.json scoreQ); builds ranking it top 5%; the best one. */
  seedPercentile: number | null; buyers: number; builds: number; best: { socket: number; percentile: number; nodes: number[] } | null
}

/** Factor on the jewel's typical poe.ninja price. Seed: its score's percentile among random seeds, t = -log10(1 - p):
 *  up to the top 10% x1, top 1% x sqrt(M), top 0.1% xM. Only for jewels whose builds pick seeds (chosen seeds beat
 *  random ones on their passives): Militant Faith is bought for its conqueror. Conqueror: (share of builds x
 *  conquerors)^0.5 within [lo, hi]. */
export function timelessValue(item: { name: string; mods?: { id: string; values: number[] }[] }, cfg: { maxSeedMult?: number; conqueror?: [number, number] } = {}): TimelessValue | null {
  const spec = timelessSpecOf(item)
  if (!spec) return null
  const d = D.jewels[spec.jewel.name] as JewelDemandScored | undefined
  const M = cfg.maxSeedMult ?? 30, [lo, hi] = cfg.conqueror ?? [0.5, 1.6]
  const total = d ? Object.values(d.conquerors).reduce((a, x) => a + x, 0) : 0
  // Under 20 builds the split says nothing: every conqueror counts the same.
  const share = total >= 20 ? (d!.conquerors[spec.conquerorName] ?? 0) / total : 1 / spec.jewel.conquerors.length
  const conquerorFactor = Math.min(hi, Math.max(lo, Math.sqrt(share * spec.jewel.conquerors.length)))
  if (!d?.seedMatters || !d.scoreQ) return { factor: +conquerorFactor.toFixed(3), seedFactor: 1, conquerorFactor: +conquerorFactor.toFixed(3), conquerorShare: +share.toFixed(3), seedPercentile: null, buyers: 0, builds: d?.builds ?? 0, best: null }
  const { score, buyers, best } = seedScore(spec, d)
  const Q = SCORE_Q, q = d.scoreQ
  let p = score <= q[0] ? 0.5 * score / Math.max(1e-9, q[0]) : 1 - 0.5 / 4000
  for (let i = 1; i < Q.length; i++) if (score > q[i - 1] && score <= q[i]) { p = Q[i - 1] + (Q[i] - Q[i - 1]) * (score - q[i - 1]) / Math.max(1e-9, q[i] - q[i - 1]); break }
  const t = -Math.log10(Math.max(1e-6, 1 - p))
  const seedFactor = Math.pow(M, Math.min(1, Math.max(0, (t - 1) / 2)))
  return { factor: +(seedFactor * conquerorFactor).toFixed(3), seedFactor: +seedFactor.toFixed(3), conquerorFactor: +conquerorFactor.toFixed(3), conquerorShare: +share.toFixed(3), seedPercentile: +p.toFixed(4), buyers, builds: d.builds, best }
}
