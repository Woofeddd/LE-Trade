// The Mirror Service's Standard items (src/data/standard-mirrors.json) from a saved item list in the official trade format
// ({ name: [{ data: <item>, info: [.., .., "700 divine"] }] }). Kept per item: base, mods by game id with the values the
// item shows, sockets, influences and the fee. Owner names, contacts and the list's own ids are never read into the result.
// Standard holds rolls no mod has today (legacy, catalysts): LocalExile takes a mod at any value, so a line keeps its number.
// Mods our catalog does not have come from the client's own table, into items/standard-mods.json.
// An item is taken only when it shows exactly its lines again; the rest is counted by reason.
//   npx tsx scripts/import-standard-mirrors.ts <list.json> "<LocalExile>/data"      (needs data-import/stat-descriptions.txt)
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { itemJson } from '../src/api/item-json.ts'
import { addMods, affixRules, anoints, catalogMods, effectOf, pools, renderMod, type CatalogBase, type CatalogMod, type Desc } from '../src/domain/catalog.ts'
import { findBase, fit, matchMods, toGameItem, tmpl, type ParsedText, type Section, type TextGroup } from '../src/domain/clipboard-parser.ts'
import { fromGameItem, type GameMod } from '../src/domain/game-item.ts'
import type { StandardMirror } from '../src/domain/mirror-service.ts'
import { DATA_DIR } from '../src/paths.ts'
import { parseDescriptions } from './stat-descriptions.ts'

type Flags = 'corrupted' | 'duplicated' | 'split' | 'synthesised' | 'fractured'
export type TradeItem = { [k in Flags]?: boolean } & {
  name?: string; typeLine?: string; baseType?: string; ilvl?: number; influences?: Record<string, boolean>
  properties?: { name: string; values: [string, number][] }[]; sockets?: { group: number; sColour: string }[]
  enchantMods?: string[]; implicitMods?: string[]; fracturedMods?: string[]; explicitMods?: string[]; craftedMods?: string[]
}

/** "700 divine", "1 mirror", "1 mirror+200 divine". */
export function parseFee(text: string): Pick<StandardMirror, 'feeDivines' | 'feeMirrors'> | null {
  const of = (unit: string) => Number(new RegExp(`([\\d.]+)\\s*${unit}`, 'i').exec(text.replace(/,/g, ''))?.[1] ?? 0)
  const feeDivines = of('div'), feeMirrors = of('mirror')
  return feeDivines || feeMirrors ? { feeDivines, ...(feeMirrors ? { feeMirrors } : {}) } : null
}

/** Lines left out: the enchant that scales explicit mods (their shown values already have it, the game would add it again)
 *  and the vendor note of a synthesised implicit. */
const SKIP = /Explicit \w.* Modifier magnitudes$|^Item sells for much more to vendors$/
const linesOf = (texts: string[] | undefined) => (texts ?? []).flatMap(t => t.split('\n')).map(l => l.trim()).filter(l => l && !SKIP.test(l))

// ---------- a mod for a line, at any value ----------
let byTemplate: Map<string, CatalogMod[]> | undefined
function index(): Map<string, CatalogMod[]> {
  if (byTemplate) return byTemplate
  byTemplate = new Map()
  for (const d of catalogMods.values()) {
    const top = d.stats.map(s => (Math.abs(s.min) > Math.abs(s.max) ? s.min : s.max))
    const seen = new Set<string>()
    // A line can word small and negative values differently: the template at 1, 2 and the other sign too.
    for (const values of [top, d.stats.map(s => s.min), top.map(Math.sign), top.map(v => 2 * Math.sign(v)), top.map(v => -v)]) {
      const lines = renderMod(d, values)
      for (const t of lines.map(l => tmpl(l.text))) {
        if (seen.has(t)) continue
        seen.add(t)
        const l = byTemplate.get(t) ?? []
        l.push(d); byTemplate.set(t, l)
      }
    }
  }
  return byTemplate
}
const basePool = new Map<string, Set<string>>()
function poolIds(base: CatalogBase): Set<string> {
  let s = basePool.get(base.id)
  if (!s) basePool.set(base.id, s = new Set([base.pool, base.crafted, base.synth, base.eldritch, base.corrupted, base.enchant, base.rune, ...Object.values(base.influence ?? {})]
    .flatMap(k => (k ? pools[k] ?? [] : []).map(e => e.mod))))
  return s
}
const GENERATIONS: Record<Section, number[]> = { explicit: [1, 2], implicit: [3, 5, 28, 29], enchant: [10, 3] }
/** These lines have one text for two stats: on armour and weapons they mean the item's own value ("local_"), elsewhere
 *  the character's. The wrong one looks right and makes another item. */
const OWN_ARMOUR = /^(\+?# to (maximum )?|#% increased )(energy shield|armour|evasion rating|ward)( and (energy shield|evasion))*$/
const OWN_WEAPON = /^(#% increased (physical damage|attack speed|critical strike chance)|adds # to # \w+ damage)$/
const wrongScope = (def: CatalogMod, line: string, base: CatalogBase): boolean => {
  const own = base.armour ? OWN_ARMOUR.test(tmpl(line)) : base.weapon ? OWN_WEAPON.test(tmpl(line)) : false
  const local = def.stats.some(s => s.id.startsWith('local_'))
  return own ? !local : local && (OWN_ARMOUR.test(tmpl(line)) || OWN_WEAPON.test(tmpl(line)))
}
/** The best mod that writes line k, and only lines still open: one with several lines when no single-line mod fits. */
function anyValue(lines: string[], open: Set<number>, k: number, section: Section, base: CatalogBase): { mod: GameMod; covered: number[] } | null {
  const line = lines[k]
  const notable = /^Allocates (.+)$/.exec(line)?.[1]
  if (notable) { const a = anoints.find(x => x.name === notable); return a ? { mod: { id: 'GrantedPassive', section, values: [a.hash] }, covered: [k] } : null }
  const rules = affixRules(base.implicits), inPool = poolIds(base)
  const found = (index().get(tmpl(line)) ?? []).flatMap(def => {
    if (wrongScope(def, line, base)) return []
    const effect = section === 'explicit' ? effectOf(rules, def.generation === 1 ? 'prefix' : def.generation === 2 ? 'suffix' : 'implicit') : 0
    const wide = { ...def, stats: def.stats.map(s => ({ ...s, min: Math.min(s.min * 4, 0), max: Math.max(s.max * 4, s.min < 0 ? 0 : 10) })) }
    const f = [def, wide, { ...def, stats: def.stats.map(s => ({ ...s, min: -Math.max(Math.abs(s.min), Math.abs(s.max)) * 2, max: 0 })) }].map(d => fit(d, lines, [...open], effect)).find(x => x.err < 0.001 && x.covered.includes(k))
    if (!f) return []
    const off = def.stats.reduce((n, s, i) => n + Math.max(0, f.values[i] - Math.max(s.min, s.max), Math.min(s.min, s.max) - f.values[i]) / Math.max(1, Math.abs(s.max)), 0)
    if (f.covered.some(c => wrongScope(def, lines[c], base))) return []
    const g = GENERATIONS[section].indexOf(def.generation)
    return [{ id: def.id, values: f.values, covered: f.covered, rank: (f.covered.length - 1) * 1000 + (inPool.has(def.id) ? 0 : 100) + (g < 0 ? 50 : g) + (def.stats.length - 1) * 5 + Math.min(off, 4) - def.level / 1000 }]
  }).sort((a, b) => a.rank - b.rank)[0]
  return found ? { mod: { id: found.id, section, values: found.values }, covered: found.covered } : null
}

/** A cluster jewel's passives, theme and jewel sockets, as game-item.ts reads them. */
function clusterEnchants(base: CatalogBase, lines: string[]): GameMod[] | string {
  const c = base.cluster!
  const passives = Number(/^Adds (\d+) Passive Skills?$/.exec(lines.find(l => /^Adds \d+ Passive/.test(l)) ?? '')?.[1] ?? 0)
  const socket = lines.find(l => /Added Passive Skills? (is a|are) Jewel Sockets?$/.test(l))
  const rest = lines.filter(l => l !== socket && !/^Adds \d+ Passive/.test(l))
  const theme = c.themes.find(t => t.lines.length === rest.length && t.lines.every(l => rest.includes(l) || rest.includes(l.replace('Global ', ''))))
  if (!theme || !passives) return `cluster jewel theme: ${rest.join(' / ')}`
  return [{ id: 'JewelExpansionPassiveNodes', section: 'enchant', values: [theme.row, passives] },
    ...(socket && c.socketMod ? [{ id: c.socketMod, section: 'enchant' as const, values: [Number(/^\d+/.exec(socket)![0])] }] : [])]
}

/** The item's lines per section, the same stat summed: two mods of one stat can show as one line or as two. */
const shown = (d: TradeItem) => [linesOf(d.enchantMods), linesOf(d.implicitMods), [...linesOf(d.fracturedMods), ...linesOf(d.explicitMods), ...linesOf(d.craftedMods)]].map(lines => {
  const sums = new Map<string, number[]>()
  for (const l of lines) { const n = (l.match(/-?\d+(\.\d+)?/g) ?? []).map(Number), k = tmpl(l).replace('global ', ''), old = sums.get(k); sums.set(k, old ? n.map((v, i) => Math.round((v + old[i]) * 100) / 100) : n) }
  return [...sums].map(([k, n]) => `${k} ${n}`).sort()
})

/** The item with its mods by game id, or why it cannot be taken. */
export function convert(d: TradeItem): StandardMirror['item'] | string {
  const quality = d.properties?.find(p => p.name.startsWith('Quality'))?.values[0]?.[0] ?? ''
  const sockets: string[] = []
  d.sockets?.forEach((s, i) => { if (i && s.group === d.sockets![i - 1].group) sockets[sockets.length - 1] += s.sColour; else sockets.push(s.sColour) })
  const parsed: ParsedText = {
    rarity: 'Rare', name: d.name, typeLine: d.baseType ?? d.typeLine ?? '', advanced: false, ilvl: d.ilvl ?? 86,
    quality: Number(/\d+/.exec(quality)?.[0] ?? 0), sockets, corrupted: !!d.corrupted, mirrored: false, split: !!d.split, identified: true,
    fractured: !!d.fractured, synthesised: !!d.synthesised, influences: Object.keys(d.influences ?? {}), groups: [], modLines: [],
  }
  const base = findBase(parsed)
  if (!base) return 'unknown base'
  const mods: GameMod[] = []
  let fractured = 0
  const read = (section: Section, texts: string[] | undefined, extra: Partial<TextGroup> = {}): string | undefined => {
    const lines = linesOf(texts)
    if (!lines.length) return
    const { mods: exact } = matchMods({ ...parsed, groups: [{ section, lines, ...extra }] }, base)
    const open = new Set(lines.keys())
    for (const m of exact) if (m.exact && !m.covered.some(k => wrongScope(m.def, lines[k], base))) { mods.push(m.mod); m.covered.forEach(k => open.delete(k)) }
    // Lines only a several-line mod writes first, before a single-line mod takes their partner.
    const multi = [...open].filter(k => (anyValue(lines, open, k, section, base)?.covered.length ?? 2) > 1)
    for (const k of [...multi, ...open]) {
      if (!open.has(k)) continue
      const m = anyValue(lines, open, k, section, base)
      if (!m) return `no mod for: ${lines[k].replace(/[\d.]+/g, '#')}`
      mods.push(m.mod); m.covered.forEach(c => open.delete(c))
    }
  }
  const enchants = linesOf(d.enchantMods)
  if (base.cluster && enchants.length) { const c = clusterEnchants(base, enchants); if (typeof c === 'string') return c; mods.push(...c) }
  else { const bad = read('enchant', d.enchantMods); if (bad) return bad }
  let bad = read('implicit', d.implicitMods); if (bad) return bad
  const before = mods.length
  bad = read('explicit', d.fracturedMods, { fractured: true }); if (bad) return bad
  fractured = mods.length - before
  bad = read('explicit', d.explicitMods) ?? read('explicit', d.craftedMods, { crafted: true }); if (bad) return bad
  const item = toGameItem(parsed, base, { mods: [], unmatched: [] })!
  const out = { ...item, fractured, mods }
  const j = itemJson(fromGameItem(out, 'check'), 'Standard') as TradeItem
  // The catalog keeps one base per name; Two-Toned Boots are three (armour/evasion, armour/shield, evasion/shield).
  const defences = (x: TradeItem) => (x.properties ?? []).map(p => p.name).filter(n => ['Armour', 'Evasion Rating', 'Energy Shield', 'Ward'].includes(n)).sort().join()
  if (defences(d) !== defences(j)) return `another base of the same name: ${base.name}`
  const want = shown(d), got = shown(j)
  return want.every((l, i) => l.join('\n') === got[i].join('\n')) ? out : `shows other lines: ${want.flat().filter(l => !got.flat().includes(l)).slice(0, 2).join(' / ')}`
}

/** Every mod of the client's table that an item can carry and the catalog does not have. */
function clientMods(leData: string): { descs: Desc[]; mods: CatalogMod[] } {
  const here = dirname(fileURLToPath(import.meta.url))
  const descs = parseDescriptions(readFileSync(join(here, '..', '..', 'data-import', 'stat-descriptions.txt'), 'utf8'))
  const descOf = new Map<string, number>()
  descs.forEach((d, i) => d.stats.forEach(s => { if (!descOf.has(s)) descOf.set(s, i) }))
  const db = new DatabaseSync(join(leData, 'client.db'), { readOnly: true })
  const stats = new Map(db.prepare('SELECT _row, Id FROM Stats').all().map(r => [r._row as number, r.Id as string]))
  // Domains: item, flask, bench craft, abyss jewel, affliction (cluster) jewel ...; generations an item's mod lists hold.
  const rows = db.prepare('SELECT * FROM Mods WHERE Domain IN (1, 9, 10, 13, 14, 16, 21) AND GenerationType IN (1, 2, 3, 5, 10, 28, 29)').all()
  // By the files, not catalogMods: that already holds the standard-mods.json of the last run.
  const own = (f: string) => JSON.parse(readFileSync(join(DATA_DIR, 'items', f), 'utf8'))
  const have = new Set([...own('mods.json'), ...own('extra-mods.json').mods].map((m: CatalogMod) => m.id))
  const mods = rows.filter(r => !have.has(r.Id as string)).map(r => {
    const values = [1, 2, 3, 4, 5, 6, 7, 8].filter(n => r[`StatsKey${n}`] !== null).map(n => ({ id: stats.get(r[`StatsKey${n}`] as number)!, min: r[`Stat${n}Min`] as number, max: r[`Stat${n}Max`] as number }))
    const used = [...new Set(values.map(s => descOf.get(s.id)).filter((i): i is number => i !== undefined))]
    return { id: r.Id as string, name: r.Name as string, generation: r.GenerationType as number, level: r.Level as number, tier: 0, families: JSON.parse(r.Families as string) as number[], tags: [], stats: values,
      lines: used.map(desc => { const n = Math.max(...descs[desc].variants.map(v => v.text.split('\\n').length)); return { desc, trade: Array(n).fill(null), avg: Array(n).fill(false) } }) }
  })
  return { descs, mods }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const list = JSON.parse(readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, '')) as Record<string, { data: TradeItem; info?: string[] }[]>
  const client = clientMods(process.argv[3])
  addMods(structuredClone(client))
  const out = new Map<string, StandardMirror>()
  const skipped: Record<string, number> = {}
  const all = Object.values(list).flat()
  for (const { data, info } of all) {
    const fee = parseFee(info?.[2] ?? '')
    const item = data.duplicated ? 'already a copy' : fee ? convert(data) : 'no fee'
    if (typeof item === 'string') skipped[item] = (skipped[item] ?? 0) + 1
    else if (!out.has(JSON.stringify(item))) out.set(JSON.stringify(item), { id: `std-${out.size + 1}`, ...fee!, item })
  }
  const items = [...out.values()]
  // Only the client mods these items carry, with their descriptions.
  const used = new Set(items.flatMap(x => x.item.mods.map(m => m.id)))
  const mods = client.mods.filter(m => used.has(m.id)), keep = [...new Set(mods.flatMap(m => m.lines.map(l => l.desc)))]
  writeFileSync(join(DATA_DIR, 'items', 'standard-mods.json'), JSON.stringify({ descs: keep.map(i => client.descs[i]), mods: mods.map(m => ({ ...m, lines: m.lines.map(l => ({ ...l, desc: keep.indexOf(l.desc) })) })) }))
  writeFileSync(join(DATA_DIR, 'standard-mirrors.json'), `[\n${items.map(x => JSON.stringify(x)).join(',\n')}\n]\n`)
  console.log(`${items.length} of ${all.length} items taken, ${mods.length} mods added; left out:`)
  for (const [why, n] of Object.entries(skipped).sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log(`${n}x ${why}`)
}
