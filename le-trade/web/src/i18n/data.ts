// Translation helpers over the loaded language pack (./pack.ts): the UI dictionary, the game's item names and the
// stat templates that turn "#% increased maximum Life" into "生命上限提高 #%". Without a pack (English) every
// helper gives its input back or null.
import { pack, type Pack } from './pack'
import statmapExtra from './zh.statmap-extra.json'

const EMPTY: Record<string, string> = {}
const P = (): Pack | null => pack()
const NAMES_ = () => P()?.names ?? EMPTY
const STATMAP_ = () => P()?.statmap ?? EMPTY

// Some upstream zh.statmap entries still carry AutoTranslator markup around their placeholders,
// for example `<AT1>{{#}} 灵体数量上限`. Those tags are not game UI text: drop them before filling the numbers.
function cleanStatTemplate(template: string): string {
  return template.includes('{{') ? template.replace(/<[^>]+>/g, '').replace(/\{\{|\}\}/g, '') : template
}

// Stat shapes missing from the upstream display map. The Chinese wording follows the market stat
// dictionary in the bridge mod (trade-market-stats-zh.json), without its filter-only "(区域)" suffix.
const STATMAP_EXTRA: Record<string, string> = {
  '#% increased Physical Damage': '物理伤害提高 #%',
  '#% increased Rarity of Items found in this Area': '地图内的物品稀有度提高 #%',
  'Adds # to # Physical Damage': '该装备附加 # - # 基础物理伤害',
  'Adds # to # Physical Damage to Attacks': '攻击附加 # - # 基础物理伤害',
  'Adds # to # Cold Damage': '该装备附加 # - # 基础冰霜伤害',
  'Adds # to # Cold Damage to Attacks': '攻击附加 # - # 基础冰霜伤害',
  'Adds # to # Cold Damage to Spells': '法术附加 # - # 基础冰霜伤害',
  // Placeholder-only sample mods on the "Order a craft" preview form (no digits to fill yet).
  '+# to maximum Life': '+# 最大生命',
  '+#% to Fire Resistance': '+#% 火焰抗性',
  '+#% to Cold Resistance': '+#% 冰霜抗性',
  '+#% to Lightning Resistance': '+#% 闪电抗性',
  '+#% to Chaos Resistance': '+#% 混沌抗性',
  '+# to maximum Energy Shield': '+# 最大能量护盾',
  // Service mirror rotations: concrete mod lines from the Standard mirror pool that the upstream
  // shape/key map does not cover (all 848 Standard mirrors plus all 20 rotating templates were audited).
  ...(statmapExtra as Record<string, string>),
}

/** The UI dictionary, also by lower case: the page's wording changes case now and then ("Search listed items"). */
let lower: { from: Pack; map: Map<string, string> } | null = null
function uiKey(s: string): string | undefined {
  const p = P()
  if (!p) return undefined
  if (p.ui[s] !== undefined) return s
  if (lower?.from !== p) lower = { from: p, map: new Map(Object.keys(p.ui).map(k => [k.toLowerCase(), k])) }
  return lower.map.get(s.toLowerCase())
}

const dictCache = new Map<string, string>()
const lineCache = new Map<string, string>()

/** True when the UI dictionary knows the string. */
export const known = (s: string): boolean => uiKey(s) !== undefined

/** Translate one UI string; unknown strings come back unchanged. */
export function t(s: string): string {
  const hit = dictCache.get(s)
  if (hit !== undefined) return hit
  const k = uiKey(s)
  const out = k === undefined ? s : P()!.ui[k]
  dictCache.set(s, out)
  return out
}

/** The strings the player sees bilingual, 中文[ENGLISH]. */
export const bilingual = (s: string): boolean => { const k = uiKey(s); return k !== undefined && !!P()?.bilingual.has(k) }

/* ------------------------------------------------------------------- item names */

/** A base type, unique name or currency name from the game data, translated when it is known. */
export function trName(s: string): string {
  const NAMES = NAMES_()
  const hit = NAMES[s]
  if (hit) return hit
  const trimmed = s.replace(/\s+$/, '')
  if (trimmed !== s) return NAMES[trimmed] ? NAMES[trimmed] + s.slice(trimmed.length) : s
  return s
}

const ROMAN = /^(I|II|III|IV|V|VI|VII|VIII|IX|X)$/
const shiftCache = new Map<string, string | null>()

/* ------------------------------------------------------------ translated -> English */
// The search boxes take game names, and the server only knows the English ones. These two maps let a
// player type 法师之血 and still hit "Mageblood": one exact, one for substring narrowing.

let toEn: { from: Pack; map: Map<string, string> } | null = null
function reverse(): Map<string, string> {
  const p = P()
  if (!p) return new Map()
  if (toEn?.from === p) return toEn.map
  const m = new Map<string, string>()
  const put = (zh: string, en: string) => {
    // the English original wins when two entries share a translation ("MB" and "Mageblood")
    if (!m.has(zh) || en.length > m.get(zh)!.length) m.set(zh, en)
  }
  for (const [en, tr] of Object.entries(p.names)) put(tr.toLowerCase(), en)
  // currencies and the other UI-only names live in the dictionary, not in the game's item table
  for (const [en, tr] of Object.entries(p.ui)) if (!p.script.test(en) && /[A-Za-z]/.test(en)) put(tr.toLowerCase(), en)
  toEn = { from: p, map: m }
  return m
}

/** The English a translated game name stands for, or the input unchanged when it is not a name. */
export function enName(s: string): string {
  const q = s.trim().toLowerCase()
  const p = P()
  if (!q || !p || !p.script.test(q)) return s
  const hit = reverse().get(q)
  if (hit) return hit
  // a partial name: 法师 -> Mageblood, but only when it narrows to a single item
  const many: string[] = []
  for (const [zh, en] of reverse()) {
    if (!zh.includes(q)) continue
    many.push(en)
    if (many.length > 1) return s
  }
  return many.length === 1 ? many[0] : s
}

/** The English keywords behind a translated query, for a free-text search the server can match. */
export function enWords(s: string): string {
  // whole names first: Russian names have spaces ("Охотник за головами"), Chinese ones do not
  const whole = enName(s)
  if (whole !== s) return whole
  return s
    .split(/\s+/)
    .filter(Boolean)
    .map(w => enName(w))
    .join(' ')
}

/** A magic item's type line ("Burning Brand of the Furnace"): the last word is the base type. */
function trTypeLine(s: string): string | null {
  const NAMES = NAMES_()
  const m = /^(.*?)\s+([A-Z][\w'’ -]*)$/.exec(s)
  if (!m) return null
  const base = NAMES[m[2]]
  if (!base) return null
  return `${NAMES[m[1]] ?? m[1]} ${base}`
}

/** A name that arrived as one text node: an exact name, or a magic item's type line. */
export function trItemLine(s: string): string | null {
  if (!P()) return null
  if (shiftCache.has(s)) return shiftCache.get(s)!
  const NAMES = NAMES_()
  let out: string | null = null
  if (NAMES[s]) out = NAMES[s]
  else if (s.length > 3 && !ROMAN.test(s) && /^[A-Z]/.test(s)) out = trTypeLine(s)
  shiftCache.set(s, out)
  return out
}

/* --------------------------------------------------------------------- mod lines */

/** One mod line: "#% increased maximum Life" template, the numbers put back. */
export function trMod(line: string): string | null {
  if (!P()) return null
  const STATMAP = STATMAP_()
  const hit = lineCache.get(line)
  if (hit !== undefined) return hit === '' ? null : hit
  const nums: string[] = []
  const shape = line.replace(/([-+]?\d+(?:\.\d+)?)/g, (_m, n: string) => {
    nums.push(n)
    return '#'
  })
  let tpl = STATMAP[shape] ?? STATMAP_EXTRA[shape]
  if (!tpl && (STATMAP[line] || STATMAP_EXTRA[line])) tpl = STATMAP[line] ?? STATMAP_EXTRA[line]
  let out: string | null = null
  if (tpl) {
    tpl = cleanStatTemplate(tpl)
    let i = 0
    out = tpl.replace(/#/g, () => nums[i++] ?? '#')
  }
  lineCache.set(line, out ?? '')
  return out
}

/* ------------------------------------------------------------------- text nodes */

export interface Parts {
  /** The translated text (named for the first language this layer had). */
  zh: string
  en: string | null
  /** True for the long ones (mod lines): the English goes under the Chinese instead of beside it. */
  block: boolean
}

/**
 * Translate one text node, keeping the surrounding whitespace: the UI dictionary first, then the number
 * patterns, then prefixes, then item names and mod lines. `en` is set for the strings the player sees
 * bilingual, so they can be shown as 中文[ENGLISH]. Null when nothing matched.
 */
export function tParts(raw: string): Parts | null {
  const cacheKey = '\u0000' + raw
  const hit = lineCache.get(cacheKey)
  if (hit !== undefined) {
    if (hit === '') return null
    const [zh, en, block] = hit.split('\u0001')
    return { zh, en: en === undefined || en === '' ? null : en, block: block === '1' }
  }
  const lead = raw.match(/^\s*/)![0]
  const tail = raw.match(/\s*$/)![0]
  const core = raw.slice(lead.length, raw.length - tail.length)
  let zh: string | null = null
  let en: string | null = null
  let block = false
  const p = P()
  const key = core && p ? uiKey(core) : undefined
  if (core && p) {
    if (key !== undefined) {
      zh = p.ui[key]
      if (p.bilingual.has(key)) en = core
    } else {
      for (const [re, repl] of p.rules) {
        const m = re.exec(core)
        if (m && m[0] === core) { zh = core.replace(re, repl); break }
      }
      if (zh === null) {
        for (const [prefix, repl] of p.prefix) {
          if (!core.startsWith(prefix)) continue
          const rest = core.slice(prefix.length)
          // the tail of a prefixed line ("listed 2 hours ago") is usually another translatable line
          const sub = rest ? tParts(rest) : null
          zh = repl + (sub ? sub.zh : rest)
          break
        }
      }
      // Mod lines first: the generic item-name heuristic would otherwise split a line whose last
      // word happens to be an item base (e.g. "... increased Range" -> "...  山峦").
      if (zh === null) {
        zh = trMod(core)
        if (zh !== null) {
          // Bilingual packs show the English under a mod line; Chinese-only packs (empty bilingual set) do not.
          if (p.bilingual.size) { en = core; block = true }
        } else {
          zh = trItemLine(core)
        }
      }
    }
  }
  if (zh === null) { lineCache.set(cacheKey, ''); return null }
  lineCache.set(cacheKey, [lead + zh + tail, en ?? '', block ? '1' : '0'].join('\u0001'))
  return { zh: lead + zh + tail, en, block }
}

/** Plain string form, used where only the translation matters. */
export function tText(raw: string): string | null {
  const p = tParts(raw)
  return p ? p.zh + (p.en ? `[${p.en.toUpperCase()}]` : '') : null
}
