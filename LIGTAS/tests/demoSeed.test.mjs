import test from 'node:test'
import assert from 'node:assert/strict'
import { buildAccounts, COUNTS, EARLY, LATE, EMAIL_DOMAIN } from '../scripts/demo-seed/accounts.mjs'
import { BARANGAYS } from '../src/lib/centers.js'

const asOf = new Date('2026-12-16T04:00:00Z')
const { accounts } = buildAccounts({ asOf })

test('demo seed has 350 residents, 80 rescuers and 20 admins', () => {
  const count = (role) => accounts.filter((a) => a.role === role).length
  assert.equal(accounts.length, 450)
  assert.deepEqual({ citizen: count('citizen'), rescuer: count('rescuer'), admin: count('admin') }, COUNTS)
})

test('demo seed is the same every time and has no duplicates', () => {
  const again = buildAccounts({ asOf }).accounts
  assert.deepEqual(again.map((a) => a.email), accounts.map((a) => a.email))
  assert.equal(new Set(accounts.map((a) => a.email)).size, 450)
  assert.equal(new Set(accounts.map((a) => a.id)).size, 450)
  assert.equal(new Set(accounts.map((a) => a.displayName)).size, 450)
})

test('demo seed uses reserved emails, known barangays and no phone numbers', () => {
  for (const a of accounts) {
    assert.ok(a.email.endsWith(`@${EMAIL_DOMAIN}`), a.email)
    // Gmail never allows an underscore, so no real person can own the address.
    assert.ok(a.email.split('@')[0].includes('_'), a.email)
    assert.ok(BARANGAYS.includes(a.barangay), a.barangay)
    assert.equal(a.phone, undefined)
    assert.ok(a.displayName.length >= 2 && a.displayName.length <= 80, a.displayName)
  }
  for (const a of accounts.filter((x) => x.agency?.startsWith('BERT '))) assert.equal(a.agency, `BERT ${a.barangay}`)
})

test('demo seed: 111 sign-ups 3 Nov to 9 Dec, the rest from 10 Dec', () => {
  const launch = Date.parse(`${LATE.from}T00:00:00+08:00`)
  assert.equal(accounts.filter((a) => a.registeredAt < launch).length, EARLY.count)
  assert.equal(accounts.filter((a) => a.role === 'admin' && a.registeredAt >= launch).length, 0)
  assert.ok(accounts.filter((a) => a.role === 'rescuer' && a.registeredAt >= launch).length >= 60)
  for (const a of accounts) assert.ok(a.registeredAt < Date.parse(`${LATE.to}T00:00:00+08:00`), a.email)
})

test('demo seed dates follow each other', () => {
  const now = asOf.getTime()
  const byEmail = new Map(accounts.map((a) => [a.email, a]))
  for (const a of accounts) {
    assert.ok(a.registeredAt >= Date.parse(`${EARLY.from}T00:00:00+08:00`) && a.registeredAt <= now, a.email)
    if (a.confirmedAt) assert.ok(a.confirmedAt >= a.registeredAt, a.email)
    if (a.lastSignInAt) assert.ok(a.confirmedAt && a.lastSignInAt >= a.confirmedAt, a.email)
    if (a.termsAcceptedAt) assert.ok(a.termsAcceptedAt >= a.registeredAt && a.termsAcceptedAt <= (a.lastSignInAt ?? a.registeredAt), a.email)
    if (a.priorityAnsweredAt) assert.ok(a.priorityAnsweredAt >= a.confirmedAt && a.priorityAnsweredAt <= a.lastSignInAt, a.email)
    if (a.role !== 'citizen') assert.ok(a.confirmedAt, `${a.email} staff are confirmed`)
    if (a.createdBy) assert.ok(byEmail.get(a.createdBy).role === 'admin' && byEmail.get(a.createdBy).registeredAt < a.registeredAt, a.email)
    if (a.restriction) {
      assert.equal(a.role, 'citizen')
      assert.ok(a.restriction.setAt > a.registeredAt && a.restriction.setAt < now, a.email)
      assert.ok(byEmail.get(a.restriction.setBy).registeredAt < a.restriction.setAt, a.email)
      assert.equal(a.restriction.until !== null, a.restriction.level === 'reports_paused')
      if (a.restriction.until) assert.ok(a.restriction.until > now, a.email)
    }
  }
})
