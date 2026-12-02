// The mod's /letrade rebuild and /letrade reset confirm (api/le.ts PUT /api/le/time), its "Max new listings per minute"
// (LE_MAX_RESTOCK) and its "Pricing model" (LE_RARE_MODEL, valuation.ts rareModel).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { Market } from '../src/domain/market.ts'
import { RateSource } from '../src/domain/rates.ts'
import { Rng } from '../src/domain/rng.ts'
import { generateForced } from '../src/domain/generator.ts'
import { fairValueChaos, rareModel, setRareModel } from '../src/domain/valuation.ts'

process.env.LE_MAX_OFFERS = '1500'
const open = (db = new DatabaseSync(':memory:')) => new Market(db, new SimulatedInventory(db), new RateSource(), 3)
const generated = (m: Market) => [...m.offers.values()].filter(o => !o.seller)

test('rebuild: a new stock at the same league day, the clock speed kept', () => {
  const m = open()
  m.setDay(20, false)
  m.setSpeed(2)
  const before = new Set(generated(m).map(o => o.id))
  m.rebuild()
  const after = generated(m)
  assert.ok(after.length >= 1500, `${after.length} offers`)
  assert.ok(after.every(o => !before.has(o.id)), 'every offer is new')
  assert.ok(Math.abs(m.leagueDayAt(Date.now()) - 20) < 0.01, `day ${m.leagueDayAt(Date.now())}`)
  assert.equal(m.timeNow().speed, 2)
})

test('reset: a new league from day 1, sales log and events forgotten, the speed kept', () => {
  const m = open()
  m.setDay(30, false)
  m.setSpeed(3)
  const seed = m.leagueSeed
  let now = Date.now()
  for (let i = 0; i < 200 && !m.salesLog.length; i++) m.tick(now += 60_000, 60_000)
  assert.ok(m.salesLog.length > 0, 'something sold before the reset')
  m.newLeague(undefined, 1, true)
  assert.notEqual(m.leagueSeed, seed)
  assert.equal(m.salesLog.length, 0)
  assert.equal(m.events.state.events.length, 0)
  assert.ok(m.leagueDayAt(Date.now()) < 1.01, `day ${m.leagueDayAt(Date.now())}`)
  assert.equal(m.timeNow().speed, 3)
  assert.ok(generated(m).length > 0)
})

test('max new listings per minute caps the restock; 0 is the phase pace', () => {
  const m = open()
  m.setPhase('week4')
  const pace = m.restockPerMinute()
  assert.ok(pace > 5, `${pace} a minute`)
  process.env.LE_MAX_RESTOCK = '5'
  try { assert.equal(m.restockPerMinute(), 5) } finally { delete process.env.LE_MAX_RESTOCK }
  process.env.LE_MAX_RESTOCK = '0'
  try { assert.equal(m.restockPerMinute(), pace) } finally { delete process.env.LE_MAX_RESTOCK }
})

test('pricing model: Cost-to-Recreate prices rares by its own model, hybrid stays the default', () => {
  assert.equal(rareModel(), process.env.LE_RARE_MODEL === 'c2r' ? 'c2r' : 'hybrid')
  const was = rareModel()
  const m = open()
  const rng = new Rng(9)
  const items = Array.from({ length: 40 }, () => generateForced(rng, m.phase, { category: 'armour.chest', ilvl: 84, normal: false, magic: false }))
  try {
    setRareModel('hybrid'); const h = items.map(i => fairValueChaos(i, m.phase))
    setRareModel('c2r'); const c = items.map(i => fairValueChaos(i, m.phase))
    assert.ok(c.every(v => v >= 1) && h.every(v => v >= 1))
    assert.ok(c.some((v, i) => v !== h[i]), 'the two models differ somewhere')
  } finally { setRareModel(was) }
})
