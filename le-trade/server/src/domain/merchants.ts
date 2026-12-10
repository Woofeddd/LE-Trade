// Simulated merchants: account and character names in the style players pick, and an online status.
import type { Rng } from './rng.ts'
import type { Item, Merchant } from './types.ts'

const FIRST = ['Shadow', 'Dark', 'Grim', 'Frost', 'Storm', 'Blood', 'Iron', 'Void', 'Ash', 'Ember', 'Silent', 'Lucky', 'Mad', 'Old', 'Pale',
  'Rogue', 'Salty', 'Sneaky', 'Spicy', 'Toxic', 'Wild', 'Zero', 'Cursed', 'Holy', 'Lazy', 'Crimson', 'Golden', 'Hollow', 'Night', 'Sun']
const SECOND = ['wolf', 'blade', 'reaper', 'walker', 'hunter', 'fang', 'mage', 'witch', 'slayer', 'monk', 'raven', 'tusk', 'bane', 'heart',
  'spark', 'smith', 'trader', 'goat', 'fox', 'lord', 'bones', 'crow', 'vortex', 'totem', 'mirror', 'exile', 'ghost', 'scion', 'boi', 'chad']
const CLASS = ['Necro', 'Jugg', 'Slayer', 'Champ', 'Glad', 'Deadeye', 'Raider', 'Pf', 'Elementalist', 'Occultist', 'Trickster', 'Saboteur',
  'Assassin', 'Inquis', 'Hiero', 'Guardian', 'Ascendant', 'Chief', 'Berserker', 'Warden']
const LEAGUE_TAG = ['', '', '', 'ALLFLAME', 'Allflame', 'AF', 'SSF_Not', 'HC_Not']

const cap = (s: string) => s[0].toUpperCase() + s.slice(1)

function accountName(rng: Rng): string {
  const a = rng.pick(FIRST), b = rng.pick(SECOND)
  switch (rng.int(0, 5)) {
    case 0: return `${a}${cap(b)}`
    case 1: return `${a.toLowerCase()}_${b}${rng.int(1, 99)}`
    case 2: return `xX${a}${cap(b)}Xx`
    case 3: return `${a}${cap(b)}${rng.int(1980, 2009)}`
    case 4: return `${b}${a}`
    default: return `${cap(b)}_${a}`
  }
}

function characterName(rng: Rng, account: string): string {
  const tag = rng.pick(LEAGUE_TAG)
  const cls = rng.pick(CLASS)
  switch (rng.int(0, 3)) {
    case 0: return `${account.replace(/[^A-Za-z]/g, '').slice(0, 14)}${cls}`
    case 1: return tag ? `${cls}_${tag}` : `${cls}${rng.pick(SECOND)}`
    case 2: return `${rng.pick(FIRST)}${cls}${tag ? '_' + tag : ''}`
    default: return `${cap(rng.pick(SECOND))}${cap(rng.pick(SECOND))}`
  }
}

const MAP_SELLERS = 6

/** A pool of merchants; each sells several items, like real stash-tab sellers. A few are map sellers (`kind: 'maps'`). */
export class MerchantPool {
  private pool: Merchant[] = []
  private mapSellers: Merchant[] = []
  constructor(private rng: Rng, size: number) {
    for (let i = 0; i < size; i++) {
      const account = accountName(rng)
      const r = rng.next()
      // Most offers that show up in a default search belong to online sellers; a share is AFK or offline.
      this.pool.push({ account, character: characterName(rng, account), status: r < 0.72 ? 'online' : r < 0.82 ? 'afk' : 'offline' })
    }
    // Made after the pool, so the ordinary merchants keep their names. Map sellers are mostly online (a shop).
    // Unique names: the Faustus window finds a merchant by character name.
    const taken = new Set(this.pool.map(m => m.character.toLowerCase()))
    while (this.mapSellers.length < MAP_SELLERS) {
      const character = `${cap(rng.pick(SECOND))}Maps${rng.pick(['', '_AF', 'Shop', 'Atlas'])}`
      if (taken.has(character.toLowerCase())) continue
      taken.add(character.toLowerCase())
      this.mapSellers.push({ account: accountName(rng), character, status: rng.next() < 0.9 ? 'online' : 'afk', kind: 'maps' })
    }
  }
  /** Heavy-tailed: a few merchants list a lot, most list a little. */
  pick(): Merchant { return this.pool[Math.floor(this.pool.length * Math.pow(this.rng.next(), 2.2))] }
  /** The merchant of a listing: maps only at map sellers (the first ones list the most), the rest anywhere. */
  pickFor(item: Item): Merchant {
    if (item.category === 'map') return this.mapSellers[Math.floor(this.mapSellers.length * Math.pow(this.rng.next(), 1.5))]
    return this.pick()
  }
  get all(): readonly Merchant[] { return [...this.pool, ...this.mapSellers] }
}

/** A map seller's tab for a map: "Tier 1" .. "Tier 16"; everything else (Valdo, Nightmare, unique, Originator, Blighted,
 *  Blight-ravaged) "Special". */
export function mapTabOf(item: Item): string {
  const m = item.map
  return m && !m.blight && !m.originator && item.rarity !== 'unique' && m.tier >= 1 && m.tier <= 16 ? `Tier ${m.tier}` : 'Special'
}
export const MAP_TABS = [...Array.from({ length: 16 }, (_, i) => `Tier ${i + 1}`), 'Special']
