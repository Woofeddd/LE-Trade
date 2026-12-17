// Tiered generation (2026-12-02, data/stages.json): rares, magic items, crafting bases, fractured bases and clusters as a
// player of one progression stage (Early Game .. ENDGAME) would list them. The later the stage, the more coherent (one
// build archetype), the higher the tiers and item levels, the more special features (bench crafts, influence, fractured,
// eldritch, synthesis). The market draws the stage by league day (stageAt); crafters make the items of their stage.
// Ported from the C2R test page's stage generator (rewrite/c2r-test/stage-gen.ts).
import { affixRules, anoints, ringAnoints, baseByName, catalogBases, catalogMods, effectOf, modSources, pools, renderMod, type CatalogBase, type CatalogMod, type ModSourceKind } from './catalog.ts'
import { generation, loadData } from './data.ts'
import { asSection, generateForced, poolOf, refresh, rerender, rollMod, sectionLines, slotOf, splitTalismans, synthesise, talismanWeight, type PoolEntry } from './generator.ts'
import type { Rng } from './rng.ts'
import { basePriceAt, ninja, seriesAt } from './ninja.ts'
import { getModProfile, rareMatrix } from './mod-profile.ts'
import { anointCostChaos, jewelDemand, oilsCostChaos } from './valuation-c2r.ts'
import type { Item, ItemMod, Phase } from './types.ts'

export type StageId = 'early' | 'earlyEnd' | 'midEnd' | 'lateEnd' | 'endgame'
export type Kind = 'rare' | 'magic' | 'craftBase' | 'fracturedBase' | 'cluster'

export interface StageCfg {
  id: StageId
  label: string
  ilvl: [number, number]
  coherence: number
  /** Chance an amulet of this stage carries a Blight anoint. */
  anoint?: number
  /** Chance a rare (not a jewel) carries a mod its pool cannot roll, by source (mod-sources.json); breach = chance a body
   *  armour is a Grasping Mail with a Breach mod. */
  sources?: Partial<Record<ModSourceKind, number>>
  tierWin: [number, number]
  rareMods: [number, number]
  jewelMods: [number, number]
  rollLo: number
  crafted: number; meta: number; influence: number; doubleInf: number; fractured: number; eldritch: number; synth: number
  mix: Record<Kind, number>
  clusterK: number
  /** Most a white base may cost (chaos at item level 82, at a 199c Divine); null: any. */
  baseBudget: number | null
}

interface StageTable { floorShare: number; ringAnoint?: number; byDay: [number, number[]][]; stages: StageCfg[] }
export const stageTable = loadData<StageTable>('stages.json')
export const STAGES = stageTable.stages
const stageById = new Map(STAGES.map(s => [s.id, s]))

/** The stage shares at a league day (linear between the byDay points, flat outside). */
export function stageSharesAt(day: number): number[] {
  const pts = stageTable.byDay
  if (day <= pts[0][0]) return pts[0][1]
  for (let i = 1; i < pts.length; i++) {
    const [d1, s1] = pts[i]
    if (day <= d1) {
      const [d0, s0] = pts[i - 1]
      const f = (day - d0) / (d1 - d0)
      return s0.map((v, k) => v + (s1[k] - v) * f)
    }
  }
  return pts[pts.length - 1][1]
}

/** A stage drawn by the league day's shares. */
export function stageAt(rng: Rng, day: number): StageCfg {
  const shares = stageSharesAt(day)
  return rng.weighted(STAGES, s => shares[STAGES.indexOf(s)] ?? 0) ?? STAGES[0]
}

const CATEGORY_WEIGHT: Record<string, number> = {
  'armour.chest': 10, 'armour.boots': 10, 'armour.gloves': 10, 'armour.helmet': 10, 'armour.shield': 6, 'armour.quiver': 3,
  'accessory.amulet': 8, 'accessory.ring': 12, 'accessory.belt': 8, jewel: 8, 'jewel.abyss': 3, flask: 4,
}
const WEAPONS = ['weapon.wand', 'weapon.dagger', 'weapon.runedagger', 'weapon.claw', 'weapon.oneaxe', 'weapon.onesword', 'weapon.onemace',
  'weapon.sceptre', 'weapon.bow', 'weapon.staff', 'weapon.warstaff', 'weapon.twoaxe', 'weapon.twosword', 'weapon.twomace']
for (const w of WEAPONS) CATEGORY_WEIGHT[w] = 1.5
const CATEGORIES = Object.keys(CATEGORY_WEIGHT)

const ARCH = rareMatrix.archetypes.list
/** The phase the item is made for, with nothing added on its own (no influence/craft/corruption/eldritch/synth rolls). */
let BARE: Phase

const rankOf = (e: PoolEntry) => (e.tierCount && e.tierCount > 1 ? ((e.tier ?? 1) - 1) / (e.tierCount - 1) : 0)
const utilityIn = (id: string, a: number) => getModProfile(id)?.vec[a] ?? 0
const jewelUtil = new Map<string, number>()
/** Jewels: what jewel buyers search for (C2R's jewel demand table), not the universal archetype. */
const jewelUtilityOf = (def: CatalogMod) => {
  let u = jewelUtil.get(def.id)
  if (u === undefined) {
    const text = renderMod(def, def.stats.map(st => Math.max(st.min, st.max)))[0]?.text ?? ''
    u = jewelDemand(text)
    jewelUtil.set(def.id, u)
  }
  return u
}
/** Premium bases (Simplex, Helical ...) cost more as a white base than early players spend on a whole item: the base's
 *  poe.ninja price at item level 82 must fit the stage's budget (chaos at a 199c Divine, scaled to the day's Divine). */
const basePrice = new Map<string, number>()
const fitsBudget = (b: CatalogBase, stage: StageCfg) => {
  if (stage.baseBudget == null) return true
  const day = Math.round(BARE.leagueDay)
  const key = `${b.name}|${day}`
  let p = basePrice.get(key)
  if (p === undefined) { p = basePriceAt(b.name, [], 82, day) ?? 0; basePrice.set(key, p) }
  return p <= stage.baseBudget * (seriesAt(ninja?.currency.divine, day) ?? 199) / 199
}
const UTILITY_FLASK = /Quicksilver|Silver|Granite|Jade|Diamond|Basalt|Quartz|Sulphur|Amethyst|Ruby|Sapphire|Topaz|Bismuth|Aquamarine|Stibnite|Corundum|Gold Flask/

function pickBase(rng: Rng, category: string, ilvl: number, stage: StageCfg): CatalogBase | undefined {
  const c = catalogBases.filter(b => b.category === category && b.dropLevel <= ilvl && b.pool && !b.cluster && b.rare !== false && fitsBudget(b, stage)
    && (category !== 'flask' || stage.id === 'early' || stage.id === 'earlyEnd' || UTILITY_FLASK.test(b.name)))
  if (!c.length) return undefined
  // Early: whatever drops at that level; later: the top bases players craft on.
  const late = stage.id === 'early' ? 0 : stage.id === 'earlyEnd' ? 1 : 2
  return rng.weighted(splitTalismans(rng, c), b => (b.enchants ? talismanWeight(b) : late === 0 ? 1 + b.dropLevel / 20 : Math.pow(1 + b.dropLevel, late)))
}

/** The archetype a buyer of this base would use it for: weighted by popularity and how many of its mods the pool has. */
function pickArchetype(rng: Rng, base: CatalogBase, ilvl: number, slot: string): number {
  const pool = poolOf(base.pool, ilvl)
  const opts: { a: number; w: number }[] = []
  for (let a = 0; a < ARCH.length; a++) {
    if (!(ARCH[a].slots as string[]).includes(slot)) continue
    const fams = new Set<number>()
    for (const e of pool) if (utilityIn(e.def.id, a) >= 0.6) e.def.families.forEach(f => fams.add(f))
    if (fams.size >= 3) opts.push({ a, w: ARCH[a].popularity * Math.min(1, fams.size / 6) })
  }
  return opts.length ? rng.weighted(opts, o => o.w)!.a : -1
}

interface Ctx { rng: Rng; stage: StageCfg; base: CatalogBase; ilvl: number; arch: number; mods: ItemMod[]; fams: Set<number>; cap: { pre: number; suf: number } }
const utilOf = (c: Ctx, def: CatalogMod) => (c.base.category.startsWith('jewel') ? jewelUtilityOf(def) : utilityIn(def.id, c.arch))

const openSide = (c: Ctx, gen: number) => {
  const pre = c.mods.filter(m => m.kind === 'prefix').length, suf = c.mods.length - pre
  return gen === 1 ? pre < c.cap.pre : suf < c.cap.suf
}

/** One affix: an archetype mod in the stage's tier window (coherence) or a random filler. */
function pickAffix(c: Ctx, pool: PoolEntry[], forceUseful = false): PoolEntry | undefined {
  const open = pool.filter(e => openSide(c, e.def.generation) && !e.def.families.some(f => c.fams.has(f)))
  if (!open.length) return undefined
  const jewel = c.base.category.startsWith('jewel')
  if ((c.arch >= 0 || jewel) && (forceUseful || c.rng.next() < c.stage.coherence)) {
    const [lo, hi] = c.stage.tierWin
    // Jewel mods have few tiers (T1 from level ~30): the stage limits how sought-after a jewel's mods may be instead.
    const jewelCap = c.stage.id === 'early' ? 0.45 : c.stage.id === 'earlyEnd' ? 0.6 : c.stage.id === 'midEnd' ? 0.85 : 1
    const useful = open.filter(e => (jewel ? utilOf(c, e.def) >= 0.3 && utilOf(c, e.def) <= jewelCap : utilOf(c, e.def) >= 0.55))
    const inWin = useful.filter(e => { const r = rankOf(e); return r >= lo && r <= hi })
    const set = inWin.length ? inWin : useful
    if (set.length) return c.rng.weighted(set, e => Math.pow(utilOf(c, e.def), 2) * Math.sqrt(e.weight))
  }
  return c.rng.weighted(open, e => e.weight)
}

function addAffix(c: Ctx, e: PoolEntry, rules = affixRules(c.base.implicits)): ItemMod {
  const kind = e.def.generation === 1 ? 'prefix' : 'suffix'
  const m = rollMod(c.rng, e.def, kind, e, effectOf(rules, kind))
  // Rolls within the tier: later stages sell the better rolls.
  if (c.stage.rollLo > 0) {
    m.values = e.def.stats.map(s => {
      const lo = Math.min(s.min, s.max), hi = Math.max(s.min, s.max)
      return Math.round(lo + (hi - lo) * (c.stage.rollLo + (1 - c.stage.rollLo) * c.rng.next()))
    })
    m.lines = rerender(m, m.values, rules) ?? m.lines
  }
  e.def.families.forEach(f => c.fams.add(f))
  c.mods.push(m)
  return m
}

function bareItem(rng: Rng, base: CatalogBase, ilvl: number, rarity: 'rare' | 'magic' | 'normal'): Item {
  const it = generateForced(rng, BARE, { category: base.category, ilvl, normal: rarity === 'normal', magic: rarity === 'magic', base: base.name })
  for (const k of ['influences', 'fractured', 'corrupted', 'doubleCorrupted', 'eldritch', 'synthesised', 'veiled', 'enchants', 'mirrored', 'split', 'identified'] as const) delete (it as unknown as Record<string, unknown>)[k]
  it.mods = []
  if (base.enchants) it.enchants = base.enchants.map(id => rollMod(rng, catalogMods.get(id)!, 'implicit'))
  it.implicits = base.implicits.map(id => catalogMods.get(id)).filter(d => !!d).map(d => rollMod(rng, d!, 'implicit'))
  return it
}

function makeRare(rng: Rng, stage: StageCfg, category: string): Item | undefined {
  const ilvl = rng.int(stage.ilvl[0], stage.ilvl[1])
  // Breach: the body armour is a Grasping Mail, the only base that rolls the Breach gods' mods.
  const breach = category === 'armour.chest' && !!GRASPING && GRASPING.dropLevel <= ilvl && rng.next() < (stage.sources?.breach ?? 0)
  const base = breach ? GRASPING : pickBase(rng, category, ilvl, stage)
  if (!base) return undefined
  const slot = slotOf(category)
  const jewel = category.startsWith('jewel')
  // Jewels and Heist trinkets hold at most 2 prefixes / 2 suffixes.
  const side = jewel || category === 'accessory.trinket' ? 2 : 3
  const rules = affixRules(base.implicits)
  const item = bareItem(rng, base, ilvl, 'rare')
  const c: Ctx = { rng, stage, base, ilvl, arch: pickArchetype(rng, base, ilvl, slot), mods: [], fams: new Set(), cap: { pre: Math.min(side, rules.prefixes), suf: Math.min(side, rules.suffixes) } }
  let pool = poolOf(base.pool, ilvl)

  // Influence: one (or two, Awakener's Orb) influence mods of the archetype.
  const infNames = Object.keys(base.influence ?? {})
  if (!jewel && infNames.length && rng.next() < stage.influence) {
    const names = [rng.pick(infNames)]
    if (rng.next() < stage.doubleInf) { const o = infNames.filter(n => n !== names[0]); if (o.length) names.push(rng.pick(o)) }
    item.influences = {}
    for (const n of names) {
      const ip = poolOf(base.influence![n], ilvl)
      const e = pickAffix(c, ip, true)
      if (e) { addAffix(c, e, rules); item.influences[n] = true }
      pool = pool.concat(ip)
    }
    if (!Object.keys(item.influences).length) delete item.influences
  }

  // A source mod (mod-sources.json) comes first; the essence / fossil reforge or the Temple drop rolls the rest around it.
  let roll = jewel || breach ? 1 : rng.next()
  const kind = breach ? 'breach' : SOURCE_KINDS.find(k => (roll -= stage.sources?.[k] ?? 0) < 0)
  if (kind) {
    const defs = modSources.filter(s => s.kind === kind && (!s.bases || s.bases.includes(base.name))).flatMap(s => s.mods[category] ?? [])
      .map(id => catalogMods.get(id)).filter((d): d is CatalogMod => !!d && d.level <= ilvl)
    const def = defs.length ? rng.pick(defs) : undefined
    if (def && openSide(c, def.generation) && !def.families.some(f => c.fams.has(f))) addAffix(c, { def, weight: 1 }, rules)
  }
  const target = Math.min(c.cap.pre + c.cap.suf, rng.int(...(jewel ? stage.jewelMods : stage.rareMods)))
  // Bench craft takes the last slot of a finished item.
  const crafted = !jewel && rng.next() < stage.crafted
  const natural = crafted ? target - 1 : target
  while (c.mods.length < natural) { const e = pickAffix(c, pool); if (!e) break; addAffix(c, e, rules) }

  if (crafted && base.crafted) {
    const cp = poolOf(base.crafted, ilvl)
    const meta = rng.next() < stage.meta ? cp.filter(e => /CannotChange(Prefixes|Suffixes)/.test(e.def.id)) : []
    const e = meta.length ? rng.pick(meta.filter(x => openSide(c, x.def.generation)).concat(meta).slice(0, 1)) : pickAffix(c, cp, true)
    if (e && openSide(c, e.def.generation) && !e.def.families.some(f => c.fams.has(f))) {
      const m = addAffix(c, e, rules)
      c.mods[c.mods.length - 1] = { ...asSection(m, 'crafted'), crafted: true }
    }
  }

  // Fractured: one archetype mod locked (not on influenced items).
  if (!item.influences && !jewel && c.mods.length >= 4 && rng.next() < stage.fractured) {
    const cand = c.mods.map((m, i) => ({ m, i })).filter(x => !x.m.crafted && utilityIn(x.m.id, c.arch) >= 0.6)
    if (cand.length) { const { m, i } = rng.pick(cand); c.mods[i] = { ...asSection(m, 'fractured'), fractured: true }; item.fractured = true }
  }
  item.mods = c.mods.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'prefix' ? -1 : 1))

  // Eldritch implicits (not on influenced): later stages get the higher ranks.
  if (!item.influences && !rules.locked && base.eldritch && rng.next() < stage.eldritch) {
    const of = (gen: number) => {
      const xs = (pools[base.eldritch!] ?? []).map(x => ({ def: catalogMods.get(x.mod)!, weight: x.weight })).filter(x => x.def && x.def.generation === gen && x.def.level <= ilvl)
      const best = stage.id === 'endgame' ? xs.filter(x => x.def.tier <= 2) : stage.id === 'lateEnd' ? xs.filter(x => x.def.tier <= 4) : xs
      return rng.weighted(best.length ? best : xs, x => x.weight)
    }
    const picks = [of(28), of(29)].filter(x => !!x)
    if (picks.length) { item.implicits = picks.map(x => rollMod(rng, x!.def, 'implicit')); item.eldritch = true }
  }
  // Synthesised: 1-3 synthesis implicits (not with influence/eldritch/fractured).
  if (!item.influences && !item.eldritch && !item.fractured && rng.next() < stage.synth) synthesise(rng, item, rng.int(1, 3))
  // Blight anoint on amulets (stages.json anoint): players anoint what their build wants, so dear (popular) notables
  // more often: weight sqrt(oil cost at the day).
  // Not on a Talisman: oils would replace its own enchantment.
  if (category === 'accessory.amulet' && !base.enchants && rng.next() < (stage.anoint ?? 0)) anoint(rng, item)
  // Rings: a Blight tower enchantment from two oils, ringAnoint x the stage's anoint chance (Blight farmers only).
  else if (category === 'accessory.ring' && rng.next() < (stage.anoint ?? 0) * (stageTable.ringAnoint ?? 0)) anointRing(rng, item)
  // Always-corrupted bases (Thief's Trinket) stay corrupted; else mirror service copies and Beastcrafting splits
  // (generation.json mirroredRareChance / splitRareChance), splits from Early Endgame on.
  if (base.alwaysCorrupted) item.corrupted = true
  else if (rng.next() < (generation.mirroredRareChance ?? 0)) item.mirrored = true
  else if (stage.id !== 'early' && rng.next() < (generation.splitRareChance ?? 0)) item.split = true
  return refresh(item)
}

const GRANTED = catalogMods.get('GrantedPassive')
const GRASPING = baseByName.get('Grasping Mail')
const SOURCE_KINDS: ModSourceKind[] = ['corruptedEssence', 'essence', 'fossil', 'temple']
/** Adds a Blight anoint (GrantedPassive with the notable's hash) to an amulet. */
function anoint(rng: Rng, item: Item): void {
  if (!GRANTED || item.enchants?.some(e => e.id.startsWith('GrantedPassive'))) return
  const a = rng.weighted(anoints, x => Math.sqrt(Math.max(1, anointCostChaos(x.hash, BARE.leagueDay))))
  if (!a) return
  const m = rollMod(rng, GRANTED, 'implicit')
  item.enchants = [...(item.enchants ?? []), { ...m, values: [a.hash], lines: sectionLines(renderMod(GRANTED, [a.hash]), 'implicit') }]
}

/** Adds a ring anoint (a Blight tower enchantment, ring-anoints.json) to a ring; cheaper oils more often. */
function anointRing(rng: Rng, item: Item): void {
  if (item.enchants?.length) return
  const a = rng.weighted(ringAnoints, x => 1 / Math.sqrt(Math.max(1, oilsCostChaos(x.oils, BARE.leagueDay))))
  const def = a && catalogMods.get(a.mod)
  if (!def) return
  item.enchants = [rollMod(rng, def, 'implicit')]
}

function makeMagic(rng: Rng, stage: StageCfg): Item | undefined {
  // Flasks (a fifth of them tinctures) at every stage; donors (amulet/ring/weapon/jewel with one or two top mods) from
  // Mid Endgame on.
  const donor = stage.id === 'midEnd' || stage.id === 'lateEnd' || stage.id === 'endgame'
  const category = rng.next() < (donor ? 0.4 : 0.6) ? (rng.next() < 0.2 ? 'tincture' : 'flask')
    : donor ? rng.pick(['accessory.amulet', 'accessory.ring', 'jewel', 'jewel', 'jewel.abyss', 'weapon.bow', 'weapon.wand', 'armour.quiver'])
    : rng.pick(CATEGORIES.filter(c => c !== 'flask'))
  const ilvl = category === 'flask' && stage.id === 'endgame' ? rng.int(84, 86) : rng.int(stage.ilvl[0], stage.ilvl[1])
  const base = pickBase(rng, category, ilvl, stage)
  if (!base) return undefined
  const item = bareItem(rng, base, ilvl, 'magic')
  const rules = affixRules(base.implicits)
  const c: Ctx = { rng, stage, base, ilvl, arch: pickArchetype(rng, base, ilvl, slotOf(category)), mods: [], fams: new Set(), cap: { pre: 1, suf: 1 } }
  const pool = poolOf(base.pool, ilvl)
  const top = stage.id === 'lateEnd' || stage.id === 'endgame'
  if (category === 'flask' && (donor || top)) {
    // Utility flask as endgame players buy it: increased-effect / charges prefix + a buff suffix, in the tier window.
    const [lo, hi] = stage.tierWin
    const win = (xs: PoolEntry[]) => { const w = xs.filter(e => { const r = rankOf(e); return r >= lo && r <= hi }); return w.length ? w : xs }
    const pre = win(pool.filter(e => /^Flask(EffectReducedDuration|ChargesUsed|IncreasedDuration|ExtraCharges)/.test(e.def.id)))
    const suf = win(pool.filter(e => /^FlaskBuff(Armour|Evasion|CriticalChance|CurseEffect|Resistances|MovementSpeed|AvoidStun)/.test(e.def.id)))
    const p = rng.weighted(pre, e => (/EffectReducedDuration/.test(e.def.id) ? (top ? 6 : 2) : 1) * e.weight), sx = rng.weighted(suf, e => e.weight)
    if (p) addAffix(c, p, rules)
    if (sx) addAffix(c, sx, rules)
  } else {
    // Later stages sell two good mods (both forced to the archetype / jewel demand); earlier ones one or two.
    const n = top ? 2 : rng.int(1, 2)
    while (c.mods.length < n) { const e = pickAffix(c, pool, top || c.mods.length === 0); if (!e) break; addAffix(c, e, rules) }
  }
  item.mods = c.mods.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'prefix' ? -1 : 1))
  const pre = item.mods.find(m => m.kind === 'prefix')?.name, suf = item.mods.find(m => m.kind === 'suffix')?.name
  item.name = [pre, base.name, suf].filter(Boolean).join(' ')
  return refresh(item)
}

function makeCraftBase(rng: Rng, stage: StageCfg): Item | undefined {
  // A white top base at high item level; from Late Endgame on sometimes influenced (Conqueror/Shaper/Elder base).
  const category = rng.pick(CATEGORIES.filter(c => c !== 'flask' && c !== 'accessory.trinket' && !c.startsWith('jewel')))
  const ilvl = Math.max(stage.ilvl[0], rng.int(Math.max(stage.ilvl[0], 82), Math.max(stage.ilvl[1], 84)))
  // Later stages: fewer, better bases (top 4 by drop level early on, top 2 at the end) and item level 86 more often.
  const nTop = stage.id === 'endgame' ? 2 : stage.id === 'lateEnd' ? 3 : 4
  const bases = splitTalismans(rng, catalogBases.filter(b => b.category === category && b.dropLevel <= ilvl && b.pool && b.rare !== false && fitsBudget(b, stage)))
  const base = bases[0]?.enchants ? rng.weighted(bases, talismanWeight)
    : bases.length ? rng.pick(bases.sort((a, b) => b.dropLevel - a.dropLevel).slice(0, nTop)) : undefined
  if (!base) return undefined
  const item = bareItem(rng, base, stage.id === 'endgame' ? 86 : Math.min(86, ilvl), 'normal')
  const infNames = Object.keys(base.influence ?? {})
  const infChance = stage.id === 'endgame' ? 0.7 : stage.id === 'lateEnd' ? 0.4 : stage.influence
  if (infNames.length && rng.next() < infChance) item.influences = { [rng.pick(infNames)]: true }
  return refresh(item)
}

function makeFracturedBase(rng: Rng, stage: StageCfg): Item | undefined {
  // A rare with one fractured archetype mod and otherwise random mods: bought to craft on.
  const category = rng.pick(['armour.boots', 'armour.gloves', 'armour.helmet', 'armour.chest', 'accessory.ring', 'accessory.amulet', 'accessory.belt', 'weapon.bow', 'weapon.wand', 'armour.quiver'])
  const ilvl = rng.int(Math.max(stage.ilvl[0], 75), Math.max(stage.ilvl[1], 84))
  const base = pickBase(rng, category, ilvl, stage)
  if (!base) return undefined
  const rules = affixRules(base.implicits)
  const item = bareItem(rng, base, ilvl, 'rare')
  const c: Ctx = { rng, stage, base, ilvl, arch: pickArchetype(rng, base, ilvl, slotOf(category)), mods: [], fams: new Set(), cap: { pre: Math.min(3, rules.prefixes), suf: Math.min(3, rules.suffixes) } }
  const pool = poolOf(base.pool, ilvl)
  const first = pickAffix(c, pool, true)
  if (!first) return undefined
  const fm = addAffix(c, first, rules)
  c.mods[0] = { ...asSection(fm, 'fractured'), fractured: true }
  const n = rng.int(4, 5)
  const keep = c.stage
  c.stage = { ...keep, coherence: 0.15 }
  while (c.mods.length < n) { const e = pickAffix(c, pool); if (!e) break; addAffix(c, e, rules) }
  c.stage = keep
  item.mods = c.mods.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'prefix' ? -1 : 1))
  item.fractured = true
  return refresh(item)
}

function makeCluster(rng: Rng, stage: StageCfg): Item | undefined {
  // Clusters keep the market generator's rules; later stages get the best of k (more notables, higher item level).
  let best: Item | undefined, bestScore = -1
  for (let k = 0; k < stage.clusterK; k++) {
    const ilvl = rng.int(Math.max(stage.ilvl[0], 50), stage.ilvl[1])
    const base = rng.pick(catalogBases.filter(b => b.category === 'jewel.cluster'))
    const it = generateForced(rng, BARE, { category: 'jewel.cluster', ilvl, normal: false, magic: false, base: base.name })
    for (const k2 of ['corrupted', 'mirrored', 'split', 'identified'] as const) delete (it as unknown as Record<string, unknown>)[k2]
    const score = (it.mods ?? []).filter(m => m.id.startsWith('AfflictionNotable')).length * 10 + (it.mods?.length ?? 0) + it.ilvl / 100
    if (score > bestScore) { best = it; bestScore = score }
  }
  return best
}


const KINDS: Kind[] = ['rare', 'magic', 'craftBase', 'fracturedBase', 'cluster']

/** One item of a stage (kind by the stage's mix); undefined when 20 tries made nothing. */
export function generateStageItem(rng: Rng, stage: StageCfg, phase: Phase): { kind: Kind; item: Item } | undefined {
  BARE = { ...phase, craftScale: 0, qualityBias: 0 }
  for (let guard = 0; guard < 20; guard++) {
    const kind = rng.weighted(KINDS, k => stage.mix[k] ?? 0)!
    const category = rng.weighted(CATEGORIES.filter(c => c !== 'flask'), c => CATEGORY_WEIGHT[c])!
    let item: Item | undefined
    try {
      item = kind === 'rare' ? makeRare(rng, stage, category)
        : kind === 'magic' ? makeMagic(rng, stage)
        : kind === 'craftBase' ? makeCraftBase(rng, stage)
        : kind === 'fracturedBase' ? makeFracturedBase(rng, stage)
        : makeCluster(rng, stage)
    } catch { item = undefined }
    if (item && (item.rarity !== 'rare' || (item.mods?.length ?? 0) > 0 || kind === 'cluster')) return { kind, item }
  }
  return undefined
}

/** A rare of one category made at a stage (crafters: farmers.json crafting.<skill>.stage). */
export function generateStageRare(rng: Rng, stageId: string, phase: Phase, category: string): Item | undefined {
  const stage = stageById.get(stageId as StageId)
  if (!stage) return undefined
  BARE = { ...phase, craftScale: 0, qualityBias: 0 }
  try { return makeRare(rng, stage, category) } catch { return undefined }
}
