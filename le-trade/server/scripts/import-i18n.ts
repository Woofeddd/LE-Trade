// Builds a language's game names and mod templates for the web UI's i18n layer (web/src/i18n/<lang>.*.json)
// from Awakened PoE Trade's data folder, which has the same stats and items in English and in each language:
//   npx tsx scripts/import-i18n.ts <awakened-poe-trade>/renderer/public/data ru
// Mod templates use # for every number, the shape web/src/i18n/data.ts trMod() looks lines up by.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface Matcher { string: string; negate?: boolean; value?: number }
interface Stat { ref: string; matchers: Matcher[] }
interface Item { name: string; refName: string; namespace: string }

const [dataDir, lang] = process.argv.slice(2)
if (!dataDir || !lang) throw new Error('usage: import-i18n.ts <apt data dir> <lang>')

const lines = (file: string) => readFileSync(file, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l))
const stats = (file: string): Stat[] => lines(file).flatMap((l: Stat | { stats: Stat[] }) => ('stats' in l ? l.stats : [l]))

/** "+30 to Strength" and "+# to Strength" both become "# to Strength": the sign travels with the number. */
/** APT marks gem names with a zero-width space ("Supported by Level # \u200bFortify"); the game's lines have none. */
export const shape = (s: string) => s.replace(/\u200b/g, '').trim().replace(/[-+]?(?:\d+(?:\.\d+)?|#)/g, '#')

const byRef = (list: Stat[]) => {
  const m = new Map<string, Stat[]>()
  for (const s of list) m.set(s.ref, [...(m.get(s.ref) ?? []), s])
  return m
}
const en = byRef(stats(join(dataDir, 'en', 'stats.ndjson')))
const tr = byRef(stats(join(dataDir, lang, 'stats.ndjson')))

const statmap: Record<string, string> = {}
let skipped = 0
for (const [ref, enList] of en) {
  const trList = tr.get(ref)
  if (!trList) continue
  enList.forEach((e, i) => {
    const t = trList[i]
    if (!t || t.matchers.length !== e.matchers.length) return
    e.matchers.forEach((m, j) => {
      const key = shape(m.string)
      const val = shape(t.matchers[j].string)
      if (key.split('#').length !== val.split('#').length) { skipped++; return }
      statmap[key] ??= val
      // the game writes "Grants Level 20 Anger Skill", APT "Grants Level # Anger"
      if (/^Grants Level # /.test(key) && !key.endsWith(' Skill')) statmap[`${key} Skill`] ??= val
    })
  })
}

// Areas, beasts and mercenary builds are not items LE.trade lists.
const KEEP = new Set(['ITEM', 'UNIQUE', 'GEM', 'DIVINATION_CARD'])
const names: Record<string, string> = {}
for (const it of lines(join(dataDir, lang, 'items.ndjson')) as Item[]) {
  if (KEEP.has(it.namespace) && it.refName && it.name && it.name !== it.refName) names[it.refName] ??= it.name
}

const out = join(import.meta.dirname, '..', '..', 'web', 'src', 'i18n')
writeFileSync(join(out, `${lang}.statmap.json`), JSON.stringify(statmap))
writeFileSync(join(out, `${lang}.names.json`), JSON.stringify(names))
console.log(`${lang}: ${Object.keys(statmap).length} mod templates (${skipped} skipped, numbers did not line up), ${Object.keys(names).length} names`)
