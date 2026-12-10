import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { itemJson } from '../src/api/item-json.ts'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { toGiveSpec } from '../src/domain/item-spec.ts'
import { Market } from '../src/domain/market.ts'
import { buildMirrorMaster, MirrorService, mirrorServiceTable } from '../src/domain/mirror-service.ts'
import { RateSource } from '../src/domain/rates.ts'
import { Rng } from '../src/domain/rng.ts'

function setup() {
  const db = new DatabaseSync(':memory:')
  const bridge = new SimulatedInventory(db)
  const rates = new RateSource()
  const market = new Market(db, bridge, rates, 1337, { persist: false, stockScale: 0.01 })
  const ms = new MirrorService(db, market, bridge, rates)
  return { db, bridge, rates, market, ms }
}

test('every mirror-service template builds a legal 3.29.3 item, give-spec and mirrored JSON', () => {
  assert.ok(mirrorServiceTable.templates.length >= 18)
  for (let i = 0; i < mirrorServiceTable.templates.length; i++) {
    const tpl = mirrorServiceTable.templates[i]
    const master = buildMirrorMaster(tpl, new Rng(100 + i), `ms:0:${tpl.id}`)
    assert.equal(master.rarity, 'rare', tpl.id)
    assert.equal(master.mods?.length, tpl.mods.length, tpl.id)
    assert.ok(!master.mirrored, `${tpl.id}: master item stays unmirrored`)

    // Every delivered copy is Mirrored and serializes cleanly for LocalExile /item_give and Trade JSON.
    const copy = { ...master, mirrored: true }
    const spec = toGiveSpec(copy)
    assert.ok(spec.states?.includes('mirrored'), `${tpl.id}: give spec must carry mirrored state`)
    assert.ok(spec.mods.length >= tpl.mods.length, `${tpl.id}: give spec carries mods`)

    const json = itemJson(copy, 'Allflame')
    assert.equal(json.duplicated, true, `${tpl.id}: API JSON marks duplicated (Mirrored)`)
    assert.ok((json.explicitMods?.length ?? 0) >= tpl.mods.length, `${tpl.id}: explicitMods rendered`)
  }
})

test('mirror service rotates deterministically every rotationHours and scales fees by league day', () => {
  const { market, ms } = setup()
  const hour = 3_600_000
  const t0 = 1_760_000_000_000
  const r0a = ms.current(t0)
  const r0b = ms.current(t0 + 60_000)
  assert.equal(r0a.rotationId, r0b.rotationId)
  assert.deepEqual(r0a.items.map(i => i.id), r0b.items.map(i => i.id))
  assert.equal(r0a.items.length, mirrorServiceTable.itemsPerRotation)

  // Next rotation window produces a new rotationId and rotates items.
  const r1 = ms.current(r0a.nextRotationAt + 1000)
  assert.equal(r1.rotationId, r0a.rotationId + 1)
  assert.notDeepEqual(r0a.items.map(i => i.templateId), r1.items.map(i => i.templateId))

  // Fees scale gently across league progression (Day 1 < Day 27 < Day 70).
  // (an item of a full-fee shop: a low-fee shop's fees sit near the rounding step)
  const full = r0a.items.find(i => i.shopId !== 'kingsmarch-guild')!
  const feeAt = (day: number) => { market.setDay(day, false); return ms.current(t0).items.find(i => i.id === full.id)!.feeDivines }
  const feeDay1 = feeAt(1)
  const feeW4 = feeAt(27)
  const feeLate = feeAt(70)
  assert.ok(feeDay1 < feeW4, `day1 fee (${feeDay1}) < week4 fee (${feeW4})`)
  assert.ok(feeW4 < feeLate, `week4 fee (${feeW4}) < late fee (${feeLate})`)
  assert.equal(r0a.nextRotationAt - r0a.startedAt, mirrorServiceTable.rotationHours * hour)
})

test('simulated mirror service charges 1 Mirror + fee, delivers a Mirrored copy, and keeps master available', () => {
  const { bridge, ms } = setup()
  const now = 1_760_000_000_000
  const rot = ms.current(now)
  const target = rot.items.find(i => i.status === 'online')!

  bridge.ensureProfile('PoorExile')
  bridge.setWallet('PoorExile', { chaos: 500, divine: 10, mirror: 0 })
  assert.throws(() => ms.mirrorCopy('PoorExile', target.id, now), /not enough currency/)

  // Divines cannot stand in for the Mirror itself (Faustus takes both orbs in game).
  bridge.ensureProfile('NoMirror')
  bridge.setWallet('NoMirror', { chaos: 0, divine: 100_000, mirror: 0 })
  assert.throws(() => ms.mirrorCopy('NoMirror', target.id, now), /no Mirror of Kalandra/)

  // The fee is paid in Divines/Chaos; a second Mirror is never broken into chaos for it.
  bridge.ensureProfile('MirrorOnly')
  bridge.setWallet('MirrorOnly', { chaos: 0, divine: 0, mirror: 2 })
  assert.throws(() => ms.mirrorCopy('MirrorOnly', target.id, now), /not enough currency/)
  assert.equal(bridge.getWallet('MirrorOnly').mirror, 2)

  bridge.ensureProfile('RichExile')
  bridge.setWallet('RichExile', { chaos: 0, divine: target.feeDivines + 50, mirror: 2 })
  const res = ms.mirrorCopy('RichExile', target.id, now)
  assert.equal(res.copy.mirrored, true)
  assert.equal(res.copy.baseType, target.item.baseType)
  assert.equal(res.copiesMirrored, 1)
  assert.equal(bridge.getItems('RichExile').filter(i => i.mirrored).length, 1)
  assert.equal(bridge.getWallet('RichExile').mirror, 1, 'exactly one Mirror taken')
  assert.equal(bridge.getWallet('RichExile').divine, 50, 'exactly the fee taken in Divines')

  // Original master remains in rotation so a second copy can be mirrored.
  const res2 = ms.mirrorCopy('RichExile', target.id, now)
  assert.equal(res2.copiesMirrored, 2)
  assert.notEqual(res.copy.id, res2.copy.id)
})

test('Faustus merchantWindow exposes dual-currency 1 Mirror + fee Divines and completeInGame increments counter', () => {
  const { ms } = setup()
  const now = 1_760_000_000_000
  const rot = ms.current(now)
  const target = rot.items.find(i => i.status === 'online')!

  const win = ms.merchantWindow(target.crafter, now)
  assert.ok(win && win.tabs.length === 1)
  const entry = win.tabs[0].items.find(i => i.offerId === target.id)
  assert.ok(entry, 'target mirror item listed in crafter shop window')
  assert.deepEqual(entry.prices, [
    { amount: 1, currency: 'mirror' },
    { amount: target.feeDivines, currency: 'divine' },
  ])
  assert.ok(entry.spec.states?.includes('mirrored'))

  const done = ms.completeInGame(target.id, now)
  assert.ok(done)
  assert.equal(ms.get(target.id, now)?.copiesMirrored, 1)
})

test('shops: an owner per item, a low-fee shop below the others, and an AFK shop sells nothing for that hour', () => {
  const { bridge, ms } = setup()
  const hour = 3_600_000
  const t0 = 1_760_000_000_000
  // Find an hour with an AFK shop among the listings (afkChance 0.15 per shop and hour).
  let now = t0, afk
  for (let h = 0; h < 200 && !afk; h++) { now = t0 + h * hour; afk = ms.current(now).items.find(i => i.status === 'afk') }
  assert.ok(afk, 'some shop is AFK within 200 hours')
  bridge.ensureProfile('Waiting')
  bridge.setWallet('Waiting', { chaos: 0, divine: 10_000, mirror: 5 })
  assert.throws(() => ms.mirrorCopy('Waiting', afk.id, now), /is AFK/)
  assert.equal(ms.merchantWindow(afk.crafter, now)?.tabs[0].items.some(i => i.offerId === afk.id) ?? false, false)

  const all = ms.current(t0).items
  for (const l of all) assert.ok(mirrorServiceTable.shops.find(s => s.id === l.shopId)?.owners.includes(l.owner), l.id)
  const low = mirrorServiceTable.shops.find(s => s.feeFactor < 1 && s.feeFactor <= 0.5)
  assert.ok(low, 'a low-fee shop exists')
  assert.ok(mirrorServiceTable.lowFeeDivines > 0)
})
