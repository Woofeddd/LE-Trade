// Sample data for "Order a craft" (work in progress: nothing here is backed by the server yet).

export interface MyCraftOrder { id: string; base: string; targets: string[]; feeChaos: number; status: 'waiting' | 'crafting' | 'done' | 'failed'; crafter?: string; leftMin?: number }
export const MY_CRAFT_ORDERS: MyCraftOrder[] = [
  { id: 'm1', base: 'Titan Greaves (ilvl 84)', targets: ['+90 to maximum Life', '30% increased Movement Speed'], feeChaos: 22, status: 'crafting', crafter: 'Craftmaster Ilse', leftMin: 12 },
]

/** Bases in the player's stash for the order form (preview). */
export const MY_BASES = ['Titan Greaves (ilvl 84)', 'Spiked Gloves (ilvl 86)', 'Onyx Amulet (ilvl 84)', 'Stygian Vise (ilvl 85)', 'Hubris Circlet (ilvl 86)']
export const TARGET_MODS = ['+# to maximum Life', '#% increased Movement Speed', '+#% to Fire Resistance', '+#% to Cold Resistance', '+#% to Lightning Resistance',
  '+#% to Chaos Resistance', '+# to maximum Energy Shield', '#% increased Attack Speed', '+1 to Level of all Minion Skill Gems', '#% chance to Suppress Spell Damage']
