// Offline league: which items exist when, in what numbers, and a different roll per league seed (domain/league.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { phaseTable, supply } from '../src/domain/data.ts'
import { catalogUniques } from '../src/domain/catalog.ts'
import { League, curvePlayers } from '../src/domain/league.ts'
import { Market } from '../src/domain/market.ts'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { RateSource } from '../src/domain/rates.ts'

const day = (id: string) => phaseTable.phases.find(p => p.id === id)!.leagueDay
const weight = (n: string) => catalogUniques.find(u => u.name === n)!.weight

test('player curve: full in launch week, then the Allflame decline', () => {
  assert.equal(curvePlayers(3), 1)
  assert.ok(curvePlayers(30) < 0.5 && curvePlayers(30) > 0.3)
  assert.ok(curvePlayers(90) < 0.06)
})

test('chase uniques: on sale from day 0 (the launch floor) and dear at first, common in week 4 (every league)', () => {
  const floor = supply.launch.uniqueFloor
  for (let seed = 1; seed <= 20; seed++) {
    const L = new League(seed)
    const mb = (id: string | number) => L.uniqueAvailability('Mageblood', weight('Mageblood'), typeof id === 'number' ? id : day(id))
    assert.equal(mb(0), floor, `seed ${seed}: day 0 ${mb(0)}`)
    assert.equal(mb('day1'), floor, `seed ${seed}: day 1 ${mb('day1')}`)
    assert.ok(mb('week1') >= floor && mb('week1') < 0.95, `seed ${seed}: week 1 ${mb('week1')}`)
    assert.ok(mb('week4') > 0.8, `seed ${seed}: week 4 ${mb('week4')}`)
    assert.ok(L.uniqueAvailability('Goldrim', weight('Goldrim'), day('day1')) > 0.9)
    // Dear at launch, the poe.ninja price once poe.ninja listed it (at most launch.days later).
    assert.equal(L.uniquePremium('Mageblood', 0), supply.launch.premium)
    assert.equal(L.uniquePremium('Mageblood', supply.launch.days), 1)
  }
})

test('uniques poe.ninja never listed in the league never show up', () => {
  const L = new League(1)
  assert.equal(L.uniqueAvailability('Bisco\'s Collar', weight('Bisco\'s Collar'), 70), 0)
})

test('the roll differs per seed and is stable for one seed', () => {
  const a = new League(1), b = new League(2), a2 = new League(1)
  assert.equal(a.priceFactor('Mageblood'), a2.priceFactor('Mageblood'))
  assert.notEqual(a.priceFactor('Mageblood'), b.priceFactor('Mageblood'))
  const factors = Array.from({ length: 200 }, (_, i) => new League(i).priceFactor('Headhunter'))
  assert.ok(Math.min(...factors) < 0.8 && Math.max(...factors) > 1.25, 'meta varies')
  const ret = Array.from({ length: 50 }, (_, i) => new League(i).retention)
  assert.ok(Math.min(...ret) >= 0.75 && Math.max(...ret) <= 1.3 && Math.max(...ret) - Math.min(...ret) > 0.2)
})

test('the market keeps its league seed and New League rolls a new one', () => {
  const db = new DatabaseSync(':memory:')
  // A fixed league seed: the market below is the same every run.
  db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  db.prepare("INSERT INTO meta (key, value) VALUES ('leagueSeed', '1')").run()
  const m = new Market(db, new SimulatedInventory(db), new RateSource())
  const seed = m.leagueSeed
  m.setPhase('day1')
  // Day 1 is a lively market (supply.json launch): uniques that have not dropped yet are on sale too.
  assert.ok(new Set([...m.offers.values()].filter(o => o.item.rarity === 'unique').map(o => o.item.name)).size > 300)
  const again = new Market(db, new SimulatedInventory(db), new RateSource())
  assert.equal(again.leagueSeed, seed, 'stored in the database')
  again.newLeague()
  assert.notEqual(again.leagueSeed, seed)
})
