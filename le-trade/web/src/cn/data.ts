// Translation helpers: the UI dictionary (./zh.ts), the game's item names (./names.json) and the
// stat templates that turn "#% increased maximum Life" into "生命上限提高 #%" (./statmap.json).
import namesJson from './names.json'
import statmapJson from './statmap.json'
import { BILINGUAL, ZH, ZH_PREFIX, ZH_RULES } from './zh'

const NAMES = namesJson as Record<string, string>
const STATMAP = statmapJson as Record<string, string>

const dictCache = new Map<string, string>()
const lineCache = new Map<string, string>()

/** True when the UI dictionary knows the string. */
export const known = (s: string): boolean => ZH[s] !== undefined

/** Translate one UI string; unknown strings come back unchanged. */
export function t(s: string): string {
  const hit = dictCache.get(s)
  if (hit !== undefined) return hit
  const out = ZH[s] === undefined ? s : ZH[s]
  dictCache.set(s, out)
  return out
}

/** The strings the player sees bilingual, 中文[ENGLISH]. */
export const bilingual = (s: string): boolean => BILINGUAL.has(s)

/* ------------------------------------------------------------------- item names */

/** A base type, unique name or currency name from the game data, in Chinese when it is known. */
export function cnName(s: string): string {
  const hit = NAMES[s]
  if (hit) return hit
  const trimmed = s.replace(/\s+$/, '')
  if (trimmed !== s) return NAMES[trimmed] ? NAMES[trimmed] + s.slice(trimmed.length) : s
  return s
}

const ROMAN = /^(I|II|III|IV|V|VI|VII|VIII|IX|X)$/
const shiftCache = new Map<string, string | null>()

/* ------------------------------------------------------------------中文 -> English */
// The search boxes take game names, and the server only knows the English ones. These two maps let a
// player type 法师之血 and still hit "Mageblood": one exact, one for substring narrowing.

let zhToEn: Map<string, string> | null = null
function reverse(): Map<string, string> {
  if (zhToEn) return zhToEn
  const m = new Map<string, string>()
  const put = (zh: string, en: string) => {
    // the English original wins when two entries share a translation ("MB" and "Mageblood")
    if (!m.has(zh) || en.length > m.get(zh)!.length) m.set(zh, en)
  }
  for (const [en, zh] of Object.entries(NAMES)) put(zh, en)
  // currencies and the other UI-only names live in the dictionary, not in the game's item table
  for (const [en, zh] of Object.entries(ZH)) if (!/[\u4e00-\u9fff]/.test(en) && /[A-Za-z]/.test(en)) put(zh, en)
  zhToEn = m
  return m
}

/** The English a Chinese game name stands for, or the input unchanged when it is not a name. */
export function enName(s: string): string {
  const q = s.trim()
  if (!q || !/[\u4e00-\u9fff]/.test(q)) return s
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

/** The English keywords behind a Chinese query, for a free-text search the server can match. */
export function enWords(s: string): string {
  return s
    .split(/\s+/)
    .filter(Boolean)
    .map(w => enName(w))
    .join(' ')
}

/** A magic item's type line ("Burning Brand of the Furnace"): the last word is the base type. */
function cnTypeLine(s: string): string | null {
  const m = /^(.*?)\s+([A-Z][\w'’ -]*)$/.exec(s)
  if (!m) return null
  const base = NAMES[m[2]]
  if (!base) return null
  return `${NAMES[m[1]] ?? m[1]} ${base}`
}

/** A name that arrived as one text node: an exact name, or a magic item's type line. */
export function cnItemLine(s: string): string | null {
  if (shiftCache.has(s)) return shiftCache.get(s)!
  let out: string | null = null
  if (NAMES[s]) out = NAMES[s]
  else if (s.length > 3 && !ROMAN.test(s) && /^[A-Z]/.test(s)) out = cnTypeLine(s)
  shiftCache.set(s, out)
  return out
}

/* --------------------------------------------------------------------- mod lines */

/** One mod line: "#% increased maximum Life" template, the numbers put back. */
export function cnMod(line: string): string | null {
  const hit = lineCache.get(line)
  if (hit !== undefined) return hit === '' ? null : hit
  const nums: string[] = []
  const shape = line.replace(/([-+]?\d+(?:\.\d+)?)/g, (_m, n: string) => {
    nums.push(n)
    return '#'
  })
  let tpl = STATMAP[shape]
  if (!tpl && STATMAP[line]) tpl = STATMAP[line]
  let out: string | null = null
  if (tpl) {
    let i = 0
    out = tpl.replace(/#/g, () => nums[i++] ?? '#')
  }
  lineCache.set(line, out ?? '')
  return out
}

/* ------------------------------------------------------------------- text nodes */

export interface Parts {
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
  if (core) {
    if (ZH[core] !== undefined) {
      zh = ZH[core]
      if (BILINGUAL.has(core)) en = core
    } else {
      for (const [re, repl] of ZH_RULES) {
        const m = re.exec(core)
        if (m && m[0] === core) { zh = core.replace(re, repl); break }
      }
      if (zh === null) {
        for (const [prefix, repl] of ZH_PREFIX) {
          if (!core.startsWith(prefix)) continue
          const rest = core.slice(prefix.length)
          // the tail of a prefixed line ("listed 2 hours ago") is usually another translatable line
          const sub = rest ? tParts(rest) : null
          zh = repl + (sub ? sub.zh : rest)
          break
        }
      }
      if (zh === null) zh = cnItemLine(core)
      if (zh === null) {
        zh = cnMod(core)
        if (zh !== null) { en = core; block = true }
      }
    }
  }
  if (zh === null) { lineCache.set(cacheKey, ''); return null }
  lineCache.set(cacheKey, [lead + zh + tail, en ?? '', block ? '1' : '0'].join('\u0001'))
  return { zh: lead + zh + tail, en, block }
}

/** Plain string form, used where only the Chinese matters. */
export function tText(raw: string): string | null {
  const p = tParts(raw)
  return p ? p.zh + (p.en ? `[${p.en.toUpperCase()}]` : '') : null
}
