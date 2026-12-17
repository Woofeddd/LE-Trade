// Takes chosen uniques (with every mod they can roll and those mods' stat descriptions), extra mods, anoints.json and
// ring-anoints.json (with their enchantment mods),
// mod-sources.json (essences, fossils, Temple, Breach, with their mods) from a fresh import-items run into server/src/data/items, and nothing else: the committed item data carries later fixes
// (import-affixes, unique corrections) that a full re-import would undo (CHANGELOG: "kein voller Neu-Import").
// Usage: LE_IMPORT_OUT=<tmp> npm run import:items -w server -- <crafter.jsonl> "<LocalExile>\data"
//        npx tsx scripts/merge-items.ts <tmp> --uniques "Lethal Pride,Thread of Hope" [--mods GrantedPassive] [--anoints] [--sources] [--classes Tincture]
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const fresh = args[0]
const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? (args[i + 1] ?? '').split(',').map(x => x.trim()).filter(Boolean) : [] }
if (!fresh || fresh.startsWith('--')) { console.error('usage: merge-items <fresh import folder> --uniques "A,B" [--mods X,Y] [--anoints] [--sources]'); process.exit(1) }
const OUT = join(here, '..', 'src', 'data', 'items')
type Row = Record<string, any>
const read = (dir: string, f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8'))
const write = (f: string, v: unknown) => writeFileSync(join(OUT, f), JSON.stringify(v))

const nm = new Map((read(fresh, 'mods.json') as Row[]).map(m => [m.id, m])), nd: Row[] = read(fresh, 'descs.json')
const nu: Row[] = read(fresh, 'uniques.json')
const mods: Row[] = read(OUT, 'mods.json'), descs: Row[] = read(OUT, 'descs.json'), uniques: Row[] = read(OUT, 'uniques.json')

const descKey = new Map(descs.map((d, i) => [JSON.stringify(d), i]))
const descOf = (i: number) => {
  const k = JSON.stringify(nd[i])
  if (!descKey.has(k)) { descs.push(nd[i]); descKey.set(k, descs.length - 1) }
  return descKey.get(k)!
}
const have = new Set(mods.map(m => m.id))
let added = 0
/** Adds a mod of the fresh run (its lines pointing at the committed descriptions); one already there stays as it is. */
const addMod = (id: string) => {
  if (have.has(id)) return
  const m = nm.get(id)
  if (!m) throw new Error(`mod ${id} is not in the fresh run`)
  mods.push({ ...m, lines: m.lines.map((l: Row) => ({ ...l, desc: l.desc === null || l.desc === undefined ? l.desc : descOf(l.desc) })) })
  have.add(id); added++
}
const idOf = (x: string | Row) => (typeof x === 'string' ? x : x.mod as string)

const names = opt('--uniques')
for (const name of names) {
  const rows = nu.filter(x => x.name === name) // one per base (Doryani's Delusion)
  if (!rows.length) throw new Error(`unique ${name} is not in the fresh run`)
  for (const u of rows) {
  const ids = [...u.implicits, ...u.mods].map(idOf)
    .concat((u.groups ?? []).flatMap((g: Row) => g.options.map((o: Row) => o.mod)), (u.variants ?? []).flatMap((v: Row) => v.mods.map(idOf)))
  ids.forEach(addMod)
  const at = uniques.findIndex(x => x.name === name && x.baseId === u.baseId)
  // The committed entry keeps its icon and drop weight (curated); the rest comes from the fresh run.
  const keep = at >= 0 ? { icon: uniques[at].icon, weight: uniques[at].weight } : {}
  if (at >= 0) uniques[at] = { ...u, ...keep }; else uniques.push(u)
  }
}
opt('--mods').forEach(addMod)
if (args.includes('--anoints')) {
  copyFileSync(join(fresh, 'anoints.json'), join(OUT, 'anoints.json'))
  const rings: Row[] = read(fresh, 'ring-anoints.json')
  rings.forEach(r => addMod(r.mod))
  write('ring-anoints.json', rings)
}
if (args.includes('--sources')) {
  const src: Row[] = read(fresh, 'mod-sources.json')
  src.forEach(s => Object.values(s.mods as Record<string, string[]>).flat().forEach(addMod))
  writeFileSync(join(OUT, 'mod-sources.json'), JSON.stringify(src))
}
// --classes Tincture: the bases of these item classes, with their pools, implicits and mods (bases the fresh run has
// replace the committed ones of the same id).
const classes = opt('--classes')
if (classes.length) {
  const fb: Row[] = read(fresh, 'bases.json').filter((b: Row) => classes.includes(b.class))
  const fp: Record<string, Row[]> = read(fresh, 'pools.json')
  const bases: Row[] = read(OUT, 'bases.json'), pools: Record<string, Row[]> = read(OUT, 'pools.json')
  for (const b of fb) {
    b.implicits.forEach(addMod)
    pools[b.pool] = fp[b.pool]!
    fp[b.pool]!.forEach(e => addMod(e.mod))
    const at = bases.findIndex(x => x.id === b.id)
    if (at >= 0) bases[at] = b; else bases.push(b)
  }
  write('bases.json', bases); write('pools.json', pools)
}
write('mods.json', mods); write('descs.json', descs); write('uniques.json', uniques)
console.log(`merged ${names.length} uniques, ${added} new mods, descs ${descs.length}${args.includes('--anoints') ? ', anoints.json' : ''}${args.includes('--sources') ? ', mod-sources.json' : ''}`)
