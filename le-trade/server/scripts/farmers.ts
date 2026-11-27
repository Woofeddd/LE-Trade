// What each farmer lists and at what Fair Value (farmers.json tuning).
import { farmItem, farmerTable } from '../src/domain/farmers.ts'
import { phaseTable } from '../src/domain/data.ts'
import { Rng } from '../src/domain/rng.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
const phase = phaseTable.phases.find(p => p.id === (process.argv[2] ?? 'week4'))!
const rng = new Rng(21)
const by = new Map<string, { v: number; name: string; ms: number }[]>()
for (let i = 0; i < Number(process.argv[3] ?? 600); i++) {
  const t = performance.now()
  const f = farmItem(rng, phase)
  const ms = performance.now() - t
  if (!f) continue
  if (!by.has(f.label)) by.set(f.label, [])
  by.get(f.label)!.push({ v: fairValueChaos(f.item, phase) * f.markup, name: `${f.item.name} ${f.item.rarity === 'rare' ? f.item.baseType : ''}`.trim(), ms })
}
for (const [label, rows] of by) {
  rows.sort((a, b) => a.v - b.v)
  const q = (p: number) => Math.round(rows[Math.min(rows.length - 1, Math.floor(rows.length * p))].v)
  console.log(`${label.padEnd(22)} n=${String(rows.length).padEnd(4)} asking p50 ${q(.5)}c p90 ${q(.9)}c max ${q(1)}c  ${(rows.reduce((a, r) => a + r.ms, 0) / rows.length).toFixed(1)} ms each | top: ${rows[rows.length - 1].name}`)
}
void farmerTable
