// Equipment slots of a character (official inventoryIds) and which items fit where.
import type { InventoryBridge } from './bridge.ts'
import type { Item } from './types.ts'

export const FLASK_SLOTS = 5

/** Slots an item can be equipped in, in order of preference. */
export function slotsFor(item: Item): string[] {
  const cat = item.category ?? ({
    boots: 'armour.boots', gloves: 'armour.gloves', helmet: 'armour.helmet', body: 'armour.chest',
    amulet: 'accessory.amulet', ring: 'accessory.ring', belt: 'accessory.belt', weapon: 'weapon',
  } as Record<string, string>)[item.slot] ?? ''
  if (cat === 'armour.boots') return ['Boots']
  if (cat === 'armour.gloves') return ['Gloves']
  if (cat === 'armour.helmet') return ['Helm']
  if (cat === 'armour.chest') return ['BodyArmour']
  if (cat === 'armour.shield' || cat === 'armour.quiver') return ['Offhand']
  if (cat === 'accessory.amulet') return ['Amulet']
  if (cat === 'accessory.ring') return ['Ring', 'Ring2']
  if (cat === 'accessory.belt') return ['Belt']
  if (cat === 'flask') return ['Flask']
  if (/^weapon\.(one|claw|dagger|runedagger|wand|sceptre)/.test(cat)) return ['Weapon', 'Offhand']
  if (cat.startsWith('weapon')) return ['Weapon']
  return []
}

export class EquipError extends Error {}

/**
 * Equips an owned item: into `slot` if given, else the first free fitting slot, else the first fitting slot
 * (the item there goes back to the bag). `slot = null` unequips.
 */
export function equip(bridge: InventoryBridge, profile: string, itemId: string, slot: string | null | undefined): Item {
  const items = bridge.getItems(profile)
  const item = items.find(i => i.id === itemId)
  if (!item) throw new EquipError('item not in inventory')

  if (slot === null) {
    delete item.equipped; delete item.equippedX
    bridge.updateItem(profile, item)
    return item
  }
  const fits = slotsFor(item)
  if (!fits.length) throw new EquipError('this item cannot be equipped')
  if (slot && !fits.includes(slot)) throw new EquipError(`does not fit in ${slot}`)

  const others = items.filter(i => i.id !== item.id && i.equipped)
  if (fits[0] === 'Flask') {
    const used = new Set(others.filter(i => i.equipped === 'Flask').map(i => i.equippedX))
    const x = [...Array(FLASK_SLOTS).keys()].find(i => !used.has(i))
    if (x === undefined) throw new EquipError('all flask slots are in use')
    item.equipped = 'Flask'; item.equippedX = x
  } else {
    const target = slot ?? fits.find(s => !others.some(o => o.equipped === s)) ?? fits[0]
    for (const o of others.filter(o => o.equipped === target)) { delete o.equipped; bridge.updateItem(profile, o) }
    item.equipped = target
  }
  bridge.updateItem(profile, item)
  return item
}

/** Character totals the equip dialog compares (pseudo stats over all equipped items, plus defences). */
const TOTALS: [string, (i: Item) => number][] = [
  ['Life', i => i.stats?.['pseudo.pseudo_total_life'] ?? 0],
  ['Mana', i => i.stats?.['pseudo.pseudo_total_mana'] ?? 0],
  ['Energy Shield', i => (i.props?.es ?? 0) + (i.stats?.['pseudo.pseudo_total_energy_shield'] ?? 0)],
  ['Armour', i => i.props?.ar ?? 0],
  ['Evasion', i => i.props?.ev ?? 0],
  ['Strength', i => i.stats?.['pseudo.pseudo_total_strength'] ?? 0],
  ['Dexterity', i => i.stats?.['pseudo.pseudo_total_dexterity'] ?? 0],
  ['Intelligence', i => i.stats?.['pseudo.pseudo_total_intelligence'] ?? 0],
  ['Fire Resistance', i => i.stats?.['pseudo.pseudo_total_fire_resistance'] ?? 0],
  ['Cold Resistance', i => i.stats?.['pseudo.pseudo_total_cold_resistance'] ?? 0],
  ['Lightning Resistance', i => i.stats?.['pseudo.pseudo_total_lightning_resistance'] ?? 0],
  ['Chaos Resistance', i => i.stats?.['pseudo.pseudo_total_chaos_resistance'] ?? 0],
]
const totals = (items: Item[]) => Object.fromEntries(TOTALS.map(([k, f]) => [k, Math.round(items.reduce((s, i) => s + f(i), 0))]))

/** Totals now and after equipping `item` in each slot it fits (the item there comes off); only changed stats. */
export function compareEquip(bridge: InventoryBridge, profile: string, item: Item): { slot: string; replaces: string | null; changes: { stat: string; now: number; after: number }[] }[] {
  const equipped = bridge.getItems(profile).filter(i => i.equipped && i.id !== item.id)
  const now = totals(equipped)
  const slots = [...new Set(slotsFor(item))].filter(s => s !== 'Flask')
  return slots.map(slot => {
    const out = equipped.filter(i => i.equipped === slot)
    const after = totals([...equipped.filter(i => i.equipped !== slot), item])
    return { slot, replaces: out[0]?.name ?? null, changes: TOTALS.map(([k]) => ({ stat: k, now: now[k], after: after[k] })).filter(c => c.now !== c.after) }
  })
}
