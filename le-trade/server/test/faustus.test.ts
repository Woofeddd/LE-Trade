// Faustus's Currency Exchange at the 3.29 economy (faustus.ts): every listed item priced, ±10% per league, availability by day.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRates, CHAOS, exchangeChaos, exchangeData, hourlyVolume, LAUNCH_DAYS, LAUNCH_PREMIUM, launchPremium, rollFactor } from '../src/domain/faustus.ts'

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

test('every item is on offer every hour from the first hour; launch prices are dear and fall to poe.ninja by day 3', () => {
  const league = Object.keys(data.items).filter(id => data.items[id].league)
  for (const day of [0, 0.5, 1, 2, 7, 60, 110]) for (const h of [0, 7, 19]) {
    const offered = buildRates(day0 + h * 3_600_000, clock(day), 9, { historyHours: 0 })!.leagues[data.league]
    assert.equal(Object.keys(offered).length, Object.keys(data.items).length, `day ${day} hour ${h}`)
  }
  assert.equal(launchPremium(0), LAUNCH_PREMIUM)
  assert.ok(launchPremium(1) > 1.5 && launchPremium(2) > 1 && launchPremium(2) < launchPremium(1))
  assert.equal(launchPremium(LAUNCH_DAYS), 1)
  // A Mirror on day 0: its first Allflame price (day 3) times the premium; afterwards poe.ninja's run.
  const mirror = data.items[MIRROR], first = mirror.price.find(v => v != null)!
  const m0 = exchangeChaos(MIRROR, 0, 1)! / rollFactor(1, MIRROR, 0)
  assert.ok(Math.abs(m0 / (first * LAUNCH_PREMIUM) - 1) < 1e-9, `${m0} vs ${first} x ${LAUNCH_PREMIUM}`)
  const d40 = exchangeChaos(DIVINE, 40, 1)! / rollFactor(1, DIVINE, 40)
  assert.ok(Math.abs(d40 / data.items[DIVINE].price[40]! - 1) < 1e-9)
  // Chaos stays the unit; thin items still trade (a wide spread, not an empty shelf).
  assert.equal(exchangeChaos(CHAOS, 0, 1), 1)
  for (const id of league) assert.ok(hourlyVolume(data.items[id], 0, data) >= 1)
})

test('the rates file is what LocalExile reads: chaos 1, weekly volume, history in unix hours, Standard and the league', () => {
  const now = day0 + 5 * 3_600_000
  const rates = buildRates(now, clock(30), 3)!
  assert.equal(rates.sourceHour, Math.floor(now / 3_600_000) * 3600)
  assert.equal(rates.current, data.league)
  assert.equal(rates.hours, 168)
  const league = rates.leagues[data.league], standard = rates.leagues.Standard
  assert.equal(league[CHAOS].chaos, 1)
  // Every item in both lists: LocalExile prices one that is missing itself.
  for (const list of [league, standard]) assert.deepEqual(Object.keys(list).sort(), Object.keys(data.items).sort())
  const div = league[DIVINE]
  assert.ok(div.volume > 100_000 && div.chaos > 150 && div.chaos < 300, JSON.stringify(div))
  for (const [h, v] of div.history ?? []) { assert.ok(h < now / 3_600_000 && h > now / 3_600_000 - 25); assert.ok(v > 0) }
  // The same hour gives the same stock; another league seed another one.
  assert.deepEqual(buildRates(now, clock(30), 3), rates)
  assert.notDeepEqual(buildRates(now, clock(30), 4)!.leagues[data.league][DIVINE].chaos, div.chaos)
})

test('a card too rare for poe.ninja costs its reward, not the cheap end of its category', () => {
  const card = (name: string) => Object.values(data.items).find(i => i.name === name)!
  const lock = card("Hinekora's Lock"), beast = card('The Slumbering Beast')
  for (const day of [3, 40, 100]) assert.ok(Math.abs(beast.price[day]! * 5 / lock.price[day]! - 1) < 0.01, `day ${day}: ${beast.price[day]}`)
  for (const name of ['The Insane Cat', 'Pearls Before Swine', 'Fire Of Unknown Origin', 'The Demon', 'The Miracle']) assert.ok(card(name).price[40]! > 100, `${name}: ${card(name).price[40]}`)
  assert.equal(card('Rats').price[40], 1) // junk stays junk
})
