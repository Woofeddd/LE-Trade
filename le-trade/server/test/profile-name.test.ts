// Regression: LocalExile character names can be Chinese (AccountService.ValidName accepts Unicode letters/digits),
// so the web API must not reject the auto-login profile and with it Travel to Hideout.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isProfileName } from '../src/domain/profile-name.ts'
import { NAME_RE } from '../src/domain/chat.ts'

test('profile names accept localized LocalExile character names', () => {
  for (const name of ['宁古塔大小姐', 'Алексей', 'Exile_01', 'With Space', 'With-Dash']) {
    assert.equal(isProfileName(name), true, name)
    assert.equal(NAME_RE.test(name), true, `chat: ${name}`)
  }
})

test('profile names stay bounded and reject path/URL syntax', () => {
  for (const name of ['', 'a'.repeat(33), '../宁古塔', '宁古塔/大小姐', '宁古塔\\大小姐', '宁古塔?大小姐', '<script>']) {
    assert.equal(isProfileName(name), false, name)
  }
})
