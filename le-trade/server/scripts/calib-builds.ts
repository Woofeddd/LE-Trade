// Rare prices under the Valuation Matrix and Build Demand: quantiles per slot and the dearest items (builds.json tuning).
import { generateItem } from '../src/domain/generator.ts'
import { phaseTable } from '../src/domain/data.ts'
import { Rng } from '../src/domain/rng.ts'
import { buildValueChaos, featuresOf } from '../src/domain/builds.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
const phase = phaseTable.phases.find(p => p.id === (process.argv[2] ?? 'week4'))!
const n = Number(process.argv[3] ?? 30000)
const rng = new Rng(11)
const rows: { slot: string; old: number; neu: number; best?: string; item: any }[] = []
for (let i = 0; i < n; i++) {
  const it = generateItem(rng, phase)
  if (it.rarity !== 'rare' || it.identified === false || it.category === 'jewel.cluster' || it.slot === 'flask') continue
  const b = buildValueChaos(it)
  rows.push({ slot: it.slot, old: fairValueChaos(it, phase), neu: b.chaos, best: b.best, item: it })
}
const q = (a: number[], p: number) => { const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))] }
const f = (x: number) => x < 10 ? x.toFixed(2) : x.toFixed(0)
const slots = [...new Set(rows.map(r => r.slot))].sort()
console.log('slot      n      old p50/p90/p99/max            new(raw) p50/p90/p99/max')
for (const s of [...slots, 'ALL']) {
  const r = s === 'ALL' ? rows : rows.filter(x => x.slot === s)
  const o = r.map(x => x.old), m = r.map(x => x.neu)
  console.log(`${s.padEnd(9)} ${String(r.length).padEnd(6)} ${[.5, .9, .99, 1].map(p => f(q(o, p))).join('/').padEnd(30)} ${[.5, .9, .99, 1].map(p => f(q(m, p))).join('/')}`)
}
if (process.argv.includes('--top')) for (const s of slots) {
  console.log(`\n== top ${s}`)
  for (const r of rows.filter(x => x.slot === s).sort((a, b) => b.neu - a.neu).slice(0, Number(process.env.TOP ?? 4))) {
    const ft = featuresOf(r.item)
    console.log(`  new ${f(r.neu)} old ${f(r.old)} ${r.best} | ${r.item.class} | ${Object.entries(ft).filter(([k, v]) => v && !['str', 'dex', 'int', 'esFlat', 'eleDmg', 'baseCrit'].includes(k)).map(([k, v]) => `${k}=${Math.round(Number(v) * 10) / 10}`).join(' ')}`)
  }
}
if (process.argv.includes('--fit')) {
  // Raw scores (exponent 1, base 1, no breadth): the exponent and base per slot that put new p50 at old p50 and p99 at 1.5x old p99.
  const { buildTable } = await import('../src/domain/builds.ts')
  const t = { ...buildTable, exponent: 1, baseChaos: Object.fromEntries(Object.keys(buildTable.baseChaos).map(k => [k, 1])), breadth: [] }
  const out: Record<string, number> = {}
  const exps: number[] = []
  for (const s of slots) {
    const r = rows.filter(x => x.slot === s)
    const sc = r.map(x => buildValueChaos(x.item, t as any).chaos).filter(v => v > 0)
    const o = r.map(x => x.old)
    const e = Math.log(1.5 * q(o, .99) / q(o, .5)) / Math.log(q(sc, .99) / q(sc, .5))
    exps.push(e)
    console.log(`${s.padEnd(8)} score p50 ${q(sc, .5).toFixed(2)} p99 ${q(sc, .99).toFixed(2)} exponent ${e.toFixed(2)}`)
  }
  const e = exps.sort((a, b) => a - b)[Math.floor(exps.length / 2)]
  for (const s of slots) {
    const r = rows.filter(x => x.slot === s)
    const sc = r.map(x => buildValueChaos(x.item, t as any).chaos).filter(v => v > 0)
    out[s] = Math.round(q(r.map(x => x.old), .5) / Math.pow(q(sc, .5), e) * 10000) / 10000
  }
  console.log('exponent', e.toFixed(2), JSON.stringify(out))
}
