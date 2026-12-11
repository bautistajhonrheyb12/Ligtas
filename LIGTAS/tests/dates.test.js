import assert from 'node:assert/strict'
import test from 'node:test'
import { customPeriod, dateRangeProblem, parseDateInput } from '../src/lib/dates.js'

test('Manila date ranges reject dates that JavaScript would roll into the next month', () => {
  assert.equal(parseDateInput('2026-02-29'), null)
  assert.equal(parseDateInput('2026-04-31'), null)
  assert.equal(dateRangeProblem({ from: '2026-02-30', to: '2026-03-05' }), 'datesBoth')
})

test('Manila date ranges include both dates and support leap day', () => {
  const range = customPeriod({ from: '2024-02-29', to: '2024-03-01' })
  assert.equal(new Date(range.start).toISOString(), '2024-02-28T16:00:00.000Z')
  assert.equal(new Date(range.end).toISOString(), '2024-03-01T16:00:00.000Z')
})
