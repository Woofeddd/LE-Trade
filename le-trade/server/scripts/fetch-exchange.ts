// Downloads poe.ninja's Currency Exchange history of a past league into a cache folder (one JSON per request), for
// import-exchange.ts. Dev tool only: LE.trade itself never contacts poe.ninja (the result is committed as data).
// poe.ninja data is CC-BY-SA. Polite: one request at a time, a pause between them, cached files are not fetched again.
// Usage: npm run fetch:exchange -w server -- <cache folder> [league=Allflame]
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [cache, league = 'Allflame'] = process.argv.slice(2)
if (!cache) { console.error('usage: fetch-exchange <cache folder> [league]'); process.exit(1) }
mkdirSync(cache, { recursive: true })

/** poe.ninja's exchange categories (the type names its economy pages ask the API for). */
export const TYPES = ['Currency', 'Fragment', 'Scarab', 'Essence', 'Fossil', 'Resonator', 'Oil', 'DeliriumOrb', 'Omen', 'Tattoo',
  'Runegraft', 'AllflameEmber', 'Ducat', 'EnshroudingCrystal', 'DivinationCard', 'Artifact', 'Astrolabe']
const API = 'https://poe.ninja/poe1/api/economy/exchange/current'
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

async function get(url: string, file: string): Promise<unknown> {
  const path = join(cache, file)
  if (existsSync(path)) return JSON.parse(await import('node:fs').then(fs => fs.readFileSync(path, 'utf8')))
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { headers: { 'user-agent': 'LE.trade-import/0.1 (offline snapshot tool)' } })
    if (res.ok) { const body = await res.text(); writeFileSync(path, body); await sleep(350); return JSON.parse(body) }
    if (res.status === 404) { writeFileSync(path, 'null'); await sleep(350); return null }
    if (attempt >= 4) throw new Error(`${url}: ${res.status}`)
    console.warn(`${url}: ${res.status}, retry in ${attempt * 5}s`)
    await sleep(attempt * 5000)
  }
}

let n = 0
for (const type of TYPES) {
  const overview = await get(`${API}/overview?league=${league}&type=${type}`, `overview-${type}.json`) as { items: { id: string; detailsId: string }[] } | null
  if (!overview) { console.warn(`${type}: no overview`); continue }
  for (const it of overview.items) {
    await get(`${API}/details?league=${league}&type=${type}&id=${encodeURIComponent(it.detailsId)}`, `details-${type}-${it.detailsId}.json`)
    if (++n % 50 === 0) console.log(`${n} items`)
  }
  console.log(`${type}: ${overview.items.length} items`)
}
// The Divine Orb's own history (the divine pairs are converted to chaos with it).
await get(`${API}/details?league=${league}&type=Currency&id=divine-orb`, 'details-Currency-divine-orb.json')
console.log(`done: ${n} items in ${cache}`)
