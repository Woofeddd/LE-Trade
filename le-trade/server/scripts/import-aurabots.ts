// Builds server/src/data/aurabots.json from real 3.29 Allflame builds in
// server/src/data/builds/pobarchives-allflame-3.29.json, verified LocalExile 3.29.3c
// passive graph/mastery/skill data (client.db read-only), and the offline poe.fashion
// MTX snapshot (server/src/data/poe-fashion.json).
// Never runs at runtime — offline build-time compilation only.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DATA_DIR } from '../src/paths.ts'
import { baseByName, catalogMods, uniqueByName } from '../src/domain/catalog.ts'
import { matchMods, type ParsedText, type TextGroup } from '../src/domain/clipboard-parser.ts'
import { rareNameKeys, type GiveSpec, type GiveSpecMod } from '../src/domain/item-spec.ts'

const CLIENT_DB = process.argv[2] ?? 'C:/Games/LocalExile 3.29.0/LocalExile/data/client.db'
const BUILDS_PATH = join(DATA_DIR, 'builds', 'pobarchives-allflame-3.29.json')
const FASHION_PATH = join(DATA_DIR, 'poe-fashion.json')
const OUT_PATH = join(DATA_DIR, 'aurabots.json')

// Aura bots are damage/defense/utility; link, curse and mf are the support bots (role = what the bot does).
export type BotRole = 'damage' | 'defense' | 'utility' | 'link' | 'curse' | 'mf'
export type BotStage = 'Mid maps' | 'Late maps' | 'Endgame'

interface RosterSpec {
  id: string
  name: string
  role: BotRole
  stage: BotStage
  level: number
  buildId: string
  baseClass: 'Scion' | 'Marauder' | 'Ranger' | 'Witch' | 'Duelist' | 'Templar' | 'Shadow'
  ascendancy: string
  ascendancyNodes: number[]
  /** Only LocalExile-active party-player ascendancy bonuses (for display & strength pricing). */
  ascendancyBonuses: { id: string; label: string; strengthWeight: number }[]
  fashionId: string
}

// Curated 3x3 player-to-player roster: every bot backed by a real >=60-node, <=36-gem
// 3.29 Allflame build (NO Luminary, NO The Hand of Phrecia, NO Supreme Ego / Sublime Vision).
// Ascendancy paths are verified 8/8-pt connected subgraphs in LocalExile 3.29.3c client.db.
const ROSTER: RosterSpec[] = [
  // ---- Damage ----
  {
    id: 'lyra', name: 'Lyra', role: 'damage', stage: 'Mid maps', level: 84,
    buildId: 'Wj9V8XVb', baseClass: 'Scion', ascendancy: 'Ascendant',
    // Champion (+15% AE) + Necromancer (+2% AS/CS per aura) + Path of the Witch
    ascendancyNodes: [607, 41996, 24798, 39598, 58029, 2521, 51782, 10099, 62162, 56722],
    ascendancyBonuses: [{ id: 'ascendant_necromancer', label: 'Ascendant Necromancer (+2% AS/CS per aura)', strengthWeight: 0.7 }],
    fashionId: 'q0weazpqnfhs9hk6uxgb95qa', // Frost Mage (10/10)
  },
  {
    id: 'orrin', name: 'Orrin', role: 'damage', stage: 'Late maps', level: 92,
    buildId: 'zFX6THne', baseClass: 'Templar', ascendancy: 'Inquisitor',
    ascendancyNodes: [10635, 39790, 57222, 32816, 662, 53884, 37486, 48214],
    ascendancyBonuses: [],
    fashionId: 'bmlx5g87lyrop0z6bzwahnqx', // Nivardens (9/9)
  },
  {
    id: 'caelen', name: 'Caelen', role: 'damage', stage: 'Endgame', level: 98,
    buildId: '7RHyqig9', baseClass: 'Templar', ascendancy: 'Inquisitor',
    ascendancyNodes: [10635, 39790, 57222, 32816, 662, 53884, 37486, 48214],
    ascendancyBonuses: [],
    fashionId: 'iarej39ercsgudhllmc50qu9', // Corrupted Divinity (10/10)
  },
  // ---- Defense ----
  {
    id: 'ashveil', name: 'Ashveil', role: 'defense', stage: 'Mid maps', level: 85,
    buildId: 'tK87Tfeb', baseClass: 'Templar', ascendancy: 'Guardian',
    // Radiant Faith + Unwavering Faith (+50% res eff & +5% AE; PDR/regen unimplemented & NOT counted in price) + Bastion of Hope + Time of Need
    ascendancyNodes: [37419, 42264, 20050, 64768, 32992, 39728, 32364, 55146],
    ascendancyBonuses: [{ id: 'radiant_faith', label: 'Radiant Faith (shared Armour & ES)', strengthWeight: 1.0 }],
    fashionId: 'kvntq46cqh307ecflfo4yw5i', // Paladin (13/13)
  },
  {
    id: 'vorn', name: 'Vorn', role: 'defense', stage: 'Late maps', level: 93,
    buildId: 'mbKyLwPd', baseClass: 'Duelist', ascendancy: 'Champion',
    // Inspirational (+30% AE, counted inside auraEffect!) + Fortitude (shared Fortification!) + Unstoppable Hero + Master of Metal
    ascendancyNodes: [25111, 11412, 60508, 31700, 35185, 33940, 41433, 13374],
    ascendancyBonuses: [{ id: 'fortitude', label: 'Fortitude (shared Fortification)', strengthWeight: 1.2 }],
    fashionId: 'kgr7jd8deei970fphu3uq6dz', // The Hallowed Harbinger (10/10)
  },
  {
    id: 'tamsin', name: 'Tamsin', role: 'defense', stage: 'Endgame', level: 99,
    buildId: 'pVNVeG3j', baseClass: 'Scion', ascendancy: 'Ascendant',
    // Champion (+15% AE) + Guardian (+25% MRE) + Path of the Duelist (matches build's Duelist start branch!)
    ascendancyNodes: [607, 41996, 24798, 39598, 22551, 41534, 15435, 30919, 17445, 63357],
    ascendancyBonuses: [],
    fashionId: 'y1dx1654za4hmm3hduixokdk', // The Silent March of Divinity (12/12)
  },
  // ---- Utility ----
  {
    id: 'kesh', name: 'Kesh', role: 'utility', stage: 'Mid maps', level: 84,
    buildId: 'jBE8RmwU', baseClass: 'Witch', ascendancy: 'Necromancer',
    // Commander of Darkness (+3% AS/CS per aura, +30% ele res, +30% dmg) + Plaguebringer + Essence Glutton + Mistress of Sacrifice
    ascendancyNodes: [5415, 36017, 60547, 11490, 18574, 3554, 18309, 48719],
    ascendancyBonuses: [{ id: 'commander_of_darkness', label: 'Commander of Darkness (+30% Res, +30% Dmg, +AS/CS)', strengthWeight: 1.2 }],
    fashionId: 't38gugipvsj9di0hwre4ni5t', // Eater Of Abyss (11/11)
  },
  {
    id: 'velka', name: 'Velka', role: 'utility', stage: 'Late maps', level: 92,
    buildId: 'Pc3XLUNE', baseClass: 'Witch', ascendancy: 'Occultist',
    ascendancyNodes: [32417, 27096, 43242, 47630, 48124, 37492, 17018, 31344],
    ascendancyBonuses: [],
    fashionId: 'mtz88dkhdryewvfxy64cqbu0', // The Dreamer (9/9)
  },
  {
    id: 'sefa', name: 'Sefa', role: 'utility', stage: 'Endgame', level: 100,
    buildId: 'NDqpKxXn', baseClass: 'Scion', ascendancy: 'Ascendant',
    // Champion (+15% AE) + Necromancer (+2% AS/CS per aura) + Path of the Witch
    ascendancyNodes: [607, 41996, 24798, 39598, 58029, 2521, 51782, 10099, 62162, 56722],
    ascendancyBonuses: [{ id: 'ascendant_necromancer', label: 'Ascendant Necromancer (+2% AS/CS per aura)', strengthWeight: 0.7 }],
    fashionId: 'h2jwua2q9jbuq6qpxnf53mxh', // Sorca (12/12)
  },
  // ---- Link (Luminary is allowed here only: its merc nodes do nothing on a bot, but the real 3.29 link
  // supports are Luminary builds; the link itself is LocalExile's LinkSkills.StartLink onto the renter) ----
  {
    id: 'brannoc', name: 'Brannoc', role: 'link', stage: 'Mid maps', level: 86,
    buildId: 'mf4kTDdR', baseClass: 'Scion', ascendancy: 'Luminary',
    // Noble Blood -> Oath of Fealty -> Golden Glory (link cast speed) + Loyal Bodyguard
    ascendancyNodes: [35877, 46479, 30675, 15900, 63954, 31517, 27123, 1564],
    ascendancyBonuses: [],
    fashionId: 'o3f1f4p0g2e2yb5m32l50znf', // Cinderborn
  },
  {
    id: 'aurelian', name: 'Aurelian', role: 'link', stage: 'Late maps', level: 93,
    buildId: 'cEBnjAMU', baseClass: 'Scion', ascendancy: 'Luminary',
    ascendancyNodes: [35877, 46479, 30675, 15900, 63954, 31517, 27123, 1564],
    ascendancyBonuses: [],
    fashionId: 'dv90zteo2q0y5zjjcd834dom', // The Final Bastion
  },
  {
    id: 'isolde', name: 'Isolde', role: 'link', stage: 'Endgame', level: 98,
    buildId: 'p7gnErYE', baseClass: 'Scion', ascendancy: 'Luminary',
    ascendancyNodes: [35877, 46479, 30675, 15900, 63954, 31517, 27123, 1564],
    ascendancyBonuses: [],
    fashionId: 'axbdzek4suvdshk54w4svxo2', // The Crimson Ascendant
  },
  // ---- Curse (Blasphemy curse auras, LocalExile EnemyDebuffs on the monsters around the bot) ----
  {
    id: 'morwen', name: 'Morwen', role: 'curse', stage: 'Mid maps', level: 86,
    buildId: 'RytJFLHB', baseClass: 'Witch', ascendancy: 'Occultist',
    // Profane Bloom + Unholy Authority + Void Beacon + Vile Bastion
    ascendancyNodes: [31984, 37127, 17018, 31344, 32417, 27096, 48124, 37492],
    ascendancyBonuses: [],
    fashionId: 'mcebv754fb5fsjoy7c66grtm', // Fallen Witch
  },
  {
    id: 'hexa', name: 'Hexa', role: 'curse', stage: 'Late maps', level: 93,
    buildId: 'HTiKBjEx', baseClass: 'Witch', ascendancy: 'Occultist',
    ascendancyNodes: [31984, 37127, 17018, 31344, 32417, 27096, 48124, 37492],
    ascendancyBonuses: [],
    fashionId: 'y3h14249z926w6vcogrfgg6t', // Unholy Priestess
  },
  {
    id: 'nyxara', name: 'Nyxara', role: 'curse', stage: 'Endgame', level: 98,
    buildId: 'DUfXe3TF', baseClass: 'Witch', ascendancy: 'Occultist',
    ascendancyNodes: [31984, 37127, 17018, 31344, 32417, 27096, 48124, 37492],
    ascendancyBonuses: [],
    fashionId: 'iu186wxbjwgtp9x8l2jjhaw4', // Hooded One
  },
  // ---- MF culler (its own Item Rarity / Quantity on the renter's rare and unique kills, if higher) ----
  {
    id: 'pell', name: 'Pell', role: 'mf', stage: 'Mid maps', level: 86,
    buildId: 'gnXiFMJq', baseClass: 'Witch', ascendancy: 'Occultist',
    ascendancyNodes: [31984, 37127, 17018, 31344, 32417, 27096, 48124, 37492],
    ascendancyBonuses: [],
    fashionId: 'pp2tx0kikxt7e0mqryqg6099', // Underworld Rat King
  },
  {
    id: 'corvin', name: 'Corvin', role: 'mf', stage: 'Late maps', level: 93,
    buildId: '8mYxcfW9', baseClass: 'Shadow', ascendancy: 'Assassin',
    // Shadowed Blood + Mistwalker + Assassination Style + Opportunistic
    ascendancyNodes: [51402, 29844, 43215, 28782, 6064, 46676, 9014, 19083],
    ascendancyBonuses: [],
    fashionId: 'xjr0do9hsnohlap951vnhosn', // Marksman of Darkness
  },
  {
    id: 'goldra', name: 'Goldra', role: 'mf', stage: 'Endgame', level: 98,
    buildId: 'c6RtQE4F', baseClass: 'Witch', ascendancy: 'Elementalist',
    // Shaper of Flames + Shaper of Storms + Shaper of Winter + Mastermind of Discord
    ascendancyNodes: [12738, 53123, 58998, 27038, 12475, 40810, 37114, 61259],
    ascendancyBonuses: [],
    fashionId: 'j7ztgzpitx9uaeusn3idk8kk', // Exotic Merchant
  },
]

const SHARED_AURA_NAME_TO_ID: Record<string, string> = {
  'purity of elements': 'PurityOfElements',
  'purity of fire': 'PurityOfFire',
  'purity of ice': 'PurityOfIce',
  'purity of lightning': 'PurityOfLightning',
  'clarity': 'Clarity',
  'vaal clarity': 'Clarity',
  'vitality': 'Vitality',
  'precision': 'Precision',
  'haste': 'Haste',
  'vaal haste': 'Haste',
  'determination': 'Determination',
  'grace': 'Grace',
  'vaal grace': 'Grace',
  'discipline': 'Discipline',
  'vaal discipline': 'Discipline',
  'anger': 'Anger',
  'hatred': 'Hatred',
  'wrath': 'Wrath',
  'zealotry': 'Zealotry',
  'malevolence': 'Malevolence',
  'envy': 'Envy',
}

const AURA_SUPPORTS = new Set([
  'generosity',
  'awakened generosity',
  'enlighten',
  'awakened enlighten',
  'empower',
  'awakened empower',
  'arrogance',
  'eclipse',
])

// Support-bot gems: link skills (LocalExile LinkSkills.Buffs ids) and curses (CurseCatalog ids, run as Blasphemy auras).
const LINK_NAME_TO_ID: Record<string, string> = {
  'flame link': 'FlameLink', 'destructive link': 'DestructiveLink', 'protective link': 'ProtectiveLink',
  'soul link': 'SoulLink', 'vampiric link': 'VampiricLink',
}
const CURSE_NAME_TO_ID: Record<string, string> = {
  'despair': 'Despair', 'temporal chains': 'TemporalChains', 'enfeeble': 'Enfeeble', 'punishment': 'Punishment',
  'conductivity': 'Conductivity', 'elemental weakness': 'ElementalWeakness', 'flammability': 'Flammability',
  'frostbite': 'Frostbite', 'vulnerability': 'Vulnerability',
}
const BLASPHEMY_SUPPORTS = new Set(['blasphemy', 'eldritch blasphemy', 'awakened blasphemy'])

const SUPPORT_GEM_NAME: Record<string, string> = {
  'blasphemy': 'Blasphemy Support',
  'eldritch blasphemy': 'Eldritch Blasphemy Support',
  'awakened blasphemy': 'Awakened Blasphemy Support',
  'generosity': 'Generosity Support',
  'awakened generosity': 'Awakened Generosity Support',
  'enlighten': 'Enlighten Support',
  'awakened enlighten': 'Awakened Enlighten Support',
  'empower': 'Empower Support',
  'awakened empower': 'Awakened Empower Support',
  'arrogance': 'Arrogance Support',
  'eclipse': 'Eclipse Support',
}

const CLASS_INT: Record<RosterSpec['baseClass'], number> = {
  Scion: 0, Marauder: 1, Ranger: 2, Witch: 3, Duelist: 4, Templar: 5, Shadow: 6,
}

const EQUIP_SLOT_MAP: Record<string, string> = {
  'Body Armour': 'BodyArmour',
  'Weapon 1': 'Weapon1',
  'Weapon 2': 'Offhand1',
  'Helmet': 'Helmet',
  'Amulet': 'Amulet',
  'Ring 1': 'Ring1',
  'Ring 2': 'Ring2',
  'Gloves': 'Gloves',
  'Boots': 'Boots',
  'Belt': 'Belt',
}

// Scion "Path of the <Class>" ascendancy node -> extra base class start (IntegerId).
const PATH_OF_CLASS: Record<number, number> = {
  56722: 3, // Path of the Witch
  54877: 5, // Path of the Templar
  63357: 4, // Path of the Duelist
  7618: 2,  // Path of the Ranger
  2921: 1,  // Path of the Marauder
  50422: 6, // Path of the Shadow
}

interface PobItem {
  slot: string | null
  name: string
  base: string
  rarity: string
  implicits: string[]
  explicits: string[]
  enchantments: string[]
  crafts: string[]
  fracturedMods: string[]
  quality: number | null
  itemLevel: number | null
  corrupted: boolean
  influences: string[]
  socketNodeId: number | null
}

interface PobGem {
  name: string
  level: number
  quality: number
  corrupted: boolean | null
  is_support: boolean
}

interface PobBuild {
  id: string
  title: string
  ascendancy: string
  skill: string
  dps?: string
  ehp?: string
  budget?: string
  price?: { chaos?: number; divineRate?: number }
  items: PobItem[]
  jewels: PobItem[]
  skills: { slot: string | null; gems: PobGem[] }[]
  tree: {
    nodes: number[]
    masteries?: Record<string, string[]>
    overrides?: Record<string, { name: string; stats: string[] }> | string
    clusterNodes?: { id: number; name: string; kind: string }[] | null
  }
}

interface FashionSnapshot {
  source: string
  fetchedAt: string
  combos: {
    id: string
    title: string
    author: string
    game: string
    theme: string
    url: string
    pieces: { slot: number; slotLabel: string; name: string; hash: number; recordId: number; mtxId: string }[]
  }[]
}

// ---------- client.db passive graph & mastery loader ----------

interface ClientPassive {
  graphId: number
  id: string
  name: string
  isMastery: boolean
  masteryGroup: number
  isJewelSocket: boolean
  pointsGranted: number
  stats: { statId: string; value: number }[]
}

function loadClientPassiveData(dbPath: string) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  const statNameByRow = new Map<number, string>()
  for (const r of db.prepare('SELECT _row, Id FROM Stats').all() as { _row: number; Id: string }[]) {
    statNameByRow.set(r._row, r.Id)
  }

  const passives = new Map<number, ClientPassive>()
  const notableByName = new Map<string, number>()
  const startNodeByClass = new Map<number, number>()

  for (const r of db.prepare(`
    SELECT PassiveSkillGraphId, Id, Name, Stats, Stat1Value, Stat2Value, Stat3Value, Stat4Value, Stat5Value,
           SkillPointsGranted, MasteryGroup, IsJewelSocket, Characters, IsAscendancyStartingNode, AscendancyKey
    FROM PassiveSkills
  `).all() as {
    PassiveSkillGraphId: number; Id: string; Name: string; Stats: string
    Stat1Value: number; Stat2Value: number; Stat3Value: number; Stat4Value: number; Stat5Value: number
    SkillPointsGranted: number; MasteryGroup: number | null; IsJewelSocket: number
    Characters: string; IsAscendancyStartingNode: number; AscendancyKey: number | null
  }[]) {
    const statRows = JSON.parse(r.Stats || '[]') as number[]
    const vals = [r.Stat1Value, r.Stat2Value, r.Stat3Value, r.Stat4Value, r.Stat5Value]
    const stats = statRows.map((row, idx) => ({ statId: statNameByRow.get(row) ?? '', value: vals[idx] ?? 0 }))
    const p: ClientPassive = {
      graphId: r.PassiveSkillGraphId,
      id: r.Id,
      name: r.Name,
      isMastery: r.MasteryGroup != null,
      masteryGroup: r.MasteryGroup ?? -1,
      isJewelSocket: Boolean(r.IsJewelSocket),
      pointsGranted: r.SkillPointsGranted ?? 0,
      stats,
    }
    passives.set(p.graphId, p)
    if (r.AscendancyKey == null && r.Name && !notableByName.has(r.Name.toLowerCase())) {
      notableByName.set(r.Name.toLowerCase(), r.PassiveSkillGraphId)
    }
    const chars = JSON.parse(r.Characters || '[]') as number[]
    if (chars.length === 1 && !r.IsAscendancyStartingNode && r.AscendancyKey == null) {
      // Characters table row -> IntegerId
      startNodeByClass.set(chars[0], r.PassiveSkillGraphId)
    }
  }

  // Map Characters._row -> IntegerId
  const classRowToInt = new Map<number, number>()
  for (const r of db.prepare('SELECT _row, IntegerId FROM Characters').all() as { _row: number; IntegerId: number }[]) {
    classRowToInt.set(r._row, r.IntegerId)
  }
  const startNodeByInt = new Map<number, number>()
  for (const [charRow, gid] of startNodeByClass) {
    const intId = classRowToInt.get(charRow)
    if (intId !== undefined) startNodeByInt.set(intId, gid)
  }

  // Normal passive graph undirected links
  const normalGraphRow = (db.prepare(`SELECT _row FROM passive_graphs WHERE graph = 'normal'`).get() as { _row: number })._row
  const links = new Map<number, Set<number>>()
  for (const r of db.prepare('SELECT id, adjacent FROM passive_graph_nodes WHERE graph = ?').all(normalGraphRow) as { id: number; adjacent: string }[]) {
    const adj = JSON.parse(r.adjacent || '[]') as number[]
    let set = links.get(r.id)
    if (!set) links.set(r.id, set = new Set())
    for (const o of adj) {
      set.add(o)
      let rev = links.get(o)
      if (!rev) links.set(o, rev = new Set())
      rev.add(r.id)
    }
  }

  // Mastery groups & effects
  const effectsByRow = new Map<number, { hash: number; id: string; stats: { statId: string; value: number }[] }>()
  for (const r of db.prepare('SELECT _row, Id, HASH16, Stats, Stat1Value, Stat2Value, Stat3Value FROM PassiveSkillMasteryEffects').all() as {
    _row: number; Id: string; HASH16: number; Stats: string; Stat1Value: number; Stat2Value: number; Stat3Value: number
  }[]) {
    const statRows = JSON.parse(r.Stats || '[]') as number[]
    const vals = [r.Stat1Value, r.Stat2Value, r.Stat3Value]
    effectsByRow.set(r._row, {
      hash: r.HASH16,
      id: r.Id,
      stats: statRows.map((sr, i) => ({ statId: statNameByRow.get(sr) ?? '', value: vals[i] ?? 0 })),
    })
  }
  const groupEffects = new Map<number, { hash: number; id: string; stats: { statId: string; value: number }[] }[]>()
  for (const r of db.prepare('SELECT _row, MasteryEffects FROM PassiveSkillMasteryGroups').all() as { _row: number; MasteryEffects: string }[]) {
    const rows = JSON.parse(r.MasteryEffects || '[]') as number[]
    groupEffects.set(r._row, rows.map(er => effectsByRow.get(er)!).filter(Boolean))
  }

  db.close()
  return { passives, notableByName, startNodeByInt, links, groupEffects }
}

/** BFS connectivity filter matching LocalExile's OrdinaryPassives.Validate (masteries cannot bridge). */
function connectedPassives(
  rawNodes: number[],
  baseClass: RosterSpec['baseClass'],
  ascendancyNodes: number[],
  graph: ReturnType<typeof loadClientPassiveData>,
  maxNodes: number,
): number[] {
  const allowed = new Set(rawNodes.filter(id => graph.passives.has(id)))
  const starts: number[] = []
  const mainStart = graph.startNodeByInt.get(CLASS_INT[baseClass])
  if (mainStart !== undefined) starts.push(mainStart)
  for (const a of ascendancyNodes) {
    const extraClass = PATH_OF_CLASS[a]
    if (extraClass !== undefined) {
      const s = graph.startNodeByInt.get(extraClass)
      if (s !== undefined) starts.push(s)
    }
  }
  for (const s of starts) allowed.delete(s)

  const visited = new Set<number>()
  const depth = new Map<number, number>()
  const queue: number[] = []
  for (const s of starts) {
    for (const n of graph.links.get(s) ?? []) {
      if (allowed.has(n) && !visited.has(n)) {
        visited.add(n)
        depth.set(n, 1)
        queue.push(n)
      }
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!
    const p = graph.passives.get(cur)
    // Masteries cannot act as bridges (ascendancies.md:88).
    if (p?.isMastery) continue
    const d = depth.get(cur) ?? 1
    for (const nxt of graph.links.get(cur) ?? []) {
      if (allowed.has(nxt) && !visited.has(nxt)) {
        visited.add(nxt)
        depth.set(nxt, d + 1)
        queue.push(nxt)
      }
    }
  }

  // If trimming to stage point budget is needed, prune furthest non-aura, non-jewel leaves while keeping connectivity.
  const kept = new Set(visited)
  const isAuraImportant = (id: number) => {
    const p = graph.passives.get(id)
    if (!p) return false
    if (p.isJewelSocket || p.isMastery) return true
    return p.stats.some(s => /aura|reservation/i.test(s.statId))
  }
  const staysConnectedWithout = (removeId: number): boolean => {
    const seen = new Set<number>()
    const q: number[] = []
    for (const s of starts) {
      for (const n of graph.links.get(s) ?? []) {
        if (n !== removeId && kept.has(n) && !seen.has(n)) { seen.add(n); q.push(n) }
      }
    }
    while (q.length > 0) {
      const c = q.shift()!
      if (graph.passives.get(c)?.isMastery) continue
      for (const nxt of graph.links.get(c) ?? []) {
        if (nxt !== removeId && kept.has(nxt) && !seen.has(nxt)) { seen.add(nxt); q.push(nxt) }
      }
    }
    return seen.size === kept.size - 1
  }

  while (kept.size > maxNodes) {
    const candidates = [...kept].sort((a, b) =>
      Number(isAuraImportant(a)) - Number(isAuraImportant(b)) || (depth.get(b) ?? 0) - (depth.get(a) ?? 0))
    const victim = candidates.find(staysConnectedWithout)
    if (victim === undefined) break
    kept.delete(victim)
  }

  return [...kept].sort((a, b) => a - b)
}

/** Match PoB mastery text against LocalExile PassiveSkillMasteryEffects in the node's MasteryGroup. */
function matchMasteryEffect(
  nodeId: number,
  texts: string[],
  graph: ReturnType<typeof loadClientPassiveData>,
): { hash: number; stats: { statId: string; value: number }[] } | null {
  const node = graph.passives.get(nodeId)
  if (!node || !node.isMastery) return null
  const effects = graph.groupEffects.get(node.masteryGroup) ?? []
  const joined = texts.join(' ').toLowerCase()
  // Direct keyword-to-stat matching covering aura/reservation/defense/life/ES/mana masteries.
  const rules: [RegExp, RegExp][] = [
    [/mana reservation efficiency/, /base_mana_reservation_efficiency/],
    [/life reservation efficiency/, /base_life_reservation_efficiency/],
    [/increased effect on you/, /aura_effect_on_self_from_your_skills/],
    [/increased area of effect/, /aura_area_of_effect/],
    [/damage for each of your aura/, /auras_grant_damage/],
    [/maximum life.*no life modifiers/, /maximum_life_\+%_if_no_life_mods_on_body_armour/],
    [/50 to maximum life/, /base_maximum_life/],
    [/maximum energy shield/, /maximum_energy_shield/],
    [/armour.*equipped/, /armour|physical_damage_reduction/],
    [/evasion.*equipped/, /evasion/],
    [/chaos resistance/, /chaos_damage_resistance/],
    [/all elemental resistances/, /resist_all_elements/],
    [/suppress spell/, /spell_suppression/],
    [/block/, /block/],
    [/skill effect duration/, /skill_effect_duration/],
    [/curse/, /curse/],
    [/corrupted blood/, /corrupted_blood/],
    [/blind/, /blind/],
    [/leech/, /leech/],
    [/minion/, /minion/],
    [/regen/, /regeneration/],
    [/recoup/, /recoup/],
    [/mana/, /mana/],
    [/life/, /life/],
  ]
  for (const [textRe, statRe] of rules) {
    if (!textRe.test(joined)) continue
    const hit = effects.find(e => e.stats.some(s => statRe.test(s.statId)))
    if (hit) return { hash: hit.hash, stats: hit.stats }
  }
  return null
}

// ---------- PoB item -> GiveSpec converter ----------

function convertPobItem(
  it: PobItem,
  stage: BotStage,
  graph: ReturnType<typeof loadClientPassiveData>,
  socketGroups?: number[],
): { spec: GiveSpec | null; anointNodeId: number | null; unmatched: string[] } {
  const isUnique = it.rarity.toUpperCase() === 'UNIQUE' || it.rarity.toUpperCase() === 'RELIC'
  const plainName = it.name.replace(/^Foulborn /, '').trim()
  const uniqueDef = isUnique ? uniqueByName.get(plainName) : undefined
  const baseDef = uniqueDef ? baseByName.get(uniqueDef.base) : baseByName.get(it.base)
  const baseId = uniqueDef?.baseId ?? baseDef?.id
  if (!baseId) return { spec: null, anointNodeId: null, unmatched: [`unknown base: ${it.base} (${it.name})`] }

  // Stage scaling on gear: Mid maps removes corrupted +gem-level implicits; Late maps keeps regular implicits.
  const filterImplicits = (lines: string[]) => {
    if (stage === 'Mid maps') return lines.filter(l => !/\+\d+ to Level of Socketed/i.test(l))
    return lines
  }

  let anointNodeId: number | null = null
  const enchants: string[] = []
  for (const e of it.enchantments ?? []) {
    const m = /^Allocates (.+)$/i.exec(e.trim())
    if (m) {
      const nid = graph.notableByName.get(m[1].trim().toLowerCase())
      if (nid !== undefined) { anointNodeId = nid; continue }
    }
    enchants.push(e)
  }

  const cleanLine = (l: string) => l.replace(/^\{[^}]*\}/, '').trim()
  const groups: TextGroup[] = []
  const impLines = filterImplicits(it.implicits ?? []).map(cleanLine).filter(Boolean)
  if (impLines.length) groups.push({ section: 'implicit', lines: impLines })
  const encLines = enchants.map(cleanLine).filter(Boolean)
  if (encLines.length) groups.push({ section: 'enchant', lines: encLines })
  const fracSet = new Set((it.fracturedMods ?? []).map(cleanLine))
  const fracLines = [...fracSet].filter(Boolean)
  if (fracLines.length) groups.push({ section: 'explicit', fractured: true, lines: fracLines })
  const expLines = (it.explicits ?? []).map(cleanLine).filter(l => l && !fracSet.has(l))
  if (expLines.length) groups.push({ section: 'explicit', lines: expLines })
  const craftLines = (it.crafts ?? []).map(cleanLine).filter(Boolean)
  if (craftLines.length) groups.push({ section: 'explicit', crafted: true, lines: craftLines })

  const parsed: ParsedText = {
    rarity: isUnique ? 'Unique' : it.rarity.toUpperCase() === 'MAGIC' ? 'Magic' : 'Rare',
    name: plainName,
    typeLine: baseDef?.name ?? it.base,
    advanced: false,
    ilvl: Math.max(1, Math.min(100, it.itemLevel ?? 84)),
    quality: Math.max(0, Math.min(20, it.quality ?? (stage === 'Mid maps' ? 0 : 20))),
    sockets: [],
    corrupted: stage === 'Endgame' ? Boolean(it.corrupted) : false,
    mirrored: false,
    split: false,
    identified: true,
    fractured: fracLines.length > 0,
    synthesised: false,
    influences: (it.influences ?? []).map(x => x.toLowerCase()).filter(x =>
      ['shaper', 'elder', 'crusader', 'redeemer', 'hunter', 'warlord'].includes(x)),
    groups,
    modLines: groups.flatMap(g => g.lines),
  }

  const matched = matchMods(parsed, baseDef)
  const sorted = matched.mods.slice().sort((a, b) => Number(b.fractured) - Number(a.fractured))
  const mods: GiveSpecMod[] = sorted.map(m => ({ id: m.mod.id, section: m.mod.section, values: m.mod.values }))
  const fractured = sorted.filter(m => m.fractured).length

  const states = [
    ...(parsed.corrupted ? ['corrupted'] : []),
    ...parsed.influences,
  ]
  const sockets = socketGroups?.length
    ? socketGroups.map(n => Array(n).fill('W').join('-')).join(' ')
    : undefined

  const spec: GiveSpec = {
    base: baseId,
    rarity: isUnique ? 'unique' : parsed.rarity === 'Magic' ? 'magic' : 'rare',
    itemLevel: parsed.ilvl,
    quality: parsed.quality,
    identified: true,
    mods,
    ...(states.length ? { states } : {}),
    ...(fractured ? { fractured } : {}),
    ...(sockets ? { sockets } : {}),
    ...(isUnique ? { unique: plainName } : {}),
  }
  if (!isUnique && spec.rarity === 'rare') {
    const keys = rareNameKeys(plainName)
    if (keys) spec.name = keys
  }
  return { spec, anointNodeId, unmatched: matched.unmatched }
}

/** Stage-scaled gem level & quality (Task 4: Mid maps < Late maps < Endgame). */
type ScaledGem = { name: string; level: number; quality: number; isSupport: boolean; auraId?: string; linkId?: string; curseId?: string }

function stageCap(stage: BotStage, level: number, quality: number) {
  const [l, q] = stage === 'Mid maps' ? [18, 10] : stage === 'Late maps' ? [20, 20] : [21, 20]
  return { level: Math.min(level || 20, l), quality: Math.min(quality || 0, q) }
}

function scaleGem(gem: PobGem, stage: BotStage, buildId: string, role: BotRole): ScaledGem | null {
  const lower = gem.name.trim().toLowerCase()
  if (role === 'link' && lower in LINK_NAME_TO_ID) {
    return { name: gem.name.trim(), ...stageCap(stage, gem.level, gem.quality), isSupport: false, linkId: LINK_NAME_TO_ID[lower] }
  }
  if (role === 'curse' && lower in CURSE_NAME_TO_ID) {
    return { name: gem.name.trim(), ...stageCap(stage, gem.level, gem.quality), isSupport: false, curseId: CURSE_NAME_TO_ID[lower] }
  }
  if (role === 'curse' && BLASPHEMY_SUPPORTS.has(lower)) {
    // Eldritch / Awakened Blasphemy are levels 1-5; plain Blasphemy follows the stage cap.
    const capped = lower === 'blasphemy' ? stageCap(stage, gem.level, gem.quality) : { level: Math.min(gem.level || 1, 5), quality: Math.min(gem.quality || 0, 20) }
    return { name: SUPPORT_GEM_NAME[lower], ...capped, isSupport: true }
  }
  if (lower in SHARED_AURA_NAME_TO_ID) {
    const auraId = SHARED_AURA_NAME_TO_ID[lower]
    // Use base non-Vaal gem name for consistent LocalExile AuraCatalog activation (Vaal Haste -> Haste, etc.).
    const baseName = gem.name.replace(/^Vaal\s+/i, '').trim()
    let level = gem.level || 20
    let quality = gem.quality || 0
    if (stage === 'Mid maps') {
      level = Math.min(level, 18)
      quality = Math.min(quality, 10)
    } else if (stage === 'Late maps') {
      level = Math.min(level, 20)
      quality = Math.min(quality, 20)
    } else {
      level = Math.min(level, 21)
      quality = Math.min(quality, 20)
    }
    return { name: baseName, level, quality, isSupport: false, auraId }
  }
  // On 7RHyqig9, swap Guardian's Blessing (needs minion) -> Enlighten so Hatred reserves cleanly.
  if (buildId === '7RHyqig9' && lower === "guardian's blessing") {
    return { name: 'Enlighten Support', level: stage === 'Endgame' ? 4 : 3, quality: 0, isSupport: true }
  }
  if (AURA_SUPPORTS.has(lower)) {
    let supportKey = lower
    let level = gem.level || 20
    let quality = gem.quality || 0
    if (stage !== 'Endgame' && supportKey.startsWith('awakened ')) {
      supportKey = supportKey.replace(/^awakened /, '')
      level = supportKey === 'enlighten' || supportKey === 'empower' ? 3 : 20
    }
    if (stage === 'Mid maps') {
      if (supportKey === 'enlighten' || supportKey === 'empower') level = Math.min(level, 3)
      else level = Math.min(level, 18)
      quality = Math.min(quality, 10)
    } else if (stage === 'Late maps') {
      if (supportKey === 'enlighten' || supportKey === 'empower') level = Math.min(level, 4)
      else level = Math.min(level, 20)
      quality = Math.min(quality, 20)
    } else {
      if (supportKey === 'enlighten' || supportKey === 'empower') level = Math.min(level, 4)
      else if (supportKey === 'awakened enlighten' || supportKey === 'awakened empower') level = Math.min(level, 5)
      else if (supportKey === 'awakened generosity') level = Math.min(level, 5)
      else level = Math.min(level, 21)
      quality = Math.min(quality, 20)
    }
    return { name: SUPPORT_GEM_NAME[supportKey] ?? `${gem.name} Support`, level, quality, isSupport: true }
  }
  return null
}

/** Extract numeric aura-effect & gem-level stats from a GiveSpec's matched CatalogMods. */
function inspectSpecAuraStats(spec: GiveSpec | null) {
  let auraEffect = 0
  let auraEffectSelf = 0
  let socketedAuraLevels = 0
  let globalAllLevels = 0
  let globalSpellLevels = 0
  let globalColdLevels = 0
  let globalLightningLevels = 0
  let globalFireLevels = 0
  let hasVictariosGenerosity = false
  const perAura: Record<string, number> = {}
  if (!spec) {
    return { auraEffect, auraEffectSelf, socketedAuraLevels, globalAllLevels, globalSpellLevels, globalColdLevels, globalLightningLevels, globalFireLevels, hasVictariosGenerosity, perAura }
  }
  if (spec.unique === "Victario's Influence") hasVictariosGenerosity = true
  for (const m of spec.mods) {
    const def = catalogMods.get(m.id)
    if (!def) continue
    for (let i = 0; i < def.stats.length; i++) {
      const id = def.stats[i].id
      const val = m.values[i] ?? def.stats[i].min
      if (id === 'non_curse_aura_effect_+%') auraEffect += val
      else if (id === 'aura_effect_+%') auraEffect += val
      else if (id === 'aura_effect_on_self_from_your_skills_+%') auraEffectSelf += val
      else if (id === 'local_socketed_aura_gem_level_+' || id === 'local_socketed_gem_level_+' || id === 'local_socketed_aoe_gem_level_+') socketedAuraLevels += val
      else if (id === 'all_skill_gem_level_+') globalAllLevels += val
      else if (id === 'all_spell_skill_gem_level_+') globalSpellLevels += val
      else if (id === 'cold_skill_gem_level_+') globalColdLevels += val
      else if (id === 'lightning_skill_gem_level_+') globalLightningLevels += val
      else if (id === 'fire_skill_gem_level_+') globalFireLevels += val
      else if (id === 'grace_aura_effect_+%') perAura['Grace'] = (perAura['Grace'] ?? 0) + val
      else if (id === 'determination_aura_effect_+%') perAura['Determination'] = (perAura['Determination'] ?? 0) + val
      else if (id === 'discipline_aura_effect_+%') perAura['Discipline'] = (perAura['Discipline'] ?? 0) + val
      else if (id === 'hatred_aura_effect_+%') perAura['Hatred'] = (perAura['Hatred'] ?? 0) + val
      else if (id === 'wrath_aura_effect_+%') perAura['Wrath'] = (perAura['Wrath'] ?? 0) + val
      else if (id === 'anger_aura_effect_+%') perAura['Anger'] = (perAura['Anger'] ?? 0) + val
      else if (id === 'zealotry_aura_effect_+%') perAura['Zealotry'] = (perAura['Zealotry'] ?? 0) + val
      else if (id === 'haste_aura_effect_+%') perAura['Haste'] = (perAura['Haste'] ?? 0) + val
      else if (id === 'delirium_aura_effect_+%') perAura['Malevolence'] = (perAura['Malevolence'] ?? 0) + val
      else if (id === 'purity_of_elements_aura_effect_+%') perAura['PurityOfElements'] = (perAura['PurityOfElements'] ?? 0) + val
      else if (id === 'purity_of_fire_aura_effect_+%') perAura['PurityOfFire'] = (perAura['PurityOfFire'] ?? 0) + val
      else if (id === 'purity_of_ice_aura_effect_+%') perAura['PurityOfIce'] = (perAura['PurityOfIce'] ?? 0) + val
      else if (id === 'purity_of_lightning_aura_effect_+%') perAura['PurityOfLightning'] = (perAura['PurityOfLightning'] ?? 0) + val
    }
  }
  return { auraEffect, auraEffectSelf, socketedAuraLevels, globalAllLevels, globalSpellLevels, globalColdLevels, globalLightningLevels, globalFireLevels, hasVictariosGenerosity, perAura }
}

const AURA_ELEMENT: Record<string, 'fire' | 'cold' | 'lightning' | null> = {
  Anger: 'fire', PurityOfFire: 'fire',
  Hatred: 'cold', PurityOfIce: 'cold',
  Wrath: 'lightning', PurityOfLightning: 'lightning',
}

function main() {
  const graph = loadClientPassiveData(CLIENT_DB)
  const rawBuilds = JSON.parse(readFileSync(BUILDS_PATH, 'utf8')) as { builds: PobBuild[] }
  const buildById = new Map(rawBuilds.builds.map(b => [b.id, b]))
  const fashion = JSON.parse(readFileSync(FASHION_PATH, 'utf8')) as FashionSnapshot
  const fashionById = new Map(fashion.combos.map(c => [c.id, c]))

  const bots = []
  for (const spec of ROSTER) {
    const build = buildById.get(spec.buildId)
    if (!build) throw new Error(`Missing PoB build ${spec.buildId} for ${spec.name}`)
    if (build.tree.nodes.length < 60) throw new Error(`Build ${spec.buildId} has < 60 tree nodes (${build.tree.nodes.length})`)
    if (build.ascendancy.toLowerCase() === 'luminary' && spec.role !== 'link') throw new Error(`Luminary build forbidden: ${spec.buildId}`)
    if (build.items.some(i => i.name.toLowerCase().includes('hand of phrecia'))) {
      throw new Error(`The Hand of Phrecia forbidden: ${spec.buildId}`)
    }
    const totalGems = build.skills.reduce((n, s) => n + s.gems.length, 0)
    if (totalGems > 36) throw new Error(`Build ${spec.buildId} has flattened multi-skill-set (${totalGems} gems)`)

    const mtxCombo = fashionById.get(spec.fashionId)
    if (!mtxCombo) throw new Error(`Missing poe.fashion combo ${spec.fashionId} for ${spec.name}`)

    // 1. Connected passive tree (validated against LocalExile normal PSG)
    const ascOrdPts = spec.ascendancyNodes.reduce((s, id) => s + (graph.passives.get(id)?.pointsGranted ?? 0), 0)
    const maxBudget = (spec.level - 1) + 24 + ascOrdPts
    const passives = connectedPassives(build.tree.nodes, spec.baseClass, spec.ascendancyNodes, graph, maxBudget)
    if (passives.length < 60) throw new Error(`${spec.name} (${spec.buildId}) connected passives < 60 (${passives.length})`)
    const passiveSet = new Set(passives)

    // 2. Masteries (only for allocated mastery nodes in connected passives)
    const masteries: [number, number][] = []
    let masteryAuraEffect = 0
    let masteryAuraEffectSelf = 0
    for (const [nidStr, texts] of Object.entries(build.tree.masteries ?? {})) {
      const nid = Number(nidStr)
      if (!passiveSet.has(nid)) continue
      const m = matchMasteryEffect(nid, texts, graph)
      if (!m) continue
      masteries.push([nid, m.hash])
      for (const st of m.stats) {
        if (st.statId === 'non_curse_aura_effect_+%' || st.statId === 'aura_effect_+%') masteryAuraEffect += st.value
        if (st.statId === 'aura_effect_on_self_from_your_skills_+%') masteryAuraEffectSelf += st.value
      }
    }

    // 3. Skill groups per active slot (ONLY aura gems + aura supports)
    const slotSkillGroups = new Map<string, ScaledGem[][]>()
    for (const group of build.skills) {
      if (!group.slot || /Swap/i.test(group.slot)) continue
      const mappedSlot = EQUIP_SLOT_MAP[group.slot]
      if (!mappedSlot) continue
      let scaled = group.gems.map(g => scaleGem(g, spec.stage, spec.buildId, spec.role)).filter((g): g is NonNullable<typeof g> => g !== null)
      // A curse is an aura only under Blasphemy; curses cast another way stay out.
      if (!group.gems.some(g => BLASPHEMY_SUPPORTS.has(g.name.trim().toLowerCase()))) scaled = scaled.filter(g => !g.curseId)
      if (!scaled.some(g => !g.isSupport && (g.auraId || g.linkId || g.curseId))) continue
      let list = slotSkillGroups.get(mappedSlot)
      if (!list) slotSkillGroups.set(mappedSlot, list = [])
      list.push(scaled)
    }

    // 4. Equipment items (convert to GiveSpecs, mirror Ring 1 for Kalandra's Touch, attach anoint & sockets)
    const pobBySlot = new Map<string, PobItem>()
    for (const it of build.items) {
      if (!it.slot || /Swap/i.test(it.slot)) continue
      const mapped = EQUIP_SLOT_MAP[it.slot]
      if (mapped && !pobBySlot.has(mapped)) pobBySlot.set(mapped, it)
    }

    const equipment: {
      slot: string
      label: string
      spec: GiveSpec
      anointNodeId?: number
      gemGroups: ScaledGem[][]
    }[] = []
    let gearAuraEffect = 0
    let gearAuraEffectSelf = 0
    let globalAllLevels = 0
    let globalSpellLevels = 0
    let globalColdLevels = 0
    let globalLightningLevels = 0
    let globalFireLevels = 0
    const perAuraGear: Record<string, number> = {}
    const slotSocketBonus = new Map<string, { socketedAuraLevels: number; hasVictariosGenerosity: boolean }>()
    let anointAuraEffect = 0

    const slotOrder = ['Weapon1', 'Offhand1', 'BodyArmour', 'Helmet', 'Gloves', 'Boots', 'Amulet', 'Ring1', 'Ring2', 'Belt']
    for (const slot of slotOrder) {
      let it = pobBySlot.get(slot)
      const groups = slotSkillGroups.get(slot) ?? []
      const groupSizes = groups.map(g => g.length)
      if (!it) continue

      // Kalandra's Touch reflects the opposite ring (in either Ring1 or Ring2).
      if (it.name === "Kalandra's Touch") {
        const opp = pobBySlot.get(slot === 'Ring1' ? 'Ring2' : 'Ring1')
        if (opp && opp.name !== "Kalandra's Touch") it = opp
      }
      const converted = convertPobItem(it, spec.stage, graph, groupSizes.length ? groupSizes : undefined)
      if (!converted.spec) continue

      const stats = inspectSpecAuraStats(converted.spec)
      gearAuraEffect += stats.auraEffect
      gearAuraEffectSelf += stats.auraEffectSelf
      globalAllLevels += stats.globalAllLevels
      globalSpellLevels += stats.globalSpellLevels
      globalColdLevels += stats.globalColdLevels
      globalLightningLevels += stats.globalLightningLevels
      globalFireLevels += stats.globalFireLevels
      for (const [k, v] of Object.entries(stats.perAura)) perAuraGear[k] = (perAuraGear[k] ?? 0) + v
      slotSocketBonus.set(slot, { socketedAuraLevels: stats.socketedAuraLevels, hasVictariosGenerosity: stats.hasVictariosGenerosity })

      if (converted.anointNodeId !== null && !passiveSet.has(converted.anointNodeId)) {
        const an = graph.passives.get(converted.anointNodeId)
        for (const st of an?.stats ?? []) {
          if (st.statId === 'non_curse_aura_effect_+%' || st.statId === 'aura_effect_+%') anointAuraEffect += st.value
        }
      }

      equipment.push({
        slot,
        label: (it.rarity.toUpperCase() === 'UNIQUE' || it.rarity.toUpperCase() === 'RELIC') ? it.name : `${it.name} (${it.base})`,
        spec: converted.spec,
        ...(converted.anointNodeId !== null ? { anointNodeId: converted.anointNodeId } : {}),
        gemGroups: groups,
      })
    }

    // 5. Passive Jewels (regular jewels in connected sockets + cluster jewels / nested small clusters!)
    const clusterSockets = new Set((build.tree.clusterNodes ?? []).filter(c => c.kind === 'socket').map(c => c.id))
    const jewels: { socketNodeId: number; parentSocketNodeId?: number; label: string; isCluster: boolean; spec: GiveSpec }[] = []
    let clusterAuraEffect = 0
    let clusterAuraEffectSelf = 0

    // Identify outer tree cluster parent sockets (large cluster / Voices in connected passives)
    const outerClusterParents = build.jewels
      .filter(j => j.socketNodeId != null && passiveSet.has(j.socketNodeId) && /Cluster Jewel/i.test(j.base))
      .map(j => j.socketNodeId!)
    let nextParentIdx = 0
    const childCountByParent = new Map<number, number>()

    for (const j of build.jewels) {
      if (j.socketNodeId == null) continue
      const inTree = passiveSet.has(j.socketNodeId)
      const isNested = !inTree && clusterSockets.has(j.socketNodeId)
      if (!inTree && !isNested) continue
      const isCluster = /Cluster Jewel/i.test(j.base)
      // Mid maps: skip endgame Voices/nested cluster stacks to reflect mid-map gear progression.
      if (spec.stage === 'Mid maps' && isNested) continue
      const conv = convertPobItem(j, spec.stage, graph)
      if (!conv.spec) continue

      let parentSocketNodeId: number | undefined
      if (isNested) {
        // Assign nested jewel to an available child slot of an outer Large Cluster / Voices parent (max 3 per parent).
        while (nextParentIdx < outerClusterParents.length && (childCountByParent.get(outerClusterParents[nextParentIdx]) ?? 0) >= 3) {
          nextParentIdx++
        }
        if (nextParentIdx >= outerClusterParents.length) continue
        parentSocketNodeId = outerClusterParents[nextParentIdx]
        childCountByParent.set(parentSocketNodeId, (childCountByParent.get(parentSocketNodeId) ?? 0) + 1)
      }

      // Count Introspection / Aura Effect notables on socketed cluster jewels (matching LocalExile ClusterJewelStats).
      const allText = [...(j.explicits ?? []), ...(j.implicits ?? []), ...(j.enchantments ?? [])].join('\n')
      if (/1 Added Passive Skill is Introspection/i.test(allText)) clusterAuraEffectSelf += 10
      const jStats = inspectSpecAuraStats(conv.spec)
      clusterAuraEffect += jStats.auraEffect
      clusterAuraEffectSelf += jStats.auraEffectSelf

      jewels.push({
        socketNodeId: j.socketNodeId,
        ...(parentSocketNodeId !== undefined ? { parentSocketNodeId } : {}),
        label: j.rarity.toUpperCase() === 'UNIQUE' ? j.name : `${j.name} (${j.base})`,
        isCluster,
        spec: conv.spec,
      })
    }

    // 6. Sum exact tree + ascendancy Aura Effect from client.db PassiveSkills
    let treeAuraEffect = 0
    let ascAuraEffect = 0
    for (const id of passives) {
      for (const st of graph.passives.get(id)?.stats ?? []) {
        if (st.statId === 'non_curse_aura_effect_+%' || st.statId === 'aura_effect_+%') treeAuraEffect += st.value
      }
    }
    for (const id of spec.ascendancyNodes) {
      for (const st of graph.passives.get(id)?.stats ?? []) {
        if (st.statId === 'non_curse_aura_effect_+%' || st.statId === 'aura_effect_+%') ascAuraEffect += st.value
      }
    }

    // LocalExile Progression.cs:2539-2541 adds AuraEffectOnSelfFromYourSkillsPlusPct into Pools.AuraEffectPct -> SharedAuras.
    const allyBaseAuraEffect = treeAuraEffect + ascAuraEffect + anointAuraEffect + masteryAuraEffect + gearAuraEffect + clusterAuraEffect
    const localExileBaseAuraEffect = allyBaseAuraEffect + masteryAuraEffectSelf + gearAuraEffectSelf + clusterAuraEffectSelf

    // 7. Build final deduplicated Aura list with per-aura effective level & derived Aura Effect (NO hardcoded auraEffect!)
    const aurasById = new Map<string, {
      id: string
      name: string
      slot: string
      gemLevel: number
      effectiveLevel: number
      quality: number
      supportEffectPct: number
      perAuraEffectPct: number
      totalAuraEffectPct: number
    }>()

    for (const eq of equipment) {
      const slotInfo = slotSocketBonus.get(eq.slot)
      for (const grp of eq.gemGroups) {
        let supportEffectPct = slotInfo?.hasVictariosGenerosity ? 49 : 0 // Victario's lvl 30 Generosity = 19 + 30
        let empowerBonus = 0
        for (const g of grp) {
          if (!g.isSupport) continue
          const low = g.name.toLowerCase()
          if (low.startsWith('awakened generosity')) {
            supportEffectPct = Math.max(supportEffectPct, 39 + g.level)
            if (g.level >= 5) empowerBonus += 1
          } else if (low.startsWith('generosity')) {
            supportEffectPct = Math.max(supportEffectPct, 19 + g.level)
          } else if (low.includes('empower')) {
            empowerBonus += Math.max(0, g.level - 1)
          }
        }
        for (const g of grp) {
          if (g.isSupport || !g.auraId) continue
          const elem = AURA_ELEMENT[g.auraId] ?? null
          const elemBonus = elem === 'fire' ? globalFireLevels : elem === 'cold' ? globalColdLevels : elem === 'lightning' ? globalLightningLevels : 0
          const effectiveLevel = g.level + empowerBonus + (slotInfo?.socketedAuraLevels ?? 0) + globalAllLevels + globalSpellLevels + elemBonus
          const perAuraEffectPct = perAuraGear[g.auraId] ?? 0
          const totalAuraEffectPct = localExileBaseAuraEffect + supportEffectPct + perAuraEffectPct
          const prev = aurasById.get(g.auraId)
          if (!prev || totalAuraEffectPct > prev.totalAuraEffectPct || effectiveLevel > prev.effectiveLevel) {
            aurasById.set(g.auraId, {
              id: g.auraId,
              name: g.name,
              slot: eq.slot,
              gemLevel: g.level,
              effectiveLevel,
              quality: g.quality,
              supportEffectPct,
              perAuraEffectPct,
              totalAuraEffectPct,
            })
          }
        }
      }
    }

    const auras = [...aurasById.values()]
    const support = (key: 'linkId' | 'curseId') => [...new Map(equipment.flatMap(eq => eq.gemGroups.flat()
      .filter(g => g[key]).map(g => [g[key]!, { id: g[key]!, name: g.name, slot: eq.slot, gemLevel: g.level, quality: g.quality }]))).values()]
    const links = support('linkId')
    const curses = support('curseId')
    // MF: the build's own Rarity / Quantity lines on equipped gear (an estimate for the card; the bridge reads the live stats).
    const gearText = [...pobBySlot.values()].flatMap(i => [...i.implicits, ...i.explicits, ...i.crafts, ...i.fracturedMods]).join('\n')
    const sumOf = (re: RegExp) => [...gearText.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0)
    const mf = spec.role !== 'mf' ? { iir: 0, iiq: 0 } : { iir: sumOf(/(\d+)% increased Rarity of Items found/g), iiq: sumOf(/(\d+)% increased Quantity of Items found/g) }
    const need = spec.role === 'link' ? links.length : spec.role === 'curse' ? curses.length : spec.role === 'mf' ? mf.iir + mf.iiq : auras.length
    if (need === 0) throw new Error(`${spec.name} (${spec.buildId}) gives nothing for its role ${spec.role}`)
    const avgAuraEffect = auras.length ? Math.round(auras.reduce((s, a) => s + a.totalAuraEffectPct, 0) / auras.length) : 0

    bots.push({
      id: spec.id,
      name: spec.name,
      role: spec.role,
      stage: spec.stage,
      cls: spec.baseClass,
      ascendancy: spec.ascendancy,
      level: spec.level,
      build: {
        id: build.id,
        title: build.title,
        url: `https://pobarchives.com/build/${build.id}`,
        treeNodeCount: passives.length,
        sourceNodeCount: build.tree.nodes.length,
      },
      passives,
      ascendancyNodes: spec.ascendancyNodes,
      ascendancyBonuses: spec.ascendancyBonuses,
      masteries,
      equipment,
      jewels,
      auras,
      links,
      curses,
      mf,
      auraEffectBreakdown: {
        tree: treeAuraEffect,
        ascendancy: ascAuraEffect,
        anoint: anointAuraEffect,
        mastery: masteryAuraEffect + masteryAuraEffectSelf,
        gear: gearAuraEffect + gearAuraEffectSelf,
        clusters: clusterAuraEffect + clusterAuraEffectSelf,
        allyBase: allyBaseAuraEffect,
        base: localExileBaseAuraEffect,
        average: avgAuraEffect,
      },
      mtx: {
        id: mtxCombo.id,
        title: mtxCombo.title,
        author: mtxCombo.author,
        theme: mtxCombo.theme,
        url: mtxCombo.url,
        pieces: mtxCombo.pieces.map(p => ({ slot: p.slot, slotLabel: p.slotLabel, name: p.name, hash: p.hash, recordId: p.recordId })),
      },
    })
  }

  const out = {
    source: 'pobarchives-allflame-3.29.json + poe-fashion.json',
    clientVersion: '3.29.3c',
    generatedAt: new Date().toISOString(),
    bots,
  }
  writeFileSync(OUT_PATH, JSON.stringify(out, null, 2) + '\n')
  console.log(`Wrote ${bots.length} verified build-backed Aurabots to ${OUT_PATH}`)
  for (const b of bots) {
    console.log(
      `  ${b.name.padEnd(8)} [${b.role.padEnd(7)} | ${b.stage.padEnd(9)}] lvl ${String(b.level).padStart(3)} ${b.cls}/${b.ascendancy.padEnd(11)} ` +
      `| build=${b.build.id} (${b.passives.length}n, ${b.masteries.length}m, ${b.equipment.length}eq, ${b.jewels.length}jw) ` +
      `| ${b.auras.length} auras (avg +${b.auraEffectBreakdown.average}% AE, base +${b.auraEffectBreakdown.base}%) ` +
      `| MTX: "${b.mtx.title}" (${b.mtx.pieces.length} pcs)`
    )
    console.log(`           auras: ${b.auras.map(a => `${a.id}(L${a.effectiveLevel},+${a.totalAuraEffectPct}%)`).join(', ')}` +
      (b.links.length ? ` | links: ${b.links.map(l => `${l.id}(L${l.gemLevel})`).join(', ')}` : '') +
      (b.curses.length ? ` | curses: ${b.curses.map(c => `${c.id}(L${c.gemLevel})`).join(', ')}` : '') +
      (b.role === 'mf' ? ` | IIR ${b.mf.iir}% IIQ ${b.mf.iiq}%` : ''))
  }
}

void main()
