// Uniques: how roll quality, links and corruption move prices from poe.ninja's typical copy.
import { rollUnique } from '../src/domain/generator.ts'
import { catalogUniques } from '../src/domain/catalog.ts'
import { phaseTable } from '../src/domain/data.ts'
import { Rng } from '../src/domain/rng.ts'
import { fairValueChaos, rollQuality } from '../src/domain/valuation.ts'
const phase = phaseTable.phases.find(p => p.id === (process.argv[2] ?? 'week4'))!
const rng = new Rng(5)
const names = (process.argv[3] ?? 'Headhunter,Mageblood,Ashes of the Stars,Kaom\'s Heart,Shavronne\'s Wrappings,Tabula Rasa,Rigwald\'s Curse,Inspired Learning').split(',')
for (const n of names) {
  const u = catalogUniques.find(x => x.name === n)
  if (!u) { console.log('no', n); continue }
  const rows: string[] = []
  for (let i = 0; i < 400; i++) {
    const it = rollUnique(rng, u, phase)
    if (it.identified === false) continue
    const links = Math.max(0, ...(it.sockets ?? []).map(g => g.length))
    const corr = it.corrupted ? (it.doubleCorrupted ? 'double' : (it.implicits ?? []).map(m => m.lines.map(l => l.text).join('/')).join(' | ') || 'corrupted') : ''
    rows.push(`${String(fairValueChaos(it, phase)).padStart(6)}c  rolls ${rollQuality(it)?.toFixed(2) ?? '-'}  links ${links}  ${corr}`)
  }
  const prices = rows.map(r => Number(r.trim().split('c')[0])).sort((a, b) => a - b)
  console.log(`== ${n}: min ${prices[0]} p50 ${prices[Math.floor(prices.length / 2)]} max ${prices[prices.length - 1]}`)
  for (const r of rows.sort().reverse().slice(0, 3)) console.log('   ' + r)
  for (const r of rows.filter(r => r.includes('double') || r.includes('Gems') || r.includes('links 6')).slice(0, 3)) console.log('   ' + r)
}
