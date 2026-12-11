import assert from 'node:assert/strict'
import test from 'node:test'
import { clearSavedCopies, noteSavedCopy, onSavedCopies, savedCopyOf, savedTimeLabel } from '../src/lib/savedCopy.js'

test('a list is a saved copy until a fresh answer arrives', () => {
  clearSavedCopies()
  assert.equal(savedCopyOf(['alerts:']), null)
  noteSavedCopy('alerts:user-1', '2026-12-11T07:41:00.000Z')
  assert.deepEqual(savedCopyOf(['alerts:']), { at: new Date('2026-12-11T07:41:00.000Z') })
  // Other lists are not affected.
  assert.equal(savedCopyOf(['map-points']), null)
  noteSavedCopy('alerts:user-1', null)
  assert.equal(savedCopyOf(['alerts:']), null)
})

test('the oldest saved time is the one shown; an unknown time wins over all', () => {
  const entries = new Map([
    ['alerts:u', '2026-12-11T07:00:00.000Z'],
    ['map-points', '2026-12-10T22:15:00.000Z'],
    ['evacuation-centers', '2026-12-11T08:00:00.000Z'],
  ])
  assert.deepEqual(savedCopyOf(['alerts:', 'map-points', 'evacuation-centers'], entries), { at: new Date('2026-12-10T22:15:00.000Z') })
  entries.set('family:u', '')
  assert.deepEqual(savedCopyOf(['alerts:', 'family:'], entries), { at: null })
  entries.set('family:u', 'not a date')
  assert.deepEqual(savedCopyOf(['family:'], entries), { at: null })
})

test('listeners hear changes only, and signing out clears every note', () => {
  clearSavedCopies()
  let calls = 0
  const stop = onSavedCopies(() => { calls += 1 })
  noteSavedCopy('map-points', '2026-12-11T07:00:00.000Z')
  noteSavedCopy('map-points', '2026-12-11T07:00:00.000Z')
  assert.equal(calls, 1)
  noteSavedCopy('public-map', '2026-12-11T06:00:00.000Z')
  clearSavedCopies()
  assert.equal(calls, 3)
  assert.equal(savedCopyOf(['map-points', 'public-map']), null)
  stop()
  noteSavedCopy('map-points', '2026-12-11T07:00:00.000Z')
  assert.equal(calls, 3)
  clearSavedCopies()
})

test('the saved time reads as a clock time today and with the date before that (Philippine time)', () => {
  const now = new Date('2026-12-11T09:00:00.000Z') // 5:00 PM in Manila
  const today = savedTimeLabel(new Date('2026-12-11T07:41:00.000Z'), 'en', now)
  assert.match(today, /^3:41\s?PM$/)
  const yesterday = savedTimeLabel(new Date('2026-12-10T07:41:00.000Z'), 'en', now)
  assert.match(yesterday, /Dec/)
  assert.match(yesterday, /10/)
  // 11:30 PM on the 10th in UTC is already the 11th in Manila: today.
  assert.doesNotMatch(savedTimeLabel(new Date('2026-12-10T23:30:00.000Z'), 'en', now), /Dec/)
  assert.match(savedTimeLabel(new Date('2026-12-10T07:41:00.000Z'), 'tl', now), /10/)
})
