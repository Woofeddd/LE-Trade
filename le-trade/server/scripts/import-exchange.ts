// Builds server/src/data/ninja/<league>-exchange.json: a chaos price and a trade volume per league day for every item
// Faustus's Currency Exchange lists (client.db CurrencyExchange), from poe.ninja's Currency Exchange history of a past
// league (fetch-exchange.ts cache) and its economy dump (CC-BY-SA). Dev tool: the game never contacts poe.ninja.
//
//  - Price of a day: the chaos and divine pairs together, weighted by their volume (geometric mean; the chaos pair
//    runs ~25% under the divine one, ×10 for cheap orbs), then a 3-day median against single-day spikes.
//  - Volume: chaos traded per hour as poe.ninja counts it. Only relative use (presence, spread): its absolute size is
//    not believable for rare items (a Mirror would trade hundreds of times an hour).
//  - Items poe.ninja's exchange never listed: the dump's chaos price (High/Medium confidence), else an estimate from
//    the cheap end (20th percentile) of their exchange category, marked "estimate".
// Usage: npm run import:exchange -w server -- <exchange cache> <dump folder> <LocalExile data folder> [league=Allflame]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { priceCards } from './card-prices.ts'

const here = dirname(fileURLToPath(import.meta.url))
const [cache, dumpDir, leData, league = 'Allflame'] = process.argv.slice(2)
if (!cache || !dumpDir || !leData) { console.error('usage: import-exchange <exchange cache> <dump folder> <LocalExile data folder> [league]'); process.exit(1) }
const OUT = join(here, '..', 'src', 'data', 'ninja', `${league.toLowerCase()}-exchange.json`)

// ---------- what Faustus lists ----------
const db = new DatabaseSync(join(leData, 'client.db'), { readOnly: true })
const q = (sql: string) => db.prepare(sql).all() as Record<string, any>[]
const cats = q('SELECT _row, Name FROM CurrencyExchangeCategories').map(r => r.Name as string)
const types = new Map(q('SELECT _row, Id, Name FROM BaseItemTypes').map(r => [r._row as number, r]))
interface Listed { id: string; name: string; cat: string; sub: string; league: boolean; standard: boolean }
const listed: Listed[] = []
for (const r of q('SELECT * FROM CurrencyExchange')) {
  const t = types.get(r.Item)
  if (!t || (!r.EnabledInChallengeLeague && !r.EnabledInStandardLeague) || listed.some(x => x.id === t.Id)) continue
  listed.push({ id: t.Id, name: t.Name, cat: cats[r.Category] ?? '', sub: cats[r.SubCategory] ?? '', league: !!r.EnabledInChallengeLeague, standard: !!r.EnabledInStandardLeague })
}
const byName = new Map(listed.map(x => [x.name.toLowerCase(), x]))

// ---------- poe.ninja exchange history ----------
const read = (f: string) => JSON.parse(readFileSync(join(cache, f), 'utf8'))
const start = Date.parse(readFileSync(join(dumpDir, `${league}.currency.csv`), 'utf8').split(/\r?\n/)[1].split(';')[1])
const dayOf = (ts: string) => Math.round((Date.parse(ts) - start) / 86_400_000)
type Hist = { timestamp: string; rate: number; volumePrimaryValue: number }
type Details = { item: { id: string; name: string }; pairs: { id: string; history: Hist[] }[] } | null
const divine = new Map<number, number>()
for (const h of (read('details-Currency-divine-orb.json') as Details)!.pairs.find(p => p.id === 'chaos')!.history) divine.set(dayOf(h.timestamp), h.rate)

let days = 0
const ninjaSeries = new Map<string, Map<number, { price: number; volume: number }>>()
for (const f of readdirSync(cache).filter(f => f.startsWith('details-'))) {
  const d = read(f) as Details
  if (!d) continue
  const item = byName.get(d.item.name.toLowerCase())
  if (!item) { console.warn(`not listed by Faustus: ${d.item.name}`); continue }
  const byDay = new Map<number, { w: number; lw: number; vol: number; zero: number[] }>()
  for (const p of d.pairs) for (const h of p.history) {
    const t = dayOf(h.timestamp), dv = divine.get(t)
    const chaos = p.id === 'chaos' ? h.rate : p.id === 'divine' && dv ? h.rate * dv : null
    if (!chaos || !(chaos > 0)) continue
    days = Math.max(days, t + 1)
    const s = byDay.get(t) ?? { w: 0, lw: 0, vol: 0, zero: [] }
    if (h.volumePrimaryValue > 0) { s.w += h.volumePrimaryValue; s.lw += h.volumePrimaryValue * Math.log(chaos); s.vol += h.volumePrimaryValue }
    else s.zero.push(chaos) // a quote without trades: only when no pair traded that day
    byDay.set(t, s)
  }
  const series = new Map<number, { price: number; volume: number }>()
  for (const [t, s] of byDay) {
    const price = s.w > 0 ? Math.exp(s.lw / s.w) : s.zero.length ? s.zero.sort((a, b) => a - b)[Math.floor(s.zero.length / 2)] : 0
    if (price > 0) series.set(t, { price, volume: s.vol })
  }
  if (series.size) ninjaSeries.set(item.id, series)
}
for (const t of divine.keys()) days = Math.max(days, t + 1)

// ---------- dump (stash prices) for items the exchange history lacks ----------
const dump = new Map<string, Map<number, number>>()
for (const line of readFileSync(join(dumpDir, `${league}.currency.csv`), 'utf8').trim().split(/\r?\n/).slice(1)) {
  const [lg, date, get, pay, value, conf] = line.split(';')
  if (lg !== league || pay !== 'Chaos Orb' || conf === 'Low' || !(+value > 0)) continue
  const item = byName.get(get.toLowerCase())
  if (!item) continue
  if (!dump.has(item.id)) dump.set(item.id, new Map())
  dump.get(item.id)!.set(Math.round((Date.parse(date) - start) / 86_400_000), +value)
}

// ---------- per-day arrays ----------
const sig = (v: number, n = 3) => (v > 0 ? Number(v.toPrecision(n)) : 0)
/** Fills gaps inside the data range (previous day's value) and smooths the log price with a 3-day median. */
function prices(get: (t: number) => number | undefined): (number | null)[] {
  const raw: (number | null)[] = Array.from({ length: days }, (_, t) => get(t) ?? null)
  const first = raw.findIndex(v => v != null)
  if (first < 0) return raw
  for (let t = first + 1; t < days; t++) if (raw[t] == null) raw[t] = raw[t - 1]
  return raw.map((v, t) => {
    if (v == null) return null
    const w = [raw[t - 1], v, raw[t + 1]].filter((x): x is number => x != null).sort((a, b) => a - b)
    return sig(w[Math.floor(w.length / 2)])
  })
}
interface Out { name: string; cat: string; sub: string; src: 'ninja' | 'dump' | 'estimate'; league: boolean; standard: boolean; price: (number | null)[]; volume: number[]; median: number }
const out: Record<string, Out> = {}
for (const it of listed) {
  const s = ninjaSeries.get(it.id), d = dump.get(it.id)
  if (s) {
    const volume = Array.from({ length: days }, (_, t) => sig(s.get(t)?.volume ?? 0, 2))
    const traded = volume.filter(v => v > 0).sort((a, b) => a - b)
    out[it.id] = { name: it.name, cat: it.cat, sub: it.sub, src: 'ninja', league: it.league, standard: it.standard, price: prices(t => s.get(t)?.price), volume, median: sig(traded[Math.floor(traded.length / 2)] ?? 0, 2) }
  } else if (d) {
    out[it.id] = { name: it.name, cat: it.cat, sub: it.sub, src: 'dump', league: it.league, standard: it.standard, price: prices(t => d.get(t)), volume: [], median: 0 }
  }
}
// Estimates for what poe.ninja's exchange never listed (too little traded):
//  - a currency shard: its orb's price / 20 (20 shards make the orb), its orb's volume;
//  - a divination card: the cheap end (10th percentile) of its exchange subcategory, at most 1 chaos — poe.ninja lists
//    the cards that trade, so the missing ones are the junk ones; those that turn in for more are raised to their reward's
//    value (card-prices.ts);
//  - anything else (lower essence tiers, fossils, resonators, omens …): the 10th percentile of its subcategory.
// Legacy items that cannot be found in a league get no price there (Faustus does not trade them).
const LEGACY = new Set(['Metadata/Items/Currency/CurrencyImprintOrb']) // Eternal Orb
const pct = (xs: number[], p: number) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0 }
for (const it of listed) {
  if (out[it.id]) continue
  const orb = it.sub === 'Currency Shards' ? out[it.id.replace(/Shard$/, '')] : undefined
  if (orb) {
    out[it.id] = { name: it.name, cat: it.cat, sub: it.sub, src: 'estimate', league: it.league, standard: it.standard,
      price: orb.price.map(p => (p == null ? null : sig(p / 20))), volume: orb.volume, median: orb.median }
    continue
  }
  let peers = Object.values(out).filter(o => o.src === 'ninja' && o.sub === it.sub)
  if (peers.length < 3) peers = Object.values(out).filter(o => o.src === 'ninja' && o.cat === it.cat)
  if (peers.length < 3) peers = Object.values(out).filter(o => o.src === 'ninja')
  const card = it.cat === 'Divination Cards'
  const raw = (t: number) => { const ps = peers.map(p => p.price[t]).filter((x): x is number => x != null); return ps.length ? Math.min(pct(ps, 0.1), card ? 1 : Infinity) : undefined }
  out[it.id] = { name: it.name, cat: it.cat, sub: it.sub, src: 'estimate', league: it.league && !LEGACY.has(it.id), standard: it.standard,
    price: prices(raw), volume: [], median: sig(pct(peers.map(p => p.median), 0.1), 2) }
}
// The Chaos Orb is the unit.
const chaos = out['Metadata/Items/Currency/CurrencyRerollRare']
if (chaos) chaos.price = chaos.price.map(() => 1)

const ninja = JSON.parse(readFileSync(join(dirname(OUT), `${league.toLowerCase()}.json`), 'utf8'))
console.log(`${priceCards(out, days, leData, ninja).length} cards raised to their reward's value`)

const count = (s: string) => Object.values(out).filter(o => o.src === s).length
writeFileSync(OUT, JSON.stringify({
  _note: `Generated by scripts/import-exchange.ts from poe.ninja's ${league} Currency Exchange history and economy dump (https://poe.ninja, CC-BY-SA). Index = league day (day 0 = ${new Date(start).toISOString().slice(0, 10)}). price: chaos per item (null: not traded yet); volume: chaos traded per hour as poe.ninja counts it (relative use only); median: median volume over the days it traded. src: ninja (exchange history), dump (stash prices), estimate (cheap end of its exchange category).`,
  league, start: new Date(start).toISOString().slice(0, 10), days,
  divine: Array.from({ length: days }, (_, t) => sig(divine.get(t) ?? 0)),
  items: out,
}))
console.log(`wrote ${OUT}: ${Object.keys(out).length} items (ninja ${count('ninja')}, dump ${count('dump')}, estimate ${count('estimate')}), ${days} days`)
