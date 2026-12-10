// Shop > Stash Tabs: price in chaos to the mod, the max per type, unknown types, no game connection.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import Fastify from 'fastify'
import { registerShopApi, STASH_TABS } from '../src/api/shop.ts'

const snapshot = {
  account: 'acc', league: 'Allflame', tabs: [
    { type: 'NormalStash' }, { type: 'NormalStash' }, { type: 'PremiumStash' }, { type: 'QuadStash' },
  ],
}

function app(opts: { mod?: boolean; merchantTabs?: number; answer?: { ok: boolean; message: string; data?: unknown } } = {}) {
  const sent: Record<string, unknown>[] = []
  const a = Fastify()
  registerShopApi(a,
    { snapshotOf: (p: string) => (p === 'me' ? snapshot : null) as never },
    { merchantShopsOf: () => [{ league: 'Allflame', tabs: Array(opts.merchantTabs ?? 2).fill({}) }] as never },
    { chaosPer: () => 200 },
    opts.mod === false ? null : { request: (async (_action: string, body: Record<string, unknown>) => { sent.push(body); return opts.answer ?? { ok: true, message: 'ok', data: { owned: 3 } } }) as never })
  return { a, sent }
}
const buy = (a: ReturnType<typeof Fastify>, id: string, profile = 'me') => a.inject({ method: 'POST', url: `/api/le/profiles/${profile}/shop/stashtabs`, payload: { id } })

test('the shop lists every tab with what the player owns', async () => {
  const { a } = app({ merchantTabs: 3 })
  const r = (await a.inject({ url: '/api/le/profiles/me/shop/stashtabs' })).json()
  const owned = Object.fromEntries(r.tabs.map((t: { id: string; owned: number }) => [t.id, t.owned]))
  assert.deepEqual(owned, { normal: 2, premium: 1, quad: 1, merchant: 3 })
  assert.equal(r.tabs.length, STASH_TABS.length)
})

test('buying sends the price in chaos (divine prices at the rate) and the tab type', async () => {
  const { a, sent } = app()
  assert.equal((await buy(a, 'quad')).statusCode, 200)
  assert.equal((await buy(a, 'normal')).statusCode, 200)
  assert.deepEqual([sent[0].type, sent[0].priceChaos, sent[0].divineChaos], [7, 200, 200])
  assert.deepEqual([sent[1].type, sent[1].priceChaos], [0, 20])
})

test('refused: unknown tab, at the max, not in game, no mod, the mod says no', async () => {
  assert.equal((await buy(app().a, 'currency')).statusCode, 404)
  assert.equal((await buy(app({ merchantTabs: 10 }).a, 'merchant')).statusCode, 409)
  assert.equal((await buy(app().a, 'quad', 'other')).statusCode, 409)
  assert.equal((await buy(app({ mod: false }).a, 'quad')).statusCode, 409)
  const no = await buy(app({ answer: { ok: false, message: 'Your stash holds neither 200 Chaos Orbs nor 1 Divine Orb.' } }).a, 'quad')
  assert.deepEqual([no.statusCode, no.json().error], [409, 'Your stash holds neither 200 Chaos Orbs nor 1 Divine Orb.'])
})
