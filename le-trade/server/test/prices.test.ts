// Prices are whole numbers, as players write them: no "2.4 divine", no "12.5 chaos".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { Market, MarketError } from '../src/domain/market.ts'
import { RateSource } from '../src/domain/rates.ts'

function market() {
  const db = new DatabaseSync(':memory:')
  const bridge = new SimulatedInventory(db)
  return { m: new Market(db, bridge, new RateSource(), 1), bridge }
}

test('every generated offer has a whole-number price', () => {
  const { m } = market()
  const bad = [...m.offers.values()].filter(o => !Number.isInteger(o.price.amount))
  assert.equal(bad.length, 0, `decimal prices: ${bad.slice(0, 5).map(o => `${o.price.amount} ${o.price.currency}`).join(', ')}`)
})

test('divines only when whole divines are within 5% of the value, otherwise chaos', () => {
  const { m } = market()
  const div = m.toChaos({ amount: 1, currency: 'divine' })
  for (const chaos of [div * 1.5, div * 2, div * 2.4, div * 7.3, div * 30.2, 179, 5000, 123456]) {
    const p = m.toPrice(chaos)
    assert.ok(Number.isInteger(p.amount), `${chaos}c -> ${p.amount} ${p.currency}`)
    const off = Math.abs(m.toChaos(p) - chaos) / chaos
    assert.ok(off <= 0.05 + 1e-9 || p.currency === 'chaos', `${chaos}c -> ${p.amount} ${p.currency} is ${Math.round(off * 100)}% off`)
  }
  assert.equal(m.toPrice(div * 2).currency, 'divine')
  assert.equal(m.toPrice(div * 1.5).currency, 'chaos') // 1 or 2 div would be 33% off
})

test('listing at a decimal price is refused', () => {
  const { m, bridge } = market()
  bridge.ensureProfile('Hero')
  const item = [...m.offers.values()][0].item
  bridge.deliverItem('Hero', item)
  assert.throws(() => m.list('Hero', item.id, { amount: 2.5, currency: 'divine' }), MarketError)
  assert.equal(m.list('Hero', item.id, { amount: 3, currency: 'divine' }).price.amount, 3)
})
