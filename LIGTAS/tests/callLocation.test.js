import assert from 'node:assert/strict'
import test from 'node:test'
import { callLocation, currentPlace, placeReport } from '../src/lib/callLocation.js'
import { citizenPoint } from '../src/lib/sosTracking.js'

const sent = { id: 'a', latitude: 14.81, longitude: 120.96, location: 'Near the chapel', created_at: '2026-12-10T08:00:00Z' }
const corrected = { ...sent, corrected_latitude: 14.8186, corrected_longitude: 120.9572, corrected_location: 'Blue gate', location_corrected_at: '2026-12-10T08:05:00Z' }

test('a corrected SOS place is where teams go, and the original is kept', () => {
  assert.deepEqual(callLocation(sent), { latitude: 14.81, longitude: 120.96, accuracy: null, isLive: false, updatedAt: sent.created_at })
  const where = callLocation(corrected)
  assert.equal(where.latitude, 14.8186)
  assert.equal(where.isCorrected, true)
  assert.equal(currentPlace(corrected), 'Blue gate')
  const placed = placeReport(corrected)
  assert.equal(placed.latitude, 14.8186)
  assert.equal(placed.sentLatitude, 14.81)
  assert.equal(placed.location, 'Blue gate')
  assert.equal(placed.sentLocation, 'Near the chapel')
  assert.deepEqual(placeReport(placed), placed)
})

test('a fresh live position still comes first for the person\'s own SOS', () => {
  const live = { ...corrected, live_latitude: 14.82, live_longitude: 120.97, live_updated_at: new Date().toISOString() }
  assert.equal(callLocation(live).isLive, true)
  assert.equal(citizenPoint(live).latitude, 14.82)
  assert.equal(citizenPoint(corrected).latitude, 14.8186)
})

test('a landmark-only correction without a pin keeps the original text available', () => {
  const noPin = { id: 'b', latitude: null, longitude: null, location: 'Purok 2', corrected_location: 'Purok 3, near the school' }
  const placed = placeReport(noPin)
  assert.equal(placed.location, 'Purok 3, near the school')
  assert.equal(placed.sentLocation, 'Purok 2')
  assert.deepEqual(placeReport(placed), placed)
})

test('stale live_updated_at marks isLive false while keeping last-known coordinates (AUD-55)', () => {
  const stale = {
    ...sent,
    live_latitude: 14.82,
    live_longitude: 120.97,
    live_updated_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  }
  const loc = callLocation(stale)
  assert.equal(loc.latitude, 14.82)
  assert.equal(loc.isLive, false)
})
