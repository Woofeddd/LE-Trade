// Feature quantiles of generated rares per slot (to set builds.json references).
import { generateItem } from '../src/domain/generator.ts'
import { phaseTable } from '../src/domain/data.ts'
import { Rng } from '../src/domain/rng.ts'
import { featuresOf } from '../src/domain/builds.ts'
const phase = phaseTable.phases.find(p => p.id === (process.argv[2] ?? 'week4'))!
const rng = new Rng(7)
const by = new Map<string, Map<string, number[]>>()
for (let i = 0; i < 40000; i++) {
  const it = generateItem(rng, phase)
  if (it.rarity !== 'rare') continue
  const key = it.slot === 'weapon' ? `weapon:${it.class}` : it.slot
  const f = featuresOf(it)
  if (!by.has(key)) by.set(key, new Map())
  for (const [k, v] of Object.entries(f)) { if (!by.get(key)!.has(k)) by.get(key)!.set(k, []); by.get(key)!.get(k)!.push(v) }
}
const q = (a: number[], p: number) => a.sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]
for (const [slot, m] of [...by].sort()) {
  console.log(`== ${slot}`)
  for (const [k, a] of [...m].sort()) if (a.length > 30) console.log(`  ${k.padEnd(14)} n=${String(a.length).padEnd(5)} p50=${q(a, .5)} p90=${q(a, .9)} p99=${q(a, .99)} max=${q(a, 1)}`)
}
