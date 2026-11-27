// Inventory Bridge: the only way LE.trade touches a player's items and currency.
// SimulatedInventory implements it for the PoC; a LocalExile implementation replaces it later.
import { DatabaseSync } from 'node:sqlite'
import { currencyTable } from './data.ts'
import type { Item, Wallet } from './types.ts'

export interface InventoryBridge {
  listProfiles(): string[]
  ensureProfile(profile: string): void
  getItems(profile: string): Item[]
  deliverItem(profile: string, item: Item): void
  /** Removes and returns the item, or undefined if the profile does not own it. */
  takeItem(profile: string, itemId: string): Item | undefined
  getWallet(profile: string): Wallet
  setWallet(profile: string, wallet: Wallet): void
  /** Stores changed state of an owned item (e.g. equipped slot). */
  updateItem(profile: string, item: Item): void
}

export class SimulatedInventory implements InventoryBridge {
  constructor(private db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS profiles (name TEXT PRIMARY KEY, wallet TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS inventory (id TEXT PRIMARY KEY, profile TEXT NOT NULL, item TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS inventory_profile ON inventory(profile);
    `)
  }

  listProfiles(): string[] {
    return (this.db.prepare('SELECT name FROM profiles ORDER BY name').all() as { name: string }[]).map(r => r.name)
  }

  ensureProfile(profile: string): void {
    this.db.prepare('INSERT OR IGNORE INTO profiles (name, wallet) VALUES (?, ?)')
      .run(profile, JSON.stringify(currencyTable.startingWallet))
  }

  getItems(profile: string): Item[] {
    return (this.db.prepare('SELECT item FROM inventory WHERE profile = ?').all(profile) as { item: string }[])
      .map(r => JSON.parse(r.item) as Item)
  }

  deliverItem(profile: string, item: Item): void {
    this.db.prepare('INSERT INTO inventory (id, profile, item) VALUES (?, ?, ?)').run(item.id, profile, JSON.stringify(item))
  }

  takeItem(profile: string, itemId: string): Item | undefined {
    const row = this.db.prepare('SELECT item FROM inventory WHERE id = ? AND profile = ?').get(itemId, profile) as { item: string } | undefined
    if (!row) return undefined
    this.db.prepare('DELETE FROM inventory WHERE id = ?').run(itemId)
    return JSON.parse(row.item) as Item
  }

  getWallet(profile: string): Wallet {
    const row = this.db.prepare('SELECT wallet FROM profiles WHERE name = ?').get(profile) as { wallet: string } | undefined
    return row ? (JSON.parse(row.wallet) as Wallet) : {}
  }

  setWallet(profile: string, wallet: Wallet): void {
    this.db.prepare('UPDATE profiles SET wallet = ? WHERE name = ?').run(JSON.stringify(wallet), profile)
  }

  updateItem(profile: string, item: Item): void {
    this.db.prepare('UPDATE inventory SET item = ? WHERE id = ? AND profile = ?').run(JSON.stringify(item), item.id, profile)
  }
}
