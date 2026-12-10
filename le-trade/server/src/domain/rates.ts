// Rate Source: chaos value per currency.
// 1. liveeconomy mod's rates.json, if configured (LE_RATES_FILE = its path)
// 2. otherwise Faustus's exchange prices (faustus.ts: poe.ninja's 3.29 exchange history, rolled ±10% per league) at the
//    League Phase's league day, else poe.ninja's currency series
// 3. otherwise the fallback values in currencies.json
import { readFile } from 'node:fs/promises'
import { currencyTable } from './data.ts'
import { ninja, seriesAt } from './ninja.ts'
import { exchangeChaos, exchangeData } from './faustus.ts'
import { league } from './league.ts'

type LeagueRates = Record<string, { Chaos?: number; chaos?: number }>
interface LiveEconomyRates { Current?: string; current?: string; Leagues?: Record<string, LeagueRates>; leagues?: Record<string, LeagueRates> }

const DIVINE_ID = currencyTable.currencies.find(c => c.id === 'divine')?.metadata ?? 'Metadata/Items/Currency/CurrencyModValues'
const DIVINE_FALLBACK = currencyTable.currencies.find(c => c.id === 'divine')?.fallbackChaos ?? 180

/** Single Divine price source at a league day: Faustus exchange (with launchPremium and league roll), else poe.ninja. */
export function divineChaosAt(day: number, seed = league().seed): number {
  return exchangeChaos(DIVINE_ID, day, seed) ?? seriesAt(ninja?.currency.divine, day) ?? DIVINE_FALLBACK
}

export class RateSource {
  private rates = new Map<string, number>(currencyTable.currencies.map(c => [c.id, c.fallbackChaos]))
  private live = false
  source = 'fallback (currencies.json)'
  league: string | null = null

  chaosPer(currency: string): number { return this.rates.get(currency) ?? 1 }
  all(): Record<string, number> { return Object.fromEntries(this.rates) }

  /** Applies poe.ninja rates for a league day, unless live rates are in use. */
  setDay(day: number): void {
    if (this.live || !ninja) return
    // Faustus's exchange (faustus.ts) when its data is there: the same rolled prices the game's exchange trades at.
    const seed = league().seed
    for (const c of currencyTable.currencies) {
      const v = exchangeChaos(c.metadata, day, seed) ?? seriesAt(ninja.currency[c.id], day)
      if (v != null && v > 0) this.rates.set(c.id, v)
    }
    this.rates.set('chaos', 1)
    this.source = `${exchangeData ? 'Faustus exchange (poe.ninja' : 'poe.ninja'} ${ninja.league}${exchangeData ? ' ±10%)' : ''} day ${Math.round(day * 100) / 100}`
    this.league = ninja.league
  }

  async refresh(log: (msg: string) => void): Promise<void> {
    const file = process.env.LE_RATES_FILE
    if (!file) return
    try {
      const text = await readFile(file, 'utf8')
      const json = JSON.parse(text) as LiveEconomyRates
      const leagues = json.Leagues ?? json.leagues ?? {}
      const league = json.Current ?? json.current ?? Object.keys(leagues)[0]
      const table = leagues[league]
      if (!table) throw new Error(`league "${league}" not in rates file`)
      for (const c of currencyTable.currencies) {
        const entry = table[c.metadata]
        const chaos = entry?.Chaos ?? entry?.chaos
        if (typeof chaos === 'number' && chaos > 0) this.rates.set(c.id, chaos)
      }
      this.rates.set('chaos', 1)
      this.live = true
      this.league = league
      this.source = file
      log(`rates loaded from ${this.source} (league ${league}): ${JSON.stringify(this.all())}`)
    } catch (e) {
      log(`rates refresh failed, keeping previous rates: ${(e as Error).message}`)
    }
  }
}
