// A market fill on worker threads (listing-gen.ts, listing-worker.ts) makes the same listings as one in process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { phaseTable } from '../src/domain/data.ts'
import { League, setLeague } from '../src/domain/league.ts'
import { SupplyFeedback } from '../src/domain/agents/feedback.ts'
import { MarketEvents } from '../src/domain/events.ts'
import { setGenerationBias } from '../src/domain/generator.ts'
import { buildListings, buildListingsAsync, chunksOf, CHUNK, type GenCtx, type Made } from '../src/domain/listing-gen.ts'

// Item ids are random (randomUUID), a Valdo Map's reward unique's too: blanked before comparing.
const noId = (it: Made['item']) => ({ ...it, id: '', ...(it.map?.reward ? { map: { ...it.map, reward: { ...it.map.reward, id: '' } } } : {}) })
const sig = (m: Made) => JSON.stringify({ ...m, item: noId(m.item), extra: m.extra?.map(x => ({ ...x, item: noId(x.item) })) })

test('chunks: own sub-seeds, CHUNK listings each, the rest in the last', () => {
  const c = chunksOf(7, CHUNK * 2 + 3)
  assert.deepEqual(c.map(x => x.count), [CHUNK, CHUNK, 3])
  assert.equal(new Set(c.map(x => x.seed)).size, 3)
})

test('a fill on two worker threads equals the same fill in process', () => {
  const seed = 4242
  setLeague(new League(seed))
  const feedback = new SupplyFeedback(undefined, SupplyFeedback.empty(0))
  setGenerationBias(feedback)
  const ctx: GenCtx = { phase: phaseTable.phases.find(p => p.id === 'week4')!, now: Date.now(), divChaos: 190, feedback, events: new MarketEvents() }
  const n = CHUNK + 40
  const here = buildListings(99, n, ctx, seed, { threads: 1 })
  const threads = buildListings(99, n, ctx, seed, { threads: 2, minForWorkers: 0 })
  assert.equal(here.length, n)
  assert.equal(threads.length, n)
  for (let i = 0; i < n; i++) assert.equal(sig(threads[i]), sig(here[i]), `listing ${i}`)
})

test('a background fill (in process and on workers) lists the same, in order, and stops when told', async () => {
  const seed = 4242
  setLeague(new League(seed))
  const feedback = new SupplyFeedback(undefined, SupplyFeedback.empty(0))
  setGenerationBias(feedback)
  const ctx: GenCtx = { phase: phaseTable.phases.find(p => p.id === 'week4')!, now: Date.now(), divChaos: 190, feedback, events: new MarketEvents() }
  const n = CHUNK + 40
  const here = buildListings(99, n, ctx, seed, { threads: 1 })
  for (const threads of [1, 2]) {
    const got: Made[] = []
    await buildListingsAsync(99, n, ctx, seed, m => { got.push(...m); return true }, { threads, minForWorkers: 0 })
    assert.equal(got.length, n, `threads ${threads}`)
    for (let i = 0; i < n; i++) assert.equal(sig(got[i]!), sig(here[i]!), `threads ${threads}, listing ${i}`)
    let calls = 0
    await buildListingsAsync(99, n, ctx, seed, () => ++calls < 2, { threads, minForWorkers: 0 })
    assert.equal(calls, 2, `threads ${threads}: stops after the first refusal`)
  }
})
