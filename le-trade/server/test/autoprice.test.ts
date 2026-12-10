import { test } from 'node:test'
import assert from 'node:assert/strict'
import { autoPriceNotes } from '../src/api/le.ts'
import type { GameItem } from '../src/domain/game-item.ts'

test('auto price: Mirrors from 1 Mirror, Divines from 5 Divines (1-5 only within 5%), else Chaos; nothing for junk or unreadable items', () => {
  const fair = new Map([[1, 4200], [2, 37.4], [3, 0.4], [5, 210], [6, 300_000], [7, 150_000], [8, 315], [9, 1029], [10, 1150]])
  const rate: Record<string, number> = { chaos: 1, divine: 210, mirror: 200_000 }
  const market = {
    fairValue: (item: { id: string }) => { const id = Number(item.id.split(':')[1]); if (id === 4) throw new TypeError('bad'); return fair.get(id) ?? 0 },
    toChaos: (p: { amount: number; currency: string }) => p.amount * (rate[p.currency] ?? 0),
  }
  const item = { base: 'x' } as unknown as GameItem
  const toItem = (_g: GameItem, id: string) => ({ id }) as never
  const notes = autoPriceNotes(market as never, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(itemId => ({ itemId, item })), toItem)
  assert.deepEqual(notes, { 1: '~price 20 divine', 2: '~price 37 chaos', 5: '~price 1 divine', 6: '~price 2 mirror', 7: '~price 714 divine',
    8: '~price 315 chaos', 9: '~price 5 divine', 10: '~price 5 divine' })
})
