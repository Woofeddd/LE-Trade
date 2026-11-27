// Listing sales follow the league: sellable from which value at which phase, and how fast (domain/demand.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { phaseTable } from '../src/domain/data.ts'
import { affordShare, expectedSaleMinutes, normalCdf, upgradeShare } from '../src/domain/demand.ts'
import type { Phase } from '../src/domain/types.ts'

const phase = (id: string) => (phaseTable.phases as Phase[]).find(p => p.id === id)!
const day1 = phase('day1'), week4 = phase('week4'), late = phase('late')

test('normal CDF', () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-7)
  assert.ok(Math.abs(normalCdf(1.96) - 0.975) < 1e-3)
  assert.ok(Math.abs(normalCdf(-1.96) - 0.025) < 1e-3)
})

test('day 1 everything cheap sells within minutes; very expensive items wait for rich buyers', () => {
  assert.ok(expectedSaleMinutes(1, 1, day1) < 30)
  assert.ok(expectedSaleMinutes(10, 10, day1) < 30)
  assert.ok(expectedSaleMinutes(1000, 1000, day1) > expectedSaleMinutes(100, 100, day1) * 5)
})

test('as the league gears up, cheap rares stop selling', () => {
  assert.equal(expectedSaleMinutes(1, 1, week4), Infinity)
  assert.equal(expectedSaleMinutes(3, 3, late), Infinity)
  assert.ok(expectedSaleMinutes(10, 10, week4) < 120)
  assert.ok(expectedSaleMinutes(100, 100, late) < 6 * 60)
  assert.ok(upgradeShare(5, day1) > upgradeShare(5, week4) && upgradeShare(5, week4) > upgradeShare(5, late))
  assert.ok(affordShare(500, late) > affordShare(500, day1))
})

test('fewer players late in the league: good items take longer than in week 4', () => {
  assert.ok(expectedSaleMinutes(100, 100, late) > expectedSaleMinutes(100, 100, week4) * 3)
})

test('overpricing slows sales, underpricing speeds them up, strong affixes sell faster, uniques have a lower bar', () => {
  assert.ok(expectedSaleMinutes(50, 100, week4) > expectedSaleMinutes(50, 50, week4) * 10)
  assert.ok(expectedSaleMinutes(50, 25, week4) < expectedSaleMinutes(50, 50, week4))
  assert.ok(expectedSaleMinutes(50, 50, week4, { strong: true }) < expectedSaleMinutes(50, 50, week4))
  assert.ok(expectedSaleMinutes(5, 5, week4, { unique: true }) < expectedSaleMinutes(5, 5, week4))
})
