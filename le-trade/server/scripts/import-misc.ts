// Builds server/src/data/items/misc.json: every non-equipment item LocalExile makes and drops that the trade site and the
// Merchant Tab trade besides equipment, gems and maps (corpses, embers, incubators, map fragments, logbooks, blueprints,
// Sanctum items, ...), each with a chaos price per league day, and the Blighted / Blight-ravaged map prices by tier.
// Dev tool only: LE.trade itself never contacts poe.ninja or poe.watch (the result is committed as data).
//
// Price, first source that has the item:
//  1. exchange: Faustus's 3.29 price (data/ninja/allflame-exchange.json), for the few that are on the exchange;
//  2. allflame: poe.ninja's Allflame economy dump (stash prices per day, CC-BY-SA);
//  3. covens: the running 3.30 league (Covens) on poe.ninja (exchange) and poe.watch, one snapshot (flat price);
//  4. estimate: the cheap end (20th percentile) of the priced items of its group, else the group's rule price (GROUPS).
// Usage: npm run import:misc -w server -- <LocalExile data folder> <allflame dump folder> <covens cache folder>
//   The covens cache folder is filled on the first run (poe.watch / poe.ninja, one request at a time) and reused after.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const [leData, dumpDir, covens] = process.argv.slice(2)
if (!leData || !dumpDir || !covens) { console.error('usage: import-misc <LocalExile data folder> <allflame dump folder> <covens cache folder>'); process.exit(1) }
const OUT = join(here, '..', 'src', 'data', 'items', 'misc.json')
const league = 'Allflame'

/**
 * The groups. `category`: the trade site's category id; `kind`: how the le-trade-bridge mod makes the item (SpecItems.cs);
 * `rule`: chaos when no source and no priced peer has a price (a fun-league guess: what a player would ask);
 * `level`: item level of a listed item (default the base's drop level).
 */
interface Group { key: string; category: string; label: string; kind: string; rule: number; level?: number }
const GROUPS: Group[] = [
  { key: 'corpse', category: 'corpse', label: 'Corpse', kind: 'plain', rule: 1 },
  { key: 'ember', category: 'ember', label: 'Allflame Ember', kind: 'plain', rule: 2 },
  { key: 'incubator', category: 'incubator', label: 'Incubator', kind: 'plain', rule: 2 },
  { key: 'wombgift', category: 'wombgift', label: 'Wombgift', kind: 'wombgift', rule: 2, level: 83 },
  { key: 'charm', category: 'charm', label: 'Wildwood Charm', kind: 'magic', rule: 5, level: 83 },
  { key: 'chart', category: 'chart', label: 'Deepwater Chart', kind: 'chart', rule: 5, level: 83 },
  { key: 'fragment', category: 'fragment', label: 'Map Fragment', kind: 'plain', rule: 10 },
  { key: 'maven', category: 'fragment.maven', label: "Maven's Invitation", kind: 'plain', rule: 15 },
  { key: 'memory', category: 'memoryline', label: 'Memory', kind: 'plain', rule: 100 },
  { key: 'blueprint', category: 'heistmission.blueprint', label: 'Blueprint', kind: 'blueprint', rule: 50, level: 83 },
  { key: 'logbook', category: 'logbook', label: 'Expedition Logbook', kind: 'logbook', rule: 30, level: 83 },
  { key: 'chronicle', category: 'fragment', label: 'Chronicle of Atzoatl', kind: 'chronicle', rule: 10, level: 83 },
  { key: 'ultimatum', category: 'fragment', label: 'Inscribed Ultimatum', kind: 'ultimatum', rule: 10, level: 83 },
  { key: 'sanctum', category: 'sanctum.research', label: 'Sanctum Research', kind: 'plain', rule: 5, level: 83 },
  { key: 'relic', category: 'sanctum.relic', label: 'Relic', kind: 'magic', rule: 3, level: 83 },
  { key: 'uniquerelic', category: 'sanctum.relic', label: 'Relic', kind: 'unique', rule: 20, level: 83 },
]

// ---------- the bases (client.db) ----------
const db = new DatabaseSync(join(leData, 'client.db'), { readOnly: true })
const q = (sql: string) => db.prepare(sql).all() as Record<string, any>[]
const classes = q('SELECT _row, Id FROM ItemClasses').map(r => r.Id as string)
const art = new Map(q('SELECT _row, DDSFile FROM ItemVisualIdentity').map(r => [r._row as number, r.DDSFile as string]))
/** What LocalExile serializes (InstanceItems.Supported): an item with another component cannot be made in game. */
const SUPPORTED = new Set(('Base LocalStats AttributeRequirements Weapon Usable Flask Quest Shield RenderItem Mods Armour Quality Sockets Charges ' +
  'Tincture Stack SkillGem StoredExperience Map MapKey Transformed Imprint HeistBlueprint DeepwaterChart ScryingOrb RitualEncounter ' +
  'IncursionTemple UltimatumTrial ExpeditionSaga MercenaryContract BrequelFruit SanctumKey').split(' '))
const components = new Map(q('SELECT type, components FROM item_types').map(r => [r.type as string, JSON.parse(r.components ?? '[]') as string[]]))
interface Base { id: string; name: string; cls: string; w: number; h: number; drop: number; dds: string; row: number }
const bases: Base[] = q('SELECT _row, Id, Name, ItemClassesKey, Width, Height, DropLevel, ItemVisualIdentity FROM BaseItemTypes')
  .map(r => ({ id: r.Id, name: r.Name, cls: classes[r.ItemClassesKey] ?? '', w: r.Width, h: r.Height, drop: r.DropLevel, dds: art.get(r.ItemVisualIdentity) ?? '', row: r._row }))
  .filter(b => b.name && !b.name.startsWith('[') && (components.get(b.id) ?? ['?']).every(c => SUPPORTED.has(c)))
/** Maven's invitations the Maven fights take (MavenFights), not the older duplicates. */
const mavenIds = new Set<number>()
try { for (const r of q('SELECT * FROM MavenFights')) for (const v of Object.values(r)) if (typeof v === 'number') mavenIds.add(v) } catch { /* table absent: all */ }

const groupOf = (b: Base): string | null => {
  const id = b.id.replace('Metadata/Items/', '')
  if (b.cls === 'ItemisedCorpse') return 'corpse'
  // The Necropolis embers, and the Allflame map embers (on Faustus's exchange too): the priced peers of the others.
  if (b.cls === 'NecropolisPack' || /^MapFragments\/\w+AllflamePack$/.test(id)) return 'ember'
  if (b.cls === 'IncubatorStackable') return 'incubator'
  if (b.cls === 'BrequelFruit') return 'wombgift'
  if (b.cls === 'AnimalCharm') return 'charm'
  if (b.cls === 'DeepwaterChart') return 'chart'
  if (b.cls === 'VaultKey' && !id.includes('Tencent')) return 'fragment'
  if (id.startsWith('MapFragments/Primordial/')) return 'fragment'
  if (id.startsWith('MapFragments/Maven/MavenMap') && (mavenIds.size === 0 || mavenIds.has(b.row))) return 'maven'
  if (b.cls === 'MemoryLine') return 'memory'
  if (b.cls === 'HeistBlueprint') return 'blueprint'
  if (b.cls === 'ExpeditionLogbook') return 'logbook'
  if (id === 'Incursion/ItemisedTemple') return 'chronicle'
  if (id === 'Ultimatum/ItemisedTrial') return 'ultimatum'
  if (id === 'Sanctum/SanctumKey' || /^Sanctum\/SanctumFloor\d$/.test(id)) return 'sanctum'
  if (id.startsWith('Relics/SanctumRelic') || id.startsWith('Relics/SanctumSpecialRelic')) return 'relic'
  return null
}

// ---------- icons: Awakened PoE Trade's trade data, else the game art on the CDN (web.ts /gen/art) ----------
const apt = readFileSync(join(here, '..', '..', '..', 'awakened-poe-trade-master', 'renderer', 'public', 'data', 'en', 'items.ndjson'), 'utf8')
  .trim().split('\n').map(l => JSON.parse(l))
const iconOf = new Map<string, string>(), uniqueIconOf = new Map<string, string>()
for (const i of apt) if (i.icon) (i.namespace === 'UNIQUE' ? uniqueIconOf : iconOf).set(i.refName, String(i.icon).replace('https://web.poecdn.com', ''))
const gameArt = (dds: string) => dds ? '/gen/art/' + dds.replace(/^Art\//, '').replace(/\.dds$/, '.png') : ''

// ---------- prices ----------
const exchange = JSON.parse(readFileSync(join(here, '..', 'src', 'data', 'ninja', 'allflame-exchange.json'), 'utf8')) as { items: Record<string, { price: (number | null)[] }> }
const rows = (file: string) => readFileSync(join(dumpDir, file), 'utf8').trim().split(/\r?\n/).slice(1).map(l => l.split(';'))
const cur = rows(`${league}.currency.csv`).filter(r => r[0] === league)
const items = rows(`${league}.items.csv`).filter(r => r[0] === league)
const start = Math.min(...cur.map(r => Date.parse(r[1])))
const dayOf = (date: string) => Math.round((Date.parse(date) - start) / 86_400_000)
let days = 0
for (const r of [...cur, ...items]) days = Math.max(days, dayOf(r[1]) + 1)

/** Per-day values of a key, many rows a day (variants) taken at the p-th percentile. */
function collect(list: { key: string; day: number; value: number }[], p = 0.5): Map<string, (number | null)[]> {
  const byKey = new Map<string, number[][]>()
  for (const { key, day, value } of list) {
    if (!(value > 0)) continue
    let a = byKey.get(key)
    if (!a) byKey.set(key, (a = Array.from({ length: days }, () => [])))
    a[day]?.push(value)
  }
  return new Map([...byKey].map(([k, a]) => [k, a.map(v => (v.length ? pct(v, p) : null))]))
}
const pct = (xs: number[], p: number) => { const s = xs.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }

const dumpTypes = new Set(['Corpse', 'Wombgift', 'Invitation', 'UniqueRelic', 'BlightedMap', 'BlightRavagedMap'])
// High / Medium confidence rows; an item poe.ninja only ever priced with Low confidence takes those.
const dumpRows = (low: boolean) => items.filter(r => dumpTypes.has(r[3]) && (low || r[9] !== 'Low'))
  .map(r => ({ key: r[3] === 'UniqueRelic' ? `unique|${r[4]}` : r[4], day: dayOf(r[1]), value: +r[8] }))
const allflame = collect(dumpRows(false))
for (const [k, v] of collect(dumpRows(true))) if (!allflame.has(k)) allflame.set(k, v)
// Chronicles: one row per key room; a bought one has random rooms, so the cheap end of them (25th percentile).
for (const [k, v] of collect(items.filter(r => r[3] === 'IncursionTemple').map(r => ({ key: 'Chronicle of Atzoatl', day: dayOf(r[1]), value: +r[8] })), 0.25)) allflame.set(k, v)
for (const [k, v] of collect(cur.filter(r => r[3] === 'Chaos Orb' && r[5] !== 'Low').map(r => ({ key: r[2], day: dayOf(r[1]), value: +r[4] })))) if (!allflame.has(k)) allflame.set(k, v)

// Covens (3.30), one snapshot: poe.ninja's exchange embers and poe.watch's categories.
mkdirSync(covens, { recursive: true })
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
async function cached(url: string, file: string): Promise<any> {
  const path = join(covens, file)
  if (!existsSync(path)) {
    const res = await fetch(url, { headers: { 'user-agent': 'LE.trade-import/0.1 (offline snapshot tool)' } })
    writeFileSync(path, res.ok ? await res.text() : 'null')
    await sleep(700)
  }
  return JSON.parse(readFileSync(path, 'utf8'))
}
const covensPrice = new Map<string, number[]>()
const addCovens = (name: string, v: number) => { if (v > 0) covensPrice.set(name, [...covensPrice.get(name) ?? [], v]) }
const embers = await cached('https://poe.ninja/poe1/api/economy/exchange/current/overview?league=Covens&type=AllflameEmber', 'ninja-AllflameEmber.json')
const emberImage = new Map<string, string>()
for (const it of embers?.items ?? []) {
  const line = (embers.lines ?? []).find((l: any) => l.id === it.id)
  if (line) addCovens(it.name, line.primaryValue)
  if (it.image) emberImage.set(it.name, it.image)
}
const watchIcon = new Map<string, string>()
for (const cat of ['map', 'currency', 'heist', 'corpses', 'fragment', 'deepwater', 'incubator', 'invitation']) {
  const list = (await cached(`https://api.poe.watch/get?category=${cat}&league=Covens`, `watch-${cat}.json`)) as any[] | null
  for (const x of list ?? []) {
    if (x.icon && !watchIcon.has(x.name)) watchIcon.set(x.name, String(x.icon).replace('https://web.poecdn.com', ''))
    if (x.lowConfidence) continue
    // Blueprints: only fully revealed ones (the bridge makes those); logbooks under one name; tomes by their level band.
    if (/^Blueprint: /.test(x.name)) { const [a, b] = String(x.wingsRevealed ?? '').split('/'); if (a && a === b) addCovens(x.name, x.mean); continue }
    if (/^Logbook \(/.test(x.name)) { if ((x.itemLevel ?? 0) >= 83) addCovens('Expedition Logbook', x.mean); continue }
    if (/^Forbidden Tome 83\+$/.test(x.name)) { addCovens('Forbidden Tome', x.mean); continue }
    addCovens(x.name, x.mean)
  }
}
const median = (xs: number[]) => pct(xs, 0.5)

// ---------- the entries ----------
const sig = (v: number) => (v >= 10 ? Number(v.toPrecision(2)) : Math.max(0.1, Math.round(v * 10) / 10))
/** Change points [day, value, ...] of a daily series (gaps keep the last value; days before the first take it). */
function changePoints(series: (number | null)[]): number[] {
  const first = series.find(v => v != null && v > 0)
  if (first == null) return []
  const out: number[] = []
  let last: number | undefined, held = first
  series.forEach((v, d) => { if (v != null && v > 0) held = v; const x = sig(held); if (x !== last) { out.push(d, x); last = x } })
  return out
}
interface Entry { id: string; name: string; group: string; w: number; h: number; icon: string; ilvl: number; src: string; price: number[]; unique?: string }
const entries: Entry[] = []
const seen = new Set<string>()
const g = (key: string) => GROUPS.find(x => x.key === key)!
const priceOf = (id: string, name: string): { src: string; price: number[] } | null => {
  const ex = exchange.items[id]?.price
  if (ex?.some(v => v != null)) return { src: 'exchange', price: changePoints(ex) }
  const af = allflame.get(name)
  if (af?.some(v => v != null)) return { src: 'allflame', price: changePoints(af) }
  const cv = covensPrice.get(name)
  if (cv?.length) return { src: 'covens', price: [0, sig(median(cv))] }
  return null
}
for (const b of bases) {
  const key = groupOf(b)
  if (!key || seen.has(`${key}|${b.name}`)) continue
  seen.add(`${key}|${b.name}`)
  const icon = iconOf.get(b.name) ?? emberImage.get(b.name) ?? watchIcon.get(b.name) ?? gameArt(b.dds)
  entries.push({ id: b.id, name: b.name, group: key, w: b.w, h: b.h, icon, ilvl: g(key).level ?? Math.max(1, b.drop), ...(priceOf(b.id, b.name) ?? { src: '', price: [] }) })
}
// Unique relics: the dump's, on the relic base LocalExile makes them on (by the base's name).
const relicBase = new Map(entries.filter(e => e.group === 'relic').map(e => [e.name, e]))
for (const r of items.filter(r => r[3] === 'UniqueRelic')) {
  const name = r[4], base = relicBase.get(r[5])
  if (!base || seen.has(`uniquerelic|${name}`)) continue
  seen.add(`uniquerelic|${name}`)
  const p = allflame.get(`unique|${name}`)!
  entries.push({ id: base.id, name: r[5], unique: name, group: 'uniquerelic', w: base.w, h: base.h, icon: uniqueIconOf.get(name) ?? base.icon, ilvl: 83, src: 'allflame', price: changePoints(p) })
}
// Estimates: the 20th percentile of the group's priced items on each day, else the group's rule price.
const expand = (points: number[]) => { const out: (number | null)[] = Array(days).fill(null); for (let i = 0; i < points.length; i += 2) out.fill(points[i + 1], points[i]); return out }
for (const e of entries) {
  if (e.price.length) continue
  const peers = entries.filter(p => p.group === e.group && p.src && p.src !== 'estimate').map(p => expand(p.price))
  if (peers.length >= 3) {
    e.price = changePoints(Array.from({ length: days }, (_, d) => { const v = peers.map(p => p[d]).filter((x): x is number => x != null); return v.length ? pct(v, 0.2) : null }))
  } else e.price = [0, g(e.group).rule]
  e.src = 'estimate'
}

// Blighted and Blight-ravaged maps by tier (maps.ts): Allflame, else Covens, else the tier below's.
const blight: Record<string, number[][]> = {}
for (const kind of ['Blighted Map', 'Blight-ravaged Map']) {
  const list: number[][] = []
  for (let t = 1; t <= 16; t++) {
    const name = `${kind} (Tier ${t})`
    const p = priceOf('', name)?.price ?? list[t - 2] ?? [0, kind === 'Blighted Map' ? 3 : 30]
    list.push(p)
  }
  blight[kind === 'Blighted Map' ? 'blighted' : 'ravaged'] = list
}

writeFileSync(OUT, JSON.stringify({
  _note: `Generated by scripts/import-misc.ts. Non-equipment items LocalExile makes (client.db), priced per league day (change points [day, chaos, ...], day 0 = ${new Date(start).toISOString().slice(0, 10)}). src: exchange (Faustus, poe.ninja Allflame exchange), allflame (poe.ninja Allflame dump, CC-BY-SA), covens (3.30 Covens snapshot: poe.ninja, poe.watch), estimate (20th percentile of the group's priced items, else the group's rule price). blight: Blighted / Blight-ravaged map price by tier (index 0 = tier 1).`,
  league, days,
  groups: GROUPS.map(({ key, category, label, kind }) => ({ key, category, label, kind })),
  items: entries.map(({ id, name, group, w, h, icon, ilvl, src, price, unique }) => ({ id, name, ...(unique ? { unique } : {}), group, w, h, icon, ilvl, src, price })),
  blight,
}))
const count = (s: string) => entries.filter(e => e.src === s).length
console.log(`${OUT}: ${entries.length} items (exchange ${count('exchange')}, allflame ${count('allflame')}, covens ${count('covens')}, estimate ${count('estimate')})`)
for (const k of GROUPS) {
  const list = entries.filter(e => e.group === k.key)
  console.log(`  ${k.key.padEnd(12)} ${String(list.length).padStart(3)}  ${[...new Set(list.map(e => e.src))].map(s => `${s} ${list.filter(e => e.src === s).length}`).join(', ')}`)
}
