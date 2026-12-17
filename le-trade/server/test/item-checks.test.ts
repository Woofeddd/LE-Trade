// The checks that keep broken items and prices off the market: every unique complete and as LocalExile has it, no unique
// price jumping from one day to the next, no impossible rare, and the rare pricing gates.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { phaseTable } from '../src/domain/data.ts'
import { baseByName, catalogMods, catalogUniques, type CatalogUnique } from '../src/domain/catalog.ts'
import { rollUnique } from '../src/domain/generator.ts'
import { dailyLimit, ninja, smoothedAt } from '../src/domain/ninja.ts'
import { Rng } from '../src/domain/rng.ts'
import { itemJson } from '../src/api/item-json.ts'

const worldDb = join(process.env.LE_LOCALEXILE_DIR ?? 'C:/Games/LocalExile 3.29.0/LocalExile', 'data', 'world.db')
const idOf = (m: string | { mod: string }) => (typeof m === 'string' ? m : m.mod)
const modIds = (u: CatalogUnique) => [...u.implicits, ...u.mods, ...(u.groups ?? []).flatMap(g => g.options), ...(u.variants ?? []).flatMap(v => v.mods)].map(idOf)
// No text of their own on purpose: Tabula Rasa has none, Dread Captain's Cutlass only its implicit; LocalExile itself
// makes the mods of That Which Was Taken and has none for Replica Paradoxica (league.ts keeps it off the market).
const BLANK = ['Tabula Rasa', "Dread Captain's Cutlass", 'That Which Was Taken', 'Replica Paradoxica']

test('every unique rolls all of its mods, each once', () => {
  const phase = phaseTable.phases.find(p => p.id === 'week4')!
  for (const u of catalogUniques) {
    for (const id of [...modIds(u), ...(u.foulborn ?? [])]) assert.ok(catalogMods.has(id), `${u.name}: unknown mod ${id}`)
    const picked = new Set((u.variants ?? []).flatMap(v => v.mods.map(idOf)))
    for (let seed = 1; seed <= 4; seed++) {
      const it = rollUnique(new Rng(seed), u, phase), mods = [...it.mods!, ...(it.enchants ?? [])]
      const fixed = u.mods.filter(m => !picked.has(m.mod)).length, grouped = (u.groups ?? []).reduce((n, g) => n + g.count, 0)
      const variant = u.variants?.map(v => v.mods.length)
      const ok = variant ? variant.some(n => mods.length === fixed + grouped + n) : mods.length >= fixed + grouped
      assert.ok(ok, `${u.name}: ${mods.length} mods rolled, ${fixed} fixed + ${grouped} random${variant ? ' + a variant' : ''} listed`)
      assert.ok(mods.some(m => m.lines.length) || BLANK.includes(u.name), `${u.name} shows no mod at all`)
    }
  }
})

test('uniques carry the mods LocalExile gives them', { skip: !existsSync(worldDb) && 'no LocalExile installed' }, async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(worldDb, { readOnly: true })
  const rows = (sql: string) => db.prepare(sql).all() as { name: string; base_type: string; mod: string }[]
  const game = new Map<string, Set<string>>()
  const add = (k: string, mod: string) => { if (!game.has(k)) game.set(k, new Set()); game.get(k)!.add(mod) }
  for (const t of ['unique_item_mods', 'unique_item_roll_options', 'unique_item_variant_mods']) for (const r of rows(`SELECT name, base_type, mod FROM ${t}`)) add(`${r.name}|${r.base_type}`, r.mod)
  const jewels = new Set((db.prepare('SELECT name FROM timeless_jewels UNION SELECT name FROM radius_jewel_variants').all() as { name: string }[]).map(r => r.name))
  db.close()
  const wrong: string[] = []
  for (const u of catalogUniques) {
    const g = game.get(`${u.name}|${u.baseId}`)
    if (!g || jewels.has(u.name)) continue // a jewel's seed, conqueror or ring comes from its own table (import-items.ts)
    const own = new Set(modIds(u)), base = new Set(u.implicits.map(idOf))
    const missing = [...g].filter(m => !own.has(m)), extra = [...own].filter(m => !g.has(m) && !base.has(m))
    if (missing.length || extra.length) wrong.push(`${u.name}: missing [${missing}], not in LocalExile [${extra}]`)
  }
  assert.deepEqual(wrong, [], 'take them over with import-items.ts and merge-items.ts --uniques')
})

test('a unique shows its own picture, not its base\'s, also in an old listing', () => {
  // Stormblood: the game only has a sheet of flask layers; The Goddess Unleashed has no art in the game's unique stash
  // layout; the others really look like their base in the game.
  const own = new Set(['Stormblood', 'The Goddess Unleashed', "Emperor's Mastery", 'Oni-Goroshi', "Demigod's Triumph", 'Talisman of the Victor'])
  const wrong = catalogUniques.filter(u => !own.has(u.name) && u.icon === baseByName.get(u.base)?.icon).map(u => u.name)
  assert.deepEqual(wrong, [])
  const u = catalogUniques.find(x => x.name === "Death's Opus")!
  const item = { ...rollUnique(new Rng(1), u, phaseTable.phases[0]), icon: baseByName.get(u.base)!.icon }
  for (const name of [u.name, `Foulborn ${u.name}`]) assert.equal(itemJson({ ...item, name }, 'x').icon, u.icon)
})

test('no unique price jumps from one day to the next', () => {
  for (const u of ninja!.uniques) {
    let last: number | null = null
    for (let day = 0; day < u.prices.length; day++) {
      const p = smoothedAt(u.prices, day)
      if (p != null && last != null) assert.ok(Math.max(p / last, last / p) <= dailyLimit(day) + 1e-9, `${u.name} day ${day}: ${last}c -> ${p}c`)
      last = p
    }
  }
})

/** A check script has to end with exit code 0; its report is the message when it does not. */
const passes = (script: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL(`../scripts/${script}`, import.meta.url)), ...args], { encoding: 'utf8' })
  assert.equal(r.status, 0, `${script} ${args.join(' ')}\n${r.stdout.slice(-3000)}${r.stderr.slice(-1000)}`)
}
test('no impossible rare is generated', () => passes('audit-items.ts', '20000', '1'))
test('rare pricing gates hold', () => passes('check-rare-market.ts', '1000', '1'))
