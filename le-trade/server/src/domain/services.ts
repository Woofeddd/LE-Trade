// LE.trade's Services tab, in game (le-trade-bridge: Services.cs, AuraBots.cs):
//  - Aura bots: rented for 30 minutes, paid at once from the personal stash (Chaos, else whole Divines with the change to
//    the Earnings); the bot spawns beside the character, follows it and gives its auras.
//  - Wanted: simulated buyers want an item with some mods (or a bulk amount of a stackable). Handing in a matching item
//    from the stash or bag (or the amount from the stash) pays at once, into Faustus's Earnings.
//  - Crafting jobs: as Wanted, but accepted first; handed in before the time runs out it pays, after it nothing.
//  - Boss kills: accepted, then the player brings their own key. The mod pays when the boss dies; a death or leaving the
//    boss's area fails the job (no reward, accept it again).
// The boards are made per two-hour window from the market (Wanted and crafting jobs from listed items, their Fair Value),
// Faustus's exchange (bulk, boss keys) and the league seed; what a player took or did is kept in service_jobs.
import type { DatabaseSync } from 'node:sqlite'
import { exchangeChaos, exchangeData } from './faustus.ts'
import { fromGameItem, GameItemError } from './game-item.ts'
import type { Market } from './market.ts'
import type { RateSource } from './rates.ts'
import { Rng } from './rng.ts'
import type { Item } from './types.ts'
import type { StashSnapshot } from './wealth.ts'

const HOUR = 3_600_000
export const WINDOW = 2 * HOUR
export const BOT_MINUTES = 30
export const MAX_BOTS = 2
export const MAX_BOSS_JOBS = 3
const BOSS_JOB_MINUTES = 60

export interface WantedMod { trade: string; text: string; min: number }
export interface WantedItem { id: string; buyer: string; slot: string; base?: string; mods: WantedMod[]; payChaos: number; expiresAt: number }
export interface WantedBulk { id: string; buyer: string; what: string; type: string; amount: number; eachChaos: number; marketEachChaos: number; expiresAt: number }
export interface CraftJob { id: string; client: string; slot: string; base: string; ilvl: number; mods: WantedMod[]; rewardChaos: number; minutes: number; expiresAt: number }
export interface BossJob { id: string; client: string; boss: string; key: string; keyChaos: number; rewardChaos: number; arm: string[]; kill: string[]; expiresAt: number }
export type BotRole = 'damage' | 'defense' | 'utility'
export interface AuraBot { id: string; name: string; cls: string; level: number; role: BotRole; stage: string; auras: string[]; auraEffect: number; priceDiv: number }

/** The bots for rent. Aura ids are GrantedEffects ids the server models (AuraCatalog); level is the bot's (its gems'). */
export const AURA_BOTS: AuraBot[] = [
  { id: 'sefa', name: 'Sefa', cls: 'Scion', level: 70, role: 'damage', stage: 'Mid maps', auras: ['Hatred', 'Precision'], auraEffect: 90, priceDiv: 0.15 },
  { id: 'velka', name: 'Velka', cls: 'Witch', level: 82, role: 'damage', stage: 'Late maps', auras: ['Hatred', 'Anger', 'Wrath'], auraEffect: 150, priceDiv: 0.6 },
  { id: 'orrin', name: 'Orrin', cls: 'Templar', level: 92, role: 'damage', stage: 'Endgame', auras: ['Zealotry', 'Hatred', 'Wrath', 'Anger'], auraEffect: 225, priceDiv: 1.4 },
  { id: 'ashveil', name: 'Ashveil', cls: 'Templar', level: 82, role: 'defense', stage: 'Late maps', auras: ['Determination', 'Grace', 'PurityOfElements'], auraEffect: 140, priceDiv: 0.4 },
  { id: 'tamsin', name: 'Tamsin', cls: 'Marauder', level: 92, role: 'defense', stage: 'Endgame', auras: ['Determination', 'Grace', 'Discipline', 'PurityOfElements'], auraEffect: 210, priceDiv: 0.9 },
  { id: 'kesh', name: 'Kesh', cls: 'Shadow', level: 80, role: 'utility', stage: 'Late maps', auras: ['Haste', 'Vitality', 'Clarity'], auraEffect: 120, priceDiv: 0.3 },
]

/** Bosses LocalExile fights (Agents/status): their key (Faustus's exchange ids), what arms a job (present in the area)
 *  and whose kill pays it. Sirus forms from his throne; the Uber Elder pays on the Elder's death. */
const BOSSES = [
  { boss: 'The Shaper', key: 'Shaper fragment set', keys: [1, 2, 3, 4].map(i => `Metadata/Items/MapFragments/CurrencyShaperFragment${i}`), arm: ['Metadata/Monsters/AtlasBosses/TheShaperBoss'], kill: ['Metadata/Monsters/AtlasBosses/TheShaperBoss'] },
  { boss: 'The Elder', key: 'Elder fragment set', keys: [1, 2, 3, 4].map(i => `Metadata/Items/MapFragments/CurrencyElderFragment${i}`), arm: ['Metadata/Monsters/AtlasBosses/TheElder/TheElder'], kill: ['Metadata/Monsters/AtlasBosses/TheElder/TheElder'] },
  { boss: 'The Uber Elder', key: 'Uber Elder fragment set', keys: [1, 2, 3, 4].map(i => `Metadata/Items/MapFragments/CurrencyUberElderFragment${i}`), arm: ['Metadata/Monsters/AtlasBosses/TheElder/TheElderUber', 'Metadata/Monsters/AtlasBosses/TheShaperBossUberElder'], kill: ['Metadata/Monsters/AtlasBosses/TheElder/TheElderUber'] },
  { boss: 'Sirus, Awakener of Worlds', key: "Four Conquerors' Crests", keys: [1, 2, 3, 4].map(i => `Metadata/Items/MapFragments/CurrencySirusFragment${i}`), arm: ['Metadata/Monsters/AtlasExiles/AtlasExile5Throne', 'Metadata/Monsters/AtlasExiles/AtlasExile5'], kill: ['Metadata/Monsters/AtlasExiles/AtlasExile5'] },
  { boss: 'The Maven', key: "The Maven's Writ", keys: ['Metadata/Items/MapFragments/CurrencyMavenKey'], arm: ['Metadata/Monsters/MavenBoss/TheMaven'], kill: ['Metadata/Monsters/MavenBoss/TheMaven'] },
]

const BULK_CATS = new Set(['Currency/Currency', 'Scarabs', 'Essences', 'Delve/Fossils', 'Oils/Oils', 'Delirium/Delirium Orbs', 'Catalysts/Catalysts', 'Fragments/Elder & Uber Elder'])
const NAMES = ['FrostWardenXX', 'mirage_tank', 'Kaomsbabe', 'SpectreSarah', 'Splitarrow_dad', 'lowlifeLuna', 'ScarabSam', 'atlas_andy',
  'HarvestHelga', 'Essenceboi', 'RF_Rudi', 'TotemTanja', 'cyclone_carl', 'BleedBernd', 'MinionMara', 'CritCora', 'ArcAnton', 'TrapTheo']

export type JobKind = 'wanted' | 'bulk' | 'craft' | 'boss' | 'bot'
export type JobStatus = 'accepted' | 'done' | 'failed'
export interface JobRow { id: string; owner: string; kind: JobKind; status: JobStatus; at: number; due: number | null; job: unknown; note: string | null; filled: number }

/** What the mod needs to know about a player, from their stash snapshot. */
export interface GameOwner { account: string; league: string; snapshot: StashSnapshot }

export class ServiceError extends Error { constructor(message: string, public status = 409) { super(message) } }

/** A reward in whole orbs: Divines first, the rest in Chaos. */
export function rewardOf(chaos: number, divineChaos: number): { currency: string; amount: number }[] {
  const div = divineChaos > 0 ? Math.floor(chaos / divineChaos) : 0
  const rest = Math.round(chaos - div * divineChaos)
  return [...(div > 0 ? [{ currency: 'divine', amount: div }] : []), ...(rest > 0 ? [{ currency: 'chaos', amount: rest }] : [])]
}

/** "+72 to maximum Life" with min 65 -> "+65 to maximum Life or more". */
const atLeast = (text: string, min: number) => `${text.replace(/\d+(\.\d+)?/, String(min))} or more`

/** Whether an item fills a request: same item class (and base when named), and every wanted stat at least its minimum
 *  (summed over the item's implicit and explicit lines of that trade stat). */
export function fills(item: Item, want: { slot: string; base?: string; mods: WantedMod[] }): boolean {
  if ((item.class ?? item.slot) !== want.slot || (want.base && item.baseType !== want.base)) return false
  const lines = [...(item.implicits ?? []), ...(item.mods ?? [])].flatMap(m => m.lines)
  return want.mods.every(w => lines.filter(l => l.trade === w.trade).reduce((s, l) => s + (l.value ?? 0), 0) >= w.min)
}

export class Services {
  private boards = new Map<number, { wanted: WantedItem[]; bulk: WantedBulk[]; crafts: CraftJob[]; bosses: BossJob[] }>()

  constructor(private db: DatabaseSync, private market: Market, private rates: RateSource) {
    db.exec(`CREATE TABLE IF NOT EXISTS service_jobs (id TEXT NOT NULL, owner TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
      at INTEGER NOT NULL, due INTEGER, job TEXT NOT NULL, note TEXT, filled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (id, owner))`)
  }

  get divineChaos(): number { return this.rates.chaosPer('divine') }

  /** The board of the two-hour window `now` is in, made once per window (from the market as it is then). */
  board(now = Date.now()) {
    const w = Math.floor(now / WINDOW)
    let b = this.boards.get(w)
    if (!b) {
      this.boards.clear()
      b = this.makeBoard(w)
      this.boards.set(w, b)
    }
    return b
  }

  private makeBoard(w: number) {
    const rng = new Rng((this.market.leagueSeed ^ Math.imul(w, 0x9e3779b1)) >>> 0)
    const expiresAt = (w + 1) * WINDOW
    const day = this.market.phase.leagueDay
    const who = () => rng.pick(NAMES)
    // Rare equipment listed on the market, with mods the trade site searches by.
    const rares = [...this.market.offers.values()].filter(o => o.item.rarity === 'rare' && o.item.identified !== false && o.fairValueChaos >= 5
      && (o.item.mods ?? []).some(m => m.lines.some(l => l.trade && l.value != null)))
    const statsOf = (item: Item, n: number, share: number): WantedMod[] => {
      const seen = new Set<string>()
      const lines = (item.mods ?? []).flatMap(m => m.lines).filter(l => l.trade && l.value != null && l.value > 0 && !seen.has(l.trade) && seen.add(l.trade))
      const out: WantedMod[] = []
      while (out.length < n && lines.length) {
        const l = lines.splice(rng.int(0, lines.length - 1), 1)[0]
        const min = Math.max(1, Math.floor(l.value! * share))
        out.push({ trade: l.trade!, text: atLeast(l.text, min), min })
      }
      return out
    }
    const wanted: WantedItem[] = [], crafts: CraftJob[] = []
    for (let i = 0; i < 8 && rares.length; i++) {
      const o = rares[rng.int(0, rares.length - 1)]
      const mods = statsOf(o.item, rng.int(2, 3), 0.85)
      if (mods.length < 2) continue
      wanted.push({ id: `w${w}-${i}`, buyer: who(), slot: o.item.class ?? o.item.slot, ...(rng.next() < 0.3 ? { base: o.item.baseType } : {}),
        mods, payChaos: Math.max(1, Math.round(o.fairValueChaos * (1 + 0.25 * rng.next()))), expiresAt })
    }
    for (let i = 0; i < 4 && rares.length; i++) {
      const o = rares[rng.int(0, rares.length - 1)]
      const mods = statsOf(o.item, 2, 0.95)
      if (mods.length < 2) continue
      crafts.push({ id: `c${w}-${i}`, client: who(), slot: o.item.class ?? o.item.slot, base: o.item.baseType, ilvl: o.item.ilvl, mods,
        rewardChaos: Math.max(5, Math.round(o.fairValueChaos * (1.3 + 0.3 * rng.next()))), minutes: rng.pick([20, 30, 45, 60]), expiresAt })
    }
    const stackables = exchangeData ? Object.entries(exchangeData.items).filter(([, v]) => v.src === 'ninja' && v.league
      && (BULK_CATS.has(`${v.cat}/${v.sub}`) || BULK_CATS.has(v.cat))) : []
    const bulk: WantedBulk[] = []
    for (let i = 0; i < 5 && stackables.length; i++) {
      const [type, v] = stackables[rng.int(0, stackables.length - 1)]
      const each = exchangeChaos(type, day, this.market.leagueSeed)
      if (each == null || each < 0.1 || each > 300 || bulk.some(b => b.type === type)) continue
      const amount = Math.max(5, Math.round(rng.int(20, 300) / Math.max(1, Math.sqrt(each))))
      bulk.push({ id: `k${w}-${i}`, buyer: who(), what: v.name, type, amount, eachChaos: +(each * (0.9 + 0.1 * rng.next())).toFixed(2), marketEachChaos: +each.toFixed(2), expiresAt })
    }
    const bosses: BossJob[] = []
    for (const b of BOSSES) {
      const keyChaos = Math.round(b.keys.reduce((s, k) => s + (exchangeChaos(k, day, this.market.leagueSeed) ?? 0), 0))
      if (keyChaos <= 0) continue
      for (let i = 0, n = rng.int(1, 4); i < n; i++)
        bosses.push({ id: `b${w}-${bosses.length}`, client: who(), boss: b.boss, key: b.key, keyChaos, rewardChaos: Math.round(keyChaos * (0.35 + 0.35 * rng.next())),
          arm: b.arm, kill: b.kill, expiresAt })
    }
    return { wanted, bulk, crafts, bosses }
  }

  // ---- What a player did ----

  rows(owner: string, kind?: JobKind): JobRow[] {
    const rows = (kind
      ? this.db.prepare('SELECT * FROM service_jobs WHERE owner = ? AND kind = ? ORDER BY at DESC').all(owner, kind)
      : this.db.prepare('SELECT * FROM service_jobs WHERE owner = ? ORDER BY at DESC').all(owner)) as unknown as (Omit<JobRow, 'job'> & { job: string })[]
    return rows.map(r => ({ ...r, job: JSON.parse(r.job) }))
  }

  row(id: string, owner: string): JobRow | null {
    const r = this.db.prepare('SELECT * FROM service_jobs WHERE id = ? AND owner = ?').get(id, owner) as (Omit<JobRow, 'job'> & { job: string }) | undefined
    return r ? { ...r, job: JSON.parse(r.job) } : null
  }

  save(r: JobRow): void {
    this.db.prepare(`INSERT OR REPLACE INTO service_jobs (id, owner, kind, status, at, due, job, note, filled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(r.id, r.owner, r.kind, r.status, r.at, r.due, JSON.stringify(r.job), r.note, r.filled)
  }

  drop(id: string, owner: string): void { this.db.prepare('DELETE FROM service_jobs WHERE id = ? AND owner = ?').run(id, owner) }

  /** Accepted jobs past their time fail (crafting: not handed in in time; boss: not killed in time). */
  expire(owner: string, now = Date.now()): JobRow[] {
    const late = this.rows(owner).filter(r => r.status === 'accepted' && r.due != null && r.due < now && (r.kind === 'craft' || r.kind === 'boss'))
    for (const r of late) this.save({ ...r, status: 'failed', note: 'time ran out', at: now })
    return late
  }

  find<K extends 'wanted' | 'bulk' | 'crafts' | 'bosses'>(list: K, id: string, now = Date.now()) {
    const job = (this.board(now)[list] as { id: string }[]).find(j => j.id === id)
    if (!job) throw new ServiceError('this request is gone (the board changes every two hours)', 404)
    return job as ReturnType<Services['board']>[K][number]
  }

  accept(owner: string, kind: 'craft' | 'boss', id: string, now = Date.now()): JobRow {
    const existing = this.row(id, owner)
    if (existing?.status === 'accepted') throw new ServiceError('already accepted')
    if (existing?.status === 'done') throw new ServiceError('already done')
    if (kind === 'craft') {
      const job = this.find('crafts', id, now)
      if (this.rows(owner, 'craft').some(r => r.status === 'accepted')) throw new ServiceError('finish or let your current crafting job run out first')
      const row: JobRow = { id, owner, kind, status: 'accepted', at: now, due: now + job.minutes * 60_000, job, note: null, filled: 0 }
      this.save(row)
      return row
    }
    const job = this.find('bosses', id, now)
    const open = this.rows(owner, 'boss').filter(r => r.status === 'accepted')
    if (open.length >= MAX_BOSS_JOBS) throw new ServiceError(`at most ${MAX_BOSS_JOBS} boss jobs at a time`)
    if (open.some(r => (r.job as BossJob).boss !== job.boss)) throw new ServiceError('your accepted boss jobs are for another boss: one boss per run')
    const row: JobRow = { id, owner, kind, status: 'accepted', at: now, due: now + BOSS_JOB_MINUTES * 60_000, job, note: null, filled: 0 }
    this.save(row)
    return row
  }

  /** The player's items (stash tabs and bag) that fill a request: [{itemId, name, where}]. */
  candidates(s: StashSnapshot, want: { slot: string; base?: string; mods: WantedMod[] }) {
    const out: { itemId: number; name: string; where: string }[] = []
    const look = (entries: StashSnapshot['inventory'], where: string) => {
      for (const e of entries) {
        if (e.item.rarity !== 'rare' && e.item.rarity !== 'magic' && e.item.rarity !== 'unique') continue
        let item: Item
        try { item = fromGameItem(e.item, `cand:${e.itemId}`) } catch (err) { if (err instanceof GameItemError) continue; throw err }
        if (fills(item, want)) out.push({ itemId: e.itemId, name: [item.name, item.baseType].filter(Boolean).join(' '), where })
      }
    }
    for (const t of s.tabs) look(t.items, `stash tab "${t.name}"`)
    look(s.inventory, 'inventory')
    return out
  }

  /** How many of a stackable the personal stash holds (the mod takes bulk from the stash, not the bag). */
  stashCount(s: StashSnapshot, type: string): number {
    return s.tabs.reduce((n, t) => n + t.items.filter(e => e.item.base === type).reduce((m, e) => m + (e.item.stack || 1), 0), 0)
  }
}
