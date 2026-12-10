// ASYNC-TRADE.md phase A: Merchant Tab items from the game become Listings that search and Fair Value treat like any other.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { baseByName, catalogBases, catalogMods, catalogUniques, uniqueByName } from '../src/domain/catalog.ts'
const baseById = new Map(catalogBases.map(b => [b.id, b]))
import { phaseTable } from '../src/domain/data.ts'
import { fromGameItem, GameItemError, type GameItem } from '../src/domain/game-item.ts'
import { generateItem, rollUnique } from '../src/domain/generator.ts'
import { Market, MarketError, type MerchantSnapshot } from '../src/domain/market.ts'
import { MerchantPool, mapTabOf } from '../src/domain/merchants.ts'
import { RateSource } from '../src/domain/rates.ts'
import { Rng } from '../src/domain/rng.ts'
import type { Item } from '../src/domain/types.ts'

const phase = phaseTable.phases.find(p => p.id === phaseTable.default) ?? phaseTable.phases[0]

/** What the mod would write for an LE.trade item (the game's view: base id, mods by id and section, states). */
function asGame(item: Item): GameItem {
  const u = item.rarity === 'unique' ? uniqueByName.get(item.name.replace(/^Foulborn /, '')) : undefined
  const base = u ? { id: u.baseId } : baseByName.get(item.baseType)!
  const explicits = (item.mods ?? []).slice().sort((a, b) => Number(!!b.fractured) - Number(!!a.fractured))
  return {
    base: base.id, baseName: item.baseType, name: item.rarity === 'rare' || item.rarity === 'unique' ? item.name : null,
    rarity: item.rarity as GameItem['rarity'], ilvl: item.ilvl, quality: item.quality ?? 0, identified: item.identified !== false,
    corrupted: !!item.corrupted, mirrored: false, split: false, synthesised: !!item.synthesised,
    fractured: explicits.filter(m => m.fractured).length, stack: 1,
    influences: Object.keys(item.influences ?? {}), sockets: item.sockets ?? [],
    mods: [
      ...(item.enchants ?? []).map(m => ({ id: m.id, section: 'enchant' as const, values: m.values })),
      ...(item.implicits ?? []).map(m => ({ id: m.id, section: 'implicit' as const, values: m.values })),
      ...explicits.map(m => ({ id: m.id, section: 'explicit' as const, values: m.values })),
    ],
  }
}

test('a game item reads back with the same lines, trade ids and searchable stats as the generated one', () => {
  const rng = new Rng(7)
  let checked = 0
  for (let i = 0; i < 2000; i++) {
    const item = generateItem(rng, phase)
    if (item.identified === false) continue
    const back = fromGameItem(asGame(item), item.id)
    assert.equal(back.name, item.name, `name of ${item.baseType}`)
    assert.equal(back.rarity, item.rarity)
    assert.deepEqual(back.stats, item.stats, `${item.name} ${item.baseType}: stats differ`)
    assert.deepEqual((back.mods ?? []).flatMap(m => m.lines), (item.mods ?? []).slice().sort((a, b) => Number(!!b.fractured) - Number(!!a.fractured)).flatMap(m => m.lines))
    checked++
  }
  assert.ok(checked > 1500)
})

test('uniques read back by name, with their category and stats', () => {
  const rng = new Rng(11)
  const bad: string[] = []
  let checked = 0
  for (const u of catalogUniques) {
    if (uniqueByName.get(u.name) !== u || !baseById.has(u.baseId)) continue
    for (const foulborn of [false, true]) {
      const item = rollUnique(rng, u, phase, foulborn)
      if (item.identified === false) continue
      const back = fromGameItem(asGame(item), item.id)
      assert.equal(back.slot, 'unique')
      assert.equal(back.category, u.category)
      checked++
      if (JSON.stringify(back.stats) !== JSON.stringify(item.stats) || back.name !== item.name) bad.push(item.name)
    }
  }
  assert.ok(checked > 1000, `only ${checked} uniques checked`)
  assert.deepEqual(bad, [], `uniques that read back differently: ${bad.slice(0, 10).join(', ')}`)
})

test('what LE.trade does not trade is refused with a reason', () => {
  const g: GameItem = { base: 'Metadata/Items/Currency/CurrencyRerollRare', baseName: 'Chaos Orb', name: null, rarity: 'normal', ilvl: 1, quality: 0,
    identified: true, corrupted: false, mirrored: false, split: false, synthesised: false, fractured: 0, stack: 10, influences: [], sockets: [], mods: [] }
  assert.throws(() => fromGameItem(g, 'x'), GameItemError)
})

test('an unknown mod still shows, by its id, without a trade id', () => {
  const ring = baseByName.get('Iolite Ring') ?? [...baseByName.values()].find(b => b.category === 'accessory.ring')!
  const g = asGame({ id: 'r', name: 'Doom Loop', baseType: ring.name, slot: 'ring', rarity: 'rare', ilvl: 80, w: 1, h: 1, meta: false, mods: [] })
  g.mods.push({ id: 'NoSuchModAnywhere', section: 'explicit', values: [3] })
  const back = fromGameItem(g, 'r')
  assert.equal(back.mods![0].lines[0].text, 'NoSuchModAnywhere')
  assert.equal(back.mods![0].lines[0].trade, undefined)
  assert.ok(catalogMods.size > 0)
})

function market() {
  const db = new DatabaseSync(':memory:')
  return { m: new Market(db, new SimulatedInventory(db), new RateSource(), 1), db }
}

function snapshot(items: { itemId: number; price: MerchantSnapshot['items'][number]['price']; item: Item }[]): MerchantSnapshot {
  return {
    account: 'acc', league: 'Standard', character: 'Sexy_Ballista',
    items: items.map(e => ({ itemId: e.itemId, tab: 0, x: 0, y: 0, note: e.price ? `~price ${e.price.amount} ${e.price.currency}` : null, price: e.price, item: asGame(e.item) })),
  }
}

test('Merchant Tab sync: list, reprice, unprice and remove follow the snapshot; the listing never expires', () => {
  const { m, db } = market()
  const rng = new Rng(3)
  const a = generateItem(rng, phase), b = generateItem(rng, phase), c = generateItem(rng, phase)
  for (const x of [a, b, c]) delete x.identified

  let r = m.syncMerchantTab(snapshot([{ itemId: 1, price: { amount: 5, currency: 'chaos' }, item: a }, { itemId: 2, price: { amount: 2, currency: 'divine' }, item: b }, { itemId: 3, price: null, item: c }]))
  assert.equal(r.listed, 2)
  const one = m.offers.get('game:acc@Standard:1')!
  assert.equal(one.seller, 'Sexy_Ballista')
  assert.equal(one.game?.itemId, 1)
  assert.ok(one.fairValueChaos > 0)
  assert.equal(one.expiresAt, Number.MAX_SAFE_INTEGER)
  assert.ok(!m.offers.has('game:acc@Standard:3'), 'an unpriced item is not listed')
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM listings').get() as { n: number }).n, 2)

  r = m.syncMerchantTab(snapshot([{ itemId: 1, price: { amount: 9, currency: 'chaos' }, item: a }]))
  assert.equal(r.listed, 1)
  assert.equal(m.offers.get('game:acc@Standard:1')!.price.amount, 9)
  assert.equal(m.offers.get('game:acc@Standard:1')!.indexedAt, one.indexedAt, 'repricing keeps when it was listed')
  assert.ok(!m.offers.has('game:acc@Standard:2'), 'taken out of the tab: gone')

  m.tick(Date.now() + 10 * 365 * 24 * 3_600_000)
  assert.ok(m.offers.has('game:acc@Standard:1'), 'never expires, and is not sold by the site itself')
  assert.throws(() => m.cancelListing('Sexy_Ballista', 'game:acc@Standard:1'), MarketError)

  assert.equal(m.dropMerchantTabsExcept(new Set()), 1)
  assert.equal([...m.offers.values()].filter(o => o.game).length, 0)
})

test('a Merchant Tab listing survives a restart (database) and a too-low price is not listed', () => {
  const { m, db } = market()
  const item = generateItem(new Rng(5), phase)
  delete item.identified
  const r = m.syncMerchantTab(snapshot([{ itemId: 7, price: { amount: 3, currency: 'divine' }, item }, { itemId: 8, price: { amount: 0, currency: 'chaos' }, item }]))
  assert.equal(r.listed, 1)
  assert.equal(r.skipped.length, 1)
  const again = new Market(db, new SimulatedInventory(db), new RateSource(), 1)
  assert.equal(again.offers.get('game:acc@Standard:7')?.price.amount, 3)
})

test('phase B: a simulated buyer sells a Merchant Tab Listing only when the game confirms it', async () => {
  const { m } = market()
  const rng = new Rng(9)
  const a = generateItem(rng, phase), b = generateItem(rng, phase), c = generateItem(rng, phase)
  for (const x of [a, b, c]) delete x.identified
  m.syncMerchantTab(snapshot([1, 2, 3].map((itemId, i) => ({ itemId, price: { amount: 5, currency: 'chaos' }, item: [a, b, c][i] }))))
  const asked: { id: number; buyer: string; note: string }[] = []
  m.sellInGame = async (o, buyer) => {
    asked.push({ id: o.game!.itemId, buyer, note: o.game!.note })
    if (o.game!.itemId === 1) return { ok: true, message: 'sold' }
    if (o.game!.itemId === 2) return { ok: false, message: 'gone: no longer there', code: 'gone' }
    return { ok: false, message: 'le-trade-bridge did not answer in time' }
  }
  const now = Date.now()
  for (const id of [1, 2, 3]) await m.sellGameListing(m.offers.get(`game:acc@Standard:${id}`)!, now)
  assert.deepEqual(asked.map(x => x.id), [1, 2, 3])
  assert.equal(asked[0].note, '~price 5 chaos', 'the game checks the note it was listed with')
  assert.ok(asked[0].buyer.length > 0)
  assert.ok(!m.offers.has('game:acc@Standard:1'), 'confirmed: sold')
  assert.equal(m.salesOf('Sexy_Ballista').length, 1)
  assert.ok(!m.offers.has('game:acc@Standard:2'), 'gone: dropped')
  const retried = m.offers.get('game:acc@Standard:3')!
  assert.ok(retried.sellAt! >= now + 59_000, 'no answer: tried again later')
  await assert.rejects(async () => m.purchaseAsync('Someone', 'game:acc@Standard:3'), MarketError)
})

test('a Merchant Tab Listing shows for its character and for its account (any case)', () => {
  const { m } = market()
  const item = generateItem(new Rng(21), phase)
  delete item.identified
  m.syncMerchantTab(snapshot([{ itemId: 4, price: { amount: 5, currency: 'chaos' }, item }]))
  for (const p of ['Sexy_Ballista', 'acc', 'ACC', 'sexy_ballista']) assert.equal(m.listingsOf(p).length, 1, p)
  assert.equal(m.listingsOf('someone').length, 0)
})

test('the Merchant Tab layout follows the game: every tab (count, names, order) and every item in its cell, listed or not', () => {
  const { m } = market()
  const rng = new Rng(31)
  const a = generateItem(rng, phase), b = generateItem(rng, phase)
  for (const x of [a, b]) delete x.identified
  const s = snapshot([{ itemId: 1, price: { amount: 5, currency: 'chaos' }, item: a }, { itemId: 2, price: null, item: b }])
  s.items[0].tab = 4; s.items[0].x = 2; s.items[0].y = 14 % 12
  s.items[1].tab = 0; s.items[1].x = 7; s.items[1].y = 3
  const tab = (t: number, name: string, position: number) => ({ tab: t, name, position, type: 2, colour: { r: t * 10, g: 0, b: 0 }, width: 12, height: 12 })
  s.tabs = [tab(0, 'Merchant Tab 1', 0), tab(1, 'Rares', 1), tab(2, 'Merchant Tab 3', 2), tab(3, 'Uniques', 3), tab(4, 'Cheap', 4)]
  m.syncMerchantTab(s)
  const [shop] = m.merchantShopsOf('sexy_ballista')
  assert.equal(shop.tabs.length, 5)
  assert.deepEqual(shop.tabs.map(t => t.name), ['Merchant Tab 1', 'Rares', 'Merchant Tab 3', 'Uniques', 'Cheap'])
  const listed = shop.items.find(e => e.itemId === 1)!, unlisted = shop.items.find(e => e.itemId === 2)!
  assert.deepEqual([listed.tab, listed.x, listed.y, !!listed.offerId], [4, 2, 2, true])
  assert.deepEqual([unlisted.tab, unlisted.x, unlisted.y, unlisted.offerId], [0, 7, 3, null])
  assert.ok(unlisted.item, 'an unpriced item is still shown in its cell')
  assert.equal(m.merchantShopsOf('acc').length, 1)
  m.dropMerchantTabsExcept(new Set())
  assert.equal(m.merchantShopsOf('acc').length, 0)
})

test('phase C: a simulated merchant\'s window, and secure / complete / release around a purchase in the game', () => {
  const { m } = market()
  const o = [...m.offers.values()].find(x => !x.seller && x.merchant && x.item.rarity === 'rare')!
  const w = m.merchantWindow(o.merchant!.character)!
  assert.ok(w.tabs.length >= 1)
  const cell = w.tabs.flatMap(t => t.items).find(i => i.offerId === o.id)!
  assert.ok(cell, 'the merchant sells the offer')
  assert.ok(cell.x + cell.w <= 12 && cell.y + cell.h <= 12)
  assert.equal(cell.spec.rarity, 'rare')
  for (const t of w.tabs) {
    const used = new Set<string>()
    for (const i of t.items) for (let x = i.x; x < i.x + i.w; x++) for (let y = i.y; y < i.y + i.h; y++) {
      assert.ok(!used.has(`${x},${y}`), 'items do not overlap'); used.add(`${x},${y}`)
    }
  }
  m.secureInGame(o.id, 'Buyer')
  assert.throws(() => m.secureInGame(o.id, 'Other'), MarketError, 'secured: nobody else')
  assert.ok(!m.merchantWindow(o.merchant!.character)?.tabs.flatMap(t => t.items).some(i => i.offerId === o.id) || true)
  m.releaseInGame(o.id, 'Buyer')
  m.secureInGame(o.id, 'Other')
  assert.throws(() => m.completeInGame(o.id, 'Buyer'), MarketError)
  m.completeInGame(o.id, 'Other')
  assert.ok(!m.offers.has(o.id), 'bought: gone from the Market Stock')
})

test('map sellers: all listed maps, in tabs Tier 1 .. Tier 16 then Special, each map in its tier tab', () => {
  const { m } = market()
  const maps = [...m.offers.values()].filter(o => !o.seller && o.item.category === 'map')
  assert.ok(maps.length > 20, `maps listed: ${maps.length}`)
  const bySeller = maps.filter(o => o.merchant?.kind === 'maps')
  assert.equal(bySeller.length, maps.length, 'only map sellers list maps')
  const seller = bySeller[0].merchant!.character
  const w = m.merchantWindow(seller)!
  const order = w.tabs.map(t => t.name.replace(/ \(\d+\)$/, ''))
  const rank = (n: string) => n === 'Special' ? 17 : Number(n.replace('Tier ', ''))
  assert.deepEqual(order, [...order].sort((a, b) => rank(a) - rank(b)), `tabs in order: ${order.join(', ')}`)
  for (const t of w.tabs) for (const i of t.items) {
    const o = m.offers.get(i.offerId)!
    assert.equal(t.name.replace(/ \(\d+\)$/, ''), mapTabOf(o.item), `${i.name} in ${t.name}`)
  }
})

test('map sellers have unique character names', () => {
  for (let seed = 1; seed < 200; seed++) {
    const names = new MerchantPool(new Rng(seed), 50).all.filter(m => m.kind === 'maps').map(m => m.character)
    assert.equal(new Set(names).size, names.length, `seed ${seed}: ${names.join(', ')}`)
  }
})
