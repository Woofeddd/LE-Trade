// Sample data for the Services tab (preview only: nothing here is backed by the server yet).

/** Progress stages from the pricing spec, as the player reads them. */
export const STAGES = ['Campaign', 'Early maps', 'Mid maps', 'Late maps', 'Endgame', 'Uber'] as const
export type Stage = (typeof STAGES)[number]
/** The player's own stage in the preview. */
export const MY_STAGE: Stage = 'Late maps'

export type BotRole = 'damage' | 'defense' | 'links' | 'curses'
export const ROLE_LABEL: Record<BotRole, string> = { damage: 'Damage auras', defense: 'Defense auras', links: 'Links', curses: 'Curses' }
export const ROLE_HINT: Record<BotRole, string> = {
  damage: 'You kill faster.',
  defense: 'You survive harder maps.',
  links: 'Shares its resistances and life with you.',
  curses: 'Enemies take more damage.',
}

export interface AuraBot {
  id: string; name: string; role: BotRole; stage: Stage
  gives: string[]; auraEffect: number
  pricePer30MinDiv: number; free: number; total: number
}

export const AURA_BOTS: AuraBot[] = [
  { id: 'b1', name: 'Velka the Herald', role: 'damage', stage: 'Late maps', gives: ['Hatred', 'Anger', 'Wrath'], auraEffect: 150, pricePer30MinDiv: 0.6, free: 2, total: 3 },
  { id: 'b2', name: 'Orrin Brightwake', role: 'damage', stage: 'Endgame', gives: ['Zealotry', 'Hatred', 'Wrath', 'Anger'], auraEffect: 225, pricePer30MinDiv: 1.4, free: 1, total: 3 },
  { id: 'b3', name: 'Mother Ashveil', role: 'defense', stage: 'Late maps', gives: ['Determination', 'Grace', 'Purity of Elements'], auraEffect: 140, pricePer30MinDiv: 0.4, free: 3, total: 3 },
  { id: 'b4', name: 'Tamsin Ironvow', role: 'defense', stage: 'Endgame', gives: ['Determination', 'Grace', 'Defiance Banner', 'Vaal Grace'], auraEffect: 210, pricePer30MinDiv: 0.9, free: 0, total: 3 },
  { id: 'b5', name: 'Luminary Kesh', role: 'links', stage: 'Late maps', gives: ['Protective Link', 'Soul Link', '+20% max resistances shared'], auraEffect: 0, pricePer30MinDiv: 0.5, free: 2, total: 3 },
  { id: 'b6', name: 'Grim Ostra', role: 'curses', stage: 'Mid maps', gives: ['Elemental Weakness', 'Vulnerability', 'Exposure'], auraEffect: 0, pricePer30MinDiv: 0.2, free: 3, total: 3 },
  { id: 'b7', name: 'Sefa Dawnspire', role: 'damage', stage: 'Mid maps', gives: ['Hatred', 'Herald of Ice'], auraEffect: 90, pricePer30MinDiv: 0.15, free: 3, total: 3 },
  { id: 'b8', name: 'The Pale Choir', role: 'curses', stage: 'Uber', gives: ['Elemental Weakness', 'Frostbite', 'Conductivity', 'Exposure'], auraEffect: 0, pricePer30MinDiv: 2.5, free: 1, total: 2 },
]

export interface WantedItem {
  id: string; buyer: string; slot: string; base?: string; mods: string[]
  maxChaos: number; expiresMin: number; canFill: boolean
}
export const WANTED_ITEMS: WantedItem[] = [
  { id: 'w1', buyer: 'FrostWardenXX', slot: 'Boots', mods: ['+70 to maximum Life or more', '25% increased Movement Speed or more', '+40% to Cold Resistance or more'], maxChaos: 85, expiresMin: 62, canFill: true },
  { id: 'w2', buyer: 'mirage_tank', slot: 'Amulet', base: 'Onyx Amulet', mods: ['+1 to Level of all Minion Skill Gems', '+80 to maximum Life or more'], maxChaos: 640, expiresMin: 38, canFill: false },
  { id: 'w3', buyer: 'Kaomsbabe', slot: 'Ring', mods: ['+50 to maximum Life or more', 'Total resistances 90% or more'], maxChaos: 40, expiresMin: 81, canFill: true },
  { id: 'w4', buyer: 'SpectreSarah', slot: 'Helmet', mods: ['Minions deal 30% increased Damage or more', '+90 to maximum Life or more'], maxChaos: 210, expiresMin: 17, canFill: false },
  { id: 'w5', buyer: 'Splitarrow_dad', slot: 'Bow', base: 'Thicket Bow', mods: ['+2 to Level of Socketed Bow Gems', 'Adds Lightning Damage (T1)'], maxChaos: 1350, expiresMin: 55, canFill: false },
  { id: 'w6', buyer: 'lowlifeLuna', slot: 'Belt', base: 'Stygian Vise', mods: ['+90 to maximum Life or more', 'Any open suffix'], maxChaos: 25, expiresMin: 70, canFill: true },
]

export interface WantedBulk { id: string; buyer: string; what: string; amount: number; eachChaos: number; marketEachChaos: number; expiresMin: number; have: number }
export const WANTED_BULK: WantedBulk[] = [
  { id: 'k1', buyer: 'ScarabSam', what: 'Ambush Scarab of Containment', amount: 200, eachChaos: 1.9, marketEachChaos: 2, expiresMin: 85, have: 64 },
  { id: 'k2', buyer: 'atlas_andy', what: 'Chaos Orb', amount: 1500, eachChaos: 1, marketEachChaos: 1, expiresMin: 44, have: 312 },
  { id: 'k3', buyer: 'HarvestHelga', what: 'Vivid Crystallised Lifeforce', amount: 3000, eachChaos: 0.18, marketEachChaos: 0.2, expiresMin: 90, have: 0 },
  { id: 'k4', buyer: 'Essenceboi', what: 'Deafening Essence of Contempt', amount: 20, eachChaos: 6.5, marketEachChaos: 7, expiresMin: 31, have: 3 },
]

export interface CraftJob {
  id: string; client: string; base: string; targets: string[]
  /** Currency the client hands over for the attempt, as text. */
  materials: string; materialsChaos: number; rewardChaos: number; chancePct: number; minutes: number
}
export const CRAFT_JOBS: CraftJob[] = [
  { id: 'c1', client: 'mirage_tank', base: 'Vaal Regalia (ilvl 86)', targets: ['+100 to maximum Energy Shield', '+1 to Level of all Spell Skill Gems'], materials: '40 Deafening Essence of Woe + bench costs', materialsChaos: 290, rewardChaos: 55, chancePct: 35, minutes: 15 },
  { id: 'c2', client: 'SpectreSarah', base: 'Convoking Wand (ilvl 84)', targets: ['+1 to Level of all Minion Skill Gems', 'Minions deal 80% increased Damage'], materials: '6 Fracturing Orb attempts + metamods', materialsChaos: 1900, rewardChaos: 310, chancePct: 20, minutes: 30 },
  { id: 'c3', client: 'Kaomsbabe', base: 'Two-Stone Ring (ilvl 85)', targets: ['+70 to maximum Life', '+40% to Fire and Cold Resistances'], materials: '120 Chaos Orbs', materialsChaos: 120, rewardChaos: 18, chancePct: 60, minutes: 5 },
]

export interface MyCraftOrder { id: string; base: string; targets: string[]; feeChaos: number; status: 'waiting' | 'crafting' | 'done' | 'failed'; crafter?: string; leftMin?: number }
export const MY_CRAFT_ORDERS: MyCraftOrder[] = [
  { id: 'm1', base: 'Titan Greaves (ilvl 84)', targets: ['+90 to maximum Life', '30% increased Movement Speed'], feeChaos: 22, status: 'crafting', crafter: 'Craftmaster Ilse', leftMin: 12 },
]

/** Bases in the player's stash for the order form (preview). */
export const MY_BASES = ['Titan Greaves (ilvl 84)', 'Spiked Gloves (ilvl 86)', 'Onyx Amulet (ilvl 84)', 'Stygian Vise (ilvl 85)', 'Hubris Circlet (ilvl 86)']
export const TARGET_MODS = ['+# to maximum Life', '#% increased Movement Speed', '+#% to Fire Resistance', '+#% to Cold Resistance', '+#% to Lightning Resistance',
  '+#% to Chaos Resistance', '+# to maximum Energy Shield', '#% increased Attack Speed', '+1 to Level of all Minion Skill Gems', '#% chance to Suppress Spell Damage']

export interface BossJob { id: string; client: string; boss: string; key: string; keyChaos: number; rewardDiv: number; expiresMin: number }
export const BOSS_JOBS: BossJob[] = [
  { id: 'k1', client: 'FrostWardenXX', boss: 'The Searing Exarch', key: 'Incandescent Invitation', keyChaos: 95, rewardDiv: 1.2, expiresMin: 40 },
  { id: 'k2', client: 'lowlifeLuna', boss: 'The Searing Exarch', key: 'Incandescent Invitation', keyChaos: 95, rewardDiv: 1, expiresMin: 75 },
  { id: 'k3', client: 'atlas_andy', boss: 'The Searing Exarch', key: 'Incandescent Invitation', keyChaos: 95, rewardDiv: 1.1, expiresMin: 58 },
  { id: 'k4', client: 'Splitarrow_dad', boss: 'The Maven', key: "The Maven's Writ", keyChaos: 160, rewardDiv: 2, expiresMin: 66 },
  { id: 'k5', client: 'SpectreSarah', boss: 'The Maven', key: "The Maven's Writ", keyChaos: 160, rewardDiv: 1.8, expiresMin: 22 },
  { id: 'k6', client: 'Essenceboi', boss: 'Sirus, Awakener of Worlds', key: 'Crest of the Awakener', keyChaos: 70, rewardDiv: 0.9, expiresMin: 88 },
  { id: 'k7', client: 'mirage_tank', boss: 'Uber Elder', key: 'Uber Elder fragment set', keyChaos: 210, rewardDiv: 2.6, expiresMin: 49 },
]
/** Boss life per client in the party (PartyBonus.cs: unique monsters +100% life per player beyond the first). */
export const BOSS_LIFE_PER_CLIENT = 100
export const MAX_CLIENTS_PER_RUN = 3
