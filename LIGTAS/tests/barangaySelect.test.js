import assert from 'node:assert/strict'
import test from 'node:test'
import { BARANGAYS } from '../src/lib/centers.js'
import { barangayKey } from '../src/lib/barangays.js'
import {
  MUNICIPALITY_WIDE_AREA,
  barangaySummaryKey,
  clearBarangaySelection,
  filterBarangays,
  isAllBarangaysSelected,
  resolveAlertBarangaysPayload,
  suggestAffectedArea,
  toggleAllBarangays,
  toggleSingleBarangay,
} from '../src/lib/barangaySelect.js'

test('all 24 canonical barangays are selectable and preserved in order', () => {
  assert.equal(BARANGAYS.length, 24)
  let selected = []
  selected = toggleSingleBarangay(selected, 'Tumana')
  selected = toggleSingleBarangay(selected, 'Bagbaguin')
  assert.deepEqual(selected, ['Bagbaguin', 'Tumana'])
  assert.equal(isAllBarangaysSelected(selected), false)
  assert.deepEqual(resolveAlertBarangaysPayload(selected), ['Bagbaguin', 'Tumana'])
})

test('localized barangay keys match prefixes, abbreviations and the historical name', () => {
  assert.equal(barangayKey(' Brgy. Sta. Clara '), barangayKey('Santa Clara'))
  assert.equal(barangayKey('Barangay Sta Cruz'), barangayKey('Santa Cruz'))
  assert.equal(barangayKey('BRGY.Poblacion'), barangayKey('Poblacion'))
  assert.equal(barangayKey('Barangay Sto. Tomas'), barangayKey('Tabing Bakod'))
  assert.equal(barangayKey('Bagbaguin'), 'bagbaguin')
  assert.equal(barangayKey(null), '')
})

test('selecting All barangays selects all 24 and returns whole-town payload null', () => {
  const all = toggleAllBarangays([])
  assert.equal(all.length, 24)
  assert.equal(isAllBarangaysSelected(all), true)
  assert.equal(resolveAlertBarangaysPayload(all), null)
  assert.deepEqual(barangaySummaryKey(all), { kind: 'all', count: 24, total: 24 })

  // Toggling All again clears selection cleanly.
  assert.deepEqual(toggleAllBarangays(all), [])
})

test('deselecting one unchecks All, and manual 24th selection checks All automatically', () => {
  const all = toggleAllBarangays([])
  const minusOne = toggleSingleBarangay(all, 'Poblacion')
  assert.equal(minusOne.length, 23)
  assert.equal(isAllBarangaysSelected(minusOne), false)
  assert.deepEqual(barangaySummaryKey(minusOne), { kind: 'some', count: 23, total: 24 })
  assert.equal(resolveAlertBarangaysPayload(minusOne).length, 23)

  const backToAll = toggleSingleBarangay(minusOne, 'Poblacion')
  assert.equal(backToAll.length, 24)
  assert.equal(isAllBarangaysSelected(backToAll), true)
  assert.equal(resolveAlertBarangaysPayload(backToAll), null)
})

test('clear selection, search filtering, and concise summaries work across states', () => {
  assert.deepEqual(barangaySummaryKey([]), { kind: 'none', count: 0, total: 24 })
  assert.deepEqual(barangaySummaryKey(['Guyong']), { kind: 'one', count: 1, total: 24 })
  assert.deepEqual(barangaySummaryKey(['Guyong', 'Catmon']), { kind: 'some', count: 2, total: 24 })
  assert.deepEqual(clearBarangaySelection(), [])
  assert.deepEqual(filterBarangays('san '), ['San Gabriel', 'San Jose Patag', 'San Vicente'])
  assert.deepEqual(filterBarangays('san').length, 6)
  assert.deepEqual(filterBarangays('   ').length, 24)
})

test('suggestAffectedArea suggests municipality-wide only when field is empty and preserves manual text', () => {
  assert.equal(suggestAffectedArea('', true), MUNICIPALITY_WIDE_AREA)
  assert.equal(suggestAffectedArea('   ', true), MUNICIPALITY_WIDE_AREA)
  assert.equal(suggestAffectedArea('Riverside barangays', true), 'Riverside barangays')
  assert.equal(suggestAffectedArea('', false), '')
})
