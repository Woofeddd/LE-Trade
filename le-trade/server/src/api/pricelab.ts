// Price Lab (/pricelab): generate rares and see how Cost-to-Recreate prices them, with the build demand per affix.
//  GET /api/pricelab/meta                                       categories and phases to pick from
//  GET /api/pricelab/generate?category=&phase=&n=&minChaos=&seed=  n generated rares (fair value >= minChaos), priced
//  GET /api/pricelab/uniques?phase=                             every unique: poe.ninja price at the phase's day, build usage
//  GET /api/pricelab/timeless?name=&seed=&conqueror=&phase=      a timeless jewel's price and what it does at its best socket
//                                                                (no name: the jewels with their seed ranges and conquerors)
import type { FastifyInstance } from 'fastify'
import { catalogBases, catalogUniques } from '../domain/catalog.ts'
import { ninja, seriesAt, uniquePriceAt } from '../domain/ninja.ts'
import { phaseTable } from '../domain/data.ts'
import { generateItem } from '../domain/generator.ts'
import { Rng } from '../domain/rng.ts'
import { estimateCostToRecreate } from '../domain/valuation-c2r.ts'
import { buildKeysOf, buildShareOf, buildUniques } from '../domain/usage.ts'
import { fairValueChaos } from '../domain/valuation.ts'
import { valuation } from '../domain/data.ts'
import { effectsAt, socketLandmarks, timelessByName, timelessJewels, timelessText, timelessValue } from '../domain/timeless.ts'
import type { Item } from '../domain/types.ts'
import { itemJson } from './item-json.ts'
import { LEAGUE } from './trade.ts'

const categories = [...new Set(catalogBases.filter(b => b.rare !== false && b.category !== 'map' && b.category !== 'flask' && b.category !== 'tincture' && b.category !== 'weapon.rod').map(b => b.category))].sort()

function priced(item: Item, phase: (typeof phaseTable.phases)[number]) {
  const c = estimateCostToRecreate(item, phase)
  const key = c.build?.key ?? buildKeysOf(item)[0]
  const target = new Map(c.targetMods.map(t => [t.id, t as typeof t & { demandWeight?: number }]))
  const mods = (item.mods ?? []).filter(m => m.kind === 'prefix' || m.kind === 'suffix').map(m => {
    const t = target.get(m.id)
    return {
      text: m.lines.map(l => l.text).join(' / '), kind: m.kind, tier: m.tier, tierCount: m.tierCount ?? null,
      buildShare: buildShareOf(key, m.id),
      target: !!t, primaryTier: t?.primaryTier ?? null, utility: t ? +t.utility.toFixed(2) : null,
      searchWeight: t?.demandWeight ?? null, crafted: t?.crafted ?? false, fractured: t?.fractured ?? false,
      dead: c.deadMods.includes(m.id),
    }
  })
  return {
    item: itemJson(item, LEAGUE),
    fairChaos: fairValueChaos(item, phase),
    c2r: {
      fairChaos: c.fairChaos, rawCraftChaos: c.rawCraftChaos, demandFactor: c.demandFactor, divChaos: c.divChaos,
      bestPath: c.bestPath, bestDetail: c.bestDetail, topPaths: c.topPaths, archetype: c.archetype, archetypePop: c.archetypePop,
      build: c.build ?? null, steps: c.steps ?? null, ceiling: c.ceiling ?? null, formula: c.formula ?? [], notInLocalExile: c.localExileSteps ?? [],
    },
    mods,
  }
}

export function registerPriceLabApi(app: FastifyInstance): void {
  // Every unique of the catalog plus the ones builds wear that it lacks; Foulborn copies count with their unique.
  app.get<{ Querystring: { phase?: string } }>('/api/pricelab/uniques', async (req, reply) => {
    const phase = phaseTable.phases.find(p => p.id === (req.query.phase ?? phaseTable.default))
    if (!phase) return reply.code(400).send({ error: 'unknown phase' })
    const { builds, uniques } = buildUniques()
    const usage = new Map<string, { builds: number; foulborn: number; archetypes: Record<string, number> }>()
    for (const [name, u] of Object.entries(uniques)) {
      const plain = name.replace(/^Foulborn /, '')
      const x = usage.get(plain) ?? { builds: 0, foulborn: 0, archetypes: {} }
      x.builds += u.builds
      if (plain !== name) x.foulborn += u.builds
      for (const [a, k] of Object.entries(u.archetypes)) x.archetypes[a] = (x.archetypes[a] ?? 0) + k
      usage.set(plain, x)
    }
    const rows = catalogUniques.map(u => ({ name: u.name, base: u.base, category: u.category, icon: u.icon, chaos: uniquePriceAt(u.name, u.base, phase.leagueDay) }))
    const known = new Set(rows.map(r => r.name))
    for (const name of usage.keys()) if (!known.has(name)) rows.push({ name, base: '', category: '', icon: '', chaos: uniquePriceAt(name, '', phase.leagueDay) })
    const divChaos = seriesAt(ninja?.currency.divine, phase.leagueDay) ?? 193
    return {
      builds, divChaos,
      uniques: rows.map(r => { const u = usage.get(r.name); return { ...r, chaos: r.chaos == null ? null : Math.round(r.chaos), builds: u?.builds ?? 0, share: +((u?.builds ?? 0) / builds).toFixed(4), foulborn: u?.foulborn ?? 0, archetypes: u?.archetypes ?? {} } }),
    }
  })

  // Same factor as valuation.ts uniqueCopyValue (on poe.ninja's typical copy; corruption aside).
  app.get<{ Querystring: { name?: string; seed?: string; conqueror?: string; phase?: string } }>('/api/pricelab/timeless', async (req, reply) => {
    const q = req.query
    if (!q.name) return { jewels: timelessJewels.map(j => ({ name: j.name, minSeed: j.minSeed * j.displayMultiplier, maxSeed: j.maxSeed * j.displayMultiplier, step: j.displayMultiplier, conquerors: j.conquerors.map(c => c.name) })) }
    const j = timelessByName.get(q.name), phase = phaseTable.phases.find(p => p.id === (q.phase ?? phaseTable.default))
    const c = j?.conquerors.find(x => x.name === q.conqueror) ?? j?.conquerors[0]
    if (!j || !c || !phase) return reply.code(400).send({ error: 'unknown jewel, conqueror or phase' })
    // The seed as the jewel shows it (Elegant Hubris: x20 the stored one).
    const shown = Number(q.seed), seed = shown / j.displayMultiplier
    if (!Number.isInteger(seed) || seed < j.minSeed || seed > j.maxSeed) return reply.code(400).send({ error: `seed must be ${j.displayMultiplier > 1 ? `a multiple of ${j.displayMultiplier} ` : 'a whole number '}in ${j.minSeed * j.displayMultiplier}..${j.maxSeed * j.displayMultiplier}` })
    const v = timelessValue({ name: j.name, mods: [{ id: 'UniqueJewelAlternateTreeInRadius', values: [j.version, seed, c.index, 1500] }] }, (valuation as any).timeless)!
    const typical = uniquePriceAt(j.name, 'Timeless Jewel', phase.leagueDay)
    const spec = { version: j.version, seed, conqueror: c.index, conquerorVersion: c.version }
    const used = new Set(v.best?.nodes ?? [])
    const effects = v.best ? effectsAt(v.best.socket, spec).map(e => ({
      node: e.original.name, type: e.original.type, used: used.has(e.node), replaces: e.alt.replaces, name: e.alt.name,
      lines: timelessText(e.alt.stats), was: e.alt.replaces ? timelessText(e.original.stats) : [],
    })) : []
    return {
      name: j.name, seed: shown, conqueror: c.name, typical: typical == null ? null : Math.round(typical), chaos: typical == null ? null : Math.round(typical * v.factor),
      divChaos: seriesAt(ninja?.currency.divine, phase.leagueDay) ?? 193,
      value: { ...v, best: v.best && { socket: v.best.socket, percentile: v.best.percentile, near: socketLandmarks(v.best.socket), buildNodes: v.best.nodes.length } },
      effects,
    }
  })

  app.get('/api/pricelab/meta', async () => ({ categories, phases: phaseTable.phases.map(p => ({ id: p.id, day: p.leagueDay })), default: phaseTable.default }))

  app.get<{ Querystring: { category?: string; phase?: string; n?: string; minChaos?: string; seed?: string } }>('/api/pricelab/generate', async (req, reply) => {
    const q = req.query
    const phase = phaseTable.phases.find(p => p.id === (q.phase ?? phaseTable.default))
    if (!phase) return reply.code(400).send({ error: 'unknown phase' })
    if (q.category && !categories.includes(q.category)) return reply.code(400).send({ error: 'unknown category' })
    const n = Math.min(50, Math.max(1, Number(q.n) || 10))
    const minChaos = Math.max(0, Number(q.minChaos) || 0)
    const seed = Number(q.seed) || Date.now() % 2 ** 31
    const rng = new Rng(seed)
    const out: ReturnType<typeof priced>[] = []
    // Most drops are junk: roll until n rares clear minChaos, within a budget so a high bar cannot hang the server.
    for (let tries = 0; out.length < n && tries < 4000; tries++) {
      const category = q.category ?? categories[rng.int(0, categories.length - 1)]
      const item = generateItem(rng, phase, { category, ilvl: rng.int(phase.minIlvl, phase.maxIlvl), normal: false, magic: false })
      if (item.rarity !== 'rare') continue
      if (minChaos && fairValueChaos(item, phase) < minChaos) continue
      out.push(priced(item, phase))
    }
    return { seed, phase: phase.id, items: out.sort((a, b) => b.fairChaos - a.fairChaos) }
  })
}
