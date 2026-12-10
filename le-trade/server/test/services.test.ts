import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  AURA_BOT_BUILDS, AURA_BOTS, BOSS_EXTRA_FEE_SHARE, BOSS_TIERS, BOSSES, BULK_MULT, CRAFT_MULT, PARTY_SLOT_BASE_DIV, WANTED_MULT,
  bossExtraReward, bossReward, botBridgePayload, botPriceDiv, botStrength, bulkEachChaos, checkBotRental, craftRewardChaos,
  difficultyOf, effectiveMf, fills, levelFactor, minBulkHandIn, rewardOf, Services, stripForTarget, wantedPayChaos, WINDOW,
  type BossJob, type BotRole, type BotStage,
} from '../src/domain/services.ts'
import { nightmareMapPrice } from '../src/domain/maps.ts'
import { isModUseful } from '../src/domain/mod-profile.ts'
import type { Market } from '../src/domain/market.ts'
import type { RateSource } from '../src/domain/rates.ts'
import type { Item, ItemMod, Offer } from '../src/domain/types.ts'

test('rewards are whole Divines first, the rest in Chaos', () => {
  assert.deepEqual(rewardOf(450, 200), [{ currency: 'divine', amount: 2 }, { currency: 'chaos', amount: 50 }])
  assert.deepEqual(rewardOf(80, 200), [{ currency: 'chaos', amount: 80 }])
  assert.deepEqual(rewardOf(400, 200), [{ currency: 'divine', amount: 2 }])
})

test('an item fills a request by class, base and each stat summed over its lines', () => {
  const line = (trade: string, value: number) => ({ text: `+${value}`, trade, value })
  const item = {
    id: 'x', name: 'Doom Stride', baseType: 'Titan Greaves', slot: 'boots', class: 'Boots', ilvl: 84, w: 2, h: 2, meta: false,
    implicits: [], mods: [
      { id: 'a', name: '', kind: 'prefix', tier: 1, level: 1, values: [], lines: [line('life', 50)] },
      { id: 'b', name: '', kind: 'suffix', tier: 1, level: 1, values: [], lines: [line('life', 25), line('ms', 25)] },
    ],
  } as unknown as Item
  assert.ok(fills(item, { slot: 'Boots', mods: [{ trade: 'life', text: '', min: 70 }, { trade: 'ms', text: '', min: 25 }] }))
  assert.ok(!fills(item, { slot: 'Boots', mods: [{ trade: 'life', text: '', min: 80 }] }))
  assert.ok(!fills(item, { slot: 'Gloves', mods: [{ trade: 'life', text: '', min: 10 }] }))
  assert.ok(!fills(item, { slot: 'Boots', base: 'Slink Boots', mods: [{ trade: 'life', text: '', min: 10 }] }))
  // craft jobs name an ilvl: the item must reach it and still be craftable
  const craft = { slot: 'Boots', ilvl: 84, mods: [{ trade: 'life', text: '', min: 70 }] }
  assert.ok(fills(item, craft))
  assert.ok(!fills(item, { ...craft, ilvl: 85 }))
  assert.ok(!fills({ ...item, corrupted: true } as Item, craft))
  assert.ok(!fills({ ...item, mirrored: true } as Item, craft))
  assert.ok(fills({ ...item, corrupted: true } as Item, { slot: 'Boots', mods: craft.mods }), 'wanted items may be corrupted')
})

test('boss jobs: one boss per run, and they fail when their hour runs out', () => {
  const market = { leagueSeed: 7, phase: { leagueDay: 10 }, offers: new Map() } as unknown as Market
  const services = new Services(new DatabaseSync(':memory:'), market, { chaosPer: () => 200 } as unknown as RateSource)
  const now = 5 * WINDOW + 1000
  const bosses = services.board(now).bosses
  const byBoss = Map.groupBy(bosses, b => b.boss)
  const [first, ...others] = [...byBoss.values()]
  assert.ok(first.length >= 1 && others.length >= 1, 'every boss has clients')
  for (const b of bosses) {
    assert.ok(b.rewardChaos > b.keyChaos, `${b.boss}: one client pays more than the key`)
    assert.ok(b.areas?.length, `${b.boss}: arena known for the client life scaling`)
  }
  services.accept('acc@L', 'boss', first[0].id, now)
  assert.throws(() => services.accept('acc@L', 'boss', others[0][0].id, now), /another boss/)
  assert.throws(() => services.accept('acc@L', 'boss', first[0].id, now), /already accepted/)
  const late = services.expire('acc@L', now + 61 * 60_000)
  assert.equal(late.length, 1)
  assert.equal(services.row(first[0].id, 'acc@L')?.status, 'failed')
  // A failed job can be accepted again.
  services.accept('acc@L', 'boss', first[0].id, now)
  assert.equal((services.row(first[0].id, 'acc@L')?.job as BossJob).boss, first[0].boss)
})

test('aurabots are backed by real player-to-player builds, derived aura effect, strength pricing and verified MTX', () => {
  assert.equal(AURA_BOTS.length, 18, '6 roles (3 aura, link, curse, mf) x 3 stages')
  assert.equal(AURA_BOT_BUILDS.length, AURA_BOTS.length)

  const seenIds = new Set<string>()
  const seenBuilds = new Set<string>()
  const seenMtx = new Set<string>()
  const forbiddenAscendancy = new Set(['Luminary'])
  const allowedPartyBonuses = new Set(['commander_of_darkness', 'radiant_faith', 'fortitude', 'ascendant_necromancer'])

  for (let i = 0; i < AURA_BOTS.length; i++) {
    const bot = AURA_BOTS[i]
    const build = AURA_BOT_BUILDS[i]
    assert.equal(bot.id, build.id)
    assert.ok(!seenIds.has(bot.id), `duplicate bot id ${bot.id}`)
    seenIds.add(bot.id)
    assert.ok(!seenBuilds.has(build.build.id), `duplicate source build ${build.build.id}`)
    seenBuilds.add(build.build.id)
    assert.ok(!seenMtx.has(build.mtx.id), `duplicate MTX combo ${build.mtx.id}`)
    seenMtx.add(build.mtx.id)

    // Real non-leveling player-to-player build (no Luminary, no Hand of Phrecia).
    assert.ok(build.build.treeNodeCount >= 60, `${bot.name} treeNodeCount >= 60`)
    assert.ok(build.passives.length >= 60, `${bot.name} connected passives >= 60`)
    assert.ok(build.ascendancyNodes.length >= 6, `${bot.name} has full ascendancy nodes`)
    // Luminary only for link bots: the 3.29 link supports are Luminary builds (its merc nodes do nothing on a bot).
    assert.ok(bot.role === 'link' || !forbiddenAscendancy.has(build.ascendancy), `${bot.name} must not use forbidden ascendancy`)
    assert.ok(build.equipment.length >= 8, `${bot.name} wears real equipment`)
    for (const eq of build.equipment) {
      assert.ok(!/hand of phrecia/i.test(eq.label) && !/hand of phrecia/i.test(eq.spec.unique ?? ''),
        `${bot.name} must not equip The Hand of Phrecia`)
    }

    // Auras strictly come from equipped gem groups; auraEffect matches derived breakdown.
    const equippedAuraIds = new Set(
      build.equipment.flatMap(e => e.gemGroups.flatMap(g => g.map(m => m.auraId).filter((x): x is string => Boolean(x)))),
    )
    const support = bot.role === 'link' || bot.role === 'curse' || bot.role === 'mf'
    if (!support) assert.ok(build.auras.length >= 4, `${bot.name} runs >= 4 shared auras`)
    // A support bot gives what its role says, from its own gem groups or gear; nobody else carries links, curses or MF.
    const gemIds = (key: 'linkId' | 'curseId') => new Set(build.equipment.flatMap(e => e.gemGroups.flatMap(g => g.map(m => m[key]).filter(Boolean))))
    assert.equal(build.links.length > 0, bot.role === 'link', `${bot.name} links`)
    assert.equal(build.curses.length > 0, bot.role === 'curse', `${bot.name} curses`)
    assert.equal(build.mf.iir + build.mf.iiq > 0, bot.role === 'mf', `${bot.name} item rarity / quantity`)
    for (const l of build.links) assert.ok(gemIds('linkId').has(l.id), `${bot.name} link ${l.id} is socketed`)
    for (const c of build.curses) {
      assert.ok(gemIds('curseId').has(c.id), `${bot.name} curse ${c.id} is socketed`)
      assert.ok(build.equipment.some(e => e.gemGroups.some(g => g.some(m => m.curseId === c.id) && g.some(m => /Blasphemy Support$/.test(m.name)))),
        `${bot.name} curse ${c.id} runs under Blasphemy`)
    }
    for (const a of build.auras) {
      assert.ok(equippedAuraIds.has(a.id), `${bot.name} aura ${a.id} must exist in equipped gem groups`)
      assert.ok(a.totalAuraEffectPct >= build.auraEffectBreakdown.base, `${bot.name} ${a.id} total effect >= base`)
    }
    assert.equal(bot.auraEffect, build.auraEffectBreakdown.average)
    if (!support) assert.ok(bot.auraEffect > 0, `${bot.name} has positive derived aura effect`)

    // Only LocalExile-implemented party ascendancy bonuses count toward strength & price.
    for (const bonus of build.ascendancyBonuses) {
      assert.ok(allowedPartyBonuses.has(bonus.id), `${bot.name} bonus ${bonus.id} must be implemented in LocalExile`)
    }

    // Transparent strength-based pricing (never hardcoded).
    assert.equal(bot.strength, botStrength(build).total)
    assert.equal(bot.priceDiv, botPriceDiv(build))
    assert.ok(bot.priceDiv >= 0.1, `${bot.name} priceDiv >= 0.10`)
    assert.equal(Math.round(bot.priceDiv * 20), bot.priceDiv * 20, `${bot.name} priceDiv rounded to 0.05 div`)

    // Verified offline poe.fashion MTX combo.
    assert.ok(build.mtx.pieces.length >= 4, `${bot.name} MTX combo has >= 4 pieces`)
    assert.ok(build.mtx.pieces.some(p => p.slot === 1), `${bot.name} MTX combo includes Body Armour`)
    const slots = new Set<number>()
    for (const p of build.mtx.pieces) {
      assert.ok(p.slot >= 1 && p.slot < 50, `${bot.name} MTX slot ${p.slot} in client range`)
      assert.ok(!slots.has(p.slot), `${bot.name} duplicate MTX slot ${p.slot}`)
      slots.add(p.slot)
      assert.ok(p.hash > 0 && p.recordId > 0, `${bot.name} MTX ${p.name} has valid hash & recordId`)
    }

    // Bridge payload contains the full build.
    const payload = botBridgePayload(bot.id)
    assert.ok(payload, `${bot.name} bridge payload exists`)
    assert.equal(payload.name, bot.name)
    assert.equal(payload.ascendancy, bot.ascendancy)
    assert.equal(payload.passives.length, build.passives.length)
    assert.equal(payload.equipment.length, build.equipment.length)
    assert.equal(payload.mtx.length, build.mtx.pieces.length)
    assert.equal(payload.role, bot.role)
    assert.deepEqual(payload.links.map(l => l.id), build.links.map(l => l.id))
    assert.deepEqual(payload.curses.map(c => c.id), build.curses.map(c => c.id))
  }

  assert.equal(botBridgePayload('nonexistent'), null)

  // Within each role, Mid maps -> Late maps -> Endgame prices increase strictly.
  const stages: BotStage[] = ['Mid maps', 'Late maps', 'Endgame']
  for (const role of ['damage', 'defense', 'utility', 'link', 'curse', 'mf'] as BotRole[]) {
    const byStage = stages.map(st => AURA_BOTS.find(b => b.role === role && b.stage === st))
    assert.ok(byStage.every(Boolean), `role ${role} covers all 3 stages`)
    assert.ok(byStage[0]!.priceDiv < byStage[1]!.priceDiv, `${role}: Mid maps < Late maps`)
    assert.ok(byStage[1]!.priceDiv < byStage[2]!.priceDiv, `${role}: Late maps < Endgame`)
  }
})

test('difficultyOf: more and better tiers score higher', () => {
  const easy = difficultyOf([{ tier: 8, tierCount: 8 }, { tier: 7, tierCount: 8 }])
  const hard = difficultyOf([1, 1, 1, 2].map(tier => ({ tier, tierCount: 8 })))
  assert.ok(easy < 0.5 && hard > 3.5, `${easy} ${hard}`)
  assert.equal(difficultyOf([{ tier: 3 }]), 0.5)
})

test('boss kills: every boss has a priced key on day 1 and 14, the Maven pays on her Nucleus, rewards never free', () => {
  for (const day of [1, 14]) {
    const market = { leagueSeed: 7, phase: { leagueDay: day }, offers: new Map() } as unknown as Market
    const bosses = new Services(new DatabaseSync(':memory:'), market, { chaosPer: () => 200 } as unknown as RateSource).board(0).bosses
    const offered = new Set(bosses.map(b => b.boss))
    for (const b of BOSSES) assert.ok(offered.has(b.boss), `day ${day}: ${b.boss} offered (key priced)`)
    for (const b of bosses) {
      const t = BOSS_TIERS[b.tier!]
      const floor = 'floor' in t ? t.floor : t.floorDiv * 200
      assert.ok(b.rewardChaos >= b.keyChaos + floor, `${b.boss}: ${b.rewardChaos} >= ${b.keyChaos} + ${floor}`)
    }
  }
  const maven = BOSSES.find(b => b.boss === 'The Maven')!
  assert.deepEqual(maven.kill, ['Metadata/Monsters/MavenBoss/MavenBrainBoss'])
  // Uber pinnacles that share the normal fight's monsters pay only in an Uber run; Tul and Esh both must die.
  assert.ok(BOSSES.filter(b => b.tier === 3 && !b.boss.includes('Incarnation')).every(b => b.uber && b.keys.length === 4))
  assert.ok(BOSSES.find(b => b.boss.startsWith('It That Was Tul'))!.killAll)
  assert.equal(bossReward(10, 1, 0, 200), 40)
  assert.equal(bossReward(1000, 1, 1, 200), 1450)
  assert.equal(bossReward(100, 3, 0, 200), 300)
})

test('boss split: client 1 pays key + fee, extra clients pay ~55% of solo fee, Nightmare key follows Allflame curve', () => {
  assert.equal(bossExtraReward(140, 100), Math.round(40 * BOSS_EXTRA_FEE_SHARE))
  assert.equal(bossExtraReward(400, 200), Math.round(200 * BOSS_EXTRA_FEE_SHARE))

  const market = { leagueSeed: 7, phase: { leagueDay: 14 }, offers: new Map() } as unknown as Market
  const services = new Services(new DatabaseSync(':memory:'), market, { chaosPer: () => 200 } as unknown as RateSource)
  const now = 5 * WINDOW + 1000
  const byBoss = Map.groupBy(services.board(now).bosses, b => b.boss)
  const group = [...byBoss.values()].find(list => list.length >= 3)!
  assert.ok(group, 'at least one boss has 3+ clients')

  const r1 = services.accept('acc@L', 'boss', group[0].id, now)
  const r2 = services.accept('acc@L', 'boss', group[1].id, now)
  const r3 = services.accept('acc@L', 'boss', group[2].id, now)
  const j1 = r1.job as BossJob, j2 = r2.job as BossJob, j3 = r3.job as BossJob
  assert.equal(j1.rewardChaos, group[0].rewardChaos, 'client 1 keeps full solo reward (key + fee)')
  assert.equal(j2.rewardChaos, bossExtraReward(group[1].rewardChaos, group[1].keyChaos), 'client 2 pays only extra carry fee')
  assert.equal(j3.rewardChaos, bossExtraReward(group[2].rewardChaos, group[2].keyChaos), 'client 3 pays only extra carry fee')
  assert.ok(j2.rewardChaos < j1.rewardChaos && j3.rewardChaos < j1.rewardChaos)

  // Nightmare Map key price tracks Allflame day curve (higher mid-league than day 1).
  assert.ok(nightmareMapPrice(1) >= 30 && nightmareMapPrice(53) > nightmareMapPrice(1))
  const day1Nightmare = new Services(
    new DatabaseSync(':memory:'),
    { leagueSeed: 7, phase: { leagueDay: 1 }, offers: new Map() } as unknown as Market,
    { chaosPer: () => 200 } as unknown as RateSource,
  ).board(0).bosses.find(b => b.key === 'Nightmare Map')!
  const day53Nightmare = new Services(
    new DatabaseSync(':memory:'),
    { leagueSeed: 7, phase: { leagueDay: 53 }, offers: new Map() } as unknown as Market,
    { chaosPer: () => 200 } as unknown as RateSource,
  ).board(0).bosses.find(b => b.key === 'Nightmare Map')!
  assert.equal(day1Nightmare.keyChaos, nightmareMapPrice(1))
  assert.equal(day53Nightmare.keyChaos, nightmareMapPrice(53))
  assert.ok(day53Nightmare.keyChaos > day1Nightmare.keyChaos)
})

test('wanted and craft rewards use stripped target Fair Value (no >15% wanted arbitrage, craft 1.25-1.55x)', () => {
  // Useful explicit mods from the real catalog + one junk mod to verify isModUseful filtering.
  const usefulMod = (id: string, kind: 'prefix' | 'suffix', trade: string, value: number): ItemMod => ({
    id, name: '', kind, tier: 1, tierCount: 8, level: 70, values: [value],
    lines: [{ text: `+${value} to stat`, trade, value }],
  })
  const mLife = usefulMod('IncreasedLife8', 'prefix', 'explicit.stat_3299347043', 95)
  const mMs = usefulMod('MovementVelocity5', 'prefix', 'explicit.stat_2250533757', 30)
  const mFire = usefulMod('FireResist7', 'suffix', 'explicit.stat_3372524247', 42)
  const mCold = usefulMod('ColdResist7', 'suffix', 'explicit.stat_4220027924', 42)
  const mJunk = usefulMod('NonExistentJunkMod', 'suffix', 'explicit.stat_junk_test', 10)
  assert.ok(isModUseful(mLife.id) && isModUseful(mMs.id) && isModUseful(mFire.id) && isModUseful(mCold.id))
  assert.ok(!isModUseful(mJunk.id))

  // Donor item carries influence, fracture, 6L sockets, corruption, quality and non-native implicit -> huge raw FV (2000c).
  const donor: Item = {
    id: 'donor-1', name: 'Gale Tread', baseType: 'Two-Toned Boots', slot: 'boots', class: 'Boots', rarity: 'rare',
    ilvl: 86, w: 2, h: 2, meta: false, quality: 28, sockets: ['RGBRGB'],
    corrupted: true, fractured: true, influences: { shaper: true, elder: true }, eldritch: true,
    implicits: [
      { id: 'FakeVaalImplicit', name: '', kind: 'implicit', tier: 1, level: 1, values: [1], lines: [{ text: '+1', trade: 'implicit.fake', value: 1 }] },
    ],
    mods: [
      { ...mLife, fractured: true },
      mMs,
      mFire,
      mCold,
      mJunk,
    ],
  }

  const stripped = stripForTarget(donor, [donor.mods![0], donor.mods![1]])
  assert.equal(stripped.influences, undefined)
  assert.equal(stripped.fractured, undefined)
  assert.equal(stripped.corrupted, undefined)
  assert.equal(stripped.sockets, undefined)
  assert.equal(stripped.quality, undefined)
  assert.equal(stripped.eldritch, undefined)
  assert.equal(stripped.implicits, undefined, 'non-native implicit stripped')
  assert.equal(stripped.mods?.length, 2)
  assert.ok(stripped.mods!.every(m => !m.fractured && !m.crafted && !m.veiled))

  // Stub market: donor offer lists at 2000c, but stripped target fairValue is 60c per 2 mods / 90c per 3 / 120c per 4.
  const offer = { id: 'o1', item: donor, price: { amount: 2000, currency: 'chaos' }, priceChaos: 2000, fairValueChaos: 2000, seller: null, indexedAt: 0, expiresAt: 1e15 } as Offer
  const strippedFair = (item: Item) => (item.mods?.length ?? 0) * 30
  const market = {
    leagueSeed: 19,
    phase: { leagueDay: 14 },
    offers: new Map([['o1', offer]]),
    fairValue: (item: Item) => {
      assert.equal(item.influences, undefined, 'fairValue called on stripped target')
      assert.equal(item.fractured, undefined, 'fairValue called on stripped target')
      return strippedFair(item)
    },
  } as unknown as Market
  const board = new Services(new DatabaseSync(':memory:'), market, { chaosPer: () => 200 } as unknown as RateSource).board(WINDOW)
  assert.ok(board.wanted.length > 0 && board.crafts.length > 0)
  for (const w of board.wanted) {
    assert.ok(w.mods.every(m => m.trade !== 'explicit.stat_junk_test'), 'junk mods excluded')
    const targetFv = w.mods.length * 30
    assert.ok(w.payChaos >= targetFv, `wanted ${w.payChaos} >= ${targetFv}`)
    assert.ok(w.payChaos <= targetFv * 1.15, `wanted ${w.payChaos} <= 1.15 * ${targetFv} (no >15% arbitrage)`)
  }
  for (const c of board.crafts) {
    assert.ok(c.mods.every(m => m.trade !== 'explicit.stat_junk_test'), 'junk mods excluded')
    const targetFv = c.mods.length * 30
    assert.ok(c.rewardChaos >= Math.floor(targetFv * CRAFT_MULT[0]), `craft ${c.rewardChaos} >= 1.25 * ${targetFv}`)
    assert.ok(c.rewardChaos <= Math.ceil(targetFv * CRAFT_MULT[1]), `craft ${c.rewardChaos} <= 1.55 * ${targetFv}`)
  }
  assert.ok(wantedPayChaos(100, 2, 0) === Math.round(100 * WANTED_MULT[0]))
  assert.ok(wantedPayChaos(100, 3, 1) === Math.round(100 * WANTED_MULT[1]))
  assert.ok(wantedPayChaos(5, 3, 1) <= 5 * 1.15)
  assert.ok(craftRewardChaos(100, 2, 0) === Math.round(100 * CRAFT_MULT[0]))
  assert.ok(craftRewardChaos(100, 4, 1) === Math.round(100 * CRAFT_MULT[1]))
})

test('bulk wanted pays 1.03-1.12x Faustus (higher for larger lots) and requires >=25% or remaining', () => {
  const small = bulkEachChaos(10, 5, 0.5)
  const large = bulkEachChaos(10, 200, 0.5)
  assert.ok(small >= 10 * BULK_MULT[0] && small <= 10 * BULK_MULT[1])
  assert.ok(large >= 10 * BULK_MULT[0] && large <= 10 * BULK_MULT[1])
  assert.ok(large > small, `larger lot (${large}) pays higher premium than small lot (${small})`)

  const market = { leagueSeed: 7, phase: { leagueDay: 14 }, offers: new Map() } as unknown as Market
  const bulk = new Services(new DatabaseSync(':memory:'), market, { chaosPer: () => 200 } as unknown as RateSource).board(WINDOW).bulk
  assert.ok(bulk.length > 0)
  for (const b of bulk) {
    assert.ok(b.eachChaos > b.marketEachChaos, `${b.what}: ${b.eachChaos} > ${b.marketEachChaos}`)
    assert.ok(b.eachChaos <= +(b.marketEachChaos * BULK_MULT[1] + 0.01).toFixed(2), `${b.what}: ${b.eachChaos} within 1.12x`)
  }

  assert.equal(minBulkHandIn(100, 0), 25)
  assert.equal(minBulkHandIn(100, 80), 20, 'allows handing in remaining < 25%')
  assert.equal(minBulkHandIn(5, 0), 2)
  assert.equal(minBulkHandIn(10, 10), 0)
})

test('support bots: party slot base, low-level aura decay, MF diminishing returns, and max 1 link / max 1 MF cap', () => {
  // Party slot base ensures even an empty bot costs at least PARTY_SLOT_BASE_DIV.
  assert.equal(botPriceDiv({ auras: [], ascendancyBonuses: [], stage: 'Mid maps' }), PARTY_SLOT_BASE_DIV)
  // Low-level utility auras (e.g. Lv 1 Clarity) drop cleanly below Lv 15.
  assert.ok(levelFactor(1) < 0.1, `Lv 1 factor ${levelFactor(1)} < 0.1`)
  assert.ok(levelFactor(14) < levelFactor(15) && levelFactor(15) === 0.8 && levelFactor(20) === 1)
  // LocalExile DR on MF IIR/IIQ.
  const mf245 = effectiveMf(245, 0)
  assert.ok(mf245.iir > 150 && mf245.iir < 155, `245% raw IIR -> ~151.9% effective (got ${mf245.iir})`)
  assert.ok(effectiveMf(200, 0).iir < 2 * effectiveMf(100, 0).iir, 'diminishing returns on IIR')
  // Max 1 link and max 1 MF bot active simultaneously; multiple aura bots still allowed up to MAX_BOTS.
  assert.doesNotThrow(() => checkBotRental([{ role: 'damage' }, { role: 'defense' }], { role: 'utility' }))
  assert.throws(() => checkBotRental([{ role: 'damage' }, { role: 'defense' }, { role: 'utility' }], { role: 'mf' }), /already have 3 bots/)
  assert.throws(() => checkBotRental([{ role: 'link' }], { role: 'link' }), /Link bot/)
  assert.throws(() => checkBotRental([{ role: 'mf' }], { role: 'mf' }), /MF bot/)
  assert.doesNotThrow(() => checkBotRental([{ role: 'link' }], { role: 'mf' }))
})
