// A worker thread of a market fill (listing-gen.ts buildListings): rebuilds the state that valuing reads (league, supply
// feedback, market events), then takes chunks off the shared counter until none are left, posting each chunk's listings.
// Bundled as dist/le-trade-worker.mjs beside the server (scripts/bundle.ts).
import { League, setLeague } from './league.ts'
import { setGenerationBias } from './generator.ts'
import { SupplyFeedback } from './agents/feedback.ts'
import { MarketEvents } from './events.ts'
import { setPriceAdjust } from './price-adjust.ts'
import { makeChunk, type GenCtx, type WorkerInit } from './listing-gen.ts'

export function run(d: WorkerInit): void {
  setLeague(new League(d.leagueSeed))
  setPriceAdjust(d.priceAdjust)
  const feedback = new SupplyFeedback(undefined, d.feedback)
  setGenerationBias(feedback)
  const ctx: GenCtx = { phase: d.phase, now: d.now, divChaos: d.divChaos, feedback, events: new MarketEvents(d.events) }
  const sig = new Int32Array(d.shared)
  for (let k = Atomics.add(sig, 1, 1); k < d.chunks.length; k = Atomics.add(sig, 1, 1)) {
    try { d.port.postMessage({ k, made: makeChunk(d.chunks[k], ctx) }) } catch (e) { d.port.postMessage({ k, error: String((e as Error)?.stack ?? e) }) }
    Atomics.add(sig, 0, 1)
    Atomics.notify(sig, 0)
  }
  d.port.close()
}
