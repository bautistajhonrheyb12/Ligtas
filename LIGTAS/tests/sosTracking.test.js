import test from 'node:test'
import assert from 'node:assert/strict'
import { isValidTrackedPoint, mergeTrackedPositions, positionFreshness, sosTimeline, trackingStatus } from '../src/lib/sosTracking.js'
import { memberState } from '../src/lib/familySafety.js'

test('mergeTrackedPositions keeps newer realtime fixes over slower stale REST fetches', () => {
  const realtimeFix = { latitude: 14.821, longitude: 120.958, accuracy_m: 12, updated_at: '2026-12-12T10:00:20.000Z' }
  const afterRealtime = mergeTrackedPositions({}, { r1: realtimeFix })
  assert.equal(afterRealtime.r1.latitude, 14.821)

  const staleRestFix = { latitude: 14.818, longitude: 120.955, accuracy_m: 15, updated_at: '2026-12-12T10:00:05.000Z' }
  const afterStale = mergeTrackedPositions(afterRealtime, { r1: staleRestFix })
  assert.equal(afterStale, afterRealtime)
  assert.equal(afterStale.r1.latitude, 14.821)
})

test('mergeTrackedPositions computes heading on real movement and keeps identity when unchanged', () => {
  const first = mergeTrackedPositions({}, {
    r1: { latitude: 14.818, longitude: 120.957, accuracy_m: 10, updated_at: '2026-12-12T10:00:00.000Z' },
  })
  assert.equal(first.r1.heading, null)

  const unchanged = mergeTrackedPositions(first, {
    r1: { latitude: 14.818, longitude: 120.957, accuracy_m: 10, updated_at: '2026-12-12T10:00:00.000Z' },
  })
  assert.equal(unchanged, first)

  const movedNorth = mergeTrackedPositions(first, {
    r1: { latitude: 14.820, longitude: 120.957, accuracy_m: 10, updated_at: '2026-12-12T10:00:10.000Z' },
  })
  assert.notEqual(movedNorth, first)
  assert.equal(movedNorth.r1.heading, 0)
})

test('mergeTrackedPositions rejects invalid or fabricated (0, 0) coordinates and preserves existing teams', () => {
  assert.equal(isValidTrackedPoint({ latitude: 0, longitude: 0 }), false)
  assert.equal(isValidTrackedPoint({ latitude: NaN, longitude: 120.95 }), false)
  assert.equal(isValidTrackedPoint({ latitude: 95, longitude: 120.95 }), false)
  assert.equal(isValidTrackedPoint({ latitude: 14.818, longitude: 120.957 }), true)

  const initial = mergeTrackedPositions({}, {
    r1: { latitude: 14.818, longitude: 120.957, accuracy_m: 10, updated_at: '2026-12-12T10:00:00.000Z' },
  })
  const merged = mergeTrackedPositions(initial, {
    r2: { latitude: 0, longitude: 0, accuracy_m: 10, updated_at: '2026-12-12T10:00:05.000Z' },
  })
  assert.equal(merged, initial)
  assert.equal('r2' in merged, false)

  const withBackup = mergeTrackedPositions(initial, {
    r2: { latitude: 14.822, longitude: 120.960, accuracy_m: 14, updated_at: '2026-12-12T10:00:05.000Z' },
  })
  assert.equal(withBackup.r1, initial.r1)
  assert.equal(withBackup.r2.latitude, 14.822)
})

test('positionFreshness reports none when location data is unavailable rather than fabricating status', () => {
  assert.deepEqual(positionFreshness(null, Date.parse('2026-12-12T10:00:00.000Z')), { state: 'none', minutes: null })
  assert.deepEqual(positionFreshness('2026-12-12T09:59:45.000Z', Date.parse('2026-12-12T10:00:00.000Z')), { state: 'live', minutes: 0 })
  assert.deepEqual(positionFreshness('2026-12-12T09:56:00.000Z', Date.parse('2026-12-12T10:00:00.000Z')), { state: 'stale', minutes: 4 })
  assert.deepEqual(positionFreshness('2026-12-12T09:45:00.000Z', Date.parse('2026-12-12T10:00:00.000Z')), { state: 'lost', minutes: 15 })
})

test('backup-only SOS (lead released, backup active) reflects backup progress instead of waiting', () => {
  const report = { id: 's1', report_type: 'SOS', status: 'Verified', assigned_to: null, response_stage: null }
  const backupTeams = [
    { rescuerId: 'b1', role: 'backup', stage: 'En route' },
    { rescuerId: 'b2', role: 'backup', stage: 'Assigned' },
  ]
  assert.equal(trackingStatus(report, null, []), null)
  assert.equal(trackingStatus(report, null, backupTeams), 'onTheWay')
  assert.equal(trackingStatus(report, 150, backupTeams), 'nearby')

  const timeline = sosTimeline(report, { acknowledged: true, teams: backupTeams })
  assert.equal(timeline.find((s) => s.key === 'assigned').done, true)
  assert.equal(timeline.find((s) => s.key === 'enRoute').current, true)
})

test('memberState prioritizes sos_status Resolved over staleNeed help check-in, but honors newer Need help', () => {
  const t = (k) => k
  const resolved = memberState({
    status: 'Need help',
    status_at: '2026-12-12T10:00:00.000Z',
    sos_status: 'Resolved',
    sos_at: '2026-12-12T10:00:00.000Z',
    sos_resolved_at: '2026-12-12T10:15:00.000Z',
  }, t)
  assert.equal(resolved.tone, 'resolved')
  assert.equal(resolved.label, 'famSosResolved')

  const newerHelp = memberState({
    status: 'Need help',
    status_at: '2026-12-12T10:20:00.000Z',
    sos_status: 'Resolved',
    sos_at: '2026-12-12T10:00:00.000Z',
    sos_resolved_at: '2026-12-12T10:15:00.000Z',
  }, t)
  assert.equal(newerHelp.tone, 'help')
  assert.equal(newerHelp.label, 'famNeedsHelp')
})
