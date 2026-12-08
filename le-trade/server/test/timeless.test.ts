import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Rng } from '../src/domain/rng.ts'
import { timelessByName, timelessValue } from '../src/domain/timeless.ts'

const jewel = (name: string, seed: number, conqueror = 1) => ({ name, mods: [{ id: 'UniqueJewelAlternateTreeInRadius', values: [timelessByName.get(name)!.version, seed, conqueror, 1500] }] })

test('a random timeless seed is worth a typical copy; a seed builds want is worth many', () => {
  const j = timelessByName.get('Lethal Pride')!, rng = new Rng(9), f: number[] = []
  for (let i = 0; i < 60; i++) f.push(timelessValue(jewel(j.name, rng.int(j.minSeed, j.maxSeed)))!.seedFactor)
  f.sort((a, b) => a - b)
  assert.equal(f[30], 1)
  // Elegant Hubris 14140 (stored 707) with Caspiro: a top seed for the scraped builds.
  assert.ok(timelessValue(jewel('Elegant Hubris', 707, 2))!.seedFactor > 10)
})

test('Militant Faith sells by its conqueror: every seed is the same', () => {
  const a = timelessValue(jewel('Militant Faith', 2001))!, b = timelessValue(jewel('Militant Faith', 9999))!
  assert.equal(a.seedFactor, 1)
  assert.equal(a.factor, b.factor)
})
