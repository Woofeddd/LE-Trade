import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { phaseTable, valuation } from '../src/domain/data.ts'
import { Rng } from '../src/domain/rng.ts'
import { catalogMods } from '../src/domain/catalog.ts'
import { addInfluence, elevate, generateForced } from '../src/domain/generator.ts'
import { curation, elevatedCount, keepsValue, reasonsOf, rollCollectorValue, reasonFloorDivines } from '../src/domain/reasons.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
import { farmItem, farmerTable } from '../src/domain/farmers.ts'
import { Market } from '../src/domain/market.ts'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { RateSource } from '../src/domain/rates.ts'

const phase = phaseTable.phases.find(p => p.id === 'week4')!
const rare = (rng: Rng, category: string) => generateForced(rng, phase, { category, ilvl: 84, normal: false, magic: false })

test('a rare with no reason to sell is worth at most the cap; boots without movement speed little', () => {
  // rareModel "hybrid" prices rares without the reasons' cap (reasons only decide what is listed); its boots rule stays.
  const hybrid = (valuation as { rareModel?: string }).rareModel === 'hybrid'
  const rng = new Rng(21)
  let checked = 0, boots = 0
  for (let i = 0; i < 600; i++) {
    const it = rare(rng, i % 2 ? 'armour.boots' : 'armour.helmet')
    if (it.identified === false) continue // bought as a base (its price is the base's)
    const r = reasonsOf(it)
    const v = fairValueChaos(it, phase)
    if (!r.length) { checked++; if (!hybrid) assert.ok(v <= curation.noReasonCapChaos || keepsValue(it), `${it.name}: ${v}c with no reason`) }
    const ms = (it.mods ?? []).some(m => m.id.startsWith('MovementVelocity'))
    if (it.slot === 'boots' && !ms && !r.some(x => ['influenced', 'fractured', 'synthesised', 'eldritch', 'recombined', 'special'].includes(x))) {
      // Hybrid: never below the white base (it could be scoured), so a premium base keeps its price without movement speed.
      const asBase = hybrid ? fairValueChaos({ ...it, rarity: 'normal', mods: [] }, phase) : 0
      boots++; assert.ok(v <= Math.max(curation.bootsNoMsCapChaos * curation.value.maxFactor, curation.noReasonCapChaos * curation.value.maxFactor, asBase), `${it.name} (${it.baseType}): ${v}c, as a base ${asBase}c`)
    }
  }
  assert.ok(checked > 20 && boots > 20)
})

test('the Maven crafter elevates influence mods, and elevated items have a floor', () => {
  const rng = new Rng(5)
  let made = 0
  for (let i = 0; i < 60 && made < 5; i++) {
    const it = rare(rng, 'armour.helmet')
    if (!it.influences) addInfluence(rng, it)
    if (!it.influences) continue
    const n = elevate(rng, it, 2)
    if (!n) continue
    made++
    assert.equal(elevatedCount(it), n)
    assert.ok(it.mods!.every(m => catalogMods.has(m.id)))
    rollCollectorValue(rng, it)
    assert.ok(reasonsOf(it).includes('elevated'))
    assert.ok(reasonFloorDivines(it) >= curation.value.elevated.minDivines[n - 1][0])
  }
  assert.ok(made >= 3)
})

test('gamble sellers list unidentified uniques in bulk, valued as the unique', () => {
  const gambler = farmerTable.farmers.find(f => f.id === 'gambler')!
  const saved = farmerTable.farmers.map(f => f.weight)
  farmerTable.farmers.forEach(f => { f.weight = f === gambler ? 1 : 0 })
  try {
    const rng = new Rng(8)
    let bulk = 0
    for (let i = 0; i < 40; i++) {
      const f = farmItem(rng, phase)
      if (!f || f.item.rarity !== 'unique') continue
      assert.equal(f.item.identified, false)
      assert.ok(f.item.gamble)
      for (const x of f.extra ?? []) { assert.equal(x.name, f.item.name); assert.equal(x.identified, false); bulk++ }
    }
    assert.ok(bulk > 10)
  } finally { farmerTable.farmers.forEach((f, i) => { f.weight = saved[i] }) }
})

test('market time: a speed, a day, and back to day 1', () => {
  const db = new DatabaseSync(':memory:')
  const m = new Market(db, new SimulatedInventory(db), new RateSource(), 1)
  const t0 = Date.now()
  m.setSpeed(4, t0)
  assert.equal(m.timeNow(t0).speed, 4)
  // Four league days pass in a real day at 4x: six real hours are one league day.
  const d0 = m.timeNow(t0).day
  assert.ok(Math.abs(m.timeNow(t0 + 6 * 3_600_000).day - (d0 + 1)) < 0.01)
  m.setDay(20)
  assert.ok(Math.abs(m.timeNow().day - 20) < 0.01)
  assert.equal(m.timeNow().speed, 4)
  m.setSpeed(0)
  assert.equal(m.timeNow().speed, 0)
  m.setDay(1)
  assert.ok(m.timeNow().day < 1.01)
  assert.throws(() => m.setDay(0))
})

test('dear armour comes linked and qualitied, dear gear with coloured sockets', async () => {
  const { prepareForSale } = await import('../src/domain/reasons.ts')
  const rng = new Rng(4)
  const it = rare(rng, 'armour.chest')
  it.corrupted = undefined; it.mirrored = undefined; it.identified = undefined
  it.sockets = ['RW', 'G', 'W']; it.quality = 0
  prepareForSale(rng, it, 3, 6, { str: 50, dex: 0, int: 0 })
  assert.equal(it.sockets.length, 1, 'one link group')
  assert.ok(it.quality! >= 0 && it.quality! <= 30)
  prepareForSale(rng, it, 40, 6, { str: 50, dex: 0, int: 0 })
  assert.ok(it.sockets[0].length >= 4 && !it.sockets[0].includes('W'), it.sockets.join(' '))
  const q = { ...it, id: it.id + 'q', quality: 30 }, base = { ...it, quality: 20 }
  assert.ok(fairValueChaos(q, phase) >= fairValueChaos(base, phase))
})
