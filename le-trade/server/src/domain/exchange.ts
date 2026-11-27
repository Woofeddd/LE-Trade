// Bulk Item Exchange (currency for currency): simulated traders offer at the Rate Source's rates with a small spread
// and limited stock. Offers per currency pair are kept for a while, so repeated searches and purchases stay consistent.
import { randomUUID } from 'node:crypto'
import { currencyTable } from './data.ts'
import type { InventoryBridge } from './bridge.ts'
import type { RateSource } from './rates.ts'
import { Rng } from './rng.ts'

export interface ExchangeOffer {
  id: string
  seller: string
  /** What the buyer gets: `itemAmount` of `want` per lot, `stock` units available. */
  want: string; itemAmount: number; stock: number
  /** What the buyer pays per lot. */
  have: string; exchangeAmount: number
  indexedAt: number
}

const SELLERS = ['Aurelia', 'Brannoc', 'Cyrena', 'Dovrik', 'Elsabet', 'Farrow', 'Gwynne', 'Halvard', 'Isolde', 'Jorund',
  'Kestrel', 'Lysander', 'Morwen', 'Nerys', 'Orrin', 'Perrin', 'Quill', 'Rowena', 'Sorrel', 'Tamsin']
const TTL = 10 * 60_000
const OFFERS_PER_PAIR = 16

export class ExchangeError extends Error {}

export class Exchange {
  private pairs = new Map<string, { at: number; offers: ExchangeOffer[] }>()
  private rng = new Rng(Date.now() & 0xffffffff)

  constructor(private rates: RateSource, private bridge: InventoryBridge) {}

  /** Forget cached offers (e.g. after a League Phase change). */
  reset(): void { this.pairs.clear() }

  static known(id: string): boolean { return currencyTable.currencies.some(c => c.id === id) }

  offers(want: string, have: string, now = Date.now()): ExchangeOffer[] {
    if (want === have || !Exchange.known(want) || !Exchange.known(have)) return []
    const key = `${want}|${have}`
    const cached = this.pairs.get(key)
    if (cached && now - cached.at < TTL) return cached.offers.filter(o => o.stock >= o.itemAmount)
    const rate = this.rates.chaosPer(want) / this.rates.chaosPer(have) // have per 1 want
    const offers: ExchangeOffer[] = []
    for (let i = 0; i < OFFERS_PER_PAIR; i++) {
      const r = rate * this.rng.logNormal(0.05) * 1.02 // sellers ask a little above the market rate
      const lot = lotFor(r)
      const wantChaos = this.rates.chaosPer(want)
      const stock = Math.max(lot.item, Math.round(this.rng.next() * (60_000 / wantChaos) / lot.item) * lot.item)
      offers.push({
        id: randomUUID(), seller: SELLERS[i % SELLERS.length] + '_' + (100 + this.rng.int(0, 899)),
        want, itemAmount: lot.item, stock, have, exchangeAmount: lot.exchange,
        indexedAt: now - this.rng.int(0, 3 * 3_600_000),
      })
    }
    offers.sort((a, b) => a.exchangeAmount / a.itemAmount - b.exchangeAmount / b.itemAmount)
    this.pairs.set(key, { at: now, offers })
    return offers
  }

  find(id: string): ExchangeOffer | undefined {
    for (const p of this.pairs.values()) { const o = p.offers.find(x => x.id === id); if (o) return o }
    return undefined
  }

  /** Buys `lots` lots of an offer: pays exchangeAmount x lots of `have`, receives itemAmount x lots of `want`. */
  buy(profile: string, offerId: string, lotsWanted: number | 'max' = 1): ExchangeOffer & { lots: number } {
    const o = this.find(offerId)
    if (!o) throw new ExchangeError('offer no longer available')
    const lots = lotsWanted === 'max'
      ? Math.min(Math.floor((this.bridge.getWallet(profile)[o.have] ?? 0) / o.exchangeAmount), Math.floor(o.stock / o.itemAmount))
      : lotsWanted
    if (lots < 1) throw new ExchangeError(`not enough ${o.have} for one lot (${o.exchangeAmount})`)
    if (o.stock < o.itemAmount * lots) throw new ExchangeError('not enough stock')
    const w = this.bridge.getWallet(profile)
    const pay = o.exchangeAmount * lots
    if ((w[o.have] ?? 0) < pay) throw new ExchangeError(`not enough ${o.have} (need ${pay})`)
    w[o.have] = (w[o.have] ?? 0) - pay
    w[o.want] = (w[o.want] ?? 0) + o.itemAmount * lots
    this.bridge.setWallet(profile, w)
    o.stock -= o.itemAmount * lots
    return { ...o, lots }
  }
}

/** Whole-number lot (item amount, exchange amount) that approximates `rate` (have per want). */
function lotFor(rate: number): { item: number; exchange: number } {
  if (rate >= 1) return { item: 1, exchange: Math.max(1, Math.round(rate)) }
  let best = { item: 1, exchange: 1, err: Infinity }
  for (let item = 1; item <= 200; item++) {
    const exchange = Math.max(1, Math.round(rate * item))
    const err = Math.abs(exchange / item - rate) / rate
    if (err < best.err - 1e-9) best = { item, exchange, err }
    if (err < 0.01) break
  }
  return { item: best.item, exchange: best.exchange }
}
