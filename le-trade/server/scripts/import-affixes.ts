// Affix database (ADR 0003 addendum): which explicit mods each base can roll, with the game's spawn weights and
// per-base tiers. Rebuilds the explicit pools of server/src/data/items from LocalExile's client.db alone (run after
// import:items; no crafter export needed) and optionally checks them against Craft of Exile's data.json of the same patch.
//
//  - Weights per base, not per pool id: bases that share a pool can differ in tags (Somatic Wand has no
//    wand_can_roll_caster_modifiers, so its generation weights differ from Driftwood Wand's). Each distinct weighting
//    gets its own key: "<pool>" for the first base, "<pool>~<n>" for the others (influence pools likewise).
//  - PoE Royale mods (Id contains "Royale") carry spawn weights in client.db but never roll in the game: dropped.
//  - Tiers per pool (what the game shows on Alt): mods of one ModType and generation, highest level = tier 1.
//    mods.json keeps the crafter's global tier numbers, which count every item class (+35 Mana showed as P33).
//  - Bases that only exist as a unique (Timeless Jewel, Kalandra's Touch's Ring, old Talismans …) get rare: false.
//  - Modern Talismans get their fixed enchantment (BaseItemTypes.TalismanEnchants) as base.enchants.
//
// Usage: npm run import:affixes -w server -- <LocalExile data folder> [coe data.json] [--report <dir>]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const reportAt = args.indexOf('--report')
const reportDir = reportAt >= 0 ? args.splice(reportAt, 2)[1] : null
const [leData, coeFile] = args
if (!leData) { console.error('usage: import-affixes <LocalExile data folder> [coe data.json] [--report <dir>]'); process.exit(1) }
const OUT = join(here, '..', 'src', 'data', 'items')

type Entry = { mod: string; weight: number; tier?: number; tierCount?: number }
type Base = Record<string, any> & { id: string; name: string; class: string; category: string; tags: string[]; pool: string; influence?: Record<string, string> }
const read = <T>(f: string): T => JSON.parse(readFileSync(join(OUT, f), 'utf8')) as T
const bases = read<Base[]>('bases.json')
const pools = read<Record<string, Entry[]>>('pools.json')
const modsJson = read<{ id: string; generation: number; level: number; families: number[]; lines: { desc: number; trade: (string | null)[] }[]; stats: { id: string; min: number; max: number }[] }[]>('mods.json')
const modDef = new Map(modsJson.map(m => [m.id, m]))

// ---------- client.db: spawn and generation weights ----------
const db = new DatabaseSync(join(leData, 'client.db'), { readOnly: true })
const q = (sql: string) => db.prepare(sql).all() as Record<string, any>[]
const tagIds = q('SELECT _row, Id FROM Tags').map(r => r.Id as string)
interface Row { id: string; domain: number; gen: number; level: number; type: number; st: string[]; sv: number[]; gt: string[]; gv: number[] }
const rows: Row[] = q('SELECT Id, Domain, GenerationType, Level, ModTypeKey, SpawnWeight_TagsKeys, SpawnWeight_Values, GenerationWeight_TagsKeys, GenerationWeight_Values FROM Mods')
  .map(r => ({
    id: r.Id, domain: r.Domain, gen: r.GenerationType, level: r.Level, type: r.ModTypeKey,
    st: (JSON.parse(r.SpawnWeight_TagsKeys) as number[]).map(t => tagIds[t]), sv: JSON.parse(r.SpawnWeight_Values),
    gt: (JSON.parse(r.GenerationWeight_TagsKeys || '[]') as number[]).map(t => tagIds[t]), gv: JSON.parse(r.GenerationWeight_Values || '[]'),
  }))
const rowById = new Map(rows.map(r => [r.id, r]))
/** The game's draw weight on an item with these tags: first matching spawn tag, times the first matching generation tag / 100. */
function weightOf(r: Row, itemTags: string[]): number {
  const i = r.st.findIndex(t => itemTags.includes(t))
  let w = i >= 0 ? r.sv[i] : 0
  const g = r.gt.findIndex(t => itemTags.includes(t))
  if (w > 0 && g >= 0) w = Math.floor(w * r.gv[g] / 100)
  return w
}
const ROYALE = /Royale/
const affixRows = rows.filter(r => (r.gen === 1 || r.gen === 2) && !ROYALE.test(r.id))

// InfluenceTags: the tag an influence gives an item class (ring_shaper …), as import-items reads it.
const INFLUENCES = ['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord']
const classRow = new Map(q('SELECT _row, Id FROM ItemClasses').map(r => [r.Id as string, r._row as number]))
const influenceTag = new Map(q('SELECT ItemClass, Influence, Tag FROM InfluenceTags').map(r => [`${r.ItemClass}|${r.Influence}`, tagIds[r.Tag]]))

// Domain of each pool id (item, flask, jewel, abyss jewel …): read from the pools import:items wrote.
const prefixOf = (key: string) => key.split('~')[0]
const domains = new Map<string, Set<number>>()
for (const [k, list] of Object.entries(pools)) {
  if (!/^\d+(~\d+)?$/.test(k)) continue
  const p = prefixOf(k)
  if (!domains.has(p)) domains.set(p, new Set())
  for (const e of list) { const r = rowById.get(e.mod); if (r && (r.gen === 1 || r.gen === 2)) domains.get(p)!.add(r.domain) }
}

/** Per-pool tiers: mods of one ModType and generation, ordered by level (highest = tier 1). */
function withTiers(list: Entry[]): Entry[] {
  const groups = new Map<string, Entry[]>()
  for (const e of list) {
    const r = rowById.get(e.mod)
    const k = r ? `${r.gen}:${r.type}` : e.mod
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(e)
  }
  for (const g of groups.values()) {
    g.sort((a, b) => (rowById.get(b.mod)?.level ?? 0) - (rowById.get(a.mod)?.level ?? 0) || a.mod.localeCompare(b.mod))
    g.forEach((e, i) => { e.tier = i + 1; e.tierCount = g.length })
  }
  return list.map(e => ({ mod: e.mod, weight: e.weight, tier: e.tier, tierCount: e.tierCount }))
}

const sig = (l: Entry[]) => l.map(e => `${e.mod}=${e.weight}`).join(',')
const claimed = new Map<string, Map<string, string>>() // pool prefix -> signature -> key
/** Stores a weighted list under "<prefix>" (first distinct weighting) or "<prefix>~<n>"; returns its key. */
function store(prefix: string, list: Entry[]): string {
  const s = sig(list)
  if (!claimed.has(prefix)) claimed.set(prefix, new Map())
  const seen = claimed.get(prefix)!
  if (seen.has(s)) return seen.get(s)!
  const key = seen.size === 0 ? prefix : `${prefix}~${seen.size}`
  seen.set(s, key)
  pools[key] = withTiers(list)
  return key
}
// Old "<prefix>~n" keys are rebuilt from scratch.
for (const k of Object.keys(pools)) if (/~\d+$/.test(k)) delete pools[k]

// Unique-only bases: never found as Normal/Magic/Rare in 3.29.
const UNIQUE_ONLY: Record<string, string> = {
  'Metadata/Items/Jewels/JewelTimeless': 'Timeless Jewel: unique only',
  'Metadata/Items/Jewels/JewelPrismatic': 'Prismatic Jewel: unique only (Watcher\'s Eye, Sublime Vision …)',
  'Metadata/Items/Jewels/JewelAbyssConglomerate': 'Assembled Eye Jewel: unique only (Reclaimed Malevolence)',
  'Metadata/Items/Rings/MirrorRing': 'Ring: unique only (Kalandra\'s Touch)',
  'Metadata/items/Weapons/OneHandWeapons/OneHandSwords/OneHandSwordC': 'Charan\'s Sword: unique only (Oni-Goroshi)',
  'Metadata/Items/Weapons/OneHandWeapons/OneHandSwords/OneHandSwordD1': 'Ghostflame Blade: unique only (Dread Captain\'s Cutlass)',
  'Metadata/Items/Amulets/Talismans/Talisman4': 'Greatwolf Talisman: unique only (Eyes of the Greatwolf)',
  // Drop disabled since 3.24 (poedb.tw: "Acquisition: Drop disabled"), replaced by Mechanical Belt.
  'Metadata/Items/Belts/BeltE2': 'Mechalarm Belt: drop disabled (replaced by Mechanical Belt)',
}
const uniqueOnly = (b: Base) => UNIQUE_ONLY[b.id] ?? (b.tags.includes('talisman') && !b.enchants ? 'Talisman: legacy, no longer drops' : b.tags.includes('demigods') ? 'Demigods base: unique only' : null)

// Modern Talismans: every copy carries its base's enchantment. The trade site lists it under an enchant id, found by text.
const modIds = new Map(q('SELECT _row, Id FROM Mods').map(r => [r._row as number, r.Id as string]))
const talismanEnchants = new Map(q("SELECT Id, TalismanEnchants FROM BaseItemTypes WHERE TalismanEnchants <> '[]'")
  .map(r => [r.Id as string, (JSON.parse(r.TalismanEnchants) as number[]).map(i => modIds.get(i)!)]))
const descs = read<{ variants: { text: string }[] }[]>('descs.json')
const enchantStat = new Map<string, string>()
for (const g of read<{ entries: { id: string; text: string }[] }[]>('stats.json')) for (const e of g.entries) if (/^enchant\.stat_\d+$/.test(e.id)) enchantStat.set(e.text, e.id)

let rekeyed = 0
for (const b of bases) {
  delete b.rare; delete b.rareReason; delete b.enchants
  const enchants = talismanEnchants.get(b.id)
  if (enchants) {
    b.enchants = enchants
    for (const id of enchants) for (const l of modDef.get(id)?.lines ?? []) {
      const stat = descs[l.desc].variants.map(v => enchantStat.get(v.text.replace(/\{\d(:\+d)?\}/g, (_, plus) => (plus ? '+#' : '#')))).find(Boolean)
      if (stat) l.trade[0] = stat
    }
  }
  const why = uniqueOnly(b)
  if (why) { b.rare = false; b.rareReason = why }
  const prefix = prefixOf(b.pool)
  const doms = domains.get(prefix)
  if (!doms?.size) continue // no explicit pool (special bases)
  const own = affixRows.filter(r => doms.has(r.domain)).map(r => ({ mod: r.id, weight: weightOf(r, b.tags) })).filter(e => e.weight > 0)
  const key = store(prefix, own)
  if (key !== b.pool) rekeyed++
  b.pool = key
  if (!b.influence) continue
  const ownIds = new Set(own.map(e => e.mod))
  INFLUENCES.forEach((name, i) => {
    const old = b.influence![name]
    if (!old) return
    const tag = influenceTag.get(`${classRow.get(b.class)}|${i}`)
    if (!tag) return
    const tagged = [...b.tags, tag]
    const extra = affixRows.filter(r => doms.has(r.domain) && !ownIds.has(r.id)).map(r => ({ mod: r.id, weight: weightOf(r, tagged) })).filter(e => e.weight > 0)
    b.influence![name] = store(prefixOf(old), extra)
  })
}
// Cluster jewel theme pools (base pool + the theme's notables): tiers only.
for (const b of bases) for (const t of b.cluster?.themes ?? []) pools[t.pool] = withTiers(pools[t.pool] ?? [])

const missing = new Set<string>()
for (const k of Object.keys(pools)) for (const e of pools[k]) if (!modDef.has(e.mod)) missing.add(e.mod)
for (const id of [...talismanEnchants.values()].flat()) if (bases.some(b => b.enchants?.includes(id)) && !modDef.has(id)) missing.add(id)
if (missing.size) { console.error(`mods.json lacks ${missing.size} mods (re-run import:items first):`, [...missing].slice(0, 20)); process.exit(1) }

const write = (f: string, v: unknown) => { writeFileSync(join(OUT, f), JSON.stringify(v)); console.log('wrote', f) }
write('bases.json', bases)
write('mods.json', modsJson)
write('pools.json', pools)
console.log(`bases ${bases.length}, re-keyed by own weights ${rekeyed}, unique-only ${bases.filter(b => b.rare === false).length}, pools ${Object.keys(pools).length}`)

// ---------- Craft of Exile cross-check ----------
interface Check { base: string; category: string; pool: string; equal: boolean; onlyGame: string[]; onlyCoe: string[]; weight: [string, number, number][] }
const checks: Check[] = []
if (coeFile) {
  const t = readFileSync(coeFile, 'utf8')
  const coe = JSON.parse(t.slice(t.indexOf('=') + 1).replace(/;\s*$/, ''))
  const cMods = new Map<number, any>(coe.mods.entries.map((m: any) => [m.id, m]))
  const cGroups = new Map<number, any>(coe.modgroups.entries.map((g: any) => [g.id, g]))
  const cTags = new Map<number, string>(coe.tags.entries.map((x: any) => [x.id, x.key]))
  const cItems = new Map<string, any>(coe.items.entries.map((i: any) => [i.key, i]))
  const COE_INFLUENCE: Record<string, number> = { normal: 6, shaper: 0, elder: 1, crusader: 2, redeemer: 3, hunter: 4, warlord: 5 }
  /** Craft of Exile's affixes for an item: its class's mods of that influence, generation weight by the CoE item tags. */
  const coeAffixes = (item: any, inf: number) => {
    const itags = item.tags.map((x: number) => cTags.get(x))
    const out = new Map<string, number>()
    for (const [id, w0] of Object.entries(coe.classmods[String(item.class)] ?? {}) as [string, number][]) {
      const m = cMods.get(Number(id)); const g = m && cGroups.get(m.group)
      if (!g || g.influence !== inf || (g.type !== 1 && g.type !== 2)) continue
      const gi = g.gtags.findIndex((x: number) => itags.includes(cTags.get(x)))
      const w = gi >= 0 ? Math.floor(w0 * g.gvals[gi] / 100) : w0
      if (w > 0) out.set(m.key, w)
    }
    return out
  }
  for (const b of bases) {
    if (b.cluster || b.rare === false) continue
    const item = cItems.get(b.id)
    if (!item) { checks.push({ base: b.name, category: b.category, pool: 'normal', equal: false, onlyGame: ['(base not in Craft of Exile)'], onlyCoe: [], weight: [] }); continue }
    for (const [label, key] of [['normal', b.pool], ...Object.entries(b.influence ?? {})] as [string, string][]) {
      const game = new Map((pools[key] ?? []).map(e => [e.mod, e.weight]))
      const c = coeAffixes(item, COE_INFLUENCE[label])
      const onlyGame = [...game.keys()].filter(k => !c.has(k)), onlyCoe = [...c.keys()].filter(k => !game.has(k))
      const weight = [...game].filter(([k, v]) => c.has(k) && c.get(k) !== v).map(([k, v]) => [k, v, c.get(k)!] as [string, number, number])
      checks.push({ base: b.name, category: b.category, pool: label, equal: !onlyGame.length && !onlyCoe.length && !weight.length, onlyGame, onlyCoe, weight })
    }
  }
  const bad = checks.filter(c => !c.equal)
  console.log(`Craft of Exile check: ${checks.length - bad.length}/${checks.length} base x pool lists identical (mods and weights)`)
  for (const c of bad) console.log(`  ${c.base} [${c.category}] ${c.pool}: only game ${c.onlyGame.length} ${c.onlyGame.slice(0, 3).join(' ')} | only CoE ${c.onlyCoe.length} ${c.onlyCoe.slice(0, 3).join(' ')} | weight ${c.weight.length} ${c.weight.slice(0, 2).map(w => w.join(' ')).join(', ')}`)
}

// ---------- readable report: one file per category, one section per distinct affix list ----------
if (reportDir) {
  mkdirSync(reportDir, { recursive: true })
  const descs = read<{ variants: { text: string }[] }[]>('descs.json')
  const text = (id: string) => {
    const m = modDef.get(id)!
    return m.lines.map(l => (descs[l.desc]?.variants[0]?.text ?? '?').replace(/\{[^}]*\}/g, '#')).join(' / ') || m.stats.map(s => s.id).join(' + ')
  }
  const range = (id: string) => modDef.get(id)!.stats.map(s => (s.min === s.max ? `${s.min}` : `${s.min}–${s.max}`)).join(', ')
  const byCat = new Map<string, Base[]>()
  for (const b of bases) { if (!byCat.has(b.category)) byCat.set(b.category, []); byCat.get(b.category)!.push(b) }
  const index: string[] = ['# Affix database (3.29, client.db)', '', 'Which explicit mods each base can roll: weight, level, tier on that base. Generated by `npm run import:affixes`.', '']
  for (const [cat, list] of byCat) {
    const file = cat.replace(/\./g, '-') + '.md'
    const out: string[] = [`# ${cat}`, '']
    const groups = new Map<string, Base[]>()
    for (const b of list) { const k = b.pool + '|' + JSON.stringify(b.influence ?? {}) + '|' + (b.rare === false); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(b) }
    for (const g of groups.values()) {
      const b = g[0]
      out.push(`## ${g.map(x => x.name).join(', ')}`, '', `Pool \`${b.pool}\`${b.rare === false ? ` — **not rollable as rare:** ${b.rareReason}` : ''}`, '')
      const lists: [string, string][] = [['Explicit', b.pool], ...Object.entries(b.influence ?? {}).map(([n, k]) => [n[0].toUpperCase() + n.slice(1), k] as [string, string])]
      for (const [title, key] of lists) {
        const entries = pools[key] ?? []
        const total = entries.reduce((s, e) => s + e.weight, 0)
        out.push(`### ${title} (${entries.length} mods)`, '', '| Side | Mod | Text | Values | Level | Tier | Weight | Share |', '|---|---|---|---|---|---|---|---|')
        for (const e of [...entries].sort((x, y) => modDef.get(x.mod)!.generation - modDef.get(y.mod)!.generation || text(x.mod).localeCompare(text(y.mod)) || (x.tier ?? 0) - (y.tier ?? 0))) {
          const m = modDef.get(e.mod)!
          out.push(`| ${m.generation === 1 ? 'P' : 'S'} | ${e.mod} | ${text(e.mod).replace(/\|/g, '/')} | ${range(e.mod)} | ${m.level} | ${e.tier}/${e.tierCount} | ${e.weight} | ${(100 * e.weight / total).toFixed(2)}% |`)
        }
        out.push('')
      }
    }
    writeFileSync(join(reportDir, file), out.join('\n'))
    index.push(`- [${cat}](${file}): ${list.length} bases`)
  }
  if (checks.length) {
    const bad = checks.filter(c => !c.equal)
    index.push('', `## Craft of Exile cross-check`, '', `${checks.length - bad.length}/${checks.length} base × pool lists identical (mods and weights).`, '')
    for (const c of bad) index.push(`- ${c.base} [${c.category}] ${c.pool}: only game ${c.onlyGame.join(' ') || '–'}; only CoE ${c.onlyCoe.join(' ') || '–'}; weights ${c.weight.map(w => w.join(' ')).join(', ') || '–'}`)
  }
  writeFileSync(join(reportDir, 'README.md'), index.join('\n'))
  console.log('report in', reportDir)
}
