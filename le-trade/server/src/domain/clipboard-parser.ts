// PLAN-OVERLAY.md phase 1: the game's item text (Ctrl+C, or Ctrl+Alt+C with mod names, tiers and ranges) back into what
// LE.trade knows: the base and every mod by its catalog id with its rolled values (a GameItem, so game-item.ts builds the
// same Item a generated or Merchant Tab item is), or a gem / currency / map. Lines nothing matches are reported, not
// guessed. Our own code: the layout is the game's tooltip text, the data our 3.29 catalog.
import { affixRules, baseByName, catalogBases, catalogMods, effectOf, pools, renderMod, uniqueByName, withEffect, type CatalogBase, type CatalogMod } from './catalog.ts'
import type { GameItem, GameMod } from './game-item.ts'

export type Section = 'implicit' | 'explicit' | 'enchant'
/** One mod as the text shows it: its lines and, in the advanced text, its header ("{ Prefix Modifier "Hale" (Tier: 7) }"). */
export interface TextGroup {
  section: Section
  kind?: 'prefix' | 'suffix' | 'unique'
  name?: string; tier?: number
  crafted?: boolean; fractured?: boolean
  lines: string[]
}
export interface ParsedText {
  itemClass?: string
  rarity: string
  name?: string
  typeLine: string
  /** Ctrl+Alt+C: mod headers with names and tiers. */
  advanced: boolean
  ilvl: number; quality: number
  sockets: string[]
  corrupted: boolean; mirrored: boolean; split: boolean; identified: boolean; fractured: boolean; synthesised: boolean
  influences: string[]
  stack?: { size: number; max: number }
  gemLevel?: number
  mapTier?: number
  note?: string
  groups: TextGroup[]
  /** Every line of the mod sections, for the map mod warnings. */
  modLines: string[]
}

const SEP = /^-{8,}$/
const INFLUENCE_FLAG: Record<string, string> = {
  'Shaper Item': 'shaper', 'Elder Item': 'elder', 'Crusader Item': 'crusader', 'Redeemer Item': 'redeemer', 'Hunter Item': 'hunter', 'Warlord Item': 'warlord',
}
const MARK = /\s\((implicit|enchant|crafted|fractured|scourge)\)$/

/** "+82(80-89) to maximum Life" -> "+82 to maximum Life" (the advanced text's roll ranges). */
const stripRanges = (s: string) => s.replace(/\((?:-?\d+(?:\.\d+)?)-(?:-?\d+(?:\.\d+)?)\)/g, '').replace(/\s+— Unscalable Value$/, '')

function header(line: string): Omit<TextGroup, 'lines' | 'section'> & { section?: Section } | null {
  const m = /^\{ (.+) \}$/.exec(line)
  if (!m) return null
  const h = m[1].split(' — ')[0]
  const name = /"([^"]+)"/.exec(h)?.[1]
  const tier = /\((?:Tier|Rank): (\d+)\)/.exec(h)?.[1]
  return {
    section: /Enchant/i.test(h) ? 'enchant' : /Implicit/.test(h) ? 'implicit' : 'explicit',
    kind: /Prefix/.test(h) ? 'prefix' : /Suffix/.test(h) ? 'suffix' : /Unique/.test(h) ? 'unique' : undefined,
    ...(name ? { name } : {}), ...(tier ? { tier: Number(tier) } : {}),
    ...(/Crafted/.test(h) ? { crafted: true } : {}), ...(/Fractured/.test(h) ? { fractured: true } : {}),
  }
}

const isFlag = (l: string) => l === 'Corrupted' || l === 'Mirrored' || l === 'Split' || l === 'Unidentified' || l === 'Fractured Item'
  || l === 'Synthesised Item' || l in INFLUENCE_FLAG || l === 'Searing Exarch Item' || l === 'Eater of Worlds Item' || l === 'Unmodifiable'
function setFlag(out: ParsedText, l: string) {
  if (l === 'Corrupted') out.corrupted = true
  else if (l === 'Mirrored') out.mirrored = true
  else if (l === 'Split') out.split = true
  else if (l === 'Unidentified') out.identified = false
  else if (l === 'Fractured Item') out.fractured = true
  else if (l === 'Synthesised Item') out.synthesised = true
  else if (INFLUENCE_FLAG[l]) out.influences.push(INFLUENCE_FLAG[l])
}

export function parseItemText(raw: string): ParsedText | null {
  const lines = raw.replace(/\r/g, '').split('\n').map(l => l.trim())
  const blocks: string[][] = [[]]
  for (const l of lines) { if (SEP.test(l)) blocks.push([]); else if (l) blocks[blocks.length - 1].push(l) }
  const head = blocks[0]
  let i = 0
  const itemClass = head[i]?.startsWith('Item Class: ') ? head[i++].slice(12) : undefined
  if (!head[i]?.startsWith('Rarity: ')) return null
  const rarity = head[i++].slice(8)
  const rest = head.slice(i)
  const out: ParsedText = {
    ...(itemClass ? { itemClass } : {}), rarity, typeLine: rest[rest.length - 1] ?? '', ...(rest.length > 1 ? { name: rest[0] } : {}),
    advanced: false, ilvl: 0, quality: 0, sockets: [], corrupted: false, mirrored: false, split: false, identified: true,
    fractured: false, synthesised: false, influences: [], groups: [], modLines: [],
  }
  let afterIlvl = false
  for (const b of blocks.slice(1)) {
    if (!b.length) continue
    const first = b[0]
    if (first === 'Requirements:') continue
    if (first.startsWith('Sockets: ')) { out.sockets = first.slice(9).trim().split(' ').map(g => g.replace(/-/g, '')); continue }
    if (first.startsWith('Item Level: ')) { out.ilvl = Number(first.slice(12)) || 0; afterIlvl = true; continue }
    if (first.startsWith('Note: ')) { out.note = first.slice(6); continue }
    if (first.startsWith('Stack Size: ')) { const [s, m] = first.slice(12).replace(/[,.\s]/g, '').split('/').map(Number); out.stack = { size: s || 1, max: m || 1 }; continue }
    // Single-line flags at the end of the text.
    if (b.every(isFlag)) { for (const l of b) setFlag(out, l); continue }
    // Properties (before the item level): quality, gem level, map tier.
    if (!afterIlvl || b.every(l => /^[A-Z][A-Za-z ]+: /.test(l) && !MARK.test(l))) {
      for (const l of b) {
        const q = /^Quality(?: \([^)]*\))?: \+?(\d+)%/.exec(l); if (q) out.quality = Number(q[1])
        const lv = /^Level: (\d+)/.exec(l); if (lv && out.rarity === 'Gem') out.gemLevel = Number(lv[1])
        const mt = /^Map Tier: (\d+)/.exec(l); if (mt) out.mapTier = Number(mt[1])
      }
      if (!afterIlvl) continue
    }
    // Mod sections.
    let cur: TextGroup | null = null
    for (const l of b) {
      const h = header(l)
      if (h) { out.advanced = true; cur = { section: h.section ?? 'explicit', ...h, lines: [] }; out.groups.push(cur); continue }
      if (/^\(.*\)$/.test(l)) continue // reminder text
      // Flags can share the last mod block (the game puts "Searing Exarch Item" right under the mods).
      if (isFlag(l)) { setFlag(out, l); continue }
      const mark = MARK.exec(l)?.[1]
      const text = stripRanges(l.replace(MARK, ''))
      out.modLines.push(text)
      // An unmarked line under an advanced header belongs to the header's section: some copies drop " (implicit)".
      const section: Section = mark === 'implicit' ? 'implicit' : mark === 'enchant' ? 'enchant' : !mark && cur && out.advanced ? cur.section : 'explicit'
      if (cur && cur.section === section && (out.advanced || !!cur.crafted === (mark === 'crafted') && !!cur.fractured === (mark === 'fractured'))) { cur.lines.push(text); continue }
      // Plain text: consecutive lines of one section and mark form one group (a hybrid mod's lines can be in it).
      cur = { section, lines: [text], ...(mark === 'crafted' ? { crafted: true } : {}), ...(mark === 'fractured' ? { fractured: true } : {}) }
      out.groups.push(cur)
    }
  }
  return out
}

// ---------- base ----------
const basesByLength = catalogBases.slice().sort((a, b) => b.name.length - a.name.length)
/** The base of an item: its type line, or for a magic item the longest base name in its name. */
export function findBase(p: ParsedText): CatalogBase | undefined {
  const type = p.typeLine.replace(/^(Superior|Synthesised) /, '').replace(/^Synthesised /, '')
  const exact = baseByName.get(type)
  if (exact) return exact
  if (p.rarity === 'Magic' || p.rarity === 'Normal') return basesByLength.find(b => type.includes(b.name))
  return undefined
}

// ---------- mods ----------
const NUM = /-?\d+(?:\.\d+)?/g
export const tmpl = (s: string) => s.replace(NUM, '#').toLowerCase()
const nums = (s: string) => (s.match(NUM) ?? []).map(Number)

interface Fit { def: CatalogMod; values: number[]; err: number; covered: number[] }

/** Rendered lines of a mod at its lowest, middle and highest roll: their templates (a variant can change the text). */
const templateCache = new Map<string, Set<string>>()
function templatesOf(def: CatalogMod): Set<string> {
  let t = templateCache.get(def.id)
  if (!t) {
    t = new Set()
    for (const pick of [(s: CatalogMod['stats'][number]) => s.min, (s: CatalogMod['stats'][number]) => s.max, (s: CatalogMod['stats'][number]) => Math.round((s.min + s.max) / 2)])
      for (const l of renderMod(def, def.stats.map(pick))) t.add(tmpl(l.text))
    templateCache.set(def.id, t)
  }
  return t
}

/** How far the mod rendered with `values` is from `targets` (indexes into lines): the numbers' differences, a big
 *  penalty per rendered line without a matching target. */
function distance(def: CatalogMod, values: number[], lines: string[], targets: number[], effect: number): { err: number; covered: number[] } {
  const rendered = renderMod(def, withEffect(values, effect))
  const free = new Set(targets)
  const covered: number[] = []
  let err = rendered.length ? 0 : 1000 // at 0 a mod shows nothing: no match
  for (const r of rendered) {
    const t = tmpl(r.text)
    let best = -1, bestErr = Infinity
    for (const k of free) {
      if (tmpl(lines[k]) !== t) continue
      const a = nums(r.text), b = nums(lines[k])
      const e = a.reduce((s, v, j) => s + Math.abs(v - (b[j] ?? 0)) / Math.max(1, Math.abs(b[j] ?? 0)), 0)
      if (e < bestErr) { bestErr = e; best = k }
    }
    if (best < 0) err += 1000
    else { err += bestErr; free.delete(best); covered.push(best) }
  }
  return { err, covered }
}

/** The values of `def` that render closest to the target lines: per stat a scan of its range (coarse, then fine), twice. */
export function fit(def: CatalogMod, lines: string[], targets: number[], effect = 0): Fit {
  const values = def.stats.map(s => Math.round((s.min + s.max) / 2))
  let cur = distance(def, values, lines, targets, effect)
  for (let pass = 0; pass < 2 && cur.err > 0; pass++) {
    for (let s = 0; s < def.stats.length && cur.err > 0; s++) {
      const { min, max } = def.stats[s]
      const lo = Math.min(min, max), hi = Math.max(min, max)
      const step = Math.max(1, Math.ceil((hi - lo) / 300))
      const tryAt = (v: number) => {
        const vals = values.slice(); vals[s] = v
        const d = distance(def, vals, lines, targets, effect)
        if (d.err < cur.err) { cur = d; values[s] = v }
      }
      for (let v = lo; v <= hi; v += step) tryAt(v)
      if (step > 1) { const c = values[s]; for (let v = Math.max(lo, c - step); v <= Math.min(hi, c + step); v++) tryAt(v) }
    }
  }
  return { def, values, err: cur.err, covered: cur.covered }
}

const poolMods = (key: string | undefined) => (key ? (pools[key] ?? []).map(e => catalogMods.get(e.mod)).filter((d): d is CatalogMod => !!d) : [])

/** The mods an item of this base (or unique) can carry in a section. */
function candidates(base: CatalogBase | undefined, section: Section, unique: string | undefined): CatalogMod[] {
  const out = new Map<string, CatalogMod>()
  const add = (list: (CatalogMod | undefined)[]) => { for (const d of list) if (d && !out.has(d.id)) out.set(d.id, d) }
  const u = unique ? uniqueByName.get(unique.replace(/^Foulborn /, '')) : undefined
  if (u) {
    if (section === 'implicit') add(u.implicits.map(m => catalogMods.get(m.mod)))
    if (section === 'explicit') {
      add(u.mods.map(m => catalogMods.get(m.mod)))
      add((u.groups ?? []).flatMap(g => g.options.map(o => catalogMods.get(o.mod))))
      add((u.foulborn ?? []).map(id => catalogMods.get(id)))
    }
  }
  if (base) {
    if (section === 'implicit') { add(base.implicits.map(id => catalogMods.get(id))); add(poolMods(base.corrupted)); add(poolMods(base.eldritch)); add(poolMods(base.synth)) }
    if (section === 'explicit' && !u) { add(poolMods(base.pool)); for (const k of Object.values(base.influence ?? {})) add(poolMods(k)); add(poolMods(base.crafted)) }
    if (section === 'explicit' && u) add(poolMods(base.crafted))
    if (section === 'enchant') { add((base.enchants ?? []).map(id => catalogMods.get(id))); add(poolMods(base.enchant)); add(poolMods(base.rune)) }
  }
  return [...out.values()]
}

/** Every catalog mod by its rendered templates: the fallback for mods outside the base's pools (Recombinator specials,
 *  fossil-only mods, older mods on legacy items). Built on first use. */
let globalIndex: Map<string, CatalogMod[]> | undefined
function anyMod(lines: string[], targets: number[], name: string | undefined, section: Section): CatalogMod[] {
  if (!globalIndex) {
    globalIndex = new Map()
    for (const d of catalogMods.values()) for (const t of templatesOf(d)) { let l = globalIndex.get(t); if (!l) globalIndex.set(t, l = []); l.push(d) }
  }
  const out = new Set<CatalogMod>()
  for (const k of targets) for (const d of globalIndex.get(tmpl(lines[k])) ?? []) if (!name || d.name === name) out.add(d)
  // Implicit lines: implicit mods (generation 3) before a bench craft with the same text.
  const implicit = [...out].filter(d => d.generation === 3)
  return section === 'implicit' && implicit.length ? implicit : [...out]
}

export interface MatchedMod { group: number; mod: GameMod; def: CatalogMod; fractured: boolean; exact: boolean; covered: number[] }
export interface MatchResult { mods: MatchedMod[]; unmatched: string[] }

/** Every mod group of the text as a catalog mod with values. Advanced text: one mod per header. Plain text: lines are
 *  taken greedily, a mod with several lines (hybrids) where all of them are there. */
export function matchMods(p: ParsedText, base: CatalogBase | undefined): MatchResult {
  const unique = p.rarity === 'Unique' ? p.name : undefined
  const mods: MatchedMod[] = []
  const unmatched: string[] = []
  const bySection = new Map<Section, CatalogMod[]>()
  const cands = (s: Section) => { let c = bySection.get(s); if (!c) bySection.set(s, c = candidates(base, s, unique)); return c }

  // Simplex Amulet, Helical Ring ...: the text shows a mod's roll with the base's mod effect.
  const rules = affixRules(p.rarity === 'Rare' || p.rarity === 'Magic' ? base?.implicits ?? [] : [])
  const effectFor = (d: CatalogMod) => effectOf(rules, d.generation === 1 ? 'prefix' : d.generation === 2 ? 'suffix' : 'implicit')

  /** Two mods with the same stat show as one line (179% + a hybrid's 79% = "258% increased Physical Damage"): the two
   *  highest mods that add up to line k, the second one with its other lines. Only for a line no single mod explains. */
  const split = (defs: CatalogMod[], lines: string[], free: number[], k: number): Fit[] | null => {
    const shown = nums(lines[k]), t = tmpl(lines[k])
    if (shown.length !== 1) return null
    const parts = defs.flatMap(def => {
      const at = (pick: 'min' | 'max') => renderMod(def, withEffect(def.stats.map(s => s[pick]), effectFor(def))).find(l => tmpl(l.text) === t)
      const a = at('min'), b = at('max')
      return a && b ? [{ def, lo: Math.min(nums(a.text)[0], nums(b.text)[0]), hi: Math.max(nums(a.text)[0], nums(b.text)[0]), single: renderMod(def, def.stats.map(s => s.max)).length === 1 }] : []
    })
    if (parts.some(x => x.single && x.lo <= shown[0] && shown[0] <= x.hi)) return null
    const pairs = parts.filter(a => a.single).flatMap(a => parts.filter(b => !b.def.families.some(f => a.def.families.includes(f))
      && a.lo + b.lo <= shown[0] && shown[0] <= a.hi + b.hi).map(b => ({ a, b }))).sort((x, y) => y.a.def.level + y.b.def.level - x.a.def.level - x.b.def.level)
    for (const { a, b } of pairs) {
      const second = Math.max(b.lo, shown[0] - a.hi)
      const withPart = (v: number) => lines.map((l, i) => (i === k ? l.replace(NUM, String(v)) : l))
      const fa = fit(a.def, withPart(shown[0] - second), [k], effectFor(a.def)), fb = fit(b.def, withPart(second), free, effectFor(b.def))
      if (fa.err < 0.01 && fb.err < 0.01) return [fa, fb]
    }
    return null
  }

  const best = (defs: CatalogMod[], lines: string[], targets: number[]): Fit | null => {
    const want = new Set(targets.map(k => tmpl(lines[k])))
    let top: Fit | null = null, topScore = Infinity
    for (const def of defs) {
      const ts = templatesOf(def)
      if (![...ts].some(t => want.has(t))) continue
      const f = fit(def, lines, targets, effectFor(def))
      if (!f.covered.length) continue
      const score = f.err - f.covered.length * 0.1
      if (score < topScore) { top = f; topScore = score }
    }
    return top
  }

  p.groups.forEach((g, gi) => {
    const defs = cands(g.section).filter(d => !g.name || d.name === g.name)
      .filter(d => !g.kind || g.kind === 'unique' || (g.kind === 'prefix' ? d.generation === 1 : d.generation === 2))
    if (p.advanced && g.kind) {
      // One mod per header: all its lines.
      // By header name first; when that fits no exact roll, the base's other mods, then any mod (by name, then by text).
      const all = g.lines.map((_, k) => k)
      const side = (d: CatalogMod) => g.kind === 'unique' || (g.kind === 'prefix' ? d.generation === 1 : d.generation === 2)
      let f: Fit | null = null
      for (const pool of [() => defs, () => cands(g.section).filter(side), () => anyMod(g.lines, all, g.name, g.section), () => anyMod(g.lines, all, undefined, g.section)]) {
        const c = best(pool(), g.lines, all)
        if (c && c.err < 1000 && (!f || c.err < f.err)) f = c
        if (f && f.err < 0.01) break
      }
      if (!f) { unmatched.push(...g.lines); return }
      const left = g.lines.filter((_, k) => !f.covered.includes(k))
      unmatched.push(...left)
      mods.push({ group: gi, mod: { id: f.def.id, section: g.section, values: f.values }, def: f.def, fractured: !!g.fractured, exact: f.err < 0.01, covered: f.covered })
      return
    }
    const free = g.lines.map((_, k) => k)
    if (g.section === 'explicit' && !unique) for (const k of [...free]) {
      if (!free.includes(k)) continue
      for (const f of split(defs, g.lines, free, k) ?? []) {
        for (const c of f.covered) if (free.includes(c)) free.splice(free.indexOf(c), 1)
        mods.push({ group: gi, mod: { id: f.def.id, section: g.section, values: f.values }, def: f.def, fractured: !!g.fractured, exact: true, covered: f.covered })
      }
    }
    while (free.length) {
      let f = best(defs, g.lines, free)
      // An implicit outside the base's pools (Synthesis) at exactly this roll before a near miss from them.
      if (f && f.err >= 0.01 && g.section === 'implicit') { const any = best(anyMod(g.lines, [f.covered[0]], undefined, g.section), g.lines, free); if (any && any.err < 0.01) f = any }
      if (!f || f.err >= 1000) f = best(anyMod(g.lines, [free[0]], undefined, g.section), g.lines, free)
      if (!f || f.err >= 1000) { unmatched.push(g.lines[free.shift()!]); continue }
      for (const k of f.covered) free.splice(free.indexOf(k), 1)
      mods.push({ group: gi, mod: { id: f.def.id, section: g.section, values: f.values }, def: f.def, fractured: !!g.fractured, exact: f.err < 0.01, covered: f.covered })
    }
  })
  return { mods, unmatched }
}

/** The text as LE.trade's GameItem (equipment, jewels and flasks), or null when it is not one. */
export function toGameItem(p: ParsedText, base: CatalogBase | undefined, m: MatchResult): GameItem | null {
  if (!base) return null
  const rarity = ({ Normal: 'normal', Magic: 'magic', Rare: 'rare', Unique: 'unique' } as Record<string, GameItem['rarity']>)[p.rarity]
  if (!rarity) return null
  // Fractured mods first: game-item.ts fractures the first n explicits.
  const explicit = m.mods.filter(x => x.mod.section === 'explicit').sort((a, b) => Number(b.fractured) - Number(a.fractured))
  return {
    base: base.id, baseName: base.name, name: rarity === 'rare' || rarity === 'unique' ? p.name ?? null : null, rarity,
    ilvl: p.ilvl || 1, quality: p.quality, identified: p.identified, corrupted: p.corrupted, mirrored: p.mirrored, split: p.split,
    synthesised: p.synthesised || /^Synthesised /.test(p.typeLine), fractured: explicit.filter(x => x.fractured).length, stack: 1,
    influences: p.influences, sockets: p.sockets,
    mods: [...m.mods.filter(x => x.mod.section === 'enchant'), ...m.mods.filter(x => x.mod.section === 'implicit'), ...explicit].map(x => x.mod),
  }
}
