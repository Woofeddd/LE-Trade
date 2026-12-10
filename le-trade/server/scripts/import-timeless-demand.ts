// What builds want from timeless jewels (src/data/timeless-demand.json), for valuation.ts to price a jewel by its effect.
// From the pobarchives 3.29 Allflame scrape: each build's timeless jewel (seed, conqueror, socket) and its allocated
// passives in that socket's radius (a "profile"). domain/timeless.ts computes what the build's own seed does there
// (exactly as LocalExile does) and what random seeds would do on the same passives:
//  - stat weights per jewel: log2 of how much more of a stat builds' chosen seeds give than random seeds (the lift);
//    stats builds do not pick for weigh 0;
//  - per profile, the fit of random seeds (sum of weight x value / the stat's mean value) as quantiles, so a jewel's
//    seed can be placed against them: a seed better than 99% of seeds for a build's passives is what that build looks for;
//  - conqueror shares (the keystone the builds chose).
// Usage: npx tsx scripts/import-timeless-demand.ts [scrape file in data/builds]
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../src/paths.ts'
import { nodesNear, SCORE_Q, seedScore, timelessByName, timelessTotals as totals, type TimelessSpec } from '../src/domain/timeless.ts'
import { Rng } from '../src/domain/rng.ts'

const SAMPLES = 400
const QUANTILES = [0.5, 0.7, 0.8, 0.9, 0.95, 0.97, 0.98, 0.99, 0.995, 1]
const scrape = JSON.parse(readFileSync(join(DATA_DIR, 'builds', process.argv[2] ?? 'pobarchives-allflame-3.29.json'), 'utf8')) as {
  builds: { tree?: { nodes?: number[] }; items?: Jewel[]; jewels?: Jewel[] }[]
}
interface Jewel { name: string; explicits?: string[]; socketNodeId?: string | number | null }

interface Profile { jewel: string; socket: number; nodes: number[]; seed: number; conqueror: string; chosen: Map<string, number>; random: Map<string, number>[] }
const profiles: Profile[] = []
const conquerors: Record<string, Record<string, number>> = {}
let skipped = 0
for (const b of scrape.builds) {
  const allocated = new Set(b.tree?.nodes ?? [])
  for (const it of [...(b.items ?? []), ...(b.jewels ?? [])]) {
    const def = timelessByName.get(it.name)
    if (!def) continue
    const line = it.explicits?.[0] ?? ''
    const seedShown = Number(/(\d[\d,]*)/.exec(line)?.[1]?.replace(/,/g, ''))
    const conq = def.conquerors.find(c => line.endsWith(' ' + c.name))
    const socket = Number(it.socketNodeId)
    const nodes = nodesNear(socket).filter(id => allocated.has(id))
    if (!seedShown || !conq || !socket || !nodes.length) { skipped++; continue }
    ;(conquerors[def.name] ??= {})[conq.name] = (conquerors[def.name][conq.name] ?? 0) + 1
    const seed = seedShown / def.displayMultiplier
    const rng = new Rng(socket * 7919 + profiles.length)
    const spec = (s: number): TimelessSpec => ({ version: def.version, seed: s, conqueror: conq.index, conquerorVersion: conq.version })
    profiles.push({
      jewel: def.name, socket, nodes, seed, conqueror: conq.name, chosen: totals(nodes, spec(seed)),
      random: Array.from({ length: SAMPLES }, () => totals(nodes, spec(rng.int(def.minSeed, def.maxSeed)))),
    })
  }
}

const out: Record<string, unknown> = {}
for (const name of [...new Set(profiles.map(p => p.jewel))]) {
  const ps = profiles.filter(p => p.jewel === name)
  // Lift: what builds' seeds give against the mean random seed, summed over the builds.
  const chosen = new Map<string, number>(), random = new Map<string, number>(), seen = new Map<string, { sum: number; n: number }>()
  for (const p of ps) {
    for (const [s, v] of p.chosen) chosen.set(s, (chosen.get(s) ?? 0) + v)
    for (const r of p.random) for (const [s, v] of r) {
      random.set(s, (random.get(s) ?? 0) + v / SAMPLES)
      if (v > 0) { const x = seen.get(s) ?? { sum: 0, n: 0 }; x.sum += v; x.n++; seen.set(s, x) }
    }
  }
  const weights: Record<string, number> = {}, scale: Record<string, number> = {}
  for (const [s, r] of random) {
    const c = chosen.get(s) ?? 0
    if (r <= 0 || c <= r) continue
    weights[s] = +Math.min(3, Math.log2(c / r)).toFixed(3)
    scale[s] = +((seen.get(s)?.sum ?? 1) / (seen.get(s)?.n ?? 1)).toFixed(3)
  }
  const fit = (t: Map<string, number>) => { let f = 0; for (const [s, v] of t) if (weights[s]) f += weights[s] * v / scale[s]; return f }
  const at = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))]
  out[name] = {
    builds: ps.length, conquerors: conquerors[name], weights, scale,
    profiles: ps.map(p => {
      const fits = p.random.map(fit).sort((a, b) => a - b)
      const mine = fit(p.chosen)
      return { socket: p.socket, nodes: p.nodes, q: QUANTILES.map(q => +at(fits, q).toFixed(2)), chosen: +mine.toFixed(2), chosenPct: +(fits.filter(f => f < mine).length / fits.length).toFixed(3) }
    }),
  }
  // Does the seed matter? Builds' own seeds beat random ones on their passives (median percentile >= 0.7) and enough
  // builds use the jewel. Then score random seeds against all profiles: a seed's price is its place among them.
  const j = out[name] as { builds: number; profiles: { chosenPct: number }[]; seedMatters?: boolean; scoreQ?: number[] }
  const med = at(j.profiles.map(p => p.chosenPct).sort((a, b) => a - b), 0.5)
  j.seedMatters = ps.length >= 20 && med >= 0.7 && Object.keys(weights).length > 0
  if (j.seedMatters) {
    const def = timelessByName.get(name)!, rng = new Rng(17), scores: number[] = []
    for (let i = 0; i < 4000; i++) scores.push(seedScore({ version: def.version, seed: rng.int(def.minSeed, def.maxSeed), conqueror: 1, conquerorVersion: 0 }, out[name] as never).score)
    scores.sort((a, b) => a - b)
    j.scoreQ = SCORE_Q.map(q => +at(scores, q).toFixed(3))
  }
  const top = Object.entries(weights).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([s, w]) => `${s} ${w}`).join(', ')
  const pcts = (out[name] as { profiles: { chosenPct: number }[] }).profiles.map(p => p.chosenPct).sort((a, b) => a - b)
  console.log(`${name}: ${ps.length} builds, chosen seeds median at ${at(pcts, 0.5)} of random seeds, seed matters: ${j.seedMatters}; weights: ${top}`)
}
writeFileSync(join(DATA_DIR, 'timeless-demand.json'), JSON.stringify({ samples: SAMPLES, quantiles: QUANTILES, jewels: out }))
console.log(`profiles ${profiles.length}, skipped ${skipped}`)
