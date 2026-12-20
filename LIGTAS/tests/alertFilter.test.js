import test from 'node:test'
import assert from 'node:assert/strict'
import { ALERT_SEVERITY_FILTERS, alertsForSeverity } from '../src/lib/alertFilter.js'

// Screens hold alerts as toAlertView makes them ('Low Severity'); the database
// stores 'Low'. The filter must work on both.
const shown = [
  { id: 1, severity: 'High Severity' }, { id: 2, severity: 'Low Severity' },
  { id: 3, severity: 'Moderate Severity' }, { id: 4, severity: 'High Severity' },
]

test('the alert filter offers All, Low, Moderate and High, in that order', () => {
  assert.deepEqual(ALERT_SEVERITY_FILTERS, ['all', 'Low', 'Moderate', 'High'])
})

test('All keeps every alert; each level keeps only its own', () => {
  assert.deepEqual(alertsForSeverity(shown, 'all').map((a) => a.id), [1, 2, 3, 4])
  assert.deepEqual(alertsForSeverity(shown, 'Low').map((a) => a.id), [2])
  assert.deepEqual(alertsForSeverity(shown, 'Moderate').map((a) => a.id), [3])
  assert.deepEqual(alertsForSeverity(shown, 'High').map((a) => a.id), [1, 4])
})

test('the database spelling of severity filters the same way', () => {
  const stored = [{ severity: 'Low' }, { severity: 'High' }, { severity: 'Low' }]
  assert.equal(alertsForSeverity(stored, 'Low').length, 2)
  assert.equal(alertsForSeverity(stored, 'High').length, 1)
  assert.equal(alertsForSeverity(stored, 'Moderate').length, 0)
})

test('an unknown filter shows every alert rather than none', () => {
  assert.equal(alertsForSeverity(shown, 'warnings').length, 4)
})
