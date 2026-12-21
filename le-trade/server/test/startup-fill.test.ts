// Regression: rebuilding a fresh Market Stock must not block startup before HTTP can be served.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { Market } from '../src/domain/market.ts'
import { RateSource } from '../src/domain/rates.ts'

test('background stock fill yields the event loop while uniques are being listed', async () => {
  const old = process.env.LE_MAX_OFFERS
  process.env.LE_MAX_OFFERS = '1500'
  try {
    const db = new DatabaseSync(':memory:')
    const started = Date.now()
    const market = new Market(db, new SimulatedInventory(db), new RateSource(), 1, { background: true })
    assert.ok(Date.now() - started < 5_000, 'constructor returned without blocking on the full unique listing')
    assert.ok(market.filling, 'stock is filled incrementally after construction')

    let turns = 0
    const timer = setInterval(() => turns++, 1)
    const deadline = Date.now() + 90_000
    while (market.filling && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
    clearInterval(timer)
    assert.equal(market.filling, null, 'background stock fill completed')
    assert.ok(turns > 0, 'the event loop was able to run timers while stock was filling')
    const generated = [...market.offers.values()].filter(o => !o.seller).length
    assert.ok(generated >= market.offerTarget(), `${generated} generated offers, target ${market.offerTarget()}`)
  } finally {
    if (old === undefined) delete process.env.LE_MAX_OFFERS
    else process.env.LE_MAX_OFFERS = old
  }
})
