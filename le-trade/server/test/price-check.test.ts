// PLAN-OVERLAY.md phase 1: the game's item text (Ctrl+C / Ctrl+Alt+C) -> LE.trade item, Fair Value, filters, offers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { SimulatedInventory } from '../src/domain/bridge.ts'
import { catalogMods } from '../src/domain/catalog.ts'
import { phaseTable } from '../src/domain/data.ts'
import { generateItem } from '../src/domain/generator.ts'
import { Market } from '../src/domain/market.ts'
import { RateSource } from '../src/domain/rates.ts'
import { Rng } from '../src/domain/rng.ts'
import { findBase, matchMods, parseItemText } from '../src/domain/clipboard-parser.ts'
import { priceCheck, PriceCheckError } from '../src/domain/price-check.ts'
import { buildRates, exchangeData } from '../src/domain/faustus.ts'
import { league } from '../src/domain/league.ts'
import type { Item, ItemMod, Phase } from '../src/domain/types.ts'

const market = new Market(new DatabaseSync(':memory:'), new SimulatedInventory(new DatabaseSync(':memory:')), new RateSource(), 1)
const SEP = '\n--------\n'

const RARE_PLAIN = ['Item Class: Boots', 'Rarity: Rare', 'Dread Spark', 'Two-Toned Boots'].join('\n') + SEP +
  ['Quality: +20% (augmented)', 'Evasion Rating: 174 (augmented)', 'Energy Shield: 36 (augmented)'].join('\n') + SEP +
  ['Requirements:', 'Level: 70', 'Dex: 62', 'Int: 62'].join('\n') + SEP + 'Sockets: B-G-B-R' + SEP + 'Item Level: 86' + SEP +
  '+11% to Cold and Lightning Resistances (implicit)' + SEP +
  ['+82 to maximum Life', '30% increased Movement Speed', '+42% to Fire Resistance', '+40% to Cold Resistance'].join('\n') + SEP + 'Corrupted'

test('plain Ctrl+C rare: base, implicit, mods, flags, Fair Value and offers', () => {
  const p = parseItemText(RARE_PLAIN)!
  assert.equal(p.rarity, 'Rare'); assert.equal(p.name, 'Dread Spark'); assert.equal(p.typeLine, 'Two-Toned Boots')
  assert.equal(p.ilvl, 86); assert.equal(p.quality, 20); assert.deepEqual(p.sockets, ['BGBR']); assert.equal(p.corrupted, true); assert.equal(p.advanced, false)
  const base = findBase(p)!
  assert.equal(base.name, 'Two-Toned Boots')
  const m = matchMods(p, base)
  assert.deepEqual(m.unmatched, [])
  const ids = m.mods.map(x => x.mod.id)
  assert.ok(ids.some(id => id.startsWith('IncreasedLife')), ids.join())
  assert.ok(ids.some(id => id.startsWith('MovementVelocity')), ids.join())
  assert.equal(m.mods.find(x => x.mod.id.startsWith('IncreasedLife'))!.mod.values[0], 82)
  const r = priceCheck(RARE_PLAIN, market)
  assert.equal(r.kind, 'item')
  assert.ok(r.fairValueChaos! > 0)
  assert.equal(r.approximate, true)
  assert.ok(r.breakdown, 'hybrid breakdown')
  assert.ok(r.filters.some(f => f.selected), 'useful mods are preselected')
  assert.ok(r.listings && r.listings.searchId.length > 0)
})

test('advanced Ctrl+Alt+C: headers with names and tiers, roll ranges stripped', () => {
  const life = [...catalogMods.values()].find(d => d.id === 'IncreasedLife7')!
  const text = ['Item Class: Rings', 'Rarity: Rare', 'Storm Loop', 'Two-Stone Ring'].join('\n') + SEP +
    ['Requirements:', 'Level: 50'].join('\n') + SEP + 'Item Level: 84' + SEP +
    ['{ Implicit Modifier — Elemental, Cold, Lightning, Resistance }', '+14(12-16)% to Fire and Lightning Resistances (implicit)'].join('\n') + SEP +
    [`{ Prefix Modifier "${life.name}" (Tier: 5) — Life }`, '+107(100-114) to maximum Life',
      '{ Master Crafted Suffix Modifier "Upgraded" (Rank: 3) — Attack, Speed }', '+16(13-16)% to Fire Resistance (crafted)'].join('\n')
  const p = parseItemText(text)!
  assert.equal(p.advanced, true)
  assert.equal(p.groups.find(g => g.name === life.name)?.lines[0], '+107 to maximum Life')
  const m = matchMods(p, findBase(p)!)
  assert.ok(m.mods.some(x => x.mod.id === 'IncreasedLife7' && x.mod.values[0] === 107), m.mods.map(x => x.mod.id).join())
  assert.ok(m.mods.some(x => x.mod.id === 'FireAndLightningResistImplicitRing1' && x.mod.values[0] === 14))
  assert.deepEqual(m.unmatched, [])
  const r = priceCheck(text, market)
  assert.equal(r.kind, 'item'); assert.ok(r.fairValueChaos! > 0); assert.equal(r.approximate, false)
})

test('advanced text without "(implicit)": Eldritch implicits stay implicit, influence flags are no mods', () => {
  const text = ['Item Class: Body Armours', 'Rarity: Rare', 'Armageddon Cloak', 'Twilight Regalia'].join('\n') + SEP + 'Item Level: 84' + SEP +
    ['{ Searing Exarch Implicit Modifier (Grand) — Caster, Curse }', '9% increased Effect of your Curses',
      '{ Eater of Worlds Implicit Modifier (Grand) — Physical, Chaos }', '11% of Physical Damage from Hits taken as Chaos Damage'].join('\n') + SEP +
    ['{ Prefix Modifier "Indomitable" (Tier: 3) — Defences, Energy Shield }', '85(80-91)% increased Energy Shield',
      '{ Master Crafted Suffix Modifier "of Craft" (Rank: 2) — Physical }', '3% additional Physical Damage Reduction',
      'Searing Exarch Item', 'Eater of Worlds Item'].join('\n')
  const p = parseItemText(text)!
  assert.deepEqual(p.groups.map(g => g.section), ['implicit', 'implicit', 'explicit', 'explicit'])
  assert.deepEqual(p.groups.at(-1)!.lines, ['3% additional Physical Damage Reduction'])
  assert.ok(!p.modLines.includes('Searing Exarch Item'))
})

test('generated rares survive the advanced text round trip (>= 90 % exact)', () => {
  const rng = new Rng(11)
  const phase = { ...(phaseTable.phases as Phase[])[3], qualityBias: 0 }
  const advanced = (it: Item) => {
    const mk = (mods: ItemMod[], implicit: boolean) => mods.filter(m => !m.veiled).flatMap(m => [
      implicit ? '{ Implicit Modifier }' : `{ ${m.crafted ? 'Master Crafted ' : m.fractured ? 'Fractured ' : ''}${m.kind === 'prefix' ? 'Prefix' : 'Suffix'} Modifier "${m.name}" (Tier: ${m.tier}) }`,
      ...m.lines.map(l => l.text + (implicit ? ' (implicit)' : m.crafted ? ' (crafted)' : m.fractured ? ' (fractured)' : '')),
    ]).join('\n')
    return ['Rarity: Rare', it.name, it.baseType].join('\n') + SEP + `Item Level: ${it.ilvl}` +
      (it.implicits?.length ? SEP + mk(it.implicits, true) : '') + (it.mods?.length ? SEP + mk(it.mods, false) : '')
  }
  let n = 0, ok = 0
  while (n < 200) {
    const it = generateItem(rng, phase)
    if (it.identified === false || it.rarity !== 'rare' || it.category === 'jewel.cluster') continue
    n++
    const p = parseItemText(advanced(it))!
    const want = [...(it.implicits ?? []), ...(it.mods ?? [])].filter(x => !x.veiled).map(x => x.id).sort()
    const got = matchMods(p, findBase(p)).mods.map(x => x.mod.id).sort()
    if (JSON.stringify(want) === JSON.stringify(got)) ok++
  }
  assert.ok(ok / n >= 0.9, `${ok}/${n}`)
})

test("everything Faustus trades has his price now; a card he does not trade is worth its reward", () => {
  const faustus = buildRates(Date.now(), t => market.leagueDayAt(t), league().seed, { historyHours: 0 })!.leagues.Standard
  const wrong: string[] = []
  for (const [id, it] of Object.entries(exchangeData!.items)) {
    if (id.endsWith('HardMode')) continue // has another item's name, the text cannot tell them apart
    const card = it.cat === 'Divination Cards'
    for (const [size, text] of [
      [2, `Item Class: Stackable Currency\nRarity: ${card ? 'Divination Card' : 'Currency'}\n${it.name}${SEP}Stack Size: 2/10${SEP}text`],
      [1, `Item Class: Map Fragments\nRarity: Normal\n${it.name}${SEP}Can be used in a personal Map Device.`],
    ] as const) {
      const want = faustus[id].chaos * size, got = priceCheck(text, market).fairValueChaos
      if (got == null || Math.abs(got - want) > Math.max(0.006, want * 0.002)) wrong.push(`${it.name}: ${got}, Faustus ${want}`)
    }
  }
  assert.deepEqual(wrong, [])
  const card = (name: string, size: string, reward: string) => priceCheck(`Item Class: Divination Cards\r\nRarity: Divination Card\r\n${name}\r\n--------\r\nStack Size: ${size}\r\n--------\r\n${reward}\r\n--------\r\nflavour`, market)
  const birth = card('Birth of the Three', '3/3', 'The Goddess Bound')
  assert.ok(birth.fairValueChaos! > 0 && /3 of them turn in for The Goddess Bound/.test(birth.message!), JSON.stringify(birth))
  const disabled = card('The Puzzle', '1/5', 'Disabled')
  assert.equal(disabled.fairValueChaos, null); assert.equal(disabled.message, 'Faustus does not trade this')
})

test('unique, gem, currency, map', () => {
  const unique = priceCheck(['Item Class: Body Armours', 'Rarity: Unique', 'Tabula Rasa', 'Simple Robe'].join('\n') + SEP + 'Sockets: W-W-W-W-W-W' + SEP + 'Item Level: 70', market)
  assert.equal(unique.kind, 'item'); assert.ok(unique.fairValueChaos! > 0); assert.equal(unique.breakdown, undefined)

  const gem = priceCheck(['Item Class: Skill Gems', 'Rarity: Gem', 'Arc'].join('\n') + SEP + ['Lightning, Spell, Chaining', 'Level: 20 (Max)', 'Quality: +20% (augmented)'].join('\n'), market)
  assert.equal(gem.kind, 'gem'); assert.ok(gem.fairValueChaos! > 0)

  const div = priceCheck(['Item Class: Stackable Currency', 'Rarity: Currency', 'Divine Orb'].join('\n') + SEP + 'Stack Size: 3/20', market)
  assert.equal(div.kind, 'currency'); assert.equal(div.stack?.size, 3)
  assert.ok(div.fairValueChaos! > 3 * 50, String(div.fairValueChaos))

  const map = priceCheck(['Item Class: Maps', 'Rarity: Rare', 'Doom Trail', 'Strand Map'].join('\n') + SEP + 'Map Tier: 16' + SEP + 'Item Level: 83' + SEP +
    ['Monsters reflect 18% of Physical Damage', 'Players cannot Regenerate Life, Mana or Energy Shield', 'Area has patches of Burning Ground'].join('\n'), market)
  assert.equal(map.kind, 'map'); assert.equal(map.fairValueChaos, 5)
  assert.deepEqual(map.warnings.map(w => w.label).sort(), ['No Regen', 'Reflect'])
})

test('not an item text', () => {
  assert.throws(() => priceCheck('hello', market), PriceCheckError)
})

test('no offers as copied: any base first, then lower minimums, and the least useful mods are left out before the useful ones', () => {
  const text = ['Item Class: Boots', 'Rarity: Rare', 'Doom Spark', 'Two-Toned Boots'].join('\n') + SEP + 'Item Level: 86' + SEP +
    ['+99 to maximum Life', '35% increased Movement Speed', '+14% chance to Suppress Spell Damage', '+47% to Fire Resistance',
      '+47% to Cold Resistance', '+35% to Chaos Resistance'].join('\n')
  const r = priceCheck(text, market)
  assert.ok(r.listings)
  if (!r.relaxed?.length) return // the market happens to hold such boots: nothing to relax
  assert.match(r.relaxed[0], /^any Boots base$/)
  const kept = r.filters.filter(f => f.selected)
  const left = r.filters.filter(f => r.relaxed!.includes(`left out ${f.text}`))
  for (const l of left) for (const k of kept) assert.ok(l.utility <= k.utility, `${l.text} (${l.utility}) left out before ${k.text} (${k.utility})`)
  assert.ok(kept.length >= 2)
  if (r.relaxed.some(x => x.startsWith('any '))) assert.equal(r.query?.query.type, undefined)
})
