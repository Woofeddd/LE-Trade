// P0: magic and rare items roll as the game does (affix counts, side caps, families, item level, names, sockets).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { phaseTable } from '../src/domain/data.ts'
import { baseByName, catalogMods, rareWords } from '../src/domain/catalog.ts'
import { generateItem, rareAffixCount, rollSockets, sideCaps } from '../src/domain/generator.ts'
import { Rng } from '../src/domain/rng.ts'
import type { Item, Phase } from '../src/domain/types.ts'

const phases = phaseTable.phases as Phase[]
/** A phase that lists every roll as it drops (no "best of" selection). */
const raw: Phase = { ...phases[0], qualityBias: 0 }

const share = (xs: number[], v: number) => xs.filter(x => x === v).length / xs.length

test('rare affix counts are 4/5/6 at 8:3:1, jewels 3/4 at 13:7', () => {
  const rng = new Rng(1)
  const gear = Array.from({ length: 60000 }, () => rareAffixCount(rng, false))
  assert.ok(Math.abs(share(gear, 4) - 8 / 12) < 0.01)
  assert.ok(Math.abs(share(gear, 5) - 3 / 12) < 0.01)
  assert.ok(Math.abs(share(gear, 6) - 1 / 12) < 0.01)
  const jewels = Array.from({ length: 60000 }, () => rareAffixCount(rng, true))
  assert.ok(Math.abs(share(jewels, 3) - 0.65) < 0.01)
})

const items = (seed: number, n: number, phase = raw) => { const rng = new Rng(seed); return Array.from({ length: n }, () => generateItem(rng, phase)) }
const explicit = (it: Item) => it.mods.filter(m => !m.crafted && !m.veiled)

test('every rolled affix respects side caps, families and item level', () => {
  for (const it of items(2, 3000)) {
    if (it.rarity === 'normal') { assert.equal(it.mods.length, 0); continue }
    const jewel = it.category.startsWith('jewel')
    // Experimented bases move the caps (Simplex Amulet 1p/2s, Cogwork Ring 2p/4s): sideCaps.
    const [preCap, sufCap] = sideCaps(it.implicits, jewel ? 2 : 3).map(c => (it.rarity === 'magic' ? Math.min(1, c) : c))
    const pre = it.mods.filter(m => m.kind === 'prefix').length, suf = it.mods.length - pre
    assert.ok(pre <= preCap && suf <= sufCap, `${it.name}: ${pre}p/${suf}s`)
    const fams = it.mods.flatMap(m => catalogMods.get(m.id)?.families ?? [])
    assert.equal(new Set(fams).size, fams.length, `${it.name}: family twice`)
    for (const m of explicit(it)) assert.ok(m.level <= it.ilvl, `${m.id} lvl ${m.level} > ilvl ${it.ilvl}`)
  }
})

test('rares roll 4-6 affixes (jewels 3-4) and magic items 1-2, about half each', () => {
  const all = items(3, 6000)
  const rares = all.filter(it => it.rarity === 'rare' && !it.category.startsWith('jewel') && !it.influences)
  const counts = rares.map(it => explicit(it).length + it.mods.filter(m => m.veiled).length)
  assert.ok(Math.abs(share(counts, 4) - 8 / 12) < 0.05, `4 affixes ${share(counts, 4)}`)
  const rng = new Rng(4)
  const magic = Array.from({ length: 3000 }, () => generateItem(rng, raw, { category: 'armour.boots', ilvl: 84, normal: false, magic: true }))
  const mc = magic.map(it => it.mods.length)
  assert.ok(mc.every(n => n === 1 || n === 2))
  assert.ok(Math.abs(share(mc, 2) - 0.5) < 0.05, `2 affixes ${share(mc, 2)}`)
  // A one-affix magic item draws from prefixes and suffixes together, not 50/50 by side.
  assert.ok(magic.some(it => it.mods.length === 1 && it.mods[0].kind === 'prefix') && magic.some(it => it.mods.length === 1 && it.mods[0].kind === 'suffix'))
})

test('rare names are two Words.dat words the base can roll', () => {
  const list = (l: number) => new Set(rareWords.filter(w => w.list === l).map(w => w.text))
  const first = list(1), second = list(2)
  const named = items(5, 500).filter(i => i.rarity === 'rare' && i.name !== i.baseType)
  assert.ok(named.length > 300)
  for (const it of named) {
    const sp = it.name.indexOf(' ')
    assert.ok(first.has(it.name.slice(0, sp)) && second.has(it.name.slice(sp)), it.name)
  }
})

test('3.29 sockets: mostly white, item-level gates and class capacity', () => {
  const rng = new Rng(6)
  const body = baseByName.get('Vaal Regalia')!, boots = baseByName.get('Iron Greaves')!
  const rolls = Array.from({ length: 20000 }, () => rollSockets(rng, body, 84)!.join(''))
  const sockets = rolls.join('')
  const white = [...sockets].filter(c => c === 'W').length / sockets.length
  assert.ok(white > 0.65 && white < 0.8, `white ${white}`)
  assert.ok(rolls.some(s => s.length === 6) && rolls.every(s => s.length <= 6))
  assert.ok(Array.from({ length: 2000 }, () => rollSockets(rng, body, 30)!.join('').length).every(n => n <= 4))
  assert.ok(Array.from({ length: 2000 }, () => rollSockets(rng, boots, 84)!.join('').length).every(n => n <= 4))
})

test('later phases list better rolls without changing what can roll', () => {
  const tierScore = (its: Item[]) => {
    const ms = its.filter(i => i.rarity === 'rare').flatMap(explicit).filter(m => m.tierCount)
    return ms.reduce((s, m) => s + (m.tierCount! - m.tier + 1) / m.tierCount!, 0) / ms.length
  }
  const late = phases.reduce((a, p) => (p.qualityBias > a.qualityBias ? p : a))
  assert.ok(tierScore(items(7, 2000, late)) > tierScore(items(7, 2000, raw)) + 0.03)
})
