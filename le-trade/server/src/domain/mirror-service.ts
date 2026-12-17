// Step 5: Mirror Service (mirror-service.json).
// Rotates a curated selection of perfect 3.29.3 mirror-tier rares every `rotationHours` real hours.
// Every listing costs 1 Mirror of Kalandra + shop fee (in Divines, scaled gently by league day) and
// delivers a genuine Mirrored copy (`mirrored: true`, max rolls, all-white max links, 30% quality) —
// either directly to the profile's simulated inventory or via Faustus in LocalExile with dual-currency pricing.
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { DATA_DIR } from '../paths.ts'
import {
  affixRules, baseByName, catalogMods, computeProps, computeStats,
  rareWords, renderMod, withEffect,
  type CatalogBase, type CatalogMod,
} from './catalog.ts'
import type { InventoryBridge } from './bridge.ts'
import { fromGameItem, type GameItem } from './game-item.ts'
import { poolOf, sectionLines, slotOf, type PoolEntry } from './generator.ts'
import { toGiveSpec } from './item-spec.ts'
import { MarketError, type Market } from './market.ts'
import type { RateSource } from './rates.ts'
import { Rng } from './rng.ts'
import type { Item, ItemMod, Slot } from './types.ts'
import { pay } from './wallet.ts'

export interface MirrorModSpec {
  gen: 1 | 2
  pool?: 'base' | 'shaper' | 'elder' | 'hunter' | 'warlord' | 'redeemer' | 'crusader'
  family?: number
  stat?: string
  statPattern?: string
  tierRank?: number
}

export interface MirrorTemplate {
  id: string
  title: string
  build: string
  slot: Slot
  bases: string[]
  ilvl: number
  quality: number
  feeDivines: number
  influences?: string[]
  synthesisedImplicits?: string[]
  enchant?: string
  mods: MirrorModSpec[]
}

interface MirrorShop {
  id: string
  name: string
  /** The shop's character in game: holds the items, Faustus sells the copies in its name ("Contact" on the shop sites). */
  crafter: string
  /** Who crafted the items the shop holds ("Owner" on the shop sites). */
  owners: string[]
  /** The shop's fee level: low-fee shops below 1. */
  feeFactor: number
}

interface MirrorServiceTable {
  rotationHours: number
  itemsPerRotation: number
  /** Standard items shown on top of them (standard-mirrors.json). */
  standardPerRotation: number
  feeRoundingDivines: number
  minFeeDivines: number
  feeScaleByDay: { fromDay: number; factor: number }[]
  /** Chance per real hour that a shop is AFK: no travel and no copies until the next hour. */
  afkChance: number
  /** "Low fee" filter threshold in the web tab. */
  lowFeeDivines: number
  shops: MirrorShop[]
  templates: MirrorTemplate[]
}

export const mirrorServiceTable = JSON.parse(
  readFileSync(join(DATA_DIR, 'mirror-service.json'), 'utf8'),
) as MirrorServiceTable

/** A mirror item of the Standard league: fixed rolls and its own fee, which no league day or shop changes. */
export interface StandardMirror { id: string; feeDivines: number; feeMirrors?: number; item: GameItem }
const standardFile = join(DATA_DIR, 'standard-mirrors.json')
/** From scripts/import-standard-mirrors.ts; without the file the Mirror Service has its league items only. */
export const standardMirrors = (existsSync(standardFile) ? JSON.parse(readFileSync(standardFile, 'utf8')) : []) as StandardMirror[]

const HOUR_MS = 3_600_000

export interface MirrorListing {
  id: string
  templateId: string
  title: string
  build: string
  slot: Slot
  shop: string
  shopId: string
  crafter: string
  owner: string
  /** online, or AFK for the rest of this real hour (no travel, no copies). */
  status: 'online' | 'afk'
  feeDivines: number
  totalChaos: number
  copiesMirrored: number
  item: Item
}

export interface MirrorRotationView {
  rotationId: number
  rotationHours: number
  startedAt: number
  nextRotationAt: number
  leagueDay: number
  mirrorChaos: number
  divineChaos: number
  lowFeeDivines: number
  builds: string[]
  slots: Slot[]
  items: MirrorListing[]
}

// Rare names drawn from Words.dat by base tags so `/item_give` names the in-game item identically.
type Word = (typeof rareWords)[number]
const wordWeight = (w: Word, tags: string[]) => w.spawn?.find(([t]) => tags.includes(t))?.[1] ?? 0
const nameWords = new Map<string, Word[][]>()
function pickRareName(rng: Rng, base: CatalogBase): string {
  let lists = nameWords.get(base.id)
  if (!lists) {
    lists = [1, 2].map(l => rareWords.filter(w => w.list === l && wordWeight(w, base.tags) > 0))
    nameWords.set(base.id, lists)
  }
  const a = rng.weighted(lists[0], w => wordWeight(w, base.tags))
  const b = rng.weighted(lists[1], w => wordWeight(w, base.tags))
  return a && b ? a.text + b.text : base.name
}

/** Max-roll mod construction (all stat ranges at their best value, rendered with base prefix/suffix effect). */
function makePerfectMod(
  def: CatalogMod,
  kind: ItemMod['kind'],
  tierInfo?: { tier?: number; tierCount?: number },
  effect = 0,
): ItemMod {
  const values = def.stats.map(s => Math.max(s.min, s.max))
  const t = tierInfo?.tier ?? def.tier
  const tc = tierInfo?.tier ? tierInfo.tierCount : def.tierCount
  return {
    id: def.id,
    name: def.name,
    kind,
    tier: t,
    ...(tc ? { tierCount: tc } : {}),
    level: def.level,
    values,
    lines: sectionLines(renderMod(def, withEffect(values, effect)), kind),
  }
}

function matchModSpec(spec: MirrorModSpec): (e: PoolEntry) => boolean {
  const re = spec.statPattern ? new RegExp(spec.statPattern) : null
  return (e: PoolEntry) => {
    if (e.def.generation !== spec.gen) return false
    if (spec.family !== undefined && !e.def.families.includes(spec.family)) return false
    if (spec.stat !== undefined && !e.def.stats.some(s => s.id === spec.stat)) return false
    if (re && !e.def.stats.some(s => re.test(s.id))) return false
    return true
  }
}

/** Builds a 100% legal 3.29.3 mirror-tier master item from a template (unmirrored; mirrored copies clone this). */
export function buildMirrorMaster(tpl: MirrorTemplate, rng: Rng, id: string): Item {
  const baseName = tpl.bases.find(n => baseByName.has(n))
  const base = baseName ? baseByName.get(baseName) : undefined
  if (!base) throw new Error(`Mirror service template ${tpl.id}: base not found (${tpl.bases.join(', ')})`)

  const ilvl = tpl.ilvl || 86
  const rules = affixRules(base.implicits)
  const basePool = poolOf(base.pool, ilvl)
  const used = new Set<number>()
  const mods: ItemMod[] = []

  for (const spec of tpl.mods) {
    let pool = basePool
    if (spec.pool && spec.pool !== 'base') {
      const pk = base.influence?.[spec.pool]
      if (!pk) throw new Error(`Mirror service ${tpl.id}: base ${base.name} has no ${spec.pool} pool`)
      pool = poolOf(pk, ilvl)
    }
    const pred = matchModSpec(spec)
    const hits = pool
      .filter(e => !e.def.families.some(f => used.has(f)) && pred(e))
      .sort((a, b) => ((a.tier ?? a.def.tier ?? 99) - (b.tier ?? b.def.tier ?? 99)) || (b.def.level - a.def.level))
    if (!hits.length) {
      throw new Error(`Mirror service ${tpl.id}: no mod found for ${JSON.stringify(spec)} on ${base.name}`)
    }
    const rank = Math.max(1, spec.tierRank ?? 1)
    const entry = hits[Math.min(hits.length - 1, rank - 1)]
    entry.def.families.forEach(f => used.add(f))
    const kind = entry.def.generation === 1 ? 'prefix' : 'suffix'
    const eff = kind === 'prefix' ? rules.prefixEffect : rules.suffixEffect
    mods.push(makePerfectMod(entry.def, kind, entry, eff))
  }

  let implicits: ItemMod[] = []
  let synthesised = false
  if (tpl.synthesisedImplicits?.length) {
    synthesised = true
    for (const modId of tpl.synthesisedImplicits) {
      const def = catalogMods.get(modId)
      if (!def) throw new Error(`Mirror service ${tpl.id}: synthesis implicit not found (${modId})`)
      implicits.push(makePerfectMod(def, 'implicit'))
    }
  } else {
    implicits = base.implicits
      .map(mid => catalogMods.get(mid))
      .filter((d): d is CatalogMod => !!d)
      .map(d => makePerfectMod(d, 'implicit'))
  }

  let enchants: ItemMod[] | undefined
  if (tpl.enchant) {
    const def = catalogMods.get(tpl.enchant)
    if (!def) throw new Error(`Mirror service ${tpl.id}: enchant not found (${tpl.enchant})`)
    enchants = [makePerfectMod(def, 'implicit')]
  }

  let influences: Record<string, true> | undefined
  if (tpl.influences?.length && !synthesised) {
    influences = {}
    for (const inf of tpl.influences) influences[inf] = true
  }

  // Max-linked all-white sockets for socketable equipment (6W on 2H/Body, 4W on Helm/Gloves/Boots, 3W on 1H/Shield).
  const maxSockets = base.sockets ? Math.min(base.sockets, base.w * base.h, 6) : 0
  const sockets = maxSockets > 0 ? ['W'.repeat(maxSockets)] : undefined

  const item: Item = {
    id,
    name: pickRareName(rng, base),
    baseType: base.name,
    slot: slotOf(base.category),
    category: base.category,
    class: base.class,
    rarity: 'rare',
    ilvl,
    quality: tpl.quality || 0,
    w: base.w,
    h: base.h,
    ...(base.req ? { req: { level: Math.max(base.dropLevel, ...mods.map(m => Math.floor(m.level * 0.8))), ...base.req } } : {}),
    icon: base.icon,
    meta: true,
    ...(sockets ? { sockets } : {}),
    ...(influences ? { influences } : {}),
    ...(synthesised ? { synthesised: true } : {}),
    implicits,
    ...(enchants ? { enchants } : {}),
    mods,
  }
  item.props = computeProps(item, base)
  item.stats = computeStats(item)
  return item
}

function feeForDay(baseFeeDiv: number, leagueDay: number, shopFactor = 1): number {
  const step = mirrorServiceTable.feeScaleByDay.find(s => leagueDay >= s.fromDay)
  const scaled = baseFeeDiv * (step?.factor ?? 1) * shopFactor
  const round = Math.max(1, mirrorServiceTable.feeRoundingDivines || 5)
  return Math.max(mirrorServiceTable.minFeeDivines || 5, Math.round(scaled / round) * round)
}

const shopById = new Map(mirrorServiceTable.shops.map(s => [s.id, s]))

function shuffled<T>(rng: Rng, list: T[]): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(0, i)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** Deterministic string hash for seeding per-rotation shuffles and item names. */
function hashStr(s: string): number {
  let h = 2166136261 >>> 0
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0
  return h
}

export class MirrorService {
  private readonly db: DatabaseSync
  private readonly market: Market
  private readonly bridge: InventoryBridge
  private readonly rates: RateSource
  private cachedKey = ''
  private cachedItems: MirrorListing[] = []
  private readonly byId = new Map<string, MirrorListing>()

  constructor(db: DatabaseSync, market: Market, bridge: InventoryBridge, rates: RateSource) {
    this.db = db
    this.market = market
    this.bridge = bridge
    this.rates = rates
    db.exec(`CREATE TABLE IF NOT EXISTS mirror_copies (id TEXT PRIMARY KEY, count INTEGER NOT NULL)`)
  }

  private rotationWindow(now: number): { rotationId: number; startedAt: number; nextRotationAt: number; rotationMs: number } {
    const rotationMs = Math.max(1, mirrorServiceTable.rotationHours) * HOUR_MS
    const rotationId = Math.floor(now / rotationMs)
    const startedAt = rotationId * rotationMs
    return { rotationId, startedAt, nextRotationAt: startedAt + rotationMs, rotationMs }
  }

  /** A fee in Mirrors is asked in Divines at today's rate: the window takes one Mirror, for the copy. */
  private feeOf(t: MirrorTemplate | StandardMirror, leagueDay: number, shopFactor: number): number {
    if (!('item' in t)) return feeForDay(t.feeDivines, leagueDay, shopFactor)
    return Math.max(1, Math.round(t.feeDivines + (t.feeMirrors ?? 0) * this.rates.chaosPer('mirror') / this.rates.chaosPer('divine')))
  }

  private copiesOf(id: string): number {
    const row = this.db.prepare('SELECT count FROM mirror_copies WHERE id = ?').get(id) as { count: number } | undefined
    return row?.count ?? 0
  }

  private bumpCopies(id: string): number {
    const next = this.copiesOf(id) + 1
    this.db.prepare('INSERT INTO mirror_copies (id, count) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET count = excluded.count').run(id, next)
    const cur = this.byId.get(id)
    if (cur) cur.copiesMirrored = next
    return next
  }

  /** Builds or returns the current rotation's mirror service listings. */
  current(now = Date.now()): MirrorRotationView {
    const { rotationId, startedAt, nextRotationAt } = this.rotationWindow(now)
    const leagueDay = Math.max(1, Math.floor(this.market.leagueDayAt(now)))
    const mirrorChaos = Math.max(1, Math.round(this.rates.chaosPer('mirror')))
    const divineChaos = Math.max(1, Math.round(this.rates.chaosPer('divine')))
    const seed = this.market.leagueSeed
    const key = `${seed}:${rotationId}`

    if (this.cachedKey !== key) {
      const rng = new Rng((seed ^ Math.imul(rotationId, 0x9e3779b1)) >>> 0)
      // Shuffle templates deterministically per rotation, guaranteeing broad build/slot coverage.
      const chosen = [
        ...shuffled(rng, mirrorServiceTable.templates).slice(0, mirrorServiceTable.itemsPerRotation),
        ...shuffled(rng, standardMirrors).slice(0, mirrorServiceTable.standardPerRotation),
      ]
      this.cachedItems = []
      this.byId.clear()
      for (const tpl of chosen) {
        const id = `ms:${rotationId}:${tpl.id}`
        const itemRng = new Rng((seed ^ hashStr(id)) >>> 0)
        const shop = mirrorServiceTable.shops[itemRng.int(0, mirrorServiceTable.shops.length - 1)]
        const owner = shop.owners[itemRng.int(0, shop.owners.length - 1)] ?? shop.crafter
        const item = 'item' in tpl ? { ...fromGameItem(tpl.item, id), meta: true } : buildMirrorMaster(tpl, itemRng, id)
        const feeDivines = this.feeOf(tpl, leagueDay, shop.feeFactor)
        const listing: MirrorListing = {
          id,
          templateId: tpl.id,
          title: 'item' in tpl ? `Standard ${item.baseType}` : tpl.title,
          build: 'item' in tpl ? 'Standard' : tpl.build,
          slot: item.slot as Slot, // rares only, never 'unique'
          shop: shop.name,
          shopId: shop.id,
          crafter: shop.crafter,
          owner,
          status: this.statusOf(shop.id, now),
          feeDivines,
          totalChaos: mirrorChaos + feeDivines * divineChaos,
          copiesMirrored: this.copiesOf(id),
          item,
        }
        this.cachedItems.push(listing)
        this.byId.set(id, listing)
      }
      this.cachedKey = key
    } else {
      // Keep dynamic league-day fee & exchange-rate totals fresh within the same rotation.
      for (const l of this.cachedItems) {
        const tpl = mirrorServiceTable.templates.find(t => t.id === l.templateId) ?? standardMirrors.find(t => t.id === l.templateId)
        if (tpl) l.feeDivines = this.feeOf(tpl, leagueDay, shopById.get(l.shopId)?.feeFactor ?? 1)
        l.totalChaos = mirrorChaos + l.feeDivines * divineChaos
        l.status = this.statusOf(l.shopId, now)
      }
    }

    const builds = [...new Set(this.cachedItems.map(i => i.build))]
    const slots = [...new Set(this.cachedItems.map(i => i.slot))]
    return {
      rotationId,
      rotationHours: mirrorServiceTable.rotationHours,
      startedAt,
      nextRotationAt,
      leagueDay,
      mirrorChaos,
      divineChaos,
      lowFeeDivines: mirrorServiceTable.lowFeeDivines ?? 25,
      builds,
      slots,
      items: this.cachedItems,
    }
  }

  /** A shop is AFK for a whole real hour with chance afkChance (deterministic per league seed, shop and hour). */
  statusOf(shopId: string, now = Date.now()): 'online' | 'afk' {
    const hour = Math.floor(now / HOUR_MS)
    const roll = hashStr(`${this.market.leagueSeed}:${shopId}:${hour}`) / 0x1_0000_0000
    return roll < (mirrorServiceTable.afkChance ?? 0) ? 'afk' : 'online'
  }

  get(serviceId: string, now = Date.now()): MirrorListing | undefined {
    this.current(now)
    return this.byId.get(serviceId)
  }

  /** Clones the master item into an authentic Mirrored copy (`mirrored: true`). */
  makeMirroredCopy(listing: MirrorListing): Item {
    const src = listing.item
    return {
      ...src,
      id: randomUUID(),
      mirrored: true,
      ...(src.sockets ? { sockets: [...src.sockets] } : {}),
      ...(src.influences ? { influences: { ...src.influences } } : {}),
      ...(src.implicits ? { implicits: src.implicits.map(m => ({ ...m, values: [...m.values], lines: m.lines.map(l => ({ ...l })) })) } : {}),
      ...(src.enchants ? { enchants: src.enchants.map(m => ({ ...m, values: [...m.values], lines: m.lines.map(l => ({ ...l })) })) } : {}),
      ...(src.mods ? { mods: src.mods.map(m => ({ ...m, values: [...m.values], lines: m.lines.map(l => ({ ...l })) })) } : {}),
    }
  }

  /** Simulated mode purchase: charges 1 Mirror + fee Divines from profile wallet and delivers a Mirrored copy.
   *  As in game (Faustus takes both orbs): the Mirror itself is required, Divines or Chaos cannot stand in for it, and the
   *  fee is never paid by breaking a further Mirror into chaos. */
  mirrorCopy(profile: string, serviceId: string, now = Date.now()): { listing: MirrorListing; copy: Item; copiesMirrored: number } {
    const listing = this.get(serviceId, now)
    if (!listing) throw new MarketError('mirror service item has rotated out or does not exist', 404)
    if (listing.status === 'afk') throw new MarketError(`${listing.shop} is AFK: try again after the full hour`, 409)
    const before = this.bridge.getWallet(profile)
    const mirrors = before.mirror ?? 0
    const needs = `needs 1 Mirror of Kalandra + ${listing.feeDivines} Divine Orbs`
    if (mirrors < 1) throw new MarketError(`not enough currency (${needs}; no Mirror of Kalandra in the wallet)`, 402)
    const fee = pay({ ...before, mirror: 0 }, listing.feeDivines * this.rates.chaosPer('divine'), this.rates)
    if (!fee) throw new MarketError(`not enough currency (${needs})`, 402)
    const wallet = { ...fee, mirror: mirrors - 1 }
    const copy = this.makeMirroredCopy(listing)
    this.bridge.setWallet(profile, wallet)
    this.bridge.deliverItem(profile, copy)
    const copiesMirrored = this.bumpCopies(listing.id)
    return { listing, copy, copiesMirrored }
  }

  /** LocalExile Faustus Merchant Window for a Mirror Shop crafter: shows the Mirrored copies at 1 Mirror + Fee Divines. */
  merchantWindow(crafter: string, now = Date.now()): {
    owner: string
    tabs: { name: string; items: { offerId: string; name: string; x: number; y: number; price: { amount: number; currency: string }; prices: { amount: number; currency: string }[]; spec: ReturnType<typeof toGiveSpec> }[] }[]
  } | null {
    const rot = this.current(now)
    const mine = rot.items.filter(l => l.crafter.toLowerCase() === crafter.toLowerCase() && l.status === 'online')
    if (!mine.length) return null
    const items: { offerId: string; name: string; x: number; y: number; price: { amount: number; currency: string }; prices: { amount: number; currency: string }[]; spec: ReturnType<typeof toGiveSpec> }[] = []
    let x = 0, y = 0, rowH = 0
    for (const l of mine) {
      const copy = this.makeMirroredCopy(l)
      const w = copy.w || 1, h = copy.h || 1
      if (x + w > 12) { x = 0; y += Math.max(1, rowH); rowH = 0 }
      if (y + h > 12) break
      items.push({
        offerId: l.id,
        name: `${copy.name} ${copy.baseType}`,
        x,
        y,
        price: { amount: 1, currency: 'mirror' },
        prices: [
          { amount: 1, currency: 'mirror' },
          { amount: l.feeDivines, currency: 'divine' },
        ],
        spec: toGiveSpec(copy),
      })
      x += w
      if (h > rowH) rowH = h
    }
    if (!items.length) return null
    return {
      owner: mine[0].crafter,
      tabs: [{ name: `Mirror Service (${mine[0].shop})`, items }],
    }
  }

  /** Called by LocalExile bridge when a player completes a Mirror Service purchase at Faustus in game. */
  completeInGame(serviceId: string, now = Date.now()): MirrorListing | null {
    const listing = this.get(serviceId, now)
    if (!listing) return null
    this.bumpCopies(listing.id)
    return listing
  }
}
