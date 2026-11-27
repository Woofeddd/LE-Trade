// Travel to Hideout reserves the item (ADR 0006): only the traveller can buy it, no simulated buyer takes it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { Market, MarketError } from '../src/domain/market.ts'
import { RateSource } from '../src/domain/rates.ts'

const open = (db = new DatabaseSync(':memory:')) => ({ db, m: new Market(db, new SimulatedInventory(db), new RateSource(), 1) })
const someOffer = (m: Market) => [...m.offers.values()].find(o => !o.seller && o.merchant && o.sellAt !== undefined && o.item.rarity === 'rare')!

test('a reserved offer waits for its buyer: no simulated sale, no expiry, hidden from others', () => {
  const { m } = open()
  const o = someOffer(m)
  const later = Math.max(o.sellAt!, o.expiresAt) + 1000
  m.secureInGame(o.id, 'Alice', later - Date.now() + 60_000)
  m.tick(later, 5000)
  assert.ok(m.offers.has(o.id), 'still listed')
  assert.equal(m.reservation(o.id, later)?.buyer, 'Alice')
  const shown = (who: string) => m.merchantWindow(o.merchant!.character, Date.now(), who)?.tabs.some(t => t.items.some(i => i.offerId === o.id)) ?? false
  assert.equal(shown('Alice'), true)
  assert.equal(shown('Bob'), false)
  assert.throws(() => m.secureInGame(o.id, 'Bob'), (e: unknown) => e instanceof MarketError && e.status === 409)
  assert.throws(() => m.completeInGame(o.id, 'Bob'), MarketError)
  m.completeInGame(o.id, 'alice') // any case
  assert.equal(m.offers.has(o.id), false)
})

test('one reservation per buyer; leaving the hideout releases it; it ends by itself', () => {
  const { m } = open()
  const [a, b] = [...m.offers.values()].filter(o => !o.seller && o.merchant).slice(0, 2)
  m.secureInGame(a.id, 'Alice')
  m.secureInGame(b.id, 'Alice')
  assert.equal(m.reservation(a.id), undefined)
  assert.equal(m.reservation(b.id)?.buyer, 'Alice')
  assert.equal(m.releaseAllOf('ALICE'), 1)
  assert.equal(m.reservation(b.id), undefined)
  const now = Date.now()
  m.secureInGame(a.id, 'Bob', 1000, now)
  assert.equal(m.reservation(a.id, now + 2000), undefined)
  m.secureInGame(a.id, 'Carol', undefined, now + 2000) // free again
})

test('a reservation survives a restart', () => {
  const { db, m } = open()
  const o = someOffer(m)
  m.secureInGame(o.id, 'Alice')
  m.save()
  const again = new Market(db, new SimulatedInventory(db), new RateSource(), 1)
  assert.equal(again.reservation(o.id)?.buyer, 'Alice')
})
