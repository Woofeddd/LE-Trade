// Equipment slots (the official inventoryIds the server uses) and where they sit in the equipment panel,
// in grid cells of the bag (x, y from the panel's top-left; w x h cells).
export const SLOT_NAMES: Record<string, string> = {
  Helm: 'Helmet', BodyArmour: 'Body Armour', Gloves: 'Gloves', Boots: 'Boots', Amulet: 'Amulet', Ring: 'Left Ring',
  Ring2: 'Right Ring', Belt: 'Belt', Weapon: 'Main Hand', Offhand: 'Off Hand', Flask: 'Flask',
}

export interface SlotBox { id: string; x: number; y: number; w: number; h: number; index?: number }

export const SLOTS: SlotBox[] = [
  { id: 'Weapon', x: 1, y: 0.4, w: 2, h: 4 },
  { id: 'Helm', x: 5, y: 0.1, w: 2, h: 2 },
  { id: 'Offhand', x: 9, y: 0.4, w: 2, h: 4 },
  { id: 'Amulet', x: 7.4, y: 2.2, w: 1, h: 1 },
  { id: 'BodyArmour', x: 5, y: 2.4, w: 2, h: 3 },
  { id: 'Ring', x: 3.6, y: 3.4, w: 1, h: 1 },
  { id: 'Ring2', x: 7.4, y: 3.4, w: 1, h: 1 },
  { id: 'Gloves', x: 2.6, y: 4.7, w: 2, h: 2 },
  { id: 'Belt', x: 5, y: 5.6, w: 2, h: 1 },
  { id: 'Boots', x: 7.4, y: 4.7, w: 2, h: 2 },
  ...[0, 1, 2, 3, 4].map(i => ({ id: 'Flask', index: i, x: 3.5 + i, y: 6.9, w: 1, h: 2 })),
]
export const EQUIP_ROWS = 9 // height of the equipment panel in cells
