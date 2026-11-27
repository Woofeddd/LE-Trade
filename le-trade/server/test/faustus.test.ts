// Faustus's Currency Exchange at the 3.29 economy (faustus.ts): every listed item priced, ±10% per league, availability by day.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRates, CHAOS, exchangeChaos, exchangeData, presence, rollFactor } from '../src/domain/faustus.ts'

const data = exchangeData!
const MIRROR = 'Metadata/Items/Currency/CurrencyDuplicate', DIVINE = 'Metadata/Items/Currency/CurrencyModValues'
const day0 = Date.UTC(2026, 10, 27, 0, 0, 0)
/** A League Clock at `day` now, one league day per real day. */
const clock = (day: number) => (t: number) => day + (t - day0) / 86_400_000

test('every item Faustus lists in the league has a price (the Chaos Orb is 1); legacy items none', () => {
  assert.ok(data, 'data/ninja/allflame-exchange.json')
  const league = Object.entries(data.items).filter(([, i]) => i.league)
  assert.ok(league.length > 1000, `${league.length} league items`)
  for (const [id] of league) assert.ok(exchangeChaos(id, 40, 1)! > 0, `${data.items[id].name} has no price on day 40`)
  assert.equal(exchangeChaos(CHAOS, 40, 1), 1)
  assert.equal(data.items['Metadata/Items/Currency/CurrencyImprintOrb'].league, false) // Eternal Orb
})

test('the league roll keeps every price within ±10% of Allflame and differs between leagues', () => {
  let differ = 0
  for (const [id, item] of Object.entries(data.items)) for (const day of [3, 17, 40, 90]) {
    const base = item.price[day]
    if (base == null) continue
    for (const seed of [1, 2, 77]) {
      const f = rollFactor(seed, id, day)
      assert.ok(f >= 0.9 && f <= 1.1, `${item.name} day ${day} seed ${seed}: ${f}`)
    }
    if (id !== CHAOS && Math.abs(rollFactor(1, id, day) - rollFactor(2, id, day)) > 0.01) differ++
  }
  assert.ok(differ > 2000, `${differ} prices differ between two leagues`)
  // 20 shards stay one orb: a shard moves with its orb.
  const ex = 'Metadata/Items/Currency/CurrencyAddModToRare'
  const r = exchangeChaos(ex + 'Shard', 30, 5)! * 20 / exchangeChaos(ex, 30, 5)!
  assert.ok(Math.abs(r - 1) < 0.02, `shard x20 / orb = ${r}`)
})

test('nobody sells a Mirror on day 1; it turns up thin and is there every hour later', () => {
  const mirror = data.items[MIRROR]
  assert.equal(presence(mirror, 0, data), 0)
  assert.equal(presence(mirror, 1, data), 0)
  assert.equal(exchangeChaos(MIRROR, 1, 1), null)
  assert.equal(presence(mirror, 60, data), 1)
  const hours = (day: number) => Array.from({ length: 24 }, (_, h) => buildRates(day0 + h * 3_600_000, clock(day), 9, { historyHours: 0 })!.leagues[data.league][MIRROR]).filter(Boolean).length
  assert.equal(hours(1), 0)
  assert.equal(hours(60), 24)
  // Divines trade from day 1, every hour.
  assert.equal(presence(data.items[DIVINE], 1, data), 1)
})

test('the rates file is what LocalExile reads: chaos 1, weekly volume, history in unix hours, Standard and the league', () => {
  const now = day0 + 5 * 3_600_000
  const rates = buildRates(now, clock(30), 3)!
  assert.equal(rates.sourceHour, Math.floor(now / 3_600_000) * 3600)
  assert.equal(rates.current, data.league)
  assert.equal(rates.hours, 168)
  const league = rates.leagues[data.league], standard = rates.leagues.Standard
  assert.equal(league[CHAOS].chaos, 1)
  assert.ok(Object.keys(league).length > 700, `${Object.keys(league).length} items on offer`)
  assert.ok(Object.keys(standard).length > 300)
  const div = league[DIVINE]
  assert.ok(div.volume > 100_000 && div.chaos > 150 && div.chaos < 300, JSON.stringify(div))
  for (const [h, v] of div.history ?? []) { assert.ok(h < now / 3_600_000 && h > now / 3_600_000 - 25); assert.ok(v > 0) }
  // The same hour gives the same stock; another league seed another one.
  assert.deepEqual(buildRates(now, clock(30), 3), rates)
  assert.notDeepEqual(buildRates(now, clock(30), 4)!.leagues[data.league][DIVINE].chaos, div.chaos)
})
