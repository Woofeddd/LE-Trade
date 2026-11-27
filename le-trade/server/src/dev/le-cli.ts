// Dev commands for a running LE.trade server, and the Market console (a window that shows the market simulation live).
// From source: npm run le -w server -- <command>. The bundled server runs them too: node le-trade-server.mjs --le-cli <command>.
//   watch                                                                    the Market console: sales as they happen, a summary every minute
//   sales [--limit 30] [--kind simulated|listing|profile|game] [--follow]   who bought which item from whom at which price
//   day <N | day1 | week1 | week4 | late>                                   jump to a league day (market is regenerated)
//   clock <minutesPerDay> [startDay] | clock off                             let the league day run on (League Clock)
//   state                                                                    current league day and clock
// Server: --url http://localhost:3000 or LE_TRADE_URL.
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { consoleLockFile } from './open-console.ts'

interface Sale {
  at: number; kind: string; item: string; rarity: string; slot: string; price: { amount: number; currency: string }
  priceChaos: number; fairValueChaos: number; buyer: string; seller: string; listedMinutes: number; leagueDay: number
}

const C = { dim: '\x1b[2m', reset: '\x1b[0m', bold: '\x1b[1m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', blue: '\x1b[34m', magenta: '\x1b[35m', cyan: '\x1b[36m' }
const BUYER_COLOR: Record<string, string> = { leveler: C.green, meta: C.cyan, minmaxer: C.magenta, crafter: C.yellow, flipper: C.red, collector: C.blue }
const RARITY_COLOR: Record<string, string> = { unique: '\x1b[38;5;172m', rare: C.yellow, magic: C.blue, normal: '', gem: C.cyan }

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s).padEnd(n)
const time = (t: number) => new Date(t).toLocaleTimeString()
const waited = (m: number) => (m < 60 ? `${m}m` : m < 2880 ? `${(m / 60).toFixed(1)}h` : `${(m / 1440).toFixed(1)}d`)
const buyerType = (b: string) => /^(\w+) \(simulated\)$/.exec(b)?.[1] ?? /\((\w+), simulated\)$/.exec(b)?.[1]

export async function runCli(args: string[]): Promise<void> {
  const opt = (k: string, d?: string) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d }
  const base = (opt('url') ?? process.env.LE_TRADE_URL ?? 'http://localhost:3000').replace(/\/$/, '')
  const cmd = args[0] ?? 'help'
  const color = cmd === 'watch' || process.stdout.isTTY

  async function api<T>(path: string, init?: { method: string; body: unknown }): Promise<T> {
    const r = await fetch(base + path, init ? { method: init.method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) } : undefined)
    const j = await r.json() as T & { error?: string }
    if (!r.ok) throw new Error(j.error ?? `${r.status} ${r.statusText}`)
    return j
  }
  const paint = (c: string | undefined, s: string) => (color && c ? c + s + C.reset : s)

  function header() {
    console.log(paint(C.dim, `${'time'.padEnd(9)} ${'day'.padStart(5)} ${'kind'.padEnd(9)} ${'item'.padEnd(38)} ${'price'.padStart(12)} ${'xFair'.padStart(6)} ${'listed'.padStart(7)}  ${'buyer'.padEnd(26)} seller`))
  }
  function print(rows: Sale[]) {
    for (const s of rows) {
      const ratio = s.priceChaos / Math.max(s.fairValueChaos, 0.01)
      const rc = ratio < 0.75 ? C.green : ratio > 1.3 ? C.red : undefined
      console.log(`${time(s.at).padEnd(9)} ${s.leagueDay.toFixed(1).padStart(5)} ${s.kind.padEnd(9)} ${paint(RARITY_COLOR[s.rarity], cut(`${s.item} [${s.rarity}]`, 38))} ${`${s.price.amount} ${s.price.currency}`.padStart(12)} ${paint(rc, ratio.toFixed(2).padStart(6))} ${waited(s.listedMinutes).padStart(7)}  ${paint(BUYER_COLOR[buyerType(s.buyer) ?? ''], cut(s.buyer, 26))} ${s.seller}`)
    }
  }
  const salesQuery = (since: number, limit: string) => `/api/le/dev/sales?limit=${limit}${opt('kind') ? `&kind=${opt('kind')}` : ''}&since=${since}`

  if (cmd === 'watch') return watch()
  if (cmd === 'sales') {
    let r = await api<{ leagueDay: number; total: number; sales: Sale[] }>(salesQuery(0, opt('limit', '30')!))
    header(); print(r.sales)
    if (args.includes('--follow')) {
      let last = r.sales.at(-1)?.at ?? Date.now()
      for (;;) {
        await new Promise(res => setTimeout(res, 2000))
        r = await api(salesQuery(last, '500'))
        if (r.sales.length) { print(r.sales); last = r.sales.at(-1)!.at }
      }
    }
    console.log(`\n${r.sales.length} of ${r.total} logged sales, league day ${r.leagueDay.toFixed(2)} (--follow to watch)`)
  } else if (cmd === 'day') {
    if (!args[1]) throw new Error('usage: day <N | phase id>')
    const id = /^\d+(\.\d+)?$/.test(args[1]) ? `day:${args[1]}` : args[1]
    const r = await api<{ phase: { label: string; leagueDay: number } }>('/api/le/phase', { method: 'PUT', body: { phase: id } })
    console.log(`league day ${r.phase.leagueDay} (${r.phase.label}); market regenerated`)
  } else if (cmd === 'clock') {
    const off = args[1] === 'off'
    const body = off ? { minutesPerDay: null } : { minutesPerDay: Number(args[1]), ...(args[2] ? { day: Number(args[2]) } : {}) }
    if (!off && !(body.minutesPerDay! > 0)) throw new Error('usage: clock <minutesPerDay> [startDay] | clock off')
    const r = await api<{ leagueDay: number }>('/api/le/dev/clock', { method: 'PUT', body })
    console.log(off ? `clock stopped at day ${r.leagueDay.toFixed(2)}` : `clock: 1 league day = ${args[1]} min, now day ${r.leagueDay.toFixed(2)}`)
  } else if (cmd === 'state') {
    const r = await api<{ phase: string; leagueDay: number; clock: { minutesPerDay: number } | null }>('/api/le/dev/clock')
    console.log(`league day ${r.leagueDay.toFixed(2)} (${r.phase}), clock ${r.clock ? `${r.clock.minutesPerDay} min/day` : 'off'}`)
  } else {
    console.log(`npm run le -w server -- <command>
  watch                                          the Market console (opens by itself with the server)
  sales [--limit 30] [--kind simulated|listing|profile|game] [--follow]
  day <N | day1 | week1 | week4 | late>
  clock <minutesPerDay> [startDay] | clock off
  state
  --url http://localhost:3000 (or LE_TRADE_URL)`)
  }

  /** The Market console: every sale as it happens, a status line and a per-minute summary; waits while the server is down. */
  async function watch(): Promise<void> {
    const port = new URL(base).port || '80', lock = consoleLockFile(port)
    writeFileSync(lock, String(process.pid))
    const release = () => { try { if (existsSync(lock) && readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock) } catch { /* gone */ } }
    process.on('exit', release)
    process.on('SIGINT', () => process.exit(0))
    process.title = `LE.trade Market ${base}`
    console.log(paint(C.bold, `LE.trade Market console — ${base}`))
    console.log(paint(C.dim, 'Every sale on the market: simulated buyers (Buyer Type), Profiles and characters. xFair: price / Fair Value (green = bargain, red = expensive). Ctrl+C closes.\n'))
    let last = 0, down = 0, minute: Sale[] = [], nextSummary = Date.now() + 60_000, lines = 0
    for (;;) {
      try {
        if (last === 0) {
          const st = await api<{ phase: { label: string; leagueDay: number }; offers: number }>('/api/le/state')
          const ck = await api<{ clock: { minutesPerDay: number } | null }>('/api/le/dev/clock')
          console.log(paint(C.bold, `${st.phase.label}, league day ${st.phase.leagueDay.toFixed(2)}, ${st.offers} offers, League Clock ${ck.clock ? `${ck.clock.minutesPerDay} min/day` : 'off'}`))
          const r = await api<{ sales: Sale[] }>(salesQuery(0, '20'))
          header(); print(r.sales); lines = 0
          last = r.sales.at(-1)?.at ?? Date.now()
        }
        const r = await api<{ sales: Sale[] }>(salesQuery(last, '500'))
        if (down) { console.log(paint(C.green, 'server is back')); down = 0 }
        if (r.sales.length) {
          if ((lines += r.sales.length) > 40) { header(); lines = 0 }
          print(r.sales); minute.push(...r.sales); last = r.sales.at(-1)!.at
        }
        if (Date.now() >= nextSummary) {
          const st = await api<{ phase: { label: string; leagueDay: number }; offers: number }>('/api/le/state')
          const by = new Map<string, number>()
          for (const s of minute) { const b = buyerType(s.buyer) ?? s.kind; by.set(b, (by.get(b) ?? 0) + 1) }
          const ratios = minute.map(s => s.priceChaos / Math.max(s.fairValueChaos, 0.01)).sort((a, b) => a - b)
          const med = ratios.length ? ratios[Math.floor(ratios.length / 2)].toFixed(2) : '–'
          console.log(paint(C.bold, `── ${time(Date.now())}  day ${st.phase.leagueDay.toFixed(2)} (${st.phase.label})  ${st.offers} offers  last minute: ${minute.length} sales, median xFair ${med}  ${[...by].sort((a, b) => b[1] - a[1]).map(([b, n]) => `${b} ${n}`).join(', ')}`))
          minute = []; nextSummary = Date.now() + 60_000; lines = 0
        }
      } catch {
        if (!down) console.log(paint(C.yellow, `waiting for the server at ${base} …`))
        if (++down > 90) { console.log('server gone for 3 minutes: closing'); return } // after a game shutdown
        last = 0
      }
      await new Promise(res => setTimeout(res, 2000))
    }
  }
}
