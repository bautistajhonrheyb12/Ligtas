import assert from 'node:assert/strict'
import test from 'node:test'
import { formatLocalDigits, isValidMobile, toStoredMobile } from '../src/lib/phone.js'

test('Philippine mobile numbers accept domestic and international input', () => {
  for (const input of ['0917 123 4567', '+63 917 123 4567', '639171234567', '9171234567']) {
    const stored = toStoredMobile(input)
    assert.equal(stored, '+639171234567')
    assert.equal(formatLocalDigits(stored), '917 123 4567')
    assert.equal(isValidMobile(stored), true)
  }
})

test('an incomplete or invalid number stays editable without duplicating the country code', () => {
  for (const input of ['8', '8123', '8123456789']) {
    const stored = toStoredMobile(input)
    assert.equal(formatLocalDigits(stored), formatLocalDigits(input))
    assert.equal(isValidMobile(stored), false)
  }
  assert.equal(formatLocalDigits('+63'), '')
})
