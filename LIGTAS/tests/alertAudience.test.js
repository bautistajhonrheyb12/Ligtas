import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ALERT_AUDIENCES,
  DEFAULT_ALERT_AUDIENCE,
  normalizeAlertAudience,
  resolveAlertTargetRoles,
  toggleAlertAudience,
} from '../src/lib/alertAudience.js'

test('selecting Everyone selects and highlights Everyone, Citizens, and Rescuers with admin role included', () => {
  const fromEmpty = toggleAlertAudience([], 'All users')
  assert.deepEqual(fromEmpty, ['All users', 'Citizens', 'Rescuers'])
  assert.deepEqual(resolveAlertTargetRoles(fromEmpty), ['citizen', 'rescuer', 'admin'])

  const fromDefault = toggleAlertAudience(DEFAULT_ALERT_AUDIENCE, 'All users')
  assert.deepEqual(fromDefault, ALERT_AUDIENCES)
  assert.deepEqual(resolveAlertTargetRoles(fromDefault), ['citizen', 'rescuer', 'admin'])

  const fromSingle = toggleAlertAudience(['Citizens'], 'All users')
  assert.deepEqual(fromSingle, ['All users', 'Citizens', 'Rescuers'])
})

test('deselecting Everyone clears all selected recipient options', () => {
  assert.deepEqual(toggleAlertAudience(['All users', 'Citizens', 'Rescuers'], 'All users'), [])
  assert.deepEqual(toggleAlertAudience(['All users'], 'All users'), [])
  assert.deepEqual(resolveAlertTargetRoles([]), [])
})

test('deselecting Citizens or Rescuers automatically deselects Everyone', () => {
  const withoutCitizens = toggleAlertAudience(['All users', 'Citizens', 'Rescuers'], 'Citizens')
  assert.deepEqual(withoutCitizens, ['Rescuers'])
  assert.deepEqual(resolveAlertTargetRoles(withoutCitizens), ['rescuer'])

  const withoutRescuers = toggleAlertAudience(['All users', 'Citizens', 'Rescuers'], 'Rescuers')
  assert.deepEqual(withoutRescuers, ['Citizens'])
  assert.deepEqual(resolveAlertTargetRoles(withoutRescuers), ['citizen'])
})

test('manually selecting Citizens and Rescuers preserves existing scope without silently including admin', () => {
  const step1 = toggleAlertAudience([], 'Citizens')
  assert.deepEqual(step1, ['Citizens'])
  assert.deepEqual(resolveAlertTargetRoles(step1), ['citizen'])

  const step2 = toggleAlertAudience(step1, 'Rescuers')
  assert.deepEqual(step2, ['Citizens', 'Rescuers'])
  assert.equal(step2.includes('All users'), false)
  assert.deepEqual(resolveAlertTargetRoles(step2), ['citizen', 'rescuer'])

  const reverse = toggleAlertAudience(['Rescuers'], 'Citizens')
  assert.deepEqual(reverse, ['Citizens', 'Rescuers'])
  assert.deepEqual(resolveAlertTargetRoles(reverse), ['citizen', 'rescuer'])
})

test('target roles are deduplicated when multiple recipient options are selected', () => {
  const roles = resolveAlertTargetRoles(['All users', 'Citizens', 'Rescuers', 'Citizens', 'All users'])
  assert.deepEqual(roles, ['citizen', 'rescuer', 'admin'])
  assert.equal(new Set(roles).size, roles.length)

  const normalized = normalizeAlertAudience(['Rescuers', 'Citizens', 'Citizens'])
  assert.deepEqual(normalized, ['Citizens', 'Rescuers'])
})
