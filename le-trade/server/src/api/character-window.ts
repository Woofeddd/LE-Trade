// The official API's inventory/stash endpoints (/character-window/*), served from the Simulated Inventory and used
// by LE.trade's inventory page (web/src/inventory).
// A Profile is shown as one character of the account with the same name.
// - owned items fill the Main Inventory (12x5); what does not fit goes to stash tab "Purchases"
// - the Profile's Listings sit in stash tab "Shop" with an in-game style price note ("~price 5 chaos")
// - LE mode (ADR 0005): instead of "Shop", the character's Merchant Tabs exactly as in game – same tabs, names, colours,
//   order and count, every item in its own cell, listed or not (the mod's snapshot, Market.merchantShops)
import type { FastifyInstance } from 'fastify'
import type { InventoryBridge } from '../domain/bridge.ts'
import type { Market } from '../domain/market.ts'
import type { Item } from '../domain/types.ts'
import { itemJson } from './item-json.ts'
import { prefetchIcons } from './web.ts'
import { LEAGUE } from './trade.ts'
import { isProfileName } from '../domain/profile-name.ts'
const STASH_W = 12, STASH_H = 12
const TABS = [
  { n: 'Purchases', type: 'NormalStash', colour: { r: 124, g: 84, b: 54 } },
  { n: 'Shop', type: 'PremiumStash', colour: { r: 200, g: 40, b: 40 } },
]

/** Placement on a w x h grid: items with a chosen cell (invX/invY) first, then first-fit; returns placed items and the ones that did not fit. */
export function pack(items: Item[], w: number, h: number, usePos = false): { placed: { item: Item; x: number; y: number }[]; rest: Item[] } {
  const used: boolean[][] = Array.from({ length: h }, () => Array(w).fill(false))
  const placed: { item: Item; x: number; y: number }[] = [], rest: Item[] = []
  const free = (x: number, y: number, iw: number, ih: number) => {
    if (x + iw > w || y + ih > h) return false
    for (let j = y; j < y + ih; j++) for (let i = x; i < x + iw; i++) if (used[j][i]) return false
    return true
  }
  const fixed = usePos ? items.filter(i => i.invX !== undefined && i.invY !== undefined) : []
  const pending: Item[] = []
  for (const item of fixed) {
    const x = item.invX!, y = item.invY!
    if (!free(x, y, item.w, item.h)) { pending.push(item); continue }
    for (let j = y; j < y + item.h; j++) for (let i = x; i < x + item.w; i++) used[j][i] = true
    placed.push({ item, x, y })
  }
  for (const item of [...items.filter(i => !fixed.includes(i)), ...pending]) {
    let ok = false
    for (let x = 0; x < w && !ok; x++) for (let y = 0; y < h && !ok; y++) {
      if (!free(x, y, item.w, item.h)) continue
      for (let j = y; j < y + item.h; j++) for (let i = x; i < x + item.w; i++) used[j][i] = true
      placed.push({ item, x, y }); ok = true
    }
    if (!ok) rest.push(item)
  }
  return { placed, rest }
}

function toApiItem(it: Item, x: number, y: number, inventoryId: string, note?: string) {
  return { ...itemJson(it, LEAGUE), verified: false, x, y, inventoryId, ...(note ? { note } : {}) }
}

export function registerCharacterWindow(app: FastifyInstance, market: Market, bridge: InventoryBridge): void {
  // Icons of every Profile's items (inventory, stash, own listings) are mirrored ahead of the first page view.
  const warm = (p: string) => prefetchIcons([...bridge.getItems(p), ...market.listingsOf(p).map(o => o.item)].map(i => itemJson(i, LEAGUE).icon), m => app.log.info(m))
  for (const p of bridge.listProfiles()) warm(p)
  // The legacy viewer posts form data.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)))
  })

  const profileOf = (q: Record<string, string | undefined> | undefined) => {
    const p = (q?.accountName ?? q?.character ?? '').trim()
    if (!isProfileName(p)) return null
    bridge.ensureProfile(p)
    return p
  }

  const layout = (profile: string) => {
    const all = bridge.getItems(profile)
    const equipped = all.filter(i => i.equipped)
    const inv = pack(all.filter(i => !i.equipped), 12, 5, true)
    const stash = pack(inv.rest, STASH_W, STASH_H)
    const shop = pack(market.listingsOf(profile).map(o => o.item), STASH_W, STASH_H)
    const notes = new Map(market.listingsOf(profile).map(o => [o.item.id, `~price ${o.price.amount} ${o.price.currency}`]))
    return { inv, stash, shop, notes, equipped }
  }

  const character = (p: string) => ({
    name: p, realm: 'pc', class: 'Templar', classId: 5, ascendancyClass: 0, league: LEAGUE, level: 1, experience: 0, current: true,
  })

  app.post<{ Body: Record<string, string> }>('/character-window/get-characters', async (req, reply) => {
    const p = profileOf(req.body)
    if (!p) return reply.code(400).send({ error: { code: 1, message: 'invalid account' } })
    return [character(p)]
  })

  app.post<{ Body: Record<string, string> }>('/character-window/get-items', async (req, reply) => {
    const p = profileOf(req.body)
    if (!p) return reply.code(400).send({ error: { code: 1, message: 'invalid character' } })
    warm(p) // the stash tabs are fetched next: their icons are ready by then
    const { inv, equipped } = layout(p)
    return {
      items: [
        ...equipped.map(item => toApiItem(item, item.equippedX ?? 0, 0, item.equipped!)),
        ...inv.placed.map(({ item, x, y }) => toApiItem(item, x, y, 'MainInventory')),
      ],
      character: character(p),
    }
  })

  /** The stash tabs of a Profile: "Purchases", then its Merchant Tabs as in game (LE mode) or the simulated "Shop". */
  const tabsOf = (p: string) => {
    const shops = market.merchantShopsOf(p)
    if (!shops.length) return TABS.map((t, i) => ({ n: t.n, type: t.type, colour: t.colour, merchant: i === 1, shop: null as null | (typeof shops)[number], tab: -1 }))
    const merchant = shops.flatMap(shop => shop.tabs.map(t => ({
      n: shops.length > 1 ? `${t.name} (${shop.league})` : t.name, type: 'TradeStash', colour: t.colour, merchant: true, shop, tab: t.tab,
    })))
    return [{ n: TABS[0].n, type: TABS[0].type, colour: TABS[0].colour, merchant: false, shop: null, tab: -1 }, ...merchant]
  }

  app.get<{ Querystring: Record<string, string> }>('/character-window/get-stash-items', async (req, reply) => {
    const p = profileOf(req.query)
    if (!p) return reply.code(400).send({ error: { code: 1, message: 'invalid account' } })
    const all = tabsOf(p)
    const tabIndex = Math.max(0, Math.min(all.length - 1, Number(req.query.tabIndex ?? 0) || 0))
    const { stash, shop, notes } = layout(p)
    const t = all[tabIndex]
    const items = t.shop
      // A Merchant Tab: each item in its own cell; a listed one carries its Price Note as the game shows it.
      ? t.shop.items.filter(e => e.tab === t.tab && e.item).map(e => ({ ...toApiItem(e.item!, e.x, e.y, `Stash${tabIndex + 1}`, e.offerId && e.note ? e.note : undefined), leListed: !!e.offerId }))
      : (tabIndex === 1 ? shop : stash).placed.map(({ item, x, y }) => toApiItem(item, x, y, `Stash${tabIndex + 1}`, notes.get(item.id)))
    const tabs = req.query.tabs === '1'
      ? all.map((x, i) => ({ n: x.n, i, id: `le-tab-${i}`, type: x.type, selected: i === tabIndex, colour: x.colour, hidden: false, merchant: x.merchant }))
      : undefined
    return { numTabs: all.length, ...(tabs ? { tabs } : {}), items }
  })

  // Endpoints the viewer may call that LE.trade has no data for.
  app.post('/character-window/get-mtx-items', async () => ({ items: [] }))
  app.get('/character-window/get-mtx-stash-items', async () => ({ items: [] }))
  app.get('/character-window/get-guild-stash-items', async () => ({ numTabs: 0, tabs: [], items: [] }))
}
