// Players' own Listings sell on a session scale (selling.json player, rewrite/RESEARCH-SELLING-C2R.md gates): fair
// within a play session, overpriced late or never, underpriced within minutes, junk not at all above its value.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { phaseTable } from '../src/domain/data.ts'
import { generateItem } from '../src/domain/generator.ts'
import { Rng } from '../src/domain/rng.ts'
import { divineChaosAt, RateSource } from '../src/domain/rates.ts'
import { playerMinutes, samplePlayerSale } from '../src/domain/agents/buyers.ts'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { Market } from '../src/domain/market.ts'
import type { Item, Offer, Phase } from '../src/domain/types.ts'

const week4 = (phaseTable.phases as Phase[]).find(p => p.id === 'week4')!
const at = (day: number): Phase => ({ ...week4, leagueDay: day })
// A rare no build data knows: usage neutral (1), so the gates test the curve itself.
const rare: Item = (() => { const rng = new Rng(3); let it: Item; do it = generateItem(rng, week4); while (it.rarity !== 'rare'); return { ...it, mods: [] } })()
const fairs = (day: number) => [50, 2 * divineChaosAt(day), 10 * divineChaosAt(day), 50 * divineChaosAt(day)]
const DAYS = [7, 27, 60]

test('fair price: sold within a play session (10-60 min) from 50c to 50 div', () => {
  for (const day of DAYS) for (const fair of fairs(day)) {
    const m = playerMinutes(rare, fair, fair, at(day))
    assert.ok(m >= 10 && m <= 60, `day ${day}, ${Math.round(fair)}c: ${m.toFixed(1)} min`)
  }
})

test('overpriced by 30%: no lucky snipe (p10 at least 30 min) and about two hours or more', () => {
  for (const day of DAYS) for (const fair of fairs(day)) {
    const m = playerMinutes(rare, fair * 1.3, fair, at(day))
    assert.ok(m >= 108 && 0.266 * m >= 30, `day ${day}, ${Math.round(fair)}c: ${m.toFixed(1)} min`)
  }
})

test('60% over Fair Value finds no buyer; 25% under sells within minutes', () => {
  for (const day of DAYS) for (const fair of fairs(day)) {
    assert.equal(playerMinutes(rare, fair * 1.6, fair, at(day)), Infinity)
    assert.ok(playerMinutes(rare, fair * 0.75, fair, at(day)) <= 10)
  }
})

test('junk below the gear bar: never above its value, slow at it', () => {
  const ph = at(27)
  assert.ok(ph.buyerBarChaos > 2)
  assert.equal(playerMinutes(rare, 10, 2, ph), Infinity)
  assert.ok(playerMinutes(rare, 2, 2, ph) > 3 * playerMinutes(rare, 50, 50, ph))
})

test('the wait is Erlang-2 around the mean: same mean, no near-zero waits', () => {
  const rng = new Rng(7), m = playerMinutes(rare, 400, 400, at(27))
  const w = Array.from({ length: 20000 }, () => samplePlayerSale(rng, rare, 400, 400, at(27))! / 60_000).sort((a, b) => a - b)
  const mean = w.reduce((a, b) => a + b, 0) / w.length
  assert.ok(Math.abs(mean / m - 1) < 0.03, `mean ${mean} vs ${m}`)
  assert.ok(Math.abs(w[2000] / m - 0.266) < 0.02, `p10 ${w[2000] / m}`)
})

test('a listed item whose Fair Value moved gets the new wait and keeps its progress', () => {
  const db = new DatabaseSync(':memory:')
  const bridge = new SimulatedInventory(db)
  const m = new Market(db, bridge, new RateSource(), 1)
  bridge.ensureProfile('Hero')
  const item = [...m.offers.values()].map(o => o.item).find(i => i.rarity === 'rare' && m.fairValue(i) > 100)!
  bridge.deliverItem('Hero', item)
  const fair = m.fairValue(item), now = Date.now()
  const o = m.list('Hero', item.id, { amount: Math.round(fair), currency: 'chaos' }, now) as Offer
  const revalue = (x: Offer) => (m as unknown as { revaluePlayer(o: Offer, now: number): void }).revaluePlayer(x, now)

  // Valued at twice as much before (a snipe then): the rest of the wait grows by the new mean / the old one.
  o.fairValueChaos = fair * 2; o.sellAt = now + 60_000
  const before = m.expectedSaleMinutes(o.item, o.priceChaos, fair * 2), after = m.expectedSaleMinutes(o.item, o.priceChaos, fair)
  revalue(o)
  assert.ok(Math.abs(o.fairValueChaos / fair - 1) < 0.01)
  assert.ok(Math.abs((o.sellAt! - now) / (60_000 * after / before) - 1) < 0.01)

  // Valued at half before (no buyer then): now fairly priced, a buyer is drawn.
  o.fairValueChaos = fair / 2; delete o.sellAt
  revalue(o)
  assert.ok(o.sellAt !== undefined && o.sellAt > now)

  // A move under the threshold changes nothing.
  const kept = o.sellAt
  o.fairValueChaos = fair * 1.05
  revalue(o)
  assert.equal(o.sellAt, kept)
  assert.equal(o.fairValueChaos, fair * 1.05)
})
