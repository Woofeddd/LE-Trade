import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { fills, rewardOf, Services, WINDOW, type BossJob } from '../src/domain/services.ts'
import type { Market } from '../src/domain/market.ts'
import type { RateSource } from '../src/domain/rates.ts'
import type { Item } from '../src/domain/types.ts'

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
})

test('boss jobs: one boss per run, and they fail when their hour runs out', () => {
  const market = { leagueSeed: 7, phase: { leagueDay: 10 }, offers: new Map() } as unknown as Market
  const services = new Services(new DatabaseSync(':memory:'), market, { chaosPer: () => 200 } as unknown as RateSource)
  const now = 5 * WINDOW + 1000
  const bosses = services.board(now).bosses
  const byBoss = Map.groupBy(bosses, b => b.boss)
  const [first, ...others] = [...byBoss.values()]
  assert.ok(first.length >= 1 && others.length >= 1, 'every boss has clients')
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
