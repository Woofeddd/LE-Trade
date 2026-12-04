// Tinctures (3.23 bases) are listed like flasks: Magic at most, in the flask slot, with their implicit, priced low (base floor at most).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { phaseAt } from '../src/domain/phase-at.ts'
import { Rng } from '../src/domain/rng.ts'
import { STAGES, generateStageItem } from '../src/domain/stage-gen.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
import { toGiveSpec } from '../src/domain/item-spec.ts'

test('stage generation lists magic tinctures with their implicit', () => {
  const phase = phaseAt(20), rng = new Rng(3)
  const found = Array.from({ length: 4000 }, () => generateStageItem(rng, STAGES[3]!, phase)?.item).filter(it => it?.category === 'tincture')
  assert.ok(found.length > 10, `${found.length} tinctures`)
  for (const it of found) {
    assert.ok(it!.rarity === 'magic' || it!.rarity === 'normal', it!.rarity)
    assert.equal(it!.slot, 'flask')
    assert.ok(toGiveSpec(it!).mods.some(m => m.section === 'implicit'))
    assert.ok(fairValueChaos(it!, phase) <= 30) // the base floor of a few bases is 20c
  }
})
