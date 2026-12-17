// Loads the editable JSON tables in src/data. Edit and restart the server to apply.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../paths.ts'
import type { Phase } from './types.ts'

const dataDir = DATA_DIR
const load = <T>(file: string): T => JSON.parse(readFileSync(join(dataDir, file), 'utf8')) as T

export interface ValuationTable {
  minPriceChaos: number
  /** Cost-to-Recreate settings (valuation-c2r.ts). */
  c2r?: {
    /** Craft steps LocalExile can do (true) or not yet (false). */
    localExile?: Partial<Record<'fossils' | 'veiledChaos' | 'harvestAugmentAfterMetamod' | 'harvestReforgeAfterLock' | 'eldritchSides' | 'awakenerOrb', boolean>>
    /** Cost factor on a step LocalExile cannot do yet (default 1.5): the path stays priced, a playable one wins when close. */
    unplayableSurcharge?: number
    /** Blight anoint: factor on its three oils' cost (default 0.8). */
    anoint?: { factor?: number }
    /** Mod from a source (mod-sources.json): factor on its essence's / fossil's price, or chaos x the mod's utility for drops (Temple, Breach). */
    modSources?: Partial<Record<'essence' | 'corruptedEssence' | 'fossil' | 'temple' | 'breach', { factor?: number; chaos?: number }>>
    cluster?: { altSide?: number; wrongPassives?: number; regularFactor?: number; searchW?: number }
    /** Fractured bases from drops: factor on their market term (self-fracturing stays the upper bound). */
    fracture?: { marketFactor?: number }
    /** Craft payoff floor: premium for 3 / 4 / 5+ strong mods on the softly damped search cost (knee, exp), at most maxLift x the market price,
     *  fading to no lift between fadeDiv[0] and fadeDiv[1] Div of search cost. */
    /** Tier ceiling: a rare with few good mods (useful, tier <= goodTier and in the top goodShare of its ladder) sells for at
     *  most ceilingDiv[good mods] Divines; from ceilingDiv.length good mods on, no ceiling. */
    tierCeiling?: { enabled?: boolean; goodUtility?: number; goodTier?: number; goodShare?: number; ceilingDiv?: number[] }
    payoff?: { premium?: number[]; kneeDiv?: number; exp?: number; maxLift?: number; fadeDiv?: number[]; minSearchShare?: number }
    buildDemand?: { enabled?: boolean; exp?: number; min?: number; max?: number }
    slotBuyers?: { enabled?: boolean; exp?: number; refShare?: number }
  }
  /** Build usage (usage.ts): sale-rate factor, top bases by worn share, capped price lift on scarce worn uniques. */
  usage?: { rateExp?: number; rateMin?: number; rateMax?: number; topBaseShare?: number; uniqueFullShare?: number; uniqueLift?: number; startDays?: number }
  /** Price caps for bases (ninja.ts basePriceAt): plain bases plainDiv, influenced and premium bases optional specialDiv. */
  baseCaps?: { plainDiv: number; specialDiv?: number; premium: string[] }
  /** Unified 5- and 6-link fusing counts priced via Faustus's Orb of Fusing rate (valuation-c2r.ts linkAddonChaos). */
  linkFusings?: Record<string, number>
  /** Awakened supports poe.ninja has no rows for: the template gem's series x a factor per gem (gems.ts). */
  awakenedGems?: { template: string; factor: [number, number] }
}

export interface SellingTable {
  baseMinutes: number; k: number; kBelow: number; minMinutes: number; expiryHours: number; minPriceChaos: number
  gradeADemandBonus: number; tickSeconds: number
  barSigma: number; wealthSigma: number; uniqueBarFactor: number; maxMinutes: number
  /** How long Travel to Hideout reserves an item for the traveller. */
  reserveMinutes?: number
  /** Living market: listed offers follow their Fair Value (Market.revalue). */
  living?: { revalueMinutes: number; threshold: number; raiseChance: number }
  /** Players' own Listings: their session-scale sale curve (agents/buyers.ts playerMinutes). */
  player: {
    baseMinutes: number; divExp: number; snipeBelow: number; snipeFactor: number; kBelow: number; k: number; steepFrom: number; kSteep: number
    activity: [number, number][]; demandExp: number; earlyDays: number; earlyAboveDiv: number; earlyFactor: number
    junkFactor: number; maxMeanMinutes: number; revalueThreshold: number
  }
}

export interface CurrencyTable {
  currencies: { id: string; text: string; metadata: string; fallbackChaos: number; image?: string }[]
  divineDisplayThresholdChaos: number
  startingWallet: Record<string, number>
}

export const valuation = load<ValuationTable>('valuation.json')
export const phaseTable = scaled(load<{ default: string; phases: Phase[] }>('phases.json'))

/** The mod's "Market size" (LE_STOCK_SCALE, 1-34: at 34 even day 1 asks for 200,000): every phase lists that many times its offers, restocks that much
 *  faster and lists that many more copies of each unique; the mix and the turnover stay the phase's. Unset: 1. */
function scaled(t: { default: string; phases: Phase[] }): { default: string; phases: Phase[] } {
  const raw = Number(process.env.LE_STOCK_SCALE ?? '')
  const k = Number.isFinite(raw) && raw > 0 ? Math.min(34, Math.max(1, raw)) : 1
  if (k !== 1) for (const p of t.phases) { p.stockSize = Math.round(p.stockSize * k); p.restockPerMinute *= k; p.uniqueCopies *= k }
  return t
}
export const selling = tuned(load<SellingTable>('selling.json'))

/** A whole number from the environment within [min, max], or undefined when unset or not a number. */
export function envInt(name: string, min: number, max: number): number | undefined {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return undefined
  const n = Math.round(Number(raw))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : undefined
}

/** The mod's performance settings (settings.json, LeTradeServer.cs) override selling.json: LE_TICK_SECONDS (market tick)
 *  and LE_REVALUE_MINUTES (living market round; 0 = off). Unset: the table's values. */
function tuned(t: SellingTable): SellingTable {
  const tick = envInt('LE_TICK_SECONDS', 1, 60)
  if (tick !== undefined) t.tickSeconds = tick
  const revalue = envInt('LE_REVALUE_MINUTES', 0, 240)
  if (revalue !== undefined && t.living) t.living.revalueMinutes = revalue
  return t
}
export const currencyTable = load<CurrencyTable>('currencies.json')

export interface GenerationTable {
  influenceChance: number; influences: Record<string, number>
  corruptedChance: number; corruptImplicitChance: number; fracturedChance: number; craftedChance: number
  doubleInfluenceChance: number; eldritchChance: number; enchantChance: number; synthesisedChance: number; veiledChance: number; foulbornChance: number; magicChance: number; normalChance: number
  unidRareChance?: number; unidUniqueChance?: number; gemShare?: number; mapShare?: number; miscShare?: number
  /** Uniques: share corrupted (x the phase's craftScale), what the Vaal Orb did, and the share of those corrupted twice. */
  uniqueCorruptedChance?: number; uniqueCorruptOutcomes?: { implicit: number; nothing: number; sockets: number }; doubleCorruptChance?: number
  veiledGenericWeight?: number; runeEnchantChance?: number; unveiledShare?: number; clusterThemes?: Record<string, number>
  rareDoubleCorruptChance?: number
  recombinedChance?: number
  /** Rares (identified, not corrupted) listed as a Mirror of Kalandra copy / as one half of a Beastcrafting split. */
  mirroredRareChance?: number; splitRareChance?: number
  /** Share of amulets that are a modern Talisman. */
  talismanShare?: number
  foilChance?: number
  foilKinds?: Record<string, number>
  influencedUniqueChance?: number
}
export const generation = load<GenerationTable>('generation.json')

export interface SupplyTable {
  playerCurve: [number, number][]; campaignDays: number; uniqueRefWeight: number
  launch: { premium: number; days: number; uniqueFloor: number }
  roll: { priceSigma: number; supplySigma: number; categorySigma: number; firstSeenSigma: number; retention: [number, number] }
}
export const supply = load<SupplyTable>('supply.json')


// ---- Agent-based market (ADR 0008): Buyer Types, Seller Types, supply feedback, Market Targets ----
/** [league day, value] points, linear between, flat outside. */
export type DayCurve = [number, number][]
export interface BuyerTypeDef {
  id: string; label: string; share: DayCurve; fromDay?: number; activity?: number
  require?: string[]; requireAny?: string[]; exclude?: string[]; tagWeights?: Record<string, number>
  wtp: { mu: number; sigma: number }; upgradeBar: number | null; wealth: number; strategy?: string
  /** false: this type ignores build usage (usage.ts saleUse), e.g. collectors buy rarity, not builds. */
  usage?: boolean
}
export interface BuyerTable { baseRatePerMinute: number; resaleMinutes?: number; types: BuyerTypeDef[] }
export interface SellerTypeDef {
  id: string; label: string; share: DayCurve; factor: { mu: number; sigma: number; max?: number; maxNormal?: number }
  reprice: { afterHours: number; step: number; floor: number } | null
}
export interface SellerTable {
  knownMarketSigma: number; types: SellerTypeDef[]
  demandPricing?: { refMinutes: number; elasticity: number; clamp: [number, number]; relative?: boolean }
}
export interface FeedbackTable {
  enabled: boolean; cycleMinutes: number; alpha: number; elasticity: number; maxStep: number
  weightClamp: [number, number]; scarcityExponent: number; scarcityClamp: [number, number]; minDemand: number
  /** Oversupply: sellers reprice faster (interval x scarcity^repriceSpeedExponent) and give up (exit) on slots whose
   *  weight is under exitBelowWeight, each offer with chance exitRate x (1 - weight) per cycle. */
  oversupply?: { repriceSpeedExponent: number; exitRate: number; exitBelowWeight: number }
}
export const buyerTable = load<BuyerTable>('buyers.json')
export const sellerTable = load<SellerTable>('sellers.json')
export const feedbackTable = load<FeedbackTable>('feedback.json')
type Range = [number, number]
export interface SpecialsTable {
  premiumBases: Record<string, { listWeight?: number; minDivines?: number }>
  modFloors: Record<string, number>
  altArt: { chance: number; rarities: string[]; factor: Range; minDivines: Range; label: string }
  reflected: { chance: number; magnitude: Range; negativeChance: number; keepUniformChance: number; label: string }
  bugged: { chance: number; factor: Range; minDivines: Range; overRoll: Range; kinds: Record<string, number>; labels: Record<string, string> }
}
/** Special listings (specials.json, domain/specials.ts). The mod's settings (LE_*_ONE_IN, 0 = none) override the chances. */
export const specialsTable = load<SpecialsTable>('specials.json')
for (const [env, t] of [['LE_ALTART_ONE_IN', specialsTable.altArt], ['LE_REFLECTED_ONE_IN', specialsTable.reflected], ['LE_BUGGED_ONE_IN', specialsTable.bugged]] as const) {
  const n = envInt(env, 0, 1e8)
  if (n !== undefined) t.chance = n > 0 ? 1 / n : 0
}
/** How often a base is listed against others (specials.json premiumBases; 1 = as usual). */
export const listWeight = (base: string) => specialsTable.premiumBases[base]?.listWeight ?? 1
export const loadData = load
