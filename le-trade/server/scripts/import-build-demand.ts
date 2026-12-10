// Build demand (src/data/build-demand.json): how often real builds wear each explicit stat on a rare, per slot.
// Source: the pobarchives.com scrape of 3.29 Allflame builds (src/data/builds/pobarchives-allflame-3.29.json).
// A mod line's text ("+129 to maximum Life") becomes its trade template ("+# to maximum Life"), which names the trade
// stat ids (stats.json) that the catalog mods' lines carry; valuation-c2r.ts looks a mod's demand up by those ids.
// Weapons also per category (weapon.wand ...), and every table again per build archetype (minion|weapon.wand). ref per table: the mean top-3 share of the rares builds actually wear there (what a typical worn item scores).
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../src/paths.ts'
import { baseByName, catalogMods } from '../src/domain/catalog.ts'
import { ARCHETYPES, getModProfile } from '../src/domain/mod-profile.ts'
import { slotOf } from '../src/domain/generator.ts'

const src = join(DATA_DIR, 'builds', process.argv[2] ?? 'pobarchives-allflame-3.29.json')
const scrape = JSON.parse(readFileSync(src, 'utf8')) as { source: string; scrapedAt: string; builds: { skill: string | null; jewels?: { rarity: string; name: string }[]; items?: { slot: string | null; name: string; rarity: string; base: string; explicits?: string[]; crafts?: string[]; fracturedMods?: string[] }[] }[] }
const stats = JSON.parse(readFileSync(join(DATA_DIR, 'items', 'stats.json'), 'utf8')) as { id: string; entries: { id: string; text: string }[] }[]

// Template -> explicit trade stat ids. Both sides normalised: numbers -> #, no sign before # (the trade site writes
// "+# to Total Mana Cost", PoB "-12"), reduced -> increased, " (Local)" dropped (the base decides which one rolls).
const norm = (t: string) => t.replace(/\d+(\.\d+)?/g, '#').replace(/[+-]#/g, '#').replace(' reduced ', ' increased ').replace(/ \(Local\)$/, '')
const byText = new Map<string, string[]>()
for (const e of stats.find(g => g.id === 'explicit')!.entries) byText.set(norm(e.text), [...(byText.get(norm(e.text)) ?? []), e.id])
const template = (line: string) => line.replace(/\d+(\.\d+)?/g, '#')
// PoB says "Global Critical Strike Chance" and "Has 1 Abyssal Socket" where the trade site has neither word form.
const idsOf = (line: string) => { const t = norm(line); return byText.get(t) ?? byText.get(t.replace('Global Critical Strike Chance', 'Critical Strike Chance')) ?? byText.get(t + 's') }

// Build archetype (rare-matrix.json offence archetypes): the main skill's gem tags decide Minion / Attack / Spell; within
// Attack (phys or ele) and Spell (crit or DoT), and for skills without tags, the build's rare mods decide by their
// archetype utility (mod profiles, chase mods x2.2 as in valuation-c2r.ts). Mods alone put most minion builds under
// spell (they wear +gem levels): 37 minion builds by mods, 275 with the gem tags.
const gemTags = new Map((JSON.parse(readFileSync(join(DATA_DIR, 'items', 'gems.json'), 'utf8')) as { name: string; tags?: string[] }[]).map(g => [g.name, g.tags ?? []]))
const modsByTrade = new Map<string, string[]>()
for (const m of catalogMods.values()) for (const l of m.lines) for (const t of l.trade) if (t) { const k = 'explicit' + t.slice(t.indexOf('.')); modsByTrade.set(k, [...(modsByTrade.get(k) ?? []), m.id]) }
const OFFENCE = ['physAttack', 'eleAttack', 'spellCrit', 'dotGem', 'minion'].map(id => ARCHETYPES.findIndex(a => a.id === id))
function archetypeOf(b: (typeof scrape.builds)[number]): string | null {
  const score = OFFENCE.map(() => 0)
  for (const it of b.items ?? []) if (it.rarity === 'RARE') for (const line of [...(it.explicits ?? []), ...(it.crafts ?? [])]) {
    const ids = idsOf(line) ?? []
    OFFENCE.forEach((a, k) => {
      let best = 0
      for (const id of ids) for (const mid of modsByTrade.get(id) ?? []) { const mp = getModProfile(mid); if (mp) best = Math.max(best, mp.vec[a] * (mp.primaryTier === 'chase' ? 2.2 : 1)) }
      score[k] += best
    })
  }
  const tags = gemTags.get(b.skill ?? '') ?? gemTags.get((b.skill ?? '').replace(/^Vaal /, '')) ?? []
  const allowed = tags.includes('Minion') ? ['minion'] : tags.includes('Attack') ? ['physAttack', 'eleAttack'] : tags.includes('Spell') ? ['spellCrit', 'dotGem'] : null
  if (allowed?.length === 1) return allowed[0]
  let pick: string | null = null, best = 0
  OFFENCE.forEach((a, k) => { if ((!allowed || allowed.includes(ARCHETYPES[a].id)) && score[k] > best) { pick = ARCHETYPES[a].id; best = score[k] } })
  return pick
}
const archCount: Record<string, number> = {}
// Uniques the builds wear (gear, swap and flask slots, jewels): builds wearing each, by archetype (Price Lab uniques tab).
const uniques: Record<string, { builds: number; archetypes: Record<string, number> }> = {}

const slots: Record<string, { items: number; stats: Record<string, number>; text: Record<string, string> }> = {}
// Worn rare bases per base category (armour.chest, accessory.ring, weapon.wand ...): how many builds' rares use each.
const bases: Record<string, Record<string, number>> = {}
const unmatched = new Map<string, number>()
const perItem: { slot: string; ids: Set<string> }[] = []
let builds = 0, rares = 0, lines = 0, matched = 0
for (const b of scrape.builds) {
  builds++
  const arch = archetypeOf(b)
  archCount[arch ?? 'none'] = (archCount[arch ?? 'none'] ?? 0) + 1
  for (const name of new Set([...(b.items ?? []), ...(b.jewels ?? [])].filter(it => it.rarity === 'UNIQUE').map(it => it.name))) {
    const u = (uniques[name] ??= { builds: 0, archetypes: {} })
    u.builds++
    u.archetypes[arch ?? 'none'] = (u.archetypes[arch ?? 'none'] ?? 0) + 1
  }
  for (const it of b.items ?? []) {
    // Swap weapons are gem levellers and leftovers (Neon 2026-12-07: Maloney's Mechanism sits in Weapon 2 Swap in every build).
    if (it.rarity !== 'RARE' || !it.explicits?.length || /Swap/.test(it.slot ?? '')) continue
    const base = baseByName.get(it.base)
    if (!base) continue
    const slot = slotOf(base.category)
    if (slot === 'flask' || slot === 'trinket') continue
    rares++
    const bc = (bases[base.category] ??= {})
    bc[it.base] = (bc[it.base] ?? 0) + 1
    const ids = new Set<string>(), text: Record<string, string> = {}
    for (const line of [...it.explicits, ...(it.crafts ?? []), ...(it.fracturedMods ?? [])]) {
      lines++
      const found = idsOf(line)
      if (!found) { unmatched.set(template(line), (unmatched.get(template(line)) ?? 0) + 1); continue }
      matched++
      for (const id of found) { ids.add(id); text[id] = template(line) }
    }
    // Weapons: once for all weapons and once for their category (a wand and an axe roll and are wanted for different mods).
    // ... and each of those again for the build's archetype ("minion|weapon.wand"): a minion build wants other mods.
    const plain = slot === 'weapon' ? [slot, base.category] : [slot]
    for (const key of arch ? [...plain, ...plain.map(k => `${arch}|${k}`)] : plain) {
      const s = (slots[key] ??= { items: 0, stats: {}, text: {} })
      s.items++
      Object.assign(s.text, text)
      for (const id of ids) s.stats[id] = (s.stats[id] ?? 0) + 1
      perItem.push({ slot: key, ids })
    }
  }
}

// Shares, and per slot the typical worn item's mean top-3 share.
const out: Record<string, { items: number; ref: number; stats: Record<string, { share: number; text: string }> }> = {}
// A table with fewer worn rares than this is dropped: the lookup falls back to the next wider one (valuation-c2r.ts buildKeysOf).
const MIN_ITEMS = 40
for (const [slot, s] of Object.entries(slots)) {
  if (s.items < MIN_ITEMS) continue
  const share = (id: string) => s.stats[id] / s.items
  const tops = perItem.filter(p => p.slot === slot).map(p => {
    const v = [...new Set([...p.ids].map(id => s.text[id]))].map(t => Math.max(...[...p.ids].filter(id => s.text[id] === t).map(share))).sort((a, b) => b - a).slice(0, 3)
    return v.length ? v.reduce((a, x) => a + x, 0) / 3 : 0
  })
  out[slot] = {
    items: s.items,
    ref: +(tops.reduce((a, x) => a + x, 0) / Math.max(1, tops.length)).toFixed(4),
    stats: Object.fromEntries(Object.keys(s.stats).sort((a, b) => s.stats[b] - s.stats[a]).map(id => [id, { share: +share(id).toFixed(4), text: s.text[id] }])),
  }
}
// Base shares per category with at least MIN_ITEMS worn rares (thinner categories keep the hand list, mod-profile.ts).
const baseOut: Record<string, { items: number; bases: Record<string, number> }> = {}
for (const [cat, m] of Object.entries(bases)) {
  const n = Object.values(m).reduce((a, x) => a + x, 0)
  if (n >= MIN_ITEMS) baseOut[cat] = { items: n, bases: Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).map(([b, k]) => [b, +(k / n).toFixed(4)])) }
}
writeFileSync(join(DATA_DIR, 'build-demand.json'), JSON.stringify({ source: scrape.source, scrapedAt: scrape.scrapedAt, builds, rares, archetypes: archCount, slots: out, bases: baseOut, uniques }, null, 1))
console.log('archetypes', archCount, 'uniques', Object.keys(uniques).length)
console.log(`builds ${builds}, rares ${rares}, mod lines ${lines}, matched ${(100 * matched / lines).toFixed(1)}%`)
for (const [slot, s] of Object.entries(out)) console.log(slot.padEnd(28), String(s.items).padStart(5), 'ref', s.ref.toFixed(3), Object.values(s.stats).slice(0, 3).map(x => `${x.text} ${(100 * x.share).toFixed(0)}%`).join(' | '))
console.log('top unmatched:', [...unmatched].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([t, n]) => `${n} ${t}`).join('\n  '))
