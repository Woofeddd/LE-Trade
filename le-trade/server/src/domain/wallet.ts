// Paying and receiving currency with a wallet of whole orbs.
import type { RateSource } from './rates.ts'
import type { Wallet } from './types.ts'

export function walletValueChaos(w: Wallet, rates: RateSource): number {
  return Object.entries(w).reduce((s, [c, n]) => s + n * rates.chaosPer(c), 0)
}

/** Pays priceChaos using divines first, then chaos, breaking a divine into chaos if needed. Returns null if unaffordable. */
export function pay(wallet: Wallet, priceChaos: number, rates: RateSource): Wallet | null {
  if (walletValueChaos(wallet, rates) < priceChaos) return null
  const w = { ...wallet }
  const div = rates.chaosPer('divine')
  let rest = priceChaos
  const useDiv = Math.min(w.divine ?? 0, Math.floor(rest / div))
  w.divine = (w.divine ?? 0) - useDiv
  rest -= useDiv * div
  while ((w.chaos ?? 0) < rest && (w.divine ?? 0) > 0) {
    w.divine -= 1
    w.chaos = (w.chaos ?? 0) + Math.round(div)
  }
  // Other currencies (e.g. exalted) are broken into chaos last.
  for (const c of Object.keys(w)) {
    if ((w.chaos ?? 0) >= rest) break
    if (c === 'chaos' || c === 'divine') continue
    while ((w.chaos ?? 0) < rest && w[c] > 0) { w[c] -= 1; w.chaos = (w.chaos ?? 0) + Math.round(rates.chaosPer(c)) }
  }
  if ((w.chaos ?? 0) < rest) return null
  w.chaos = (w.chaos ?? 0) - Math.ceil(rest)
  return w
}

export function receive(wallet: Wallet, amount: number, currency: string): Wallet {
  return { ...wallet, [currency]: (wallet[currency] ?? 0) + amount }
}
