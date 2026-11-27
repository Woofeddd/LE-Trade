// Agent-based demand and pricing (ADR 0008): Buyer Types, Seller Types, supply feedback, alias draws.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { phaseTable, type BuyerTypeDef } from '../src/domain/data.ts'
import { generateItem } from '../src/domain/generator.ts'
import { AliasTable, Rng } from '../src/domain/rng.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
import { addBuyerTypes, affinity, buyerRates, buyerTypes, expectedMinutes, sampleSale, setBuyerTypes, shareAt } from '../src/domain/agents/buyers.ts'
import { repricedChaos, sellerType } from '../src/domain/agents/sellers.ts'
import { SupplyFeedback, cellsOf } from '../src/domain/agents/feedback.ts'
import { itemTags, modTags } from '../src/domain/agents/tags.ts'
import type { Item, Phase } from '../src/domain/types.ts'

const phase = (id: string) => (phaseTable.phases as Phase[]).find(p => p.id === id)!
const week4 = phase('week4')
const rares = (n: number, ph = week4) => { const rng = new Rng(3); return Array.from({ length: n }, () => generateItem(rng, ph)).filter(i => i.rarity === 'rare') }

test('alias table draws in proportion to the weights', () => {
  const t = new AliasTable(['a', 'b', 'c'], [1, 3, 0]), rng = new Rng(1), n = { a: 0, b: 0, c: 0 } as Record<string, number>
  for (let i = 0; i < 40000; i++) n[t.sample(rng)!]++
  assert.equal(n.c, 0)
  assert.ok(Math.abs(n.b / n.a - 3) < 0.2)
  assert.equal(new AliasTable([], []).sample(rng), undefined)
})

test('the Collector appears only from league day 8', () => {
  const c = buyerTypes().find(t => t.id === 'collector')!
  assert.equal(shareAt(c, 7), 0)
  assert.ok(shareAt(c, 8) > 0)
})

test('overpricing slows sales, underpricing speeds them up; snipes go within minutes', () => {
  for (const it of rares(40)) {
    const f = fairValueChaos(it, week4)
    const at = (x: number) => expectedMinutes(it, f * x, f, week4)
    assert.ok(at(0.5) <= at(1) && at(1) <= at(2), it.name)
  }
  const it = rares(40).find(i => Number.isFinite(expectedMinutes(i, fairValueChaos(i, week4), fairValueChaos(i, week4), week4)))!
  assert.ok(expectedMinutes(it, fairValueChaos(it, week4) * 0.5, fairValueChaos(it, week4), week4) < 30)
})

test('require / exclude / tag weights steer which Buyer Type looks at an item', () => {
  const it = rares(20).find(i => itemTags(i).all.has('life'))!
  const t = (x: Partial<BuyerTypeDef>): BuyerTypeDef => ({ id: 'x', label: 'x', share: [[1, 1]], wtp: { mu: 1, sigma: 0.2 }, upgradeBar: null, wealth: 1, ...x })
  const tags = itemTags(it)
  assert.equal(affinity(t({ require: ['no-such-tag'] }), it, tags, week4), 0)
  assert.equal(affinity(t({ exclude: ['life'] }), it, tags, week4), 0)
  assert.ok(affinity(t({ tagWeights: { life: 3 } }), it, tags, week4) > 1)
})

test('a sale names the Buyer Type that took it; a Content Pack type joins by id', () => {
  const before = buyerTypes()
  try {
    addBuyerTypes([{ id: 'pack-ring-fan', label: 'Ring fan', share: [[1, 5]], require: ['slot:ring'], wtp: { mu: 3, sigma: 0.1 }, upgradeBar: null, wealth: 100 }])
    const ring = rares(200).find(i => i.slot === 'ring')!
    const f = fairValueChaos(ring, week4), rng = new Rng(9), seen = new Set<string>()
    for (let i = 0; i < 200; i++) seen.add(sampleSale(rng, ring, f, f, week4)!.buyer)
    assert.ok(seen.has('pack-ring-fan'))
    assert.equal(buyerRates(ring, f, f, week4).length, buyerTypes().length)
  } finally { setBuyerTypes([...before]) }
})

test('mods without catalog tags get tags from their text', () => {
  const m = { id: 'PackMod1', name: '', kind: 'prefix' as const, tier: 1, level: 1, values: [80], lines: [{ text: '+80 to maximum Life' }] }
  assert.deepEqual(modTags(m).sort(), ['life', 'resource'])
})

test('Seller Types reprice down to their floor; greedy never under Fair Value, clueless never', () => {
  assert.equal(repricedChaos(sellerType('clueless'), 100, 100), undefined)
  assert.equal(repricedChaos(sellerType('greedy'), 100, 100), undefined)
  assert.equal(repricedChaos(sellerType('fair'), 100, 100), 90)
  assert.equal(repricedChaos(sellerType('undercutter'), 80, 100), 75)
  assert.equal(repricedChaos(sellerType('undercutter'), 75, 100), undefined)
})

test('supply feedback: an oversupplied, undersold slot loses weight step by step, damped and clamped', () => {
  const fb = new SupplyFeedback(undefined, SupplyFeedback.empty(0))
  const items = rares(400)
  const ring = items.filter(i => i.slot === 'ring'), other = items.filter(i => i.slot !== 'ring')
  const listed: Item[] = [...ring, ...ring, ...ring, ...other]
  const ws: number[] = []
  for (let c = 0; c < 8; c++) {
    for (const it of other) fb.recordSale(it)
    fb.cycle(listed, (c + 1) * 3_600_000)
    ws.push(fb.slotWeight('ring'))
  }
  assert.ok(ws[0] >= 0.8 - 1e-9, 'at most maxStep per cycle')
  for (let i = 1; i < ws.length; i++) assert.ok(ws[i] <= ws[i - 1] + 1e-9, 'no oscillation')
  assert.ok(ws.at(-1)! >= 0.5 && ws.at(-1)! < 0.8)
  assert.ok(fb.scarcity(ring[0]) < 1 && fb.scarcity(ring[0]) >= 0.7)
  assert.deepEqual(cellsOf({ ...ring[0], rarity: 'unique' }), [])
  fb.reset(0)
  assert.equal(fb.slotWeight('ring'), 1)
})

test('any league day is a phase: numbers between the named phases, ranges from the phase before', async () => {
  const { phaseAt, resolvePhase } = await import('../src/domain/phase-at.ts')
  const w1 = phase('week1'), w4 = phase('week4')
  const mid = phaseAt((w1.leagueDay + w4.leagueDay) / 2)
  assert.ok(Math.abs(mid.buyerBarChaos - (w1.buyerBarChaos + w4.buyerBarChaos) / 2) < 1e-9)
  assert.equal(mid.rangeId, 'week1')
  assert.equal(resolvePhase('day:12')!.leagueDay, 12)
  assert.equal(resolvePhase('12')!.leagueDay, 12)
  assert.equal(resolvePhase('week4')!.id, 'week4')
  assert.equal(resolvePhase('nonsense'), undefined)
  assert.equal(phaseAt(500).stockSize, phase('late').stockSize)
})

test('sales log: simulated sales name item, price, buyer type and seller; the League Clock moves the day', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { Market } = await import('../src/domain/market.ts')
  const { SimulatedInventory } = await import('../src/domain/bridge.ts')
  const { RateSource } = await import('../src/domain/rates.ts')
  const db = new DatabaseSync(':memory:')
  const m = new Market(db, new SimulatedInventory(db), new RateSource(), 5)
  m.setPhase('day:3')
  const t0 = Date.now()
  m.setClock(10, 3, t0)
  for (let i = 1; i <= 30; i++) m.tick(t0 + i * 60_000, 60_000)
  assert.ok(m.salesLog.length > 0)
  const s = m.salesLog[0]
  assert.ok(s.item && s.price.amount > 0 && s.buyer.includes('(simulated)') && s.seller)
  assert.ok(Math.abs(m.phase.leagueDay - 6) < 0.1, `day ${m.phase.leagueDay}`)
  m.setClock(null)
  assert.equal(m.clock, null)
})
