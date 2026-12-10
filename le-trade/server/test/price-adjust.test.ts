// Manual price factors (in-game price menu): group and item factors multiply the Fair Value and survive a restart.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { Market } from '../src/domain/market.ts'
import { RateSource } from '../src/domain/rates.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
import { parsePriceAdjust, priceAdjust, setPriceAdjust } from '../src/domain/price-adjust.ts'

test('group and item factors multiply the Fair Value and persist', () => {
  const db = new DatabaseSync(':memory:')
  const m = new Market(db, new SimulatedInventory(db), new RateSource(), 1, { persist: false })
  const offer = [...m.offers.values()].find(o => o.item.rarity === 'unique' && o.item.category && fairValueChaos(o.item, m.phase) >= 50)!
  const item = offer.item, top = item.category!.split('.')[0]
  const before = fairValueChaos(item, m.phase)

  m.savePriceAdjust({ groups: { [top]: 2 }, items: {} })
  assert.ok(Math.abs(fairValueChaos(item, m.phase) - 2 * before) <= 1)
  assert.equal(offer.baseFair, undefined, 'listed offers drop their kept value, the living revalue reprices them')
  m.savePriceAdjust({ groups: { [top]: 2, [item.category!]: 0.5 }, items: { [item.name.replace(/^Foulborn /, '')]: 3 } })
  assert.ok(Math.abs(fairValueChaos(item, m.phase) - 1.5 * before) <= 1, 'longest group wins, times the item factor')

  setPriceAdjust({ groups: {}, items: {} })
  new Market(db, new SimulatedInventory(db), new RateSource(), 1, { persist: false })
  assert.ok(Math.abs(fairValueChaos(item, m.phase) - 1.5 * before) <= 1, 'reloaded from the database')
  setPriceAdjust({ groups: {}, items: {} })
})

test('bad factor tables are refused', () => {
  assert.equal(parsePriceAdjust({ groups: { armour: 0 } }), null)
  assert.equal(parsePriceAdjust({ items: { x: 'a' } }), null)
  assert.equal(parsePriceAdjust([]), null)
  assert.deepEqual(parsePriceAdjust({ groups: { armour: 1, map: 2 } }), { groups: { map: 2 }, items: {} })
})

test('menu API: classes, item search and the price preview', async () => {
  const { default: Fastify } = await import('fastify')
  const { registerLeApi } = await import('../src/api/le.ts')
  const { Exchange } = await import('../src/domain/exchange.ts')
  const db = new DatabaseSync(':memory:'), bridge = new SimulatedInventory(db), rates = new RateSource()
  const m = new Market(db, bridge, rates, 1, { persist: false })
  const app = Fastify()
  registerLeApi(app, m, bridge, rates, new Exchange(rates, bridge))
  const get = async (url: string) => (await app.inject({ url })).json()

  const meta = await get('/api/price-adjust')
  assert.ok(meta.classes.some((c: { id: string; text: string }) => c.id === 'armour.boots' && c.text === 'Boots'))
  assert.ok(!meta.classes.some((c: { id: string }) => c.id === 'weapon.one'), 'only classes items carry')
  const hits = await get('/api/price-adjust/items?q=mageb')
  assert.equal(hits[0].name, 'Mageblood')

  const p = await get('/api/price-adjust/preview?group=armour&factor=2')
  assert.ok(p.count > 0 && p.current > 0)
  assert.ok(Math.abs(p.next - 2 * p.current) <= Math.max(2, p.current * 0.05), `${p.current} -> ${p.next}`)
  assert.deepEqual(priceAdjust(), { groups: {}, items: {} }, 'the preview leaves the factors as they were')
  await app.close()
})
