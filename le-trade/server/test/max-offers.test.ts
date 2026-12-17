// The mod's "Max market offers" (LE_MAX_OFFERS) caps the Market Stock; restock shrinks with it; a lower cap trims a saved stock.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { envInt } from '../src/domain/data.ts'
import { Market } from '../src/domain/market.ts'
import { RateSource } from '../src/domain/rates.ts'

const open = (db: DatabaseSync) => new Market(db, new SimulatedInventory(db), new RateSource(), 1)
const generatedCount = (m: Market) => [...m.offers.values()].filter(o => !o.seller).length

function withEnv<T>(name: string, value: string | undefined, run: () => T): T {
  const old = process.env[name]
  if (value === undefined) delete process.env[name]; else process.env[name] = value
  try { return run() } finally { if (old === undefined) delete process.env[name]; else process.env[name] = old }
}

test('a capped market fills to the cap and restocks no further', () => {
  withEnv('LE_MAX_OFFERS', '1500', () => {
    const m = open(new DatabaseSync(':memory:'))
    m.setPhase('week4') // asks for 20,000
    assert.equal(m.stockTarget(), 1500)
    // Maps, fragments, embers ... come on top of the 1,500 items.
    const extras = [...m.offers.values()].filter(o => o.item.category === 'map' || o.item.misc).length
    assert.ok(Math.abs((m.offerTarget() - 1500) / extras - 1) < 0.25, `${extras} maps and the like, ${m.offerTarget()} offers planned`)
    // The cap plus the phase's uniques, which shrink with the cap (not a few thousand on top).
    const n = generatedCount(m)
    assert.ok(n - extras >= 1450 && n < m.offerTarget() * 1.5, `${n} offers`)
    let now = Date.now()
    for (let i = 0; i < 60; i++) m.tick(now += 5_000, 5_000)
    assert.ok(generatedCount(m) <= Math.max(n, Math.round(m.offerTarget() * 1.1)), `${generatedCount(m)} after a while`)
  })
})

test('lowering the cap trims a saved stock at the next start; unset keeps the phase target', () => {
  const db = new DatabaseSync(':memory:')
  const full = withEnv('LE_MAX_OFFERS', undefined, () => { const m = open(db); m.setPhase('week1'); return generatedCount(m) })
  assert.ok(full > 10_000, `${full} offers uncapped`)
  const capped = withEnv('LE_MAX_OFFERS', '2000', () => generatedCount(open(db)))
  // The tick's cap: the target and its maps and the like x 1.1.
  assert.ok(capped > 2200 && capped < 3000, `${capped} offers capped at 2,000 items`)
  // A higher limit on the saved market: filled up at the start, not over hours by the restock.
  const again = withEnv('LE_MAX_OFFERS', undefined, () => open(db))
  assert.equal(again.stockTarget(), again.phase.stockSize)
  assert.ok(generatedCount(again) >= again.offerTarget(), `${generatedCount(again)} of ${again.offerTarget()}`)
})

test('envInt reads whole numbers within bounds', () => {
  withEnv('LE_TEST_INT', '7.6', () => assert.equal(envInt('LE_TEST_INT', 1, 60), 8))
  withEnv('LE_TEST_INT', '999', () => assert.equal(envInt('LE_TEST_INT', 1, 60), 60))
  withEnv('LE_TEST_INT', 'x', () => assert.equal(envInt('LE_TEST_INT', 1, 60), undefined))
  withEnv('LE_TEST_INT', undefined, () => assert.equal(envInt('LE_TEST_INT', 1, 60), undefined))
})
