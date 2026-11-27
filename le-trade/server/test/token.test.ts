import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hideoutToken, offerOfToken } from '../src/api/trade.ts'

// The game's Trade Market reads the middle part of hideout_token as base64 JSON with "exp" (CHANGELOG, phase D).
test('hideout_token is a plain-base64 JWT with exp and the offer id', () => {
  const now = Date.UTC(2026, 10, 26, 20, 0, 0)
  for (const id of ['ce67c8db-9a50-4e10-b114-1d84d050a4a8', 'a', 'xx-yy', '0123456789']) {
    const t = hideoutToken(id, now)
    const parts = t.split('.')
    assert.equal(parts.length, 3)
    assert.match(parts[1], /^[A-Za-z0-9]+$/)
    const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'))
    assert.equal(payload.exp, Math.floor(now / 1000) + 3600)
    assert.equal(offerOfToken(t), id)
  }
  assert.equal(offerOfToken('bare-id'), 'bare-id')
})
