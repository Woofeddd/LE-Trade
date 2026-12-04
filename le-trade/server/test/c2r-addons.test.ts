// C2R add-ons: a Blight anoint costs its three oils, a corrupted essence mod its essence (valuation-c2r.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { anoints, modSources, ringAnoints } from '../src/domain/catalog.ts'
import { phaseAt } from '../src/domain/phase-at.ts'
import { Rng } from '../src/domain/rng.ts'
import { generateStageRare } from '../src/domain/stage-gen.ts'
import { anointCostChaos, estimateCostToRecreate, offLocalExileSteps } from '../src/domain/valuation-c2r.ts'
import type { Item } from '../src/domain/types.ts'

const phase = phaseAt(27)

/** The first item of a stage and category that passes `ok` (seeded, so the same every run). */
function find(category: string, ok: (it: Item) => boolean): Item {
  const rng = new Rng(7)
  for (let i = 0; i < 2000; i++) { const it = generateStageRare(rng, 'endgame', phase, category); if (it && ok(it)) return it }
  throw new Error(`no ${category} found`)
}

test('an anointed amulet costs about 0.8 x its oils more than the bare one', () => {
  const doom = anoints.find(a => a.name === 'Whispers of Doom')!
  const oils = anointCostChaos(doom.hash, phase.leagueDay)
  assert.ok(oils > 3, `three Golden Oils cost ${oils}c`)
  assert.equal(anointCostChaos(-1, phase.leagueDay), 0)

  const amulet = find('accessory.amulet', it => !!it.enchants?.some(e => e.id === 'GrantedPassive'))
  const enc = amulet.enchants!.find(e => e.id === 'GrantedPassive')!
  const doomed: Item = { ...amulet, enchants: [{ ...enc, values: [doom.hash] }] }
  const bare: Item = { ...amulet, enchants: [] }
  const lift = estimateCostToRecreate(doomed, phase).fairChaos - estimateCostToRecreate(bare, phase).fairChaos
  assert.ok(lift > 0.5 * oils && lift < oils, `anoint adds ${lift}c on ${oils}c of oils`)
})

test('a source mod (essence, Temple, Breach) is neither a craft target nor a dead mod, and adds to the price', () => {
  for (const [kind, category] of [['corruptedEssence', 'armour.helmet'], ['temple', 'armour.gloves'], ['breach', 'armour.chest']] as const) {
    const ids = new Set(modSources.filter(s => s.kind === kind).flatMap(s => Object.values(s.mods).flat()))
    const item = find(category, it => it.mods.some(m => ids.has(m.id)))
    const m = item.mods.find(x => ids.has(x.id))!
    const r = estimateCostToRecreate(item, phase)
    assert.ok(!r.targetMods.some(t => t.id === m.id), `${kind}: ${m.id} is a target`)
    assert.ok(!r.deadMods.some(d => d.startsWith(m.lines[0]!.text)), `${kind}: ${m.id} is dead`)
    // Same item with the mod swapped for a plain dead filler of its side: the source mod is worth more.
    const dead = estimateCostToRecreate({ ...item, mods: item.mods.map(x => x === m ? { ...x, id: 'NoSuchMod' } : x) }, phase)
    assert.ok(r.fairChaos > dead.fairChaos, `${kind}: ${r.fairChaos} vs ${dead.fairChaos}`)
    // A wanted source mod does not brick its side: the item is worth at least the same item with that slot open. (The
    // essence helmet here carries a mod its CI archetype does not want, which rightly bricks the side.)
    if (kind === 'corruptedEssence') continue
    const open = estimateCostToRecreate({ ...item, mods: item.mods.filter(x => x !== m) }, phase)
    assert.ok(r.fairChaos >= open.fairChaos, `${kind}: ${r.fairChaos} vs open slot ${open.fairChaos}`)
  }
  assert.ok(modSources.find(s => s.kind === 'breach')!.bases!.includes('Grasping Mail'))
})

test('Temple mods sit on gear only, two-hand ones on two-handers, the body life mod on body armour', () => {
  const temple = modSources.find(s => s.kind === 'temple')!.mods
  assert.ok(!Object.keys(temple).some(c => c.startsWith('jewel')))
  for (const [c, ids] of Object.entries(temple)) {
    if (ids.some(id => id.includes('TwoHand'))) assert.match(c, /staff|two|bow/, `${c} has a two-hand Temple mod`)
    assert.equal(ids.includes('IncreasedLifeEnhancedBodyMod___'), c === 'armour.chest', c)
  }
})

test('a ring anoint renders its Blight tower enchantment and adds nothing to the price', () => {
  assert.equal(ringAnoints.length, 91)
  const ring = find('accessory.ring', it => !!it.enchants?.some(e => e.id.startsWith('BlightEnchantment')))
  const enc = ring.enchants![0]!
  assert.match(enc.lines[0]!.text, /Tower/, enc.lines[0]!.text)
  assert.equal(estimateCostToRecreate(ring, phase).fairChaos, estimateCostToRecreate({ ...ring, enchants: [] }, phase).fairChaos)
})

test('Harvest Reforge after a prefix/suffix lock counts as a step LocalExile cannot do', () => {
  assert.deepEqual(offLocalExileSteps('Lock 2d + Harvest Reforge life'), ['harvestReforgeAfterLock'])
  assert.deepEqual(offLocalExileSteps('Lock 2d + Reforge speed (2 mods)'), ['harvestReforgeAfterLock'])
  assert.deepEqual(offLocalExileSteps('Lock 2d + Reforge life -> Aug fire'), ['harvestAugmentAfterMetamod', 'harvestReforgeAfterLock'])
  assert.deepEqual(offLocalExileSteps('Lock 2d + Veiled/Reforge'), ['veiledChaos'])
  assert.deepEqual(offLocalExileSteps('Harvest Reforge (life)'), [])
})
