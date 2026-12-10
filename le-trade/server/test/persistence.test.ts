// The market goes on after a restart where it stopped: League Day, League Clock, Market Stock and sales log (stock-store.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { Market } from '../src/domain/market.ts'
import { RateSource } from '../src/domain/rates.ts'

const open = (db: DatabaseSync, opts?: { persist?: boolean }) => new Market(db, new SimulatedInventory(db), new RateSource(), 1, opts)
const generatedIds = (m: Market) => [...m.offers.values()].filter(o => !o.seller).map(o => o.id).sort()

test('League Day and the Market Stock survive a restart', () => {
  const db = new DatabaseSync(':memory:')
  const a = open(db)
  a.setPhase('day:12')
  const before = generatedIds(a)
  const some = a.offers.get(before[0])!
  const b = open(db)
  assert.equal(b.phase.leagueDay, 12)
  assert.deepEqual(generatedIds(b), before)
  assert.deepEqual(b.offers.get(some.id)!.price, some.price)
})

test('a named phase comes back by name, the League Clock runs on from the saved day', () => {
  const db = new DatabaseSync(':memory:')
  const a = open(db)
  a.setPhase('week4')
  assert.equal(open(db).phase.id, 'week4')
  a.setClock(10, 30)
  const b = open(db)
  assert.equal(b.clock?.minutesPerDay, 10)
  assert.ok(Math.abs(b.phase.leagueDay - 30) < 0.01, `day ${b.phase.leagueDay}`)
})

test('the time the server was off does not count: listed / expiry / next buyer move on by it', () => {
  const db = new DatabaseSync(':memory:')
  const a = open(db)
  const o = [...a.offers.values()].find(x => !x.seller && x.sellAt !== undefined)!
  const hour = 3_600_000
  // As if the server stopped an hour ago.
  const row = db.prepare("SELECT value FROM meta WHERE key = 'market'").get() as { value: string }
  const st = JSON.parse(row.value)
  db.prepare("UPDATE meta SET value = ? WHERE key = 'market'").run(JSON.stringify({ ...st, savedAt: st.savedAt - hour }))
  const b = open(db).offers.get(o.id)!
  for (const k of ['indexedAt', 'expiresAt', 'sellAt'] as const) {
    const moved = b[k]! - o[k]!
    assert.ok(Math.abs(moved - hour) < 5_000, `${k} moved by ${moved} ms`)
  }
})

test('a bought offer does not come back, the sales log does', () => {
  const db = new DatabaseSync(':memory:')
  const a = open(db)
  const id = generatedIds(a)[0]
  a.secureInGame(id, 'Buyer')
  a.completeInGame(id, 'Buyer')
  const b = open(db)
  assert.equal(b.offers.has(id), false)
  assert.equal(b.salesLog.at(-1)?.buyer, 'Buyer')
})

test('LE_FRESH_STOCK=1 makes a new stock but keeps the League Day; persist off keeps nothing', () => {
  const db = new DatabaseSync(':memory:')
  const a = open(db)
  a.setPhase('day:20')
  const before = new Set(generatedIds(a))
  process.env.LE_FRESH_STOCK = '1'
  try {
    const b = open(db)
    assert.equal(b.phase.leagueDay, 20)
    assert.equal(generatedIds(b).filter(id => before.has(id)).length, 0)
  } finally { delete process.env.LE_FRESH_STOCK }
  const c = new DatabaseSync(':memory:')
  open(c, { persist: false }).setPhase('day:20')
  assert.notEqual(open(c, { persist: false }).phase.leagueDay, 20)
})

test('maps saved at ordinary merchants move to map sellers on load', () => {
  const db = new DatabaseSync(':memory:')
  const a = open(db)
  const map = [...a.offers.values()].find(o => !o.seller && o.item.category === 'map')!
  // As if saved before map sellers existed.
  const row = db.prepare('SELECT offer FROM stock WHERE id = ?').get(map.id) as { offer: string }
  db.prepare('UPDATE stock SET offer = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.offer), merchant: { account: 'a', character: 'Old', status: 'online' } }), map.id)
  assert.equal(open(db).offers.get(map.id)!.merchant?.kind, 'maps')
})
