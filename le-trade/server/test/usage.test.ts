// Build usage (usage.ts): what real builds wear decides top bases, sale speed and a capped lift on scarce worn uniques.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TOP_BASES } from '../src/domain/mod-profile.ts'
import { saleUse, uniqueUsePremium } from '../src/domain/usage.ts'
import type { Item } from '../src/domain/types.ts'

const item = (rarity: Item['rarity'], name: string, baseType: string, slot: Item['slot'], category: string): Item =>
  ({ id: '', name, baseType, rarity, slot, category, ilvl: 86, w: 1, h: 1, meta: false, icon: '', mods: [] }) as unknown as Item

test('top bases come from what builds wear; thin categories keep the hand list', () => {
  assert.ok(TOP_BASES.has('Two-Stone Ring'), 'Two-Stone Ring: 16 % of worn rings, not on the hand list')
  assert.ok(TOP_BASES.has('Stygian Vise'))
  assert.ok(!TOP_BASES.has('Manifold Ring'), 'hand-listed, but only 1.7 % of worn rings')
  assert.ok(TOP_BASES.has('Diamond Flask'), 'flasks: no build data, hand list stays')
})

test('worn items sell faster, unworn ones slower but still sell', () => {
  const worn = saleUse(item('normal', '', 'Two-Stone Ring', 'ring', 'accessory.ring'))
  const unworn = saleUse(item('normal', '', 'Manifold Ring', 'ring', 'accessory.ring'))
  assert.ok(worn > 1 && unworn < 1 && unworn >= 0.5, `Two-Stone ${worn}, Manifold (1.7 % of worn rings) ${unworn}`)
  assert.equal(saleUse(item('unique', "Watcher's Eye", 'Prismatic Jewel', 'unique', 'jewel')), 2)
  assert.equal(saleUse(item('unique', 'No Such Unique', 'Iron Ring', 'unique', 'accessory.ring')), 0.5)
  assert.equal(saleUse(item('gem', 'Fireball', 'Fireball', 'gem', 'gem')), 1, 'no build data: unchanged')
})

test('a worn unique costs at most 30 % more, only while scarce', () => {
  const start = uniqueUsePremium("Watcher's Eye", 0.5, 0)
  assert.ok(start > 1 && start <= 1.3 + 1e-9, `day 0: x${start}`)
  assert.equal(uniqueUsePremium("Watcher's Eye", 1, 30), 1, 'common and late: no lift')
  assert.ok(uniqueUsePremium("Watcher's Eye", 0.2, 30) > 1, 'still scarce late: lift')
  assert.equal(uniqueUsePremium('No Such Unique', 0, 0), 1, 'no build wears it: no lift')
})
