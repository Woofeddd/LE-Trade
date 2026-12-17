// The expensive half of a new listing: which item (farmer, unique, gem, staged or floor drop), made ready for sale, and
// its Fair Value. The Market lists it (seller, asking price, merchant, ages) on its own thread. A full market fill makes
// tens of thousands of these, so they run in chunks: in process, or on worker threads (listing-worker.ts) when the fill is
// big. Each chunk has its own random stream (a sub-seed of the fill's seed), so the market is the same whichever way it
// was made and however many threads made it.
import { priceAdjust, type PriceAdjust } from './price-adjust.ts'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { pathToFileURL } from 'node:url'
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads'
import { baseByName } from './catalog.ts'
import { generation } from './data.ts'
import { farmItem, farmerTable, type FarmedItem } from './farmers.ts'
import { generateGem } from './gems.ts'
import { generateMap } from './maps.ts'
import { generateMisc } from './misc.ts'
import { addMovementSpeed, generateItem, generateUnique, maxSockets } from './generator.ts'
import { applySpecials, floorDivines } from './specials.ts'
import { needsMovementSpeed, curation, prepareForSale, reasonFloorDivines, wouldList } from './reasons.ts'
import { generateStageItem, stageAt, stageTable } from './stage-gen.ts'
import { fairValueChaos } from './valuation.ts'
import { Rng } from './rng.ts'
import { BUNDLED } from '../paths.ts'
import type { SupplyFeedback } from './agents/feedback.ts'
import type { MarketEvents } from './events.ts'
import type { Item, Phase } from './types.ts'

/** What a listing's value depends on besides the item: the phase, the market's clock, the divine's price in chaos, the
 *  supply feedback (scarcity) and the market events (price factors). */
export interface GenCtx { phase: Phase; now: number; divChaos: number; feedback: SupplyFeedback; events: MarketEvents }

/** A made listing, not listed yet: the item, its Fair Value, the model's value of it at the phase (`base`, kept on the
 *  offer so revaluing it the same day costs no valuation) and the farmer's terms (bulk copies with their own values). */
export interface Made {
  item: Item; fair: number; base: number
  farmed: Omit<FarmedItem, 'item' | 'extra'> | null
  extra?: { item: Item; fair: number; base: number }[]
}

/** Fair Value on this market: the model's value (`base`, fairValueChaos at the phase), scarcity and events, at least
 *  the divine floors (specials.json). */
export function fairValueIn(ctx: GenCtx, item: Item, base = fairValueChaos(item, ctx.phase)): number {
  const v = base * ctx.feedback.scarcity(item, ctx.now) * ctx.events.priceFactor(item, ctx.now)
  // Floors in divines (specials.json): premium bases, Delve-only mods, alternate art and bugged items.
  const floor = Math.max(floorDivines(item), reasonFloorDivines(item))
  return floor > 0 ? Math.max(v, floor * ctx.divChaos) : v
}

/** The share of a phase's listings that are maps, fragments, embers ... : what makeListing's rolls below come to. */
export function extrasShare(phase: Phase): number {
  const map = generation.mapShare ?? 0, misc = generation.miscShare ?? 0
  return (1 - farmerTable.share) * (1 - phase.uniqueShare) * (1 - (generation.gemShare ?? 0)) * (map + (1 - map) * misc)
}

/** One listing's item and value. `forced`: list this item (supply shocks, the uniques of a fresh market). */
export function makeListing(rng: Rng, ctx: GenCtx, initial = false, forced?: Item): Made {
  const phase = ctx.phase
  // Farmers (farmers.json): a share of what is listed comes from players who run one kind of content, or craft.
  const farmed = forced || rng.next() >= farmerTable.share ? null : farmItem(rng, phase, initial ? 0.33 : 1)
  const unique = forced ?? farmed?.item ?? (rng.next() < phase.uniqueShare ? generateUnique(rng, phase) : null)
  // Skill and support gems: a poe.ninja variant (generation.json gemShare of the rest).
  // Maps (maps.ts): generation.json mapShare of the rest; corpses, embers, fragments ... (misc.ts): miscShare of the rest.
  const gem = unique ? null : rng.next() < (generation.gemShare ?? 0) ? generateGem(rng, phase)
    : rng.next() < (generation.mapShare ?? 0) ? generateMap(rng, phase)
    : rng.next() < (generation.miscShare ?? 0) ? generateMisc(rng, phase) : null
  // A seller lists what has a reason to sell (reasons.ts): most junk asking real money, and boots without movement
  // speed, never reach the market; another item is drawn in their place.
  // Tiered generation (stages.json): most items come as a player of a progression stage drawn by league day lists them
  // (one item, one valuation); floorShare stay unfiltered floor drops, kept only when the seller has a reason to list.
  const staged = unique || gem || rng.next() < stageTable.floorShare ? undefined
    : generateStageItem(rng, stageAt(rng, phase.leagueDay), phase)?.item
  let item = unique ?? gem ?? staged ?? generateItem(rng, phase)
  for (let t = 0; t < 6 && !unique && !gem && !staged && !wouldList(rng, item, fairValueChaos(item, phase)); t++) item = generateItem(rng, phase)
  // Boots that still have no movement speed: most sellers would have rolled or crafted it first (curation.json bootsAddMs).
  if (!unique && !gem && needsMovementSpeed(item) && rng.next() < (curation.bootsAddMs ?? 0)) addMovementSpeed(rng, item)
  // Rare finds (specials.json): alternate art, Reflecting Mist halves, bugged items.
  if (!forced) applySpecials(rng, item)
  let base = fairValueChaos(item, phase)
  let fair = fairValueIn(ctx, item, base)
  // Dear items come ready for sale (curation.json forSale): linked, qualitied, coloured sockets.
  if (!forced && readyForSale(rng, item, fair / ctx.divChaos)) { base = fairValueChaos(item, phase); fair = fairValueIn(ctx, item, base) }
  const terms = farmed ? (({ item: _i, extra: _e, ...t }) => t)(farmed) : null
  const valued = (x: Item) => { const b = fairValueChaos(x, phase); return { item: x, fair: fairValueIn(ctx, x, b), base: b } }
  return { item, fair, base, farmed: terms, ...(farmed?.extra?.length ? { extra: farmed.extra.map(valued) } : {}) }
}

/** curation.json forSale for one listing; true when it changed the item. */
function readyForSale(rng: Rng, item: Item, fairDivines: number): boolean {
  const base = baseByName.get(item.baseType)
  const max = base ? maxSockets(base, [...(item.implicits ?? []), ...(item.mods ?? [])]) : 0
  return prepareForSale(rng, item, fairDivines, max, base?.req ?? { str: 0, dex: 0, int: 0 })
}

/** Listings per chunk: each chunk is one random stream and one unit of work for a thread. */
export const CHUNK = 250

export interface Chunk { seed: number; count: number }
/** The chunks of a fill of `n` listings from `seed`. */
export function chunksOf(seed: number, n: number): Chunk[] {
  return Array.from({ length: Math.ceil(Math.max(0, n) / CHUNK) }, (_, k) => ({ seed: (seed ^ Math.imul(k + 1, 0x9e3779b1)) >>> 0, count: Math.min(CHUNK, n - k * CHUNK) }))
}

export function makeChunk(c: Chunk, ctx: GenCtx): Made[] {
  const rng = new Rng(c.seed)
  return Array.from({ length: c.count }, () => makeListing(rng, ctx, true))
}

/** Worker threads for a fill: LE_WORKERS (0 or 1 = none), else min(4, cores - 2), at least 1. */
export function workerCount(): number {
  const env = process.env.LE_WORKERS
  if (env !== undefined && env !== '') { const n = Number(env); return Number.isFinite(n) ? Math.max(0, Math.min(16, Math.floor(n))) : 0 }
  return Math.min(4, Math.max(1, availableParallelism() - 2))
}

/** Fills below this many listings run in process: starting the threads costs more than they save. */
export const MIN_FOR_WORKERS = 3000

/** What a worker needs to rebuild the market's state for valuing (listing-worker.ts). */
export interface WorkerInit {
  leagueSeed: number; phase: Phase; now: number; divChaos: number
  feedback: SupplyFeedback['state']; events: MarketEvents['state']; priceAdjust: PriceAdjust
  chunks: Chunk[]; shared: SharedArrayBuffer; port: MessagePort; file: string; tsx?: string
}

const workerFile = (): string => BUNDLED ? new URL('./le-trade-worker.mjs', import.meta.url).href : new URL('./listing-worker.ts', import.meta.url).href

// The worker's bootstrap: from source, register tsx first (a worker does not inherit the loader); load the worker module; when that fails, say so to the main thread (which waits synchronously
// and would not see an 'error' event (the other workers take the chunks; with none left the main thread makes them).
const BOOT = `
const { workerData } = require('node:worker_threads')
const tsx = workerData.tsx ? import(workerData.tsx).then(a => a.register()) : Promise.resolve()
tsx.then(() => import(workerData.file)).then(m => m.run(workerData)).catch(e => {
  workerData.port.postMessage({ error: String((e && e.stack) || e) })
  const s = new Int32Array(workerData.shared); Atomics.add(s, 0, 1); Atomics.notify(s, 0)
})`

/** Every listing of a fill of `n` from `seed`, in chunk order. With `threads` > 1 and a fill of at least `minForWorkers`
 *  the chunks are shared out to worker threads; the main thread waits for them (the market is built before it serves). A
 *  chunk a worker could not make (it failed or did not start) is made in process. */
export function buildListings(seed: number, n: number, ctx: GenCtx, leagueSeed: number,
  opts: { threads?: number; minForWorkers?: number } = {}): Made[] {
  const chunks = chunksOf(seed, n)
  const threads = Math.min(opts.threads ?? workerCount(), chunks.length)
  if (threads <= 1 || n < (opts.minForWorkers ?? MIN_FOR_WORKERS)) return chunks.flatMap(c => makeChunk(c, ctx))
  const { sig, ports, workers } = startWorkers(threads, chunks, ctx, leagueSeed)
  const results: (Made[] | undefined)[] = new Array(chunks.length)
  try {
    // A message per chunk ({k, made}, or {k, error} when making it threw) and one {error} for a worker that did not start.
    let done = 0, dead = 0, warned = false
    const drain = () => {
      for (const p of ports) for (let m = receiveMessageOnPort(p); m; m = receiveMessageOnPort(p)) {
        const msg = m.message as { k?: number; made?: Made[]; error?: string }
        if (msg.error && !warned) { warned = true; console.warn(`[le-trade] listing worker failed, its chunks are made here: ${msg.error.split(String.fromCharCode(10))[0]}`) }
        if (msg.k === undefined) dead++
        else { done++; if (msg.made) results[msg.k] = msg.made }
      }
    }
    // Wait until every chunk is back or no worker started; a stall (no chunk for 2 minutes) ends the wait too.
    for (;;) {
      const seen = Atomics.load(sig, 0)
      drain()
      if (done >= chunks.length || dead >= threads) break
      if (Atomics.wait(sig, 0, seen, 120_000) === 'timed-out') { drain(); break }
    }
  } finally {
    for (const w of workers) void w.terminate()
    for (const p of ports) p.close()
  }
  return chunks.flatMap((c, k) => results[k] ?? makeChunk(c, ctx))
}

/** Worker threads taking `chunks` off a shared counter (listing-worker.ts); `sig[0]` counts the chunks finished. */
function startWorkers(threads: number, chunks: Chunk[], ctx: GenCtx, leagueSeed: number): { sig: Int32Array; ports: MessagePort[]; workers: Worker[] } {
  // shared[0]: chunks finished (a counter to wait on), shared[1]: the next chunk to take.
  const shared = new SharedArrayBuffer(8)
  const ports: MessagePort[] = [], workers: Worker[] = []
  const init = { leagueSeed, phase: ctx.phase, now: ctx.now, divChaos: ctx.divChaos, feedback: ctx.feedback.state, events: ctx.events.state, priceAdjust: priceAdjust(), chunks, shared, file: workerFile(),
    ...(BUNDLED ? {} : { tsx: pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm/api')).href }) }
  for (let i = 0; i < threads; i++) {
    const { port1, port2 } = new MessageChannel()
    ports.push(port1)
    workers.push(new Worker(BOOT, { eval: true, workerData: { ...init, port: port2 }, transferList: [port2] }))
  }
  return { sig: new Int32Array(shared), ports, workers }
}

/** Listings made in process per turn of the event loop in a background fill (~25 ms of valuing). */
const SLICE = 40

/** buildListings without blocking the server: `take` gets the listings in chunk order as they are made (a slice at a
 *  time in process, a chunk at a time from the workers) and returns false to stop the fill. Requests and ticks run
 *  between them. Same listings as buildListings. */
export async function buildListingsAsync(seed: number, n: number, ctx: GenCtx, leagueSeed: number, take: (made: Made[]) => boolean,
  opts: { threads?: number; minForWorkers?: number } = {}): Promise<void> {
  const chunks = chunksOf(seed, n)
  const threads = Math.min(opts.threads ?? workerCount(), chunks.length)
  // In process, in slices: the same random stream as makeChunk.
  const makeHere = async (c: Chunk): Promise<boolean> => {
    const rng = new Rng(c.seed)
    for (let i = 0; i < c.count; i += SLICE) {
      if (!take(Array.from({ length: Math.min(SLICE, c.count - i) }, () => makeListing(rng, ctx, true)))) return false
      await new Promise(r => setImmediate(r))
    }
    return true
  }
  let next = 0
  const results: (Made[] | undefined)[] = new Array(chunks.length)
  if (threads > 1 && n >= (opts.minForWorkers ?? MIN_FOR_WORKERS)) {
    const { ports, workers } = startWorkers(threads, chunks, ctx, leagueSeed)
    const stopped = await new Promise<boolean>(resolve => {
      let dead = 0, timer: NodeJS.Timeout | undefined
      const finish = (stop: boolean) => { clearTimeout(timer); for (const w of workers) void w.terminate(); for (const p of ports) p.close(); resolve(stop) }
      // A stall (no chunk for 2 minutes) ends the wait; the rest is made in process.
      const stall = () => { clearTimeout(timer); timer = setTimeout(() => finish(false), 120_000) }
      stall()
      for (const p of ports) p.on('message', (msg: { k?: number; made?: Made[]; error?: string }) => {
        stall()
        if (msg.k === undefined) { if (msg.error) console.warn(`[le-trade] listing worker failed, its chunks are made here: ${msg.error.split(String.fromCharCode(10))[0]}`); if (++dead >= threads) finish(false); return }
        // A chunk the worker could not make is made here at once (rare; blocks for one chunk).
        results[msg.k] = msg.made ?? makeChunk(chunks[msg.k]!, ctx)
        for (; next < chunks.length && results[next]; next++) { if (!take(results[next]!)) return finish(true); results[next] = undefined }
        if (next >= chunks.length) finish(false)
      })
    })
    if (stopped) return
  }
  for (; next < chunks.length; next++) {
    const got = results[next]
    if (got ? !take(got) : !(await makeHere(chunks[next]!))) return
  }
}
