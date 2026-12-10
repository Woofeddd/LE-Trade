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
import { AURA_BOT_BUILDS, AURA_BOTS, botBridgePayload, botPriceDiv, botStrength, effectiveMf, levelFactor, PARTY_SLOT_BASE_DIV, type AuraBot, type BotBuildRecord, type BotRole, type BotStage } from './aurabots.ts'
import { baseByName } from './catalog.ts'
import { specialsTable } from './data.ts'
import { exchangeChaos, exchangeData } from './faustus.ts'
import { fromGameItem, GameItemError } from './game-item.ts'
import { NIGHTMARE_MAP_ID, nightmareMapPrice } from './maps.ts'
import { entryPrice, miscEntry } from './misc.ts'
import { isModUseful } from './mod-profile.ts'
import type { Market } from './market.ts'
import type { RateSource } from './rates.ts'
import { Rng } from './rng.ts'
import type { Item, ItemMod } from './types.ts'
import type { StashSnapshot } from './wealth.ts'

const HOUR = 3_600_000
export const WINDOW = 2 * HOUR
export const BOT_MINUTES = 30
export const MAX_BOTS = 3
export const MAX_BOSS_JOBS = 3
const BOSS_JOB_MINUTES = 60

export interface WantedMod { trade: string; text: string; min: number }
export interface WantedItem { id: string; buyer: string; slot: string; base?: string; mods: WantedMod[]; payChaos: number; expiresAt: number }
export interface WantedBulk { id: string; buyer: string; what: string; type: string; amount: number; eachChaos: number; marketEachChaos: number; expiresAt: number }
export interface CraftJob { id: string; client: string; slot: string; base: string; ilvl: number; mods: WantedMod[]; rewardChaos: number; minutes: number; expiresAt: number }
export interface BossJob { id: string; client: string; boss: string; key: string; keyChaos: number; rewardChaos: number; tier?: 1 | 2 | 3; arm: string[]; kill: string[]; areas?: string[]; uber?: boolean; killAll?: boolean; expiresAt: number }
export { AURA_BOT_BUILDS, AURA_BOTS, botBridgePayload, botPriceDiv, botStrength, effectiveMf, levelFactor, PARTY_SLOT_BASE_DIV, type AuraBot, type BotBuildRecord, type BotRole, type BotStage }

/** Bosses LocalExile fights (Agents/status; ids from client.db MonsterVarieties / WorldAreas / MapDeviceRecipes): their
 *  key (Faustus's exchange ids, misc.json, or the Nightmare Map), what arms a job (present in the area) and whose kill pays
 *  it. Sirus forms from his throne; the Uber Elder pays on the Elder's death; the Maven's last phase is her Nucleus.
 *  `tier`: 1 pinnacles, 2 league bosses and T17, 3 Uber pinnacles (their reward floor, BOSS_TIERS). `uber`: the same
 *  monsters as the normal fight, so only an Uber run pays (the bridge checks it as LocalExile's AtlasModule does).
 *  `killAll`: every kill variety must be dead (Tul and Esh). */
const M = 'Metadata/Monsters/', F = 'Metadata/Items/MapFragments/'
const four = (id: string) => [id, id, id, id]
const SHAPER = { areas: ['MapWorldsShapersRealm', 'MapAtlasShapersRealm'], arm: [`${M}AtlasBosses/TheShaperBoss`], kill: [`${M}AtlasBosses/TheShaperBoss`] }
const UBER_ELDER = { areas: ['MapWorldsElderArenaUber'], arm: [`${M}AtlasBosses/TheElder/TheElderUber`, `${M}AtlasBosses/TheShaperBossUberElder`], kill: [`${M}AtlasBosses/TheElder/TheElderUber`] }
const SIRUS = { areas: ['AtlasExilesBoss5'], arm: [`${M}AtlasExiles/AtlasExile5Throne`, `${M}AtlasExiles/AtlasExile5`], kill: [`${M}AtlasExiles/AtlasExile5`] }
const MAVEN = { areas: ['MavenBoss'], arm: [`${M}MavenBoss/TheMaven`, `${M}MavenBoss/MavenBrainBoss`], kill: [`${M}MavenBoss/MavenBrainBoss`] }
const EXARCH = { areas: ['MapWorldsPrimordialBoss3'], arm: [`${M}AtlasInvaders/CleansingMonsters/CleansingBoss`], kill: [`${M}AtlasInvaders/CleansingMonsters/CleansingBoss`] }
const EATER = { areas: ['MapWorldsPrimordialBoss4'], arm: [`${M}AtlasInvaders/ConsumeMonsters/ConsumeBoss`], kill: [`${M}AtlasInvaders/ConsumeMonsters/ConsumeBoss`] }
const one = (area: string, variety: string) => ({ areas: [area], arm: [variety], kill: [variety] })
const T17 = { Sanctuary: 'LeagueSanctum/Boss/Lycia2BossMap', Citadel: 'LeagueExpedition/ApparitionBoss/ApparitionExpeditionMap', Fortress: 'LeagueHeist/Boss/UnbreakableMk1Map', Abomination: 'UnholyTrio/UnholyTrioMapUber', Ziggurat: 'LeagueBetrayal/BetrayalCatarinaMapBoss' }
interface BossDef { boss: string; key: string; keys: string[]; tier: 1 | 2 | 3; areas: string[]; arm: string[]; kill: string[]; uber?: boolean; killAll?: boolean }
export const BOSSES: BossDef[] = [
  { boss: 'The Shaper', key: 'Shaper fragment set', keys: [1, 2, 3, 4].map(i => `${F}CurrencyShaperFragment${i}`), tier: 1, ...SHAPER },
  { boss: 'The Elder', key: 'Elder fragment set', keys: [1, 2, 3, 4].map(i => `${F}CurrencyElderFragment${i}`), tier: 1, ...one('MapWorldsElderArena', `${M}AtlasBosses/TheElder/TheElder`) },
  { boss: 'The Uber Elder', key: 'Uber Elder fragment set', keys: [1, 2, 3, 4].map(i => `${F}CurrencyUberElderFragment${i}`), tier: 1, ...UBER_ELDER },
  { boss: 'Sirus, Awakener of Worlds', key: "Four Conquerors' Crests", keys: [1, 2, 3, 4].map(i => `${F}CurrencySirusFragment${i}`), tier: 1, ...SIRUS },
  { boss: 'The Maven', key: "The Maven's Writ", keys: [`${F}CurrencyMavenKey`], tier: 1, ...MAVEN },
  { boss: 'The Infinite Hunger', key: 'Writhing Invitation', keys: [`${F}Primordial/QuestTangleKey`], tier: 1, ...one('MapWorldsPrimordialBoss1', `${M}AtlasInvaders/DoomMonsters/DoomBoss_`) },
  { boss: 'The Black Star', key: 'Polaric Invitation', keys: [`${F}Primordial/QuestCleansingFireKey`], tier: 1, ...one('MapWorldsPrimordialBoss2', `${M}AtlasInvaders/BlackStarMonsters/BlackStarBoss`) },
  { boss: 'The Searing Exarch', key: 'Incandescent Invitation', keys: [`${F}Primordial/QuestCleansingFireBossKey`], tier: 1, ...EXARCH },
  { boss: 'The Eater of Worlds', key: 'Screaming Invitation', keys: [`${F}Primordial/QuestTangleBossKey`], tier: 1, ...EATER },
  { boss: 'Incarnation of Neglect', key: 'Echo of Loneliness', keys: [`${F}AtlasMemory/CurrencyIgnoranceKey`], tier: 1, ...one('MapWorldsMemoryBoss2', `${M}AtlasMemory/IgnoranceBoss/IgnoranceBoss`) },
  { boss: 'Incarnation of Fear', key: 'Echo of Trauma', keys: [`${F}AtlasMemory/CurrencyFearKey`], tier: 1, ...one('MapWorldsMemoryBoss1', `${M}AtlasMemory/AngerBoss`) },
  { boss: 'Incarnation of Dread', key: 'Echo of Reverence', keys: [`${F}AtlasMemory/CurrencyBenevolenceKey`], tier: 1, ...one('MapWorldsMemoryBoss3', `${M}AtlasMemory/BenevolenceBoss`) },
  { boss: 'The King in the Mists', key: 'Audience with the King', keys: [`${F}RitualBossFragment`], tier: 2, areas: ['AzmeriLeagueBoss'],
    arm: [`${M}LeagueAzmeri/VoodooKingBoss/VoodooKingBoss2`, `${M}LeagueAzmeri/VoodooKingBoss/VoodooKingBoss3`], kill: [`${M}LeagueAzmeri/VoodooKingBoss/VoodooKingBoss3`] },
  { boss: 'Oshabi, Avatar of the Grove', key: 'Sacred Blossom', keys: [`${F}CurrencyHarvestBossKey`], tier: 2, ...one('HarvestLeagueBoss', `${M}LeagueHarvest/Oshabi/OshabiBoss`) },
  { boss: 'It That Was Tul and It That Was Esh', key: 'Hivebrain Gland', keys: [`${F}CurrencyBrequelBossKey`], tier: 2, areas: ['ChayulaLeagueTowerBoss'],
    arm: [`${M}BreachBossFallenKnight/FallenKnight`, `${M}BreachBossHandMage/HandMage`], kill: [`${M}BreachBossFallenKnight/FallenKnight`, `${M}BreachBossHandMage/HandMage`], killAll: true },
  { boss: 'A Nightmare Map boss (tier 17)', key: 'Nightmare Map', keys: [NIGHTMARE_MAP_ID], tier: 2, areas: Object.keys(T17).map(a => `MapWorlds${a}`),
    arm: Object.values(T17).map(v => M + v), kill: Object.values(T17).map(v => M + v) },
  { boss: 'The Uber Shaper', key: '4 Cosmic Fragments', keys: four(`${F}CurrencyUberBossKeyShaper`), tier: 3, uber: true, ...SHAPER },
  { boss: 'The Uber Uber Elder', key: '4 Decaying Fragments', keys: four(`${F}CurrencyUberBossKeyUberElder`), tier: 3, uber: true, ...UBER_ELDER },
  { boss: 'Uber Sirus', key: '4 Awakening Fragments', keys: four(`${F}CurrencyUberBossKeySirus`), tier: 3, uber: true, ...SIRUS },
  { boss: 'The Uber Maven', key: '4 Reality Fragments', keys: four(`${F}CurrencyUberBossKeyMaven`), tier: 3, uber: true, ...MAVEN },
  { boss: 'The Uber Searing Exarch', key: '4 Blazing Fragments', keys: four(`${F}CurrencyUberBossKeyExarch`), tier: 3, uber: true, ...EXARCH },
  { boss: 'The Uber Eater of Worlds', key: '4 Devouring Fragments', keys: four(`${F}CurrencyUberBossKeyEater`), tier: 3, uber: true, ...EATER },
  { boss: 'Uber Incarnation of Neglect', key: '4 Lonely Fragments', keys: four(`${F}CurrencyUberBossKeyIgnorance`), tier: 3, ...one('MapWorldsMemoryBoss2_Uber', `${M}AtlasMemory/IgnoranceBoss/IgnoranceBossUBER`) },
  { boss: 'Uber Incarnation of Fear', key: '4 Traumatic Fragments', keys: four(`${F}CurrencyUberBossKeyAnger`), tier: 3, ...one('MapWorldsMemoryBoss1_Uber', `${M}AtlasMemory/AngerBossUBER`) },
  { boss: 'Uber Incarnation of Dread', key: '4 Reverent Fragments', keys: four(`${F}CurrencyUberBossKeyBenevolence`), tier: 3, ...one('MapWorldsMemoryBoss3_Uber', `${M}AtlasMemory/BenevolenceBossUBER`) },
]
/** Reward per tier: the key x a factor in `mult`, at least the key plus `floor` (chaos; tier 3 in Divines): never free,
 *  every client pays a profit over the key the player brings. */
export const BOSS_TIERS = { 1: { mult: [1.2, 1.45], floor: 30 }, 2: { mult: [1.25, 1.55], floor: 50 }, 3: { mult: [1.3, 1.7], floorDiv: 1 } } as const
/** Share of a boss job's solo carry fee paid by additional accepted clients (2nd, 3rd) on the same run. */
export const BOSS_EXTRA_FEE_SHARE = 0.55
/** A boss job's reward from its key's price: never below the key plus the tier's floor. */
export function bossReward(keyChaos: number, tier: 1 | 2 | 3, roll: number, divineChaos: number): number {
  const t = BOSS_TIERS[tier], [lo, hi] = t.mult
  const floor = 'floor' in t ? t.floor : t.floorDiv * divineChaos
  return Math.round(Math.max(keyChaos * (lo + (hi - lo) * roll), keyChaos + floor))
}
/** Additional accepted client on a shared boss run: only the extra carry fee (no second key refund). */
export function bossExtraReward(soloRewardChaos: number, keyChaos: number): number {
  const soloFee = Math.max(0, soloRewardChaos - keyChaos)
  return Math.max(1, Math.round(soloFee * BOSS_EXTRA_FEE_SHARE))
}
/** One key's price on a league day: Faustus's exchange, else misc.json (the Eldritch invitations), else the Nightmare Map's. */
function keyPrice(id: string, day: number, seed: number): number {
  const ex = exchangeChaos(id, day, seed)
  if (ex != null) return ex
  if (id === NIGHTMARE_MAP_ID) return nightmareMapPrice(day)
  const e = miscEntry(id)
  return e ? entryPrice(e, day) : 0
}

export const WANTED_MULT = [1.0, 1.12] as const
export const CRAFT_MULT = [1.25, 1.55] as const
export const BULK_MULT = [1.03, 1.12] as const
export const BULK_MIN_SHARE = 0.25

/** Strips a donor rare down to the bare requested target: same base & ilvl, native base implicits only, and only the
 *  picked explicit mods (no influence, fracture, links, corruption, quality or collector flags). */
export function stripForTarget(item: Item, pickedMods: ItemMod[]): Item {
  const nativeIds = new Set(baseByName.get(item.baseType)?.implicits ?? [])
  const implicits = (item.implicits ?? []).filter(m => nativeIds.has(m.id))
  const mods: ItemMod[] = pickedMods.map(({ fractured: _f, crafted: _c, veiled: _v, mutated: _m, ...rest }) => rest)
  return {
    id: item.id,
    name: item.name,
    baseType: item.baseType,
    slot: item.slot,
    rarity: 'rare',
    ...(item.category ? { category: item.category } : {}),
    ...(item.class ? { class: item.class } : {}),
    ilvl: item.ilvl,
    w: item.w,
    h: item.h,
    meta: item.meta,
    ...(item.icon ? { icon: item.icon } : {}),
    ...(implicits.length ? { implicits } : {}),
    mods,
  }
}

/** Wanted-item payout from the stripped target's Fair Value: 1.00-1.12x (capped at +15% over target FV). */
export function wantedPayChaos(targetFairChaos: number, modCount: number, roll: number): number {
  const [lo, hi] = modCount >= 3 ? [1.04, WANTED_MULT[1]] : [WANTED_MULT[0], 1.08]
  const mult = lo + (hi - lo) * roll
  const cap = Math.max(1, Math.floor(targetFairChaos * 1.15))
  return Math.max(1, Math.min(cap, Math.round(targetFairChaos * mult)))
}

/** Crafting-job reward from the stripped target's Fair Value: 1.25-1.55x by requested mod count. */
export function craftRewardChaos(targetFairChaos: number, modCount: number, roll: number): number {
  const [lo, hi] = modCount >= 4 ? [1.45, CRAFT_MULT[1]] : modCount === 3 ? [1.35, 1.45] : [CRAFT_MULT[0], 1.35]
  const mult = lo + (hi - lo) * roll
  return Math.max(5, Math.round(targetFairChaos * mult))
}

/** Bulk buyer unit price: 1.03-1.12x Faustus, rising with lot value/size. */
export function bulkEachChaos(marketEach: number, amount: number, roll: number): number {
  const lotChaos = marketEach * amount
  const sizeFactor = Math.min(1, Math.max(0, (Math.log10(Math.max(10, lotChaos)) - 1) / 2))
  const mult = BULK_MULT[0] + (BULK_MULT[1] - BULK_MULT[0]) * (0.65 * sizeFactor + 0.35 * roll)
  let price = +(marketEach * mult).toFixed(2)
  const m = +marketEach.toFixed(2)
  if (price <= m && m + 0.01 <= marketEach * BULK_MULT[1] + 1e-9) price = +(m + 0.01).toFixed(2)
  return price
}

/** Minimum units required for a bulk hand-in: at least 25% of the requested amount, or the remaining amount. */
export function minBulkHandIn(totalAmount: number, filled = 0): number {
  const remaining = Math.max(0, totalAmount - filled)
  if (remaining <= 0) return 0
  return Math.min(remaining, Math.max(1, Math.ceil(totalAmount * BULK_MIN_SHARE)))
}

/** Support-bot roles capped to one active rented bot at a time (a second link or MF culler cannot stack in game). */
export const UNIQUE_BOT_ROLES: ReadonlySet<BotRole> = new Set(['link', 'mf'])

/** Throws ServiceError if renting `bot` would exceed MAX_BOTS or duplicate a unique role (link / mf). */
export function checkBotRental(active: Pick<AuraBot, 'role'>[], bot: Pick<AuraBot, 'role'>): void {
  if (active.length >= MAX_BOTS) throw new ServiceError(`You already have ${MAX_BOTS} bots.`)
  if (UNIQUE_BOT_ROLES.has(bot.role) && active.some(b => b.role === bot.role)) {
    const label = bot.role === 'mf' ? 'MF' : 'Link'
    throw new ServiceError(`You already have a ${label} bot (at most one ${label} bot at a time).`)
  }
}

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

/** How hard a set of wanted mods is to craft: per mod 1 for the best tier down to ~0 for the worst (0.5 when the tier
 *  count is unknown), summed. Two low tiers score ~0.5, four top tiers 4. */
export function difficultyOf(tiers: { tier: number; tierCount?: number }[]): number {
  return tiers.reduce((s, t) => s + (t.tierCount ? 1 - (t.tier - 1) / t.tierCount : 0.5), 0)
}

/** "+72 to maximum Life" with min 65 -> "+65 to maximum Life or more". */
const atLeast = (text: string, min: number) => `${text.replace(/\d+(\.\d+)?/, String(min))} or more`

/** Whether an item fills a request: same item class (and base when named), and every wanted stat at least its minimum
 *  (summed over the item's implicit and explicit lines of that trade stat). A craft job (it names an ilvl) also wants
 *  an item still craftable: not corrupted, not mirrored, at least that item level. */
export function fills(item: Item, want: { slot: string; base?: string; ilvl?: number; mods: WantedMod[] }): boolean {
  if ((item.class ?? item.slot) !== want.slot || (want.base && item.baseType !== want.base)) return false
  if (want.ilvl !== undefined && (item.corrupted || item.mirrored || item.ilvl < want.ilvl)) return false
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
    // Rare equipment listed on the market, with useful mods the trade site searches by.
    const rares = [...this.market.offers.values()].filter(o => o.item.rarity === 'rare' && o.item.identified !== false && o.fairValueChaos >= 5
      && (o.item.mods ?? []).some(m => isModUseful(m.id) && m.lines.some(l => l.trade && l.value != null)))
    const statsOf = (item: Item, n: number, share: number): { mods: WantedMod[]; from: ItemMod[]; score: number } => {
      const seen = new Set<string>()
      const lines = (item.mods ?? [])
        .filter(m => isModUseful(m.id))
        .flatMap(m => m.lines.map(l => ({ l, m })))
        .filter(({ l }) => l.trade && l.value != null && l.value > 0 && !seen.has(l.trade) && seen.add(l.trade))
      const mods: WantedMod[] = [], from: ItemMod[] = []
      while (mods.length < n && lines.length) {
        const { l, m } = lines.splice(rng.int(0, lines.length - 1), 1)[0]
        const min = Math.max(1, Math.floor(l.value! * share))
        mods.push({ trade: l.trade!, text: atLeast(l.text, min), min })
        if (!from.includes(m)) from.push(m)
      }
      return { mods, from, score: difficultyOf(from) }
    }
    const wanted: WantedItem[] = [], crafts: CraftJob[] = []
    for (let i = 0; i < 30 && rares.length; i++) {
      const o = rares[rng.int(0, rares.length - 1)]
      const { mods, from } = statsOf(o.item, rng.int(2, 3), 0.85)
      if (mods.length < 2) continue
      const targetFair = this.market.fairValue(stripForTarget(o.item, from))
      if (targetFair < 5) continue
      const requireBase = rng.next() < 0.3 || Boolean(specialsTable.premiumBases[o.item.baseType])
      wanted.push({ id: `w${w}-${i}`, buyer: who(), slot: o.item.class ?? o.item.slot, ...(requireBase ? { base: o.item.baseType } : {}),
        mods, payChaos: wantedPayChaos(targetFair, mods.length, rng.next()), expiresAt })
    }
    for (let i = 0; i < 15 && rares.length; i++) {
      const o = rares[rng.int(0, rares.length - 1)]
      const { mods, from, score } = statsOf(o.item, rng.int(2, 4), 0.95)
      if (mods.length < 2) continue
      const targetFair = this.market.fairValue(stripForTarget(o.item, from))
      if (targetFair < 5) continue
      crafts.push({ id: `c${w}-${i}`, client: who(), slot: o.item.class ?? o.item.slot, base: o.item.baseType, ilvl: o.item.ilvl, mods,
        rewardChaos: craftRewardChaos(targetFair, mods.length, rng.next()),
        minutes: 20 + 15 * Math.round(score), expiresAt })
    }
    const stackables = exchangeData ? Object.entries(exchangeData.items).filter(([, v]) => v.src === 'ninja' && v.league
      && (BULK_CATS.has(`${v.cat}/${v.sub}`) || BULK_CATS.has(v.cat))) : []
    const bulk: WantedBulk[] = []
    for (let i = 0; i < 20 && stackables.length; i++) {
      const [type, v] = stackables[rng.int(0, stackables.length - 1)]
      const each = exchangeChaos(type, day, this.market.leagueSeed)
      if (each == null || each < 0.1 || each > 300 || bulk.some(b => b.type === type)) continue
      const amount = Math.max(5, Math.round(rng.int(20, 300) / Math.max(1, Math.sqrt(each))))
      bulk.push({ id: `k${w}-${i}`, buyer: who(), what: v.name, type, amount, eachChaos: bulkEachChaos(each, amount, rng.next()), marketEachChaos: +each.toFixed(2), expiresAt })
    }
    const bosses: BossJob[] = []
    for (const b of BOSSES) {
      const keyChaos = Math.round(b.keys.reduce((s, k) => s + keyPrice(k, day, this.market.leagueSeed), 0))
      if (keyChaos <= 0) continue
      for (let i = 0, n = rng.int(2, 6); i < n; i++)
        bosses.push({ id: `b${w}-${bosses.length}`, client: who(), boss: b.boss, key: b.key, keyChaos, rewardChaos: bossReward(keyChaos, b.tier, rng.next(), this.divineChaos),
          tier: b.tier, arm: b.arm, kill: b.kill, areas: b.areas, ...(b.uber ? { uber: true } : {}), ...(b.killAll ? { killAll: true } : {}), expiresAt })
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
    // Client 1 covers the key + carry fee; additional clients on the same run pay only the extra carry fee.
    const effectiveJob = open.length > 0 ? { ...job, rewardChaos: bossExtraReward(job.rewardChaos, job.keyChaos) } : job
    const row: JobRow = { id, owner, kind, status: 'accepted', at: now, due: now + BOSS_JOB_MINUTES * 60_000, job: effectiveJob, note: null, filled: 0 }
    this.save(row)
    return row
  }

  /** The player's items (stash tabs and bag) that fill a request: [{itemId, name, where}]. */
  candidates(s: StashSnapshot, want: { slot: string; base?: string; ilvl?: number; mods: WantedMod[] }) {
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
