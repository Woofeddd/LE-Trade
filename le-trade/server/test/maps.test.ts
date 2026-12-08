// Maps (maps.ts): 1c at tier 1 up to 5c at tier 16; a Valdo Map costs what its reward unique costs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { phaseAt } from '../src/domain/phase-at.ts'
import { Rng } from '../src/domain/rng.ts'
import { generateMap, mapTierPrice } from '../src/domain/maps.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
import { itemJson } from '../src/api/item-json.ts'
import { blightedMapPrice } from '../src/domain/misc.ts'
import { toGiveSpec } from '../src/domain/item-spec.ts'

test('map prices climb from 1c at tier 1 to 5c at tier 16', () => {
  assert.equal(mapTierPrice(1), 1)
  assert.equal(mapTierPrice(16), 5)
  for (let t = 2; t <= 16; t++) assert.ok(mapTierPrice(t) >= mapTierPrice(t - 1))
})

test('listed maps: tier price, Valdo Maps at their reward, quantity shown as a property', () => {
  const phase = phaseAt(20), rng = new Rng(11)
  const maps = Array.from({ length: 600 }, () => generateMap(rng, phase)!)
  const valdo = maps.filter(m => m.map!.reward), plain = maps.filter(m => !m.map!.reward && !m.map!.blight)
  // Blighted (misc.ts, by tier from the Allflame dump), shown as a property, and sent blighted to the game.
  const blighted = maps.filter(m => m.map!.blight)
  assert.ok(blighted.length > 20, `${blighted.length} blighted`)
  for (const m of blighted) {
    assert.equal(fairValueChaos(m, phase), Math.max(1, Math.round(blightedMapPrice(m.map!.tier, m.map!.blight === 'ravaged', 20)!)))
    assert.ok(m.map!.blight === 'blighted' || m.map!.tier >= 14)
    assert.equal(toGiveSpec(m).blight, m.map!.blight)
  }
  assert.ok(valdo.length > 5)
  assert.ok(plain.length > 400)
  for (const m of plain) assert.equal(fairValueChaos(m, phase), mapTierPrice(m.map!.tier))
  for (const m of valdo) {
    assert.equal(m.baseType, 'Valdo Map')
    assert.equal(fairValueChaos(m, phase), Math.max(1, fairValueChaos(m.map!.reward!, phase)))
    assert.ok(itemJson(m, 'Allflame').properties.some((p: { name: string }) => p.name === `Reward: Foil ${m.map!.reward!.name}`))
  }
  const rare = plain.find(m => m.rarity === 'rare')!
  assert.ok(rare.map!.iiq! > 0)
  const json = itemJson(rare, 'Allflame')
  assert.ok(!json.explicitMods.some((t: string) => /Quantity of Items found/.test(t)), json.explicitMods.join(' | '))
  assert.ok(json.properties.some((p: { name: string; values: [string, number][] }) => p.name === 'Item Quantity' && p.values[0]![0] === `+${rare.map!.iiq}%`))
  assert.notEqual(rare.name, rare.baseType)
})
