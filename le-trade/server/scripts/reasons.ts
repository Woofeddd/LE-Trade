// Listings and their reasons (curation.json): what share of rares worth 10c+ has one, which reasons, boots with movement
// speed, and examples of the new kinds (Recombinator mods, double corruption, foil / influenced uniques, combos).
import { phaseTable } from '../src/domain/data.ts'
import { Rng } from '../src/domain/rng.ts'
import { generateItem, generateUnique } from '../src/domain/generator.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
import { curation, needsMovementSpeed, reasonsOf, wouldList } from '../src/domain/reasons.ts'
import { addMovementSpeed } from '../src/domain/generator.ts'
import type { Item } from '../src/domain/types.ts'
const phase = phaseTable.phases.find(p => p.id === (process.argv[2] ?? 'week4'))!
const N = Number(process.argv[3] ?? 20000)
const rng = new Rng(11)
const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(p * (s.length - 1))] ?? 0 }
const vals: number[] = [], reasons = new Map<string, number>(); let over = 0, overWith = 0, boots = 0, bootsMs = 0
const show: Record<string, Item> = {}
for (let i = 0; i < N; i++) {
  let it = generateItem(rng, phase)
  for (let t = 0; t < 6 && !wouldList(rng, it, fairValueChaos(it, phase)); t++) it = generateItem(rng, phase)
  if (it.rarity === 'unique' || it.rarity === 'gem') continue
  if (needsMovementSpeed(it) && rng.next() < (curation.bootsAddMs ?? 0)) addMovementSpeed(rng, it)
  const v = fairValueChaos(it, phase), r = reasonsOf(it)
  vals.push(v)
  if (v >= 10) { over++; if (r.length) overWith++ }
  for (const x of r) { reasons.set(x, (reasons.get(x) ?? 0) + 1); if (!show[x] && v >= 10) show[x] = it }
  if (it.slot === 'boots' && it.rarity === 'rare') { boots++; if (it.mods?.some(m => m.id.startsWith('MovementVelocity'))) bootsMs++ }
}
console.log(`${phase.id}: ${vals.length} rare/magic/normal listings: p50 ${pct(vals, .5)}c p90 ${pct(vals, .9)}c p99 ${pct(vals, .99)}c; worth 10c+: ${over}, ${(100 * overWith / Math.max(1, over)).toFixed(0)}% with a reason`)
console.log('rare boots with movement speed:', `${bootsMs}/${boots}`)
console.log('reasons:', [...reasons].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', '))
for (const [k, it] of Object.entries(show)) if (['recombined', 'doubleCorrupted', 'combo', 'tier1'].includes(k))
  console.log(`== ${k}: ${it.name} ${it.baseType} ${fairValueChaos(it, phase)}c\n   ` + [...(it.implicits ?? []), ...(it.mods ?? [])].map(m => `${m.lines.map(l => l.text).join('/')} (T${m.tier})`).join('\n   '))
let foils = 0, infl = 0
for (let i = 0; i < 20000; i++) { const u = generateUnique(rng, phase); if (u?.foil) foils++; if (u?.influences) infl++; if (u?.foil && foils === 1) console.log(`foil: ${u.name} ${u.foil} ${fairValueChaos(u, phase)}c`) }
console.log(`uniques: ${foils} foil, ${infl} influenced of 20000`)
