// Build Demand pricing, unique copies (rolls, links, corruption), market events and price history.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { generateItem, rollUnique } from '../src/domain/generator.ts'
import { catalogUniques } from '../src/domain/catalog.ts'
import { phaseTable } from '../src/domain/data.ts'
import { Rng } from '../src/domain/rng.ts'
import { buildValueChaos, featuresOf } from '../src/domain/builds.ts'
import { rollQuality, uniqueCopyValue } from '../src/domain/valuation.ts'
import { MarketEvents } from '../src/domain/events.ts'
import { PriceHistory } from '../src/domain/history.ts'
import type { Item } from '../src/domain/types.ts'

const phase = phaseTable.phases.find(p => p.id === 'week4')!

test('more life and resistances make a rare worth more (Build Demand)', () => {
  const rng = new Rng(3)
  let boots: Item | undefined
  for (let i = 0; i < 5000 && !boots; i++) { const it = generateItem(rng, phase); if (it.rarity === 'rare' && it.slot === 'boots' && featuresOf(it).life) boots = it }
  assert.ok(boots)
  const more = structuredClone(boots!)
  more.stats = { ...more.stats, 'pseudo.pseudo_total_life': (more.stats?.['pseudo.pseudo_total_life'] ?? 0) + 60, 'pseudo.pseudo_total_elemental_resistance': (more.stats?.['pseudo.pseudo_total_elemental_resistance'] ?? 0) + 60 }
  assert.ok(buildValueChaos(more).chaos > buildValueChaos(boots!).chaos)
})

test('a unique with its best rolls is worth more than one with its worst', () => {
  const u = catalogUniques.find(x => x.name === 'Shavronne\'s Wrappings')!
  const rng = new Rng(9)
  const copies = Array.from({ length: 200 }, () => rollUnique(rng, u, phase)).filter(c => !c.corrupted && rollQuality(c) != null)
  copies.sort((a, b) => rollQuality(a)! - rollQuality(b)!)
  const lo = copies[0], hi = copies[copies.length - 1]
  const strip = (c: Item) => ({ ...c, sockets: ['W'] })
  assert.ok(uniqueCopyValue(strip(hi), 1000, phase) > uniqueCopyValue(strip(lo), 1000, phase))
})

test('a market event lifts its target, peaks and fades', () => {
  const ev = new MarketEvents()
  const t0 = 1_000_000_000_000
  ev.state.events.push({ id: 'x', kind: 'streamer', label: 'Build spike', headline: '', target: { type: 'unique', name: 'Headhunter' }, start: t0, end: t0 + 10 * 3_600_000, price: 3, demand: 4, supply: 1 })
  const hh = { name: 'Headhunter', rarity: 'unique' } as Item
  const other = { name: 'Mageblood', rarity: 'unique' } as Item
  const peak = t0 + 2.5 * 3_600_000
  assert.equal(ev.priceFactor(other, peak), 1)
  assert.ok(Math.abs(ev.priceFactor(hh, peak) - 3) < 1e-6)
  assert.ok(ev.priceFactor(hh, t0 + 8 * 3_600_000) < 3 && ev.priceFactor(hh, t0 + 8 * 3_600_000) > 1)
  assert.equal(ev.priceFactor(hh, t0 + 11 * 3_600_000), 1)
})

test('price history keeps hourly averages per kind', () => {
  const h = new PriceHistory(new DatabaseSync(':memory:'))
  const item = { name: 'Headhunter', baseType: 'Leather Belt', rarity: 'unique' } as Item
  const t = 1_000_000_000_000
  h.record(item, 100, t); h.record(item, 200, t + 1000)
  const s = h.series('unique:Headhunter', 24, t + 2000)
  assert.equal(s.length, 1); assert.equal(s[0].n, 2); assert.equal(s[0].avg, 150); assert.equal(s[0].min, 100); assert.equal(s[0].max, 200)
})

test('farmers list what their content drops', async () => {
  const { farmItem, farmerTable } = await import('../src/domain/farmers.ts')
  const rng = new Rng(4)
  const seen = new Map<string, Item[]>()
  for (let i = 0; i < 1500; i++) { const f = farmItem(rng, phase, 0.2); if (f) { if (!seen.has(f.farmer)) seen.set(f.farmer, []); seen.get(f.farmer)!.push(f.item) } }
  const heist = seen.get('heister') ?? []
  assert.ok(heist.some(it => it.name.startsWith('Replica ')), 'a Heist farmer lists replicas')
  const legion = seen.get('legion') ?? []
  assert.ok(legion.length && legion.every(it => ['Glorious Vanity', 'Lethal Pride', 'Brutal Restraint', 'Militant Faith', 'Elegant Hubris'].includes(it.name)))
  const minion = seen.get('minionCrafter') ?? []
  assert.ok(minion.some(it => it.slot === 'boots' && it.mods?.some(m => m.id === 'GlobalRaiseSpectreGemLevelUber1') && it.influences?.elder), '+1 spectre boots are Elder boots')
  assert.ok(farmerTable.farmers.length >= 10)
})
