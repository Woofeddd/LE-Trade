import { test } from 'node:test'
import assert from 'node:assert/strict'
import { autoPriceNotes } from '../src/api/le.ts'
import type { GameItem } from '../src/domain/game-item.ts'

test('auto price: Fair Value as a whole-number Price Note, nothing for junk or unreadable items', () => {
  const fair = new Map([[1, 4200], [2, 37.4], [3, 0.4]])
  const market = {
    fairValue: (item: { id: string }) => { const id = Number(item.id.split(':')[1]); if (id === 4) throw new TypeError('bad'); return fair.get(id) ?? 0 },
    toPrice: (chaos: number) => chaos >= 1000 ? { amount: Math.round(chaos / 210), currency: 'divine' } : { amount: Math.round(chaos), currency: 'chaos' },
  }
  const item = { base: 'x' } as unknown as GameItem
  const toItem = (_g: GameItem, id: string) => ({ id }) as never
  const notes = autoPriceNotes(market as never, [1, 2, 3, 4].map(itemId => ({ itemId, item })), toItem)
  assert.deepEqual(notes, { 1: '~price 20 divine', 2: '~price 37 chaos' })
})
