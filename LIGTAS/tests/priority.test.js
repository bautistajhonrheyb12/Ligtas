import assert from 'node:assert/strict'
import test from 'node:test'
import { householdFormProblem } from '../src/lib/priority.js'

const t = (key) => key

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
