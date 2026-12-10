import assert from 'node:assert/strict'
import test from 'node:test'
import { createMigratedDatabase, createTestAccount, resetTestRole } from './support/postgres.mjs'

test('only verified administrators can record headcounts and stale replacements fail', async (t) => {
  const db = await createMigratedDatabase()
  t.after(() => db.close())
  const admin = await createTestAccount(db, { role: 'admin', email: 'headcount-admin@example.test', aal: 'aal2' })
  const unverified = await createTestAccount(db, { role: 'admin', email: 'headcount-unverified@example.test', aal: 'aal1' })
  const citizen = await createTestAccount(db, { role: 'citizen', email: 'headcount-citizen@example.test', aal: 'aal1' })

  const { rows: [center] } = await db.query(`insert into public.evacuation_centers
    (name, location, capacity, occupants) values ('Headcount test center', 'Test location', 2, 1)
    returning id, occupancy_version`)
  const record = (delta, count, expected) => db.query('select public.record_evacuation_center_headcount($1, $2, $3, $4)', [center.id, delta, count, expected])
  const load = async () => (await db.query(`select occupants, occupancy_version, occupancy_updated_at, available_slots
      from public.evacuation_centers where id = $1`, [center.id])).rows[0]

  await unverified.signIn()
  await assert.rejects(record(1, null, null), { code: '42501' })
  await resetTestRole(db)
  await citizen.signIn()
  await assert.rejects(record(1, null, null), { code: '42501' })
  await resetTestRole(db)
  await admin.signIn()
  await assert.rejects(db.query('update public.evacuation_centers set occupants = 3 where id = $1', [center.id]), { code: '42501' })

  // Two operators recording relative changes never send a stale absolute value.
  await Promise.all([record(1, null, null), record(1, null, null)])
  const overCapacity = await load()
  assert.equal(overCapacity.occupants, 3)
  assert.equal(overCapacity.available_slots, 0)
  assert.ok(overCapacity.occupancy_updated_at instanceof Date)
  await assert.rejects(record(null, 1, center.occupancy_version), { code: '40001' })

  await record(null, 1, overCapacity.occupancy_version)
  const counted = await load()
  assert.equal(counted.occupants, 1)
  assert.equal(counted.available_slots, 1)
  await db.query('update public.evacuation_centers set is_open = false where id = $1', [center.id])
  const closed = await load()
  assert.equal(closed.available_slots, 0)
  assert.equal(closed.occupancy_version, counted.occupancy_version)
  assert.deepEqual(closed.occupancy_updated_at, counted.occupancy_updated_at)
})
