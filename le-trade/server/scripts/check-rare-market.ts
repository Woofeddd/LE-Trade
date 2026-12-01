// Rare & Magic valuation on the whole market, not on hand-picked items: N generated rares per League Phase (seed fixed).
// 1. Distribution per phase and slot (fairValueChaos under "builds" and "hybrid", and the raw hybrid value).
// 2. Metamorphic checks on the week-4 items: each item is changed in one way whose price direction is known
//    (better tier, better rolls, a useful mod swapped for junk, a junk mod removed, higher item level, other league day),
//    and the price must move that way. No reference prices are needed, so every generated item is a test case.
// Run (le-trade/server): npx tsx scripts/check-rare-market.ts [n=1000] [seed=1]
import { generateItem, perfectRolls, poolOf, refresh, rollMod, rulesOf, type PoolEntry } from '../src/domain/generator.ts'
import { fairValueChaos } from '../src/domain/valuation.ts'
import { hybridBaseFairValue, isModUseful } from '../src/domain/valuation-hybrid.ts'
import { baseByName, catalogMods } from '../src/domain/catalog.ts'
import { phaseTable, valuation } from '../src/domain/data.ts'
import { Rng } from '../src/domain/rng.ts'
import { seriesAt, ninja } from '../src/domain/ninja.ts'
import type { Item, ItemMod, Phase } from '../src/domain/types.ts'

const N = Number(process.argv[2] ?? 1000), SEED = Number(process.argv[3] ?? 1)
const TOL = 0.02
/** Acceptance gates (plan step 4): a measured value and its limit each; a failing gate makes the exit code 1. */
const gates: { name: string; value: number; limit: number; share: boolean }[] = []
const X = valuation as any
const phase = (id: string) => phaseTable.phases.find(p => p.id === id)!
const PHASES = ['day1', 'week1', 'week4', 'late'].map(phase)
const W4 = phase('week4')
const divAt = (p: Phase) => seriesAt(ninja?.currency.divine, p.leagueDay) ?? 193

const clone = (it: Item): Item => structuredClone(it)
const explicitMods = (it: Item) => (it.mods ?? []).filter(m => (m.kind === 'prefix' || m.kind === 'suffix') && !m.crafted && !m.veiled)
const changeable = (m: ItemMod) => !m.fractured && !m.mutated
const fam = (id: string) => catalogMods.get(id)?.families ?? []
const sameFamily = (a: string, b: string) => fam(a).some(f => fam(b).includes(f))
/** The same stats (a Shaper hybrid "attack speed + double damage" is no tier of plain attack speed, though one family). */
const sameStats = (a: string, b: string) => { const s = (id: string) => (catalogMods.get(id)?.stats ?? []).map(x => x.id).sort().join('|'); return s(a) === s(b) }

function poolsOf(it: Item): PoolEntry[] {
  const base = baseByName.get(it.baseType)
  if (!base) return []
  const keys = [base.pool, ...Object.keys(it.influences ?? {}).map(i => base.influence?.[i]).filter((k): k is string => !!k)]
  return keys.flatMap(k => poolOf(k, it.ilvl)).filter(e => e.weight > 0)
}
const effectOf = (it: Item, kind: ItemMod['kind']) => { const r = rulesOf(it); return kind === 'prefix' ? r.prefixEffect : r.suffixEffect }

function withModel<T>(model: 'builds' | 'hybrid', f: () => T): T {
  const before = X.rareModel
  X.rareModel = model
  try { return f() } finally { X.rareModel = before }
}
const fairH = (it: Item, p: Phase) => withModel('hybrid', () => fairValueChaos(it, p))
const fairB = (it: Item, p: Phase) => withModel('builds', () => fairValueChaos(it, p))
const rawH = (it: Item, p: Phase) => withModel('hybrid', () => hybridBaseFairValue(it, p))

function generate(p: Phase, n: number, seed: number): { rares: Item[]; magics: Item[] } {
  const rng = new Rng(seed), rares: Item[] = [], magics: Item[] = []
  for (let guard = 0; (rares.length < n || magics.length < n) && guard < n * 60; guard++) {
    const it = generateItem(rng, p)
    if (it.identified === false || it.corrupted || it.mirrored) continue
    if (it.rarity === 'rare' && rares.length < n) rares.push(it)
    else if (it.rarity === 'magic' && magics.length < n) magics.push(it)
  }
  return { rares, magics }
}

const q = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))] : 0 }
const fmt = (c: number, div: number) => (c >= div ? `${(c / div).toFixed(1)}d` : `${Math.round(c)}c`)
const pad = (s: string | number, n: number) => String(s).padEnd(n)
const lpad = (s: string | number, n: number) => String(s).padStart(n)
const label = (it: Item) => `${it.category ?? it.slot} ${it.baseType} i${it.ilvl}`

// ---- 1. Distribution ----
console.log(`=== Markt-Check: ${N} Rares je Phase, Seed ${SEED} ===\n`)
const sets = new Map<string, { rares: Item[]; magics: Item[] }>()
for (const p of PHASES) sets.set(p.id, generate(p, N, SEED))

console.log('--- Verteilung Rares (fairValueChaos) ---')
console.log(`${pad('Phase', 7)} ${pad('Modell', 8)} ${lpad('<=1c', 6)} ${lpad('p50', 7)} ${lpad('p90', 7)} ${lpad('p99', 7)} ${lpad('max', 8)}  ${lpad('>=1 Div', 8)}`)
for (const p of PHASES) {
  const { rares } = sets.get(p.id)!, div = divAt(p)
  for (const [name, f] of [['builds', fairB], ['hybrid', fairH], ['h-roh', rawH]] as const) {
    const v = rares.map(it => f(it, p))
    const cheap = v.filter(x => x <= 1).length / v.length, rich = v.filter(x => x >= div).length / v.length
    console.log(`${pad(p.id, 7)} ${pad(name, 8)} ${lpad((cheap * 100).toFixed(0) + '%', 6)} ${lpad(fmt(q(v, .5), div), 7)} ${lpad(fmt(q(v, .9), div), 7)} ${lpad(fmt(q(v, .99), div), 7)} ${lpad(fmt(Math.max(...v), div), 8)}  ${lpad((rich * 100).toFixed(1) + '%', 8)}`)
  }
}

console.log('\n--- Verteilung Magics (fairValueChaos, Woche 4) ---')
{
  const { magics } = sets.get('week4')!, div = divAt(W4)
  for (const [name, f] of [['builds', fairB], ['hybrid', fairH]] as const) {
    const v = magics.map(it => f(it, W4))
    console.log(`${pad(name, 8)} n=${v.length} <=1c ${(v.filter(x => x <= 1).length / v.length * 100).toFixed(0)}% p50 ${fmt(q(v, .5), div)} p90 ${fmt(q(v, .9), div)} p99 ${fmt(q(v, .99), div)} max ${fmt(Math.max(...v), div)}`)
  }
}

console.log('\n--- Woche 4 je Slot (hybrid, fairValueChaos) ---')
{
  const { rares } = sets.get('week4')!, div = divAt(W4)
  const bySlot = new Map<string, number[]>()
  for (const it of rares) (bySlot.get(it.slot) ?? bySlot.set(it.slot, []).get(it.slot)!).push(fairH(it, W4))
  for (const [slot, v] of [...bySlot].sort((a, b) => b[1].length - a[1].length))
    console.log(`${pad(slot, 8)} n=${lpad(v.length, 4)}  p50 ${lpad(fmt(q(v, .5), div), 6)}  p90 ${lpad(fmt(q(v, .9), div), 6)}  max ${lpad(fmt(Math.max(...v), div), 7)}`)
}

console.log('\n--- Woche 4: die 10 teuersten Rares (hybrid) ---')
{
  const { rares } = sets.get('week4')!, div = divAt(W4)
  const top = rares.map(it => ({ it, v: fairH(it, W4), r: rawH(it, W4), b: fairB(it, W4) })).sort((a, b) => b.v - a.v).slice(0, 10)
  for (const t of top) console.log(`${lpad(fmt(t.v, div), 7)} (roh ${fmt(t.r, div)}, builds ${fmt(t.b, div)})  ${label(t.it)}  ${explicitMods(t.it).map(m => `${m.id}#T${m.tier}`).join(', ')}`)
}

console.log('\n--- Woche 4: Wer traegt den Preis, Basis oder Mods? (hybrid roh, Items >= 1 Div) ---')
{
  const { rares } = sets.get('week4')!, div = divAt(W4)
  const asNormal = (it: Item) => refresh(Object.assign(clone(it), { rarity: 'normal' as const, mods: [], name: it.baseType }))
  const rich = rares.map(it => ({ it, v: rawH(it, W4) })).filter(x => x.v >= div)
  const byBase = rich.filter(x => rawH(asNormal(x.it), W4) >= 0.9 * x.v)
  console.log(`${rich.length} Rares >= 1 Div, davon vom Basispreis getragen (weisse Basis >= 90%): ${byBase.length}`)
  const bases = new Map<string, number>()
  for (const x of byBase) bases.set(x.it.baseType, (bases.get(x.it.baseType) ?? 0) + 1)
  console.log('  Basen: ' + [...bases].sort((a, b) => b[1] - a[1]).map(([b, n]) => `${b} ${n}x`).join(', '))
}

console.log('\n--- Woche 4: Endpreis gegen Hybrid-Rohwert (Reasons, Kategorie-Skala) ---')
{
  const { rares } = sets.get('week4')!
  const pairs = rares.map(it => ({ f: fairH(it, W4), r: rawH(it, W4) })).filter(x => x.r >= 1)
  const ratio = pairs.map(x => x.f / x.r)
  const capped = pairs.filter(x => x.f <= 8 && x.r > 12).length
  gates.push({ name: 'Auf <=8c gedrueckt, obwohl Hybrid >12c sagt', value: capped / Math.max(1, pairs.length), limit: 0.01, share: true })
  console.log(`Endpreis/Rohwert p10 ${q(ratio, .1).toFixed(2)} p50 ${q(ratio, .5).toFixed(2)} p90 ${q(ratio, .9).toFixed(2)} | auf <=8c gedrueckt (roh >12c): ${capped} von ${pairs.length}`)
}

// ---- 2. Metamorphic checks (week 4) ----
type Check = { name: string; expect: 'up' | 'down'; variant: (it: Item, rng: Rng) => Item | null }
const checks: Check[] = [
  {
    name: 'Bessere Rolls (alle Werte max)', expect: 'up',
    variant: it => perfectRolls(clone(it)),
  },
  {
    name: 'Ein Mod eine Tier-Stufe besser', expect: 'up',
    variant: (it, rng) => {
      const c = perfectRolls(clone(it)), pool = poolsOf(c)
      const cands = explicitMods(c).filter(changeable).filter(m => m.tier > 1)
        .map(m => ({ m, e: pool.find(e => e.tier === m.tier - 1 && sameFamily(e.def.id, m.id) && sameStats(e.def.id, m.id) && (e.def.generation === 1) === (m.kind === 'prefix')) }))
        .filter((x): x is { m: ItemMod; e: PoolEntry } => !!x.e)
      if (!cands.length) return null
      const { m, e } = rng.pick(cands)
      const better = rollMod(rng, e.def, m.kind, e, effectOf(c, m.kind))
      c.mods = c.mods!.map(x => (x === m ? better : x))
      return perfectRolls(refresh(c))
    },
  },
  {
    name: 'Nuetzlicher Mod gegen Schrott getauscht', expect: 'down',
    variant: (it, rng) => {
      const c = clone(it), pool = poolsOf(c)
      const useful = explicitMods(c).filter(changeable).filter(m => isModUseful(m.id))
      if (!useful.length) return null
      const m = rng.pick(useful)
      const rest = c.mods!.filter(x => x !== m)
      const junk = pool.filter(e => !isModUseful(e.def.id) && (e.def.generation === 1) === (m.kind === 'prefix')
        && !rest.some(x => sameFamily(x.id, e.def.id)) && !e.def.id.startsWith('AfflictionNotable'))
      if (!junk.length) return null
      const e = rng.weighted(junk, x => x.weight)!
      c.mods = c.mods!.map(x => (x === m ? rollMod(rng, e.def, m.kind, e, effectOf(c, m.kind)) : x))
      return refresh(c)
    },
  },
  {
    name: 'Schrott-Mod entfernt (Affix wird frei)', expect: 'up',
    variant: (it, rng) => {
      // Not on jewels: the bench crafts nothing on them, so an open affix there is no better than a weak mod.
      if (it.slot === 'jewel') return null
      const c = clone(it)
      const junk = explicitMods(c).filter(changeable).filter(m => !isModUseful(m.id))
      if (!junk.length || explicitMods(c).length <= 2) return null
      const m = rng.pick(junk)
      c.mods = c.mods!.filter(x => x !== m)
      return refresh(c)
    },
  },
  {
    name: 'Item-Level 86 (Mods gleich)', expect: 'up',
    variant: it => (it.ilvl >= 86 ? null : refresh(Object.assign(clone(it), { ilvl: 86 }))),
  },
]

function runCheck(c: Check, items: Item[], f: (it: Item, p: Phase) => number) {
  const rng = new Rng(SEED + 7)
  let n = 0, bad = 0
  const worst: { it: Item; before: number; after: number; dev: number }[] = []
  for (const it of items) {
    const v = c.variant(it, rng)
    if (!v) continue
    const before = f(it, W4), after = f(v, W4)
    n++
    const dev = c.expect === 'up' ? before / Math.max(after, 0.01) : after / Math.max(before, 0.01)
    // Wrong way by more than TOL and more than 1c (prices are whole chaos: 1c -> 2c is rounding, not a finding).
    const wrong = c.expect === 'up' ? after < before / (1 + TOL) - 1 : after > before * (1 + TOL) + 1
    if (wrong) { bad++; worst.push({ it, before, after, dev }) }
  }
  worst.sort((a, b) => b.dev - a.dev)
  return { n, bad, worst: worst.slice(0, 3) }
}

console.log(`\n=== Metamorphe Checks, Woche 4 (${N} Rares, Toleranz ${TOL * 100}%) ===`)
console.log(`${pad('Check', 42)} ${pad('Richtung', 9)} ${lpad('n', 5)}  ${lpad('builds', 14)}  ${lpad('hybrid', 14)}  ${lpad('h-roh', 14)}`)
const w4 = sets.get('week4')!.rares
const examples: string[] = []
for (const c of checks) {
  const rb = runCheck(c, w4, fairB), rh = runCheck(c, w4, fairH), rr = runCheck(c, w4, rawH)
  const cell = (r: { n: number; bad: number }) => `${r.bad} (${(r.bad / Math.max(1, r.n) * 100).toFixed(1)}%)`
  console.log(`${pad(c.name, 42)} ${pad(c.expect === 'up' ? 'steigt' : 'faellt', 9)} ${lpad(rh.n, 5)}  ${lpad(cell(rb), 14)}  ${lpad(cell(rh), 14)}  ${lpad(cell(rr), 14)}`)
  gates.push({ name: `Metamorph: ${c.name} (hybrid, falsch)`, value: rh.bad / Math.max(1, rh.n), limit: 0.01, share: true })
  for (const w of rr.worst) examples.push(`  [${c.name}] h-roh ${fmt(w.before, divAt(W4))} -> ${fmt(w.after, divAt(W4))}  ${label(w.it)}`)
}
if (examples.length) { console.log('\nSchlimmste Faelle (Hybrid-Rohwert):'); for (const e of examples) console.log(e) }

// League curve: the same item on every phase's day. Starter rares (< 30c in week 4) should not get dearer later;
// endgame rares (> 2 Div in week 4) should stay within 1.5x in divines.
console.log('\n=== Liga-Kurve (dieselben Woche-4-Items an jedem Phasen-Tag) ===')
for (const [model, f] of [['hybrid', fairH], ['h-roh', rawH]] as const) {
  console.log(`[${model}]`)
  let starters = 0, starterUp = 0, endgame = 0, endgameDrift = 0
  const ex: string[] = []
  for (const it of w4) {
    const vals = PHASES.map(p => f(it, p)), divs = PHASES.map((p, i) => vals[i] / divAt(p))
    const w4v = vals[2]
    if (w4v < 30) {
      starters++
      const up = (a: number, b: number) => b > a * (1 + TOL) + 1 // 1c for whole-chaos rounding
      if (up(vals[0], vals[1]) || up(vals[1], vals[2]) || up(vals[2], vals[3])) {
        starterUp++
        if (ex.length < 3) ex.push(`  Starter ${vals.map(v => Math.round(v) + 'c').join(' / ')}  ${label(it)}`)
      }
    } else if (w4v > 2 * divAt(W4)) {
      endgame++
      const lo = Math.min(...divs), hi = Math.max(...divs)
      if (hi / lo > 1.5) {
        endgameDrift++
        if (ex.length < 6) ex.push(`  Endgame ${divs.map(d => d.toFixed(1) + 'd').join(' / ')}  ${label(it)}`)
      }
    }
  }
  console.log(`Starter (<30c W4): ${starters}, davon spaeter teurer: ${starterUp} (${(starterUp / Math.max(1, starters) * 100).toFixed(1)}%)`)
  console.log(`Endgame (>2 Div W4): ${endgame}, davon in Divine ueber 1,5x geschwankt: ${endgameDrift} (${(endgameDrift / Math.max(1, endgame) * 100).toFixed(1)}%)`)
  for (const e of ex) console.log(e)
}

// Determinism: the same item twice gives the same price.
{
  let diff = 0
  for (const it of w4.slice(0, 200)) if (fairH(it, W4) !== fairH(clone(it), W4)) diff++
  console.log(`\nDeterminismus (200 Items zweimal bewertet): ${diff} Abweichungen`)
  gates.push({ name: 'Determinismus (Abweichungen)', value: diff, limit: 0, share: false })
}

console.log('\n=== Gates ===')
const show = (g: (typeof gates)[number], v: number) => (g.share ? `${(v * 100).toFixed(1)}%` : String(v))
for (const g of gates) console.log(`${g.value <= g.limit ? 'PASS' : 'FAIL'}  ${g.name}: ${show(g, g.value)} (Grenze ${show(g, g.limit)})`)
const failed = gates.filter(g => g.value > g.limit).length
console.log(failed ? `${failed} von ${gates.length} Gates nicht bestanden` : `alle ${gates.length} Gates bestanden`)
if (failed) process.exitCode = 1
