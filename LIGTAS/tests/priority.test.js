import assert from 'node:assert/strict'
import test from 'node:test'
import { ageOf, householdFormProblem, isoOffset, memberCategories } from '../src/lib/priority.js'

const t = (key) => key

test('age and categories use the supplied date for year-only records', () => {
  const today = new Date(2050, 0, 1)
  const member = { birth_year: 1990 }
  assert.equal(ageOf(member, today), 60)
  assert.deepEqual(memberCategories(member, today), ['senior'])
})

test('household dates use the local calendar after midnight in Manila', (testContext) => {
  const originalTimeZone = process.env.TZ
  process.env.TZ = 'Asia/Manila'
  testContext.after(() => {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  })
  testContext.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-12T16:10:00Z') })

  assert.equal(isoOffset(0), '2026-12-13')
  assert.equal(isoOffset(-1), '2026-12-12')
  assert.equal(isoOffset(1), '2026-12-14')
  assert.equal(householdFormProblem({ fullName: 'Ana Reyes', birthDate: '2026-12-13' }, t), '')
})

test('householdFormProblem validates only active birth field and enforces date/due bounds (AUD-36)', () => {
  // Hidden invalid birthYear must not block a valid birthDate entry when useYear is false.
  assert.equal(householdFormProblem({
    fullName: 'Juan Dela Cruz',
    useYear: false,
    birthDate: '2018-05-01',
    birthYear: '1800',
    needs: [],
    dueDate: '',
  }, t), '')

  // Hidden invalid birthDate must not block a valid birthYear entry when useYear is true.
  assert.equal(householdFormProblem({
    fullName: 'Maria Santos',
    useYear: true,
    birthDate: '1850-01-01',
    birthYear: '1955',
    needs: [],
    dueDate: '',
  }, t), '')

  // Birth date before 1900 fails when active.
  assert.equal(householdFormProblem({
    fullName: 'Maria Santos',
    useYear: false,
    birthDate: '1899-12-31',
    birthYear: '',
    needs: [],
    dueDate: '',
  }, t), 'hhErrBirthDateRange')

  // Due date out of range fails when pregnant.
  assert.equal(householdFormProblem({
    fullName: 'Ana Reyes',
    useYear: true,
    birthDate: '',
    birthYear: '1998',
    needs: ['pregnant'],
    dueDate: '2020-01-01',
  }, t), 'hhErrDueDate')
})
