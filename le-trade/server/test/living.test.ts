// Living market: prices move smoothly between league days and with oversupply, and listed offers follow them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { Market } from '../src/domain/market.ts'
import { RateSource } from '../src/domain/rates.ts'
import { ninja, seriesAt } from '../src/domain/ninja.ts'
import { SupplyFeedback } from '../src/domain/agents/feedback.ts'
import { feedbackTable } from '../src/domain/data.ts'

test('seriesAt: fractional days interpolate log-linearly, whole days are the day itself', () => {
  const s = [null, 10, 20, null, 80]
  assert.equal(seriesAt(s, 1), 10)
  assert.equal(seriesAt(s, 2), 20)
  assert.ok(Math.abs(seriesAt(s, 1.5)! - Math.sqrt(10 * 20)) < 1e-9) // geometric middle
  assert.ok(Math.abs(seriesAt(s, 3)! - 40) < 1e-9) // a gap: between day 2 (20) and day 4 (80)
  assert.equal(seriesAt(s, 0.5), 10) // before the first known value: that value
  assert.equal(seriesAt([5, null], 0.7), 5)
})

test('poe.ninja prices exist at fractional days (they used to be null there)', { skip: !ninja }, () => {
  const div = ninja!.currency.divine
  const a = seriesAt(div, 10), b = seriesAt(div, 11), mid = seriesAt(div, 10.5)
  assert.ok(a && b && mid)
  assert.ok(mid! >= Math.min(a!, b!) - 1e-9 && mid! <= Math.max(a!, b!) + 1e-9, `${a} ${mid} ${b}`)
})

test('oversupply moves scarcity over a cycle, not in a step', () => {
  const f = new SupplyFeedback(feedbackTable, SupplyFeedback.empty(0))
  const cycle = feedbackTable.cycleMinutes * 60_000
  f.state.weight['slot:ring'] = 1
  f.state.prev = { 'slot:ring': 1 }
  f.state.weight['slot:ring'] = 0.5
  f.state.lastCycle = 0
  const item = { id: 'x', name: '', baseType: 'Coral Ring', slot: 'ring', rarity: 'rare', ilvl: 80, w: 1, h: 1, meta: false, mods: [] } as never
  const at = (t: number) => f.scarcity(item, t)
  assert.ok(at(0) > at(cycle / 2) && at(cycle / 2) > at(cycle), `${at(0)} ${at(cycle / 2)} ${at(cycle)}`)
  assert.equal(at(cycle), at(cycle * 3)) // done after one cycle
})

test('listed offers follow the market: a later league day revalues them within revalueMinutes', () => {
  const db = new DatabaseSync(':memory:')
  const m = new Market(db, new SimulatedInventory(db), new RateSource(), 1)
  m.setPhase('day:3')
  const before = new Map([...m.offers.values()].filter(o => !o.seller).map(o => [o.id, o.fairValueChaos]))
  m.advanceTo(40)
  const start = Date.now()
  for (let i = 1; i <= 130; i++) m.tick(start + i * 5000, 5000) // 10.8 minutes
  assert.ok(m.living.revalued >= before.size * 0.8, `revalued ${m.living.revalued} of ${before.size}`)
  const moved = [...m.offers.values()].filter(o => before.has(o.id) && o.fairValueChaos !== before.get(o.id)).length
  assert.ok(moved > 0, 'some Fair Values moved')
  assert.ok(m.living.repriced > 0, 'some sellers repriced')
  const decimals = [...m.offers.values()].filter(o => !Number.isInteger(o.price.amount))
  assert.equal(decimals.length, 0, 'prices stay whole numbers')
})
