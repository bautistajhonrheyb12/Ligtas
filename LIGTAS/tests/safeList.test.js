import assert from 'node:assert/strict'
import test from 'node:test'
import { countByBarangay, safeListRows } from '../src/lib/safeList.js'

const t = (key) => ({ adSafeNoName: 'Name not given' })[key] ?? key
const entries = [
  { kind: 'resident', id: 'a', name: 'José Rizal', barangay: 'Poblacion', at: '2026-12-11T03:00:00Z', open_sos: false },
  { kind: 'third_party', id: 'b', name: null, barangay: null, at: '2026-12-11T02:00:00Z', open_sos: false },
  { kind: 'resident', id: 'c', name: 'Ana Cruz', barangay: null, at: '2026-12-11T01:00:00Z', open_sos: true },
  { kind: 'resident', id: 'd', name: 'Ben Santos', barangay: 'Poblacion', at: '2026-12-11T00:00:00Z', open_sos: false },
]

test('a person with no name shows "Name not given"', () => {
  const rows = safeListRows(entries, { t })
  assert.equal(rows.find((row) => row.id === 'b').name, 'Name not given')
  assert.equal(rows.length, 4)
})

test('search ignores case and accents and keeps the order', () => {
  assert.deepEqual(safeListRows(entries, { query: 'jose', t }).map((row) => row.id), ['a'])
  assert.deepEqual(safeListRows(entries, { query: '  CRUZ ', t }).map((row) => row.id), ['c'])
  assert.deepEqual(safeListRows(entries, { query: '', t }).map((row) => row.id), ['a', 'b', 'c', 'd'])
})

test('search also finds by barangay', () => {
  assert.deepEqual(safeListRows(entries, { query: 'poblacion', t }).map((row) => row.id), ['a', 'd'])
})

test('counts per barangay keep people with no barangay, most first', () => {
  // A tie keeps named barangays first, like the database's "nulls last".
  assert.deepEqual(countByBarangay(entries), [
    { barangay: 'Poblacion', people: 2 },
    { barangay: null, people: 2 },
  ])
  assert.deepEqual(countByBarangay([...entries, { ...entries[1], id: 'e' }]).map((row) => row.barangay), [null, 'Poblacion'])
  assert.deepEqual(countByBarangay([]), [])
})
