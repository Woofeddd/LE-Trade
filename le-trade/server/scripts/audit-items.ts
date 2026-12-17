// Impossible-item audit: generates items through the real paths (generateItem, farmItem) and checks each against the
// affix DB (pools.json from client.db): mod in a pool the item can use, weight > 0, mod level <= ilvl, one mod per
// family, prefix/suffix caps, tier = pool tier, values inside the mod's ranges, base state (unique-only, drop level,
// influence/fracture/synthesis/eldritch exclusions). It checks the generator against the DB, not the DB against the game:
// that is import:affixes' Craft of Exile cross-check.
// Usage: npx tsx scripts/audit-items.ts [items=20000] [seed=1]
import { phaseTable } from '../src/domain/data.ts'
import { generateItem, recombinatorMods } from '../src/domain/generator.ts'
import { farmItem } from '../src/domain/farmers.ts'
import { affixRules, baseByName, catalogMods, modSources, pools } from '../src/domain/catalog.ts'
import { Rng } from '../src/domain/rng.ts'
import type { Item, Phase } from '../src/domain/types.ts'

const N = Number(process.argv[2] ?? 20000), seed = Number(process.argv[3] ?? 1)
const phases = phaseTable.phases as Phase[]
const problems = new Map<string, { n: number; examples: string[] }>()
const flag = (path: string, kind: string, ex: string) => {
  const k = `${path}: ${kind}`
  const p = problems.get(k) ?? { n: 0, examples: [] }
  p.n++; if (p.examples.length < 4) p.examples.push(ex)
  problems.set(k, p)
}
const entryIn = (key: string | undefined, mod: string) => (key ? pools[key]?.find(e => e.mod === mod) : undefined)

let items = 0, affixes = 0
function audit(path: string, it: Item) {
  if (it.rarity === 'unique' || it.rarity === 'gem' || !it.mods) return
  const base = baseByName.get(it.baseType)
  if (!base) { flag(path, 'unknown base', it.baseType); return }
  items++
  const tag = `${it.rarity} ${it.baseType} ilvl ${it.ilvl}`
  if (base.rare === false) flag(path, 'unique-only base as non-unique', tag)
  if (base.dropLevel > it.ilvl) flag(path, 'ilvl below base drop level', `${tag} (drop ${base.dropLevel})`)
  const infl = Object.keys(it.influences ?? {})
  for (const i of infl) if (!base.influence?.[i]) flag(path, 'influence the base cannot have', `${tag} ${i}`)
  if (infl.length > 2) flag(path, 'more than two influences', tag)
  if (infl.length && it.fractured) flag(path, 'influenced and fractured', tag)
  if (infl.length && it.synthesised) flag(path, 'influenced and synthesised', tag)
  if (infl.length && it.eldritch) flag(path, 'influenced and eldritch', tag)
  if (it.rarity !== 'rare' && (infl.length || it.fractured || it.synthesised || it.eldritch || it.veiled)) flag(path, `${it.rarity} with rare-only state`, tag)

  const keys = [base.pool, ...infl.map(i => base.influence?.[i]), ...(base.cluster?.themes.map(t => t.pool) ?? [])]
  const rules = affixRules(base.implicits)
  const jewel = base.category.startsWith('jewel')
  const side = jewel || base.category === 'accessory.trinket' ? 2 : it.rarity === 'magic' ? 1 : Infinity
  const cap = { prefix: Math.min(side, rules.prefixes), suffix: Math.min(side, rules.suffixes) }
  const count = { prefix: 0, suffix: 0 }, fams = new Map<number, string>()
  for (const m of it.mods) {
    if (m.kind === 'implicit') continue
    affixes++
    if (m.kind === 'prefix' || m.kind === 'suffix') count[m.kind]++
    if (m.veiled) continue
    const def = catalogMods.get(m.id)
    if (!def) { flag(path, 'mod not in mods.json', `${tag}: ${m.id}`); continue }
    const want = def.generation === 1 ? 'prefix' : def.generation === 2 ? 'suffix' : '?'
    if (want !== m.kind) flag(path, 'prefix/suffix mismatch', `${tag}: ${m.id} as ${m.kind}`)
    if (def.level > it.ilvl) flag(path, 'mod level above ilvl', `${tag}: ${m.id} (level ${def.level})`)
    for (const f of def.families) { if (fams.has(f)) flag(path, 'two mods of one family', `${tag}: ${fams.get(f)} + ${m.id}`); fams.set(f, m.id) }
    def.stats.forEach((s, i) => {
      const v = m.values[i]
      if (typeof v === 'number' && (v < Math.min(s.min, s.max) || v > Math.max(s.min, s.max))) flag(path, 'value outside mod range', `${tag}: ${m.id} ${s.id}=${v} not in ${s.min}..${s.max}`)
    })
    const e = m.crafted ? entryIn(base.crafted, m.id) : keys.map(k => entryIn(k, m.id)).find(Boolean)
    // Not in a spawn pool on purpose: Recombinator-only mods (recombinatorMods checks the class) and Delve fossil-only
    // mods farmers force on (items/extra-mods.json, chosen per category in farmers.json), and the mods of essences,
    // fossils, the Temple and Breach (items/mod-sources.json).
    const special = recombinatorMods(base, it.category).some(r => r.id === m.id) || /Delve/.test(m.id) || def.tags.includes('elevated')
      || modSources.some(s => (!s.bases || s.bases.includes(base.name)) && s.mods[it.category]?.includes(m.id))
    if (!e && special) continue
    if (!e) flag(path, m.crafted ? 'crafted mod not in the base bench pool' : 'mod not in any pool of the base', `${tag}: ${m.id}`)
    else {
      if (e.weight <= 0) flag(path, 'mod with weight 0 on this base', `${tag}: ${m.id}`)
      if (!m.crafted && e.tier && e.tier !== m.tier) flag(path, 'tier differs from pool tier', `${tag}: ${m.id} T${m.tier} vs T${e.tier}`)
    }
  }
  if (count.prefix > cap.prefix) flag(path, 'too many prefixes', `${tag}: ${count.prefix} > ${cap.prefix}`)
  if (count.suffix > cap.suffix) flag(path, 'too many suffixes', `${tag}: ${count.suffix} > ${cap.suffix}`)
  if (it.rarity === 'magic' && count.prefix + count.suffix === 0) flag(path, 'magic without affix', tag)
  if (it.rarity === 'normal' && count.prefix + count.suffix > 0) flag(path, 'normal with affixes', tag)
  if (it.mods.filter(m => m.fractured).length > 1) flag(path, 'more than one fractured mod', tag)
  if (it.mods.filter(m => m.crafted).length > 1 && !it.mods.some(m => /^(ItemGenerationCan|StashUnique)/.test(m.id))) flag(path, 'more than one crafted mod (no meta-craft)', tag)
}

const rng = new Rng(seed)
for (let i = 0; i < N; i++) {
  const phase = phases[i % phases.length]
  audit('generateItem', generateItem(rng, phase))
  if (i % 4 === 0) { const f = farmItem(rng, phase); if (f) audit(`farmItem/${f.farmer}`, f.item) }
}
console.log(`${items} items, ${affixes} affixes checked (seed ${seed})`)
if (problems.size) process.exitCode = 1; else console.log('no impossible items found')
for (const [k, p] of [...problems].sort((a, b) => b[1].n - a[1].n)) console.log(`\n${p.n}x ${k}\n  ${p.examples.join('\n  ')}`)
