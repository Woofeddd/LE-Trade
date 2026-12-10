// Timeless jewels (src/data/items/timeless.json): what LocalExile needs to build a Legion jewel's alternate passives,
// read once from a LocalExile install's databases (read-only) so LE.trade prices them offline:
//  - client.db: AlternateTreeVersions, AlternatePassiveSkills, AlternatePassiveAdditions (the 3.29 client's tables),
//    PassiveSkills (node names, stats, kinds) and the ordinary passive graph (group positions, orbits) for the radius;
//  - world.db: timeless_jewels and timeless_jewel_conquerors (seed ranges, conquerors).
// Columns and rules as LocalExile reads them (TimelessJewelEngine.cs, PassiveTree.cs, GameDataCatalog.cs LoadTimeless).
//  - the client's passive_skill_stat_descriptions.txt and stat_descriptions.txt (le-trade/data-import, passive file
//    extracted read-only from the client pack, see CHANGELOG): the wording of every stat these passives use.
// Usage: npx tsx scripts/import-timeless.ts [LocalExile data folder] [folder with the two description files]
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../src/paths.ts'
import { parseDescriptions } from './stat-descriptions.ts'

const dir = process.argv[2] ?? 'C:/Games/LocalExile 3.29.0/LocalExile/data'
const client = new DatabaseSync(join(dir, 'client.db'), { readOnly: true })
const world = new DatabaseSync(join(dir, 'world.db'), { readOnly: true })
const all = (db: DatabaseSync, sql: string) => db.prepare(sql).all() as Record<string, any>[]
const ints = (s: unknown): number[] => (typeof s === 'string' && s ? JSON.parse(s) : [])

// Stat keys in these tables are 0-based Stats rows; the engine's keys are row + 1 (TimelessJewelEngine.cs).
const statIds = all(client, 'select _row, Id from Stats order by _row').map(r => r.Id as string)
const stat = (row: number) => statIds[row]

const versions = Object.fromEntries(all(client, 'select * from AlternateTreeVersions order by _row').filter(r => r._row > 0).map(r => [r._row, {
  replaceSmallAttribute: !!r.__col1, replaceSmallNormal: !!r.__col2, minAddSmallAttribute: r.__col3, maxAddSmallAttribute: r.__col4,
  minAddSmallNormal: r.__col5, maxAddSmallNormal: r.__col6, minAddNotable: r.__col7, maxAddNotable: r.__col8, notableWeight: r.__col9,
}]))
const skills = all(client, 'select * from AlternatePassiveSkills order by _row').map(r => ({
  id: r.Id, name: r.Name, version: r.AlternateTreeVersionsKey, types: ints(r.PassiveType), stats: ints(r.StatsKeys).map(stat),
  min: [r.Stat1Min, r.Stat2Min], max: [r.Stat1Max, r.Stat2Max], weight: r.SpawnWeight,
  conqueror: r.__col18, conquerorVersion: r.__col24, randomMin: r.RandomMin, randomMax: r.RandomMax,
}))
const additions = all(client, 'select * from AlternatePassiveAdditions order by _row').map(r => ({
  id: r.Id, version: r.AlternateTreeVersionsKey, types: ints(r.PassiveType), stats: ints(r.StatsKeys).map(stat),
  min: [r.Stat1Min, r.__col6], max: [r.Stat1Max, r.__col7], weight: r.SpawnWeight,
}))

// Node positions: the ordinary graph's groups and orbits (PassiveTree.cs LoadPositions).
const ORBIT_RADII = [0, 82, 162, 335, 493, 662, 846]
const ORBIT16 = [0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330]
const ORBIT40 = [0, 10, 20, 30, 40, 45, 50, 60, 70, 80, 90, 100, 110, 120, 130, 135, 140, 150, 160, 170, 180, 190, 200, 210, 220, 225, 230, 240, 250, 260, 270, 280, 290, 300, 310, 315, 320, 330, 340, 350]
const normal = all(client, "select _row, orbits from passive_graphs where graph = 'normal'")[0]
const orbits = ints(normal.orbits)
const groups = new Map(all(client, `select _row, x, y from passive_graph_groups where graph = ${normal._row}`).map(g => [g._row, g]))
const pos = new Map<number, [number, number]>()
for (const n of all(client, 'select grp, id, orbit, orbitIndex from passive_graph_group_nodes order by _row')) {
  const g = groups.get(n.grp)
  if (!g || n.id <= 0 || n.id > 65535 || n.orbit < 0 || n.orbit >= orbits.length || n.orbit >= ORBIT_RADII.length || orbits[n.orbit] <= 0) continue
  if (n.orbitIndex < 0 || n.orbitIndex >= orbits[n.orbit]) continue
  const slots = orbits[n.orbit]
  const angle = Math.PI / 180 * (slots === 16 ? ORBIT16[n.orbitIndex] : slots === 40 ? ORBIT40[n.orbitIndex] : 360 * n.orbitIndex / slots)
  if (!pos.has(n.id)) pos.set(n.id, [Math.round(g.x + Math.sin(angle) * ORBIT_RADII[n.orbit]), Math.round(g.y - Math.cos(angle) * ORBIT_RADII[n.orbit])])
}

// Nodes a timeless jewel may conquer, with the client's type (4 keystone, 3 notable, 1 one base attribute stat,
// 2 other small: TimelessJewelEngine.cs Eligible/Type), and the jewel sockets (where a jewel sits).
const ATTR = new Set([576, 579, 582]) // base strength / dexterity / intelligence, as engine keys (row + 1)
const nodes: Record<number, { name: string; type: number; stats: [string, number][]; x: number; y: number }> = {}
const sockets: Record<number, { x: number; y: number }> = {}
for (const r of all(client, 'select * from PassiveSkills order by _row')) {
  const id = r.PassiveSkillGraphId, p = pos.get(id)
  if (!p || id <= 0 || id > 65535) continue
  if (r.IsJewelSocket) { sockets[id] ??= { x: p[0], y: p[1] }; continue }
  const keys = ints(r.Stats).slice(0, 5)
  const ascendancy = r.AscendancyKey != null || (r.DescendancyKey ?? 0) > 0
  if (ascendancy || r.MasteryGroup != null || r.IsProxyPassive || r.IsExpansion || ints(r.Characters).length || !keys.length) continue
  const type = r.IsKeystone ? 4 : r.IsNotable ? 3 : keys.length === 1 && ATTR.has(keys[0] + 1) ? 1 : 2
  nodes[id] ??= { name: r.Name, type, stats: keys.map((k, i) => [stat(k), r[`Stat${i + 1}Value`] ?? 0]), x: p[0], y: p[1] }
}

const conquerors = all(world, 'select * from timeless_jewel_conquerors order by jewel, ord')
const jewels = all(world, 'select * from timeless_jewels where enabled = 1 order by name').map(j => ({
  name: j.name, version: j.tree_version, faction: j.faction, minSeed: j.min_seed, maxSeed: j.max_seed, displayMultiplier: j.display_multiplier,
  conquerors: conquerors.filter(c => c.jewel === j.name).map(c => ({ name: c.name, index: c.conqueror_index, version: c.version })),
}))

// Large radius 1500 x 6/5 (RadiusJewelCatalogue.EffectRadius): the timeless mods' local_jewel_effect_base_radius.
// Descriptions of the stats used here: the passive file's first (it wins), then the general one.
const descDir = process.argv[3] ?? join(DATA_DIR, '..', '..', '..', 'data-import')
const all_ = [...parseDescriptions(readFileSync(join(descDir, 'passive-skill-stat-descriptions.txt'), 'utf8')), ...parseDescriptions(readFileSync(join(descDir, 'stat-descriptions.txt'), 'utf8'))]
const used = new Set([...skills, ...additions].flatMap(s => s.stats as string[]))
for (const n of Object.values(nodes) as { stats: [string, number][] }[]) for (const [id] of n.stats) used.add(id)
const descs: typeof all_ = [], taken = new Set<string>()
for (const d of all_) if (d.stats.some(x => used.has(x) && !taken.has(x))) { descs.push(d); d.stats.forEach(x => taken.add(x)) }
console.log(`descriptions ${descs.length}, stats without one ${[...used].filter(x => !taken.has(x)).length}`)
const out = { source: dir, radius: 1800, jewels, versions, skills, additions, nodes, sockets, descs }
writeFileSync(join(DATA_DIR, 'items', 'timeless.json'), JSON.stringify(out))
console.log(`jewels ${jewels.length}, versions ${Object.keys(versions).length}, skills ${skills.length}, additions ${additions.length}, nodes ${Object.keys(nodes).length}, sockets ${Object.keys(sockets).length}`)
