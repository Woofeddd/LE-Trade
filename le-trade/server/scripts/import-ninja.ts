// Builds server/src/data/ninja/<league>.json from a poe.ninja economy dump (https://poe.ninja/poe1/data, CC-BY-SA).
// Usage: npm run import:ninja -w server -- <dump folder> <league> [apt items.ndjson]
// Output: daily chaos prices of unique items (unlinked; six-linked for those poe.ninja lists no other way) and currency rates, indexed by league day.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const [dir, league, aptItems = join(here, '..', '..', '..', 'awakened-poe-trade-master', 'renderer', 'public', 'data', 'en', 'items.ndjson')] = process.argv.slice(2)
if (!dir || !league) { console.error('usage: import-ninja <dump folder> <league> [items.ndjson]'); process.exit(1) }

const UNIQUE_TYPES = new Set(['UniqueArmour', 'UniqueWeapon', 'UniqueAccessory', 'UniqueJewel', 'UniqueFlask', 'UniqueTincture'])
const CURRENCIES: Record<string, string> = { 'Divine Orb': 'divine', 'Exalted Orb': 'exalted', 'Mirror of Kalandra': 'mirror' }
const CATEGORY: Record<string, string> = {
  'Body Armour': 'armour.chest', Boots: 'armour.boots', Gloves: 'armour.gloves', Helmet: 'armour.helmet', Shield: 'armour.shield',
  Quiver: 'armour.quiver', Amulet: 'accessory.amulet', Ring: 'accessory.ring', Belt: 'accessory.belt', Flask: 'flask',
  Jewel: 'jewel', 'Abyss Jewel': 'jewel.abyss', 'Cluster Jewel': 'jewel.cluster',
  Bow: 'weapon.bow', Claw: 'weapon.claw', Dagger: 'weapon.dagger', 'Rune Dagger': 'weapon.runedagger', Wand: 'weapon.wand',
  Sceptre: 'weapon.sceptre', Staff: 'weapon.staff', Warstaff: 'weapon.warstaff',
  'One-Handed Sword': 'weapon.onesword', 'One-Handed Axe': 'weapon.oneaxe', 'One-Handed Mace': 'weapon.onemace',
  'Two-Handed Sword': 'weapon.twosword', 'Two-Handed Axe': 'weapon.twoaxe', 'Two-Handed Mace': 'weapon.twomace',
}

const rows = (file: string) => readFileSync(join(dir, file), 'utf8').trim().split(/\r?\n/).slice(1).map(l => l.split(';'))
const dayOf = (start: number, date: string) => Math.round((Date.parse(date) - start) / 86_400_000)

// --- APT data: icon, size and category per base / unique ---
const apt = readFileSync(aptItems, 'utf8').trim().split('\n').map(l => JSON.parse(l))
const baseCat = new Map<string, string>()
for (const i of apt) if (i.namespace === 'ITEM' && i.craftable?.category) baseCat.set(i.refName, i.craftable.category)
const art = (icon: string) => {
  let w = 1, h = 1
  try { const seg = icon.split('/gen/image/')[1].split('/')[0]; const j = JSON.parse(Buffer.from(seg, 'base64url').toString())[2]; w = j.w ?? 1; h = j.h ?? 1 } catch { /* keep 1x1 */ }
  return { icon: icon.replace('https://web.poecdn.com', ''), w, h }
}
const uniqueIcon = new Map<string, { icon: string; w: number; h: number }>()
const baseIcon = new Map<string, { icon: string; w: number; h: number }>()
for (const i of apt) {
  if (!i.icon) continue
  if (i.namespace === 'UNIQUE') uniqueIcon.set(i.refName, art(i.icon))
  else if (i.namespace === 'ITEM' && !baseIcon.has(i.refName)) baseIcon.set(i.refName, art(i.icon))
}

// --- currency ---
const cur = rows(`${league}.currency.csv`).filter(r => r[0] === league)
const start = Math.min(...cur.map(r => Date.parse(r[1])))
const items = rows(`${league}.items.csv`).filter(r => r[0] === league)
let days = 0
for (const r of cur) days = Math.max(days, dayOf(start, r[1]) + 1)
for (const r of items) days = Math.max(days, dayOf(start, r[1]) + 1)

const ffill = (a: (number | null)[]) => { let last: number | null = null; return a.map(v => (v ?? last) === null ? null : (last = v ?? last)) }
const round = (v: number) => (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10)
/** Gem and base series are many: two significant digits, stored as change points [day, value, day, value …]. */
const changePoints = (a: (number | null)[]) => {
  const out: (number | null)[] = []
  let last: number | null | undefined
  a.forEach((v, i) => { const x = v === null ? null : v < 10 ? Math.round(v * 10) / 10 : Number(v.toPrecision(2)); if (x !== last) { out.push(i, x); last = x } })
  return out
}

const currency: Record<string, (number | null)[]> = {}
for (const r of cur) {
  const id = CURRENCIES[r[2]]
  if (!id || r[3] !== 'Chaos Orb') continue
  ;(currency[id] ??= Array(days).fill(null))[dayOf(start, r[1])] = round(Number(r[4]))
}
for (const k of Object.keys(currency)) currency[k] = ffill(currency[k])

// --- uniques ---
interface U { name: string; base: string; variant: string; category: string; icon: string; w: number; h: number; prices: (number | null)[]; links?: number }
const unlinked = new Set(items.filter(r => !r[7] || r[7] === '1-4 links').map(r => `${r[4]}|${r[5]}|${r[6]}`))
const uniques = new Map<string, U>()
for (const r of items) {
  const [, date, , type, name, base, variant, links, value, confidence] = r
  const key = `${name}|${base}|${variant}`
  // Unlinked only; Tabula Rasa and a few more are listed with six links and nothing else.
  const six = links === '6 links' && !unlinked.has(key)
  if (!UNIQUE_TYPES.has(type) || (links && links !== '1-4 links' && !six)) continue
  if (confidence === 'Low') continue // a handful of listings (often price fixers): not a market price
  let u = uniques.get(key)
  if (!u) {
    const ic = uniqueIcon.get(name) ?? baseIcon.get(base) // fallback: base item art
    const category = type === 'UniqueJewel' ? 'jewel' : type === 'UniqueFlask' ? 'flask' : type === 'UniqueTincture' ? 'tincture' : CATEGORY[baseCat.get(base) ?? ''] ?? 'other'
    u = { name, base, variant, category, icon: ic?.icon ?? '', w: ic?.w ?? 1, h: ic?.h ?? 1, prices: Array(days).fill(null), ...(six ? { links: 6 } : {}) }
    uniques.set(key, u)
  }
  u.prices[dayOf(start, date)] = round(Number(value))
}
const list = [...uniques.values()].map(u => ({ ...u, prices: ffill(u.prices) })).filter(u => u.prices.some(p => p !== null && p >= 1))

// --- cluster jewel bases (theme = first "Added Small Passive Skills grant" line, size, passive count) ---
const clusterMap = new Map<string, { theme: string; base: string; passives: number; prices: (number | null)[] }>()
for (const r of items) {
  const [, date, , type, name, base, variant, , value, confidence] = r
  if (type !== 'ClusterJewel' || confidence === 'Low') continue
  const passives = Number(/^(\d+) passives?$/.exec(variant)?.[1] ?? 0)
  const key = `${name}|${base}|${passives}`
  let c = clusterMap.get(key)
  if (!c) clusterMap.set(key, c = { theme: name, base, passives, prices: Array(days).fill(null) })
  c.prices[dayOf(start, date)] = round(Number(value))
}
const clusters = [...clusterMap.values()].map(c => ({ ...c, prices: ffill(c.prices) }))

// --- skill gems: per gem and variant ("20/20c" = level 20, quality 20, corrupted) ---
const gemMap = new Map<string, { name: string; variant: string; level: number; quality: number; corrupted: boolean; prices: (number | null)[] }>()
for (const r of items) {
  const [, date, , type, name, , variant, , value, confidence] = r
  if (type !== 'SkillGem' || confidence === 'Low') continue
  const m = /^(\d+)(?:\/(\d+))?(c?)$/.exec(variant)
  if (!m) continue
  const key = `${name}|${variant}`
  let g = gemMap.get(key)
  if (!g) gemMap.set(key, g = { name, variant, level: Number(m[1]), quality: Number(m[2] ?? 0), corrupted: m[3] === 'c', prices: Array(days).fill(null) })
  g.prices[dayOf(start, date)] = round(Number(value))
}
const gems = [...gemMap.values()].map(g => ({ ...g, prices: changePoints(ffill(g.prices)) }))

// --- crafting bases (Normal, item level 82-86): poe.ninja lists one row per item level without naming it; per base and
// influence ("", "Shaper", "Shaper/Elder" …) and day the cheapest price stands for item level 82, the dearest for 86. ---
const baseMap = new Map<string, { base: string; influence: string; low: (number | null)[]; high: (number | null)[] }>()
for (const r of items) {
  const [, date, , type, name, , variant, , value, confidence] = r
  if (type !== 'BaseType' || confidence === 'Low') continue
  const key = `${name}|${variant}`
  let b = baseMap.get(key)
  if (!b) baseMap.set(key, b = { base: name, influence: variant, low: Array(days).fill(null), high: Array(days).fill(null) })
  const d = dayOf(start, date), v = round(Number(value))
  b.low[d] = b.low[d] === null ? v : Math.min(b.low[d]!, v)
  b.high[d] = b.high[d] === null ? v : Math.max(b.high[d]!, v)
}
const bases = [...baseMap.values()].map(b => ({ ...b, low: changePoints(ffill(b.low)), high: changePoints(ffill(b.high)) }))

// --- Forbidden Flame / Flesh by the ascendancy notable they allocate ---
const forbiddenMap = new Map<string, { jewel: string; notable: string; prices: (number | null)[] }>()
for (const r of items) {
  const [, date, , type, name, , variant, , value, confidence] = r
  if (type !== 'ForbiddenJewel' || confidence === 'Low') continue
  const key = `${variant}|${name}`
  let f = forbiddenMap.get(key)
  if (!f) forbiddenMap.set(key, f = { jewel: variant, notable: name, prices: Array(days).fill(null) })
  f.prices[dayOf(start, date)] = round(Number(value))
}
const forbidden = [...forbiddenMap.values()].map(f => ({ ...f, prices: ffill(f.prices) }))

const out = {
  _note: `Generated by scripts/import-ninja.ts from the poe.ninja ${league} economy dump (https://poe.ninja/poe1/data, CC-BY-SA). Prices in chaos, index = league day.`,
  league, start: new Date(start).toISOString().slice(0, 10), days, currency, uniques: list, clusters, gems, bases, forbidden,
}
const file = join(here, '..', 'src', 'data', 'ninja', `${league.toLowerCase()}.json`)
mkdirSync(dirname(file), { recursive: true })
writeFileSync(file, JSON.stringify(out))
console.log(`${file}: ${days} days, ${list.length} uniques, ${clusters.length} cluster bases, ${gems.length} gem variants, ${bases.length} crafting bases, ${forbidden.length} forbidden notables, currencies ${Object.keys(currency).join(', ')}`)
