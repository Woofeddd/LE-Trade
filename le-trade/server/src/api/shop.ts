// The Shop tab's API: stash tabs bought for in-game currency, added in game by the le-trade-bridge mod (StashShop.cs).
//  GET  /api/le/profiles/:p/shop/stashtabs          what the shop sells, with how many of each the player has
//  POST /api/le/profiles/:p/shop/stashtabs  {id}    buy one (paid from the personal stash: Chaos, else Divines)
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance, FastifyReply } from 'fastify'
import type { BridgeClient } from '../domain/localexile.ts'
import type { Market } from '../domain/market.ts'
import type { RateSource } from '../domain/rates.ts'
import type { StashSnapshot, WealthTracker } from '../domain/wealth.ts'
import { DATA_DIR } from '../paths.ts'
import { isProfileName } from '../domain/profile-name.ts'

export interface ShopTab { id: string; name: string; type: number; size: string; price: number; unit: 'chaos' | 'divine'; max: number; colour: [number, number, number] }
export const STASH_TABS = (JSON.parse(readFileSync(join(DATA_DIR, 'stash-shop.json'), 'utf8')) as { tabs: ShopTab[] }).tabs
/** AccountStash.Types names, as the stash snapshot gives a tab's type. */
const TYPE_NAMES: Record<number, string> = { 0: 'NormalStash', 1: 'PremiumStash', 7: 'QuadStash' }

export function registerShopApi(app: FastifyInstance, wealth: Pick<WealthTracker, 'snapshotOf'>, market: Pick<Market, 'merchantShopsOf'>,
  rates: Pick<RateSource, 'chaosPer'>, mod: Pick<BridgeClient, 'request'> | null): void {
  const snapshotOf = (p: string, reply: FastifyReply): StashSnapshot | null => {
    if (!isProfileName(p)) { void reply.code(400).send({ error: 'invalid profile name' }); return null }
    if (!mod) { void reply.code(409).send({ error: 'The Shop works in game: LE.trade is not connected to LocalExile' }); return null }
    const s = wealth.snapshotOf(p)
    if (!s) { void reply.code(409).send({ error: 'Log in with a character in game first: the Shop is paid from your stash' }); return null }
    return s
  }
  const owned = (s: StashSnapshot, t: ShopTab) => t.type === 2
    ? market.merchantShopsOf(s.account).filter(m => m.league === s.league).reduce((n, m) => n + m.tabs.length, 0)
    : s.tabs.filter(x => x.type === TYPE_NAMES[t.type]).length
  const divineChaos = () => rates.chaosPer('divine')

  app.get<{ Params: { profile: string } }>('/api/le/profiles/:profile/shop/stashtabs', async (req, reply) => {
    const s = snapshotOf(req.params.profile, reply); if (!s) return
    return { divineChaos: divineChaos(), tabs: STASH_TABS.map(t => ({ id: t.id, name: t.name, size: t.size, price: t.price, unit: t.unit, max: t.max, owned: owned(s, t) })) }
  })

  app.post<{ Params: { profile: string }; Body: { id?: string } }>('/api/le/profiles/:profile/shop/stashtabs', async (req, reply) => {
    const t = STASH_TABS.find(x => x.id === req.body?.id)
    if (!t) return reply.code(404).send({ error: 'no such stash tab' })
    const s = snapshotOf(req.params.profile, reply); if (!s) return
    if (owned(s, t) >= t.max) return reply.code(409).send({ error: `You already have ${t.max} ${t.name}s, the most the shop sells.` })
    const div = Math.round(divineChaos())
    const priceChaos = Math.max(1, Math.round(t.unit === 'divine' ? t.price * divineChaos() : t.price))
    const [r, g, b] = t.colour
    const res = await mod!.request<{ owned: number }>('stashtab', {
      account: s.account, league: s.league, type: t.type, name: t.name, colour: { r, g, b }, max: t.max, priceChaos, divineChaos: div,
    })
    if (!res.ok) return reply.code(409).send({ error: res.message })
    return { ok: true, message: res.message, owned: res.data?.owned ?? owned(s, t) + 1 }
  })
}
