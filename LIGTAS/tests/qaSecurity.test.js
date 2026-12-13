import assert from 'node:assert/strict'
import { createHmac, webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createServer, transformWithOxc } from 'vite'

const PERSON_ID = 'b0b0b0b0-0000-4000-8000-000000000001'
const REPORT_ID = 'b0b0b0b0-0000-4000-8000-000000000002'
const SIGNING_KEY = 'a-test-key-used-only-in-the-unit-tests'
const edgeEnv = {
  SUPABASE_URL: 'https://example.test',
  SUPABASE_ANON_KEY: 'anon',
  SUPABASE_SERVICE_ROLE_KEY: 'service',
  REPORT_SIGNING_KEY: SIGNING_KEY,
  VAPID_PUBLIC_KEY: 'test',
  VAPID_PRIVATE_KEY: 'test',
}

async function loadEdgeHandler(name, globals) {
  const source = await readFile(new URL(`../supabase/functions/${name}/index.ts`, import.meta.url), 'utf8')
  // Stub the Deno host and the imported services so no test sends a network request.
  const { code } = await transformWithOxc(source.replace(/^import .+$/gm, ''), `${name}.ts`)
  let handler
  runInNewContext(code, {
    Deno: { env: { get: (key) => edgeEnv[key] }, serve: (callback) => { handler = callback } },
    Response,
    TextEncoder,
    crypto: webcrypto,
    ...globals,
  })
  return (body, headers) => handler(new Request('https://example.test', {
    method: 'POST', headers, body: JSON.stringify(body),
  }))
}

function makeReport() {
  return {
    id: REPORT_ID, reporter_id: PERSON_ID, reporter_kind: 'citizen', report_type: 'SOS', report_type_other: null,
    location: 'Poblacion', notes: 'Need assistance', latitude: 14.82, longitude: 120.96, photo_path: null,
    contact_name: 'Resident', contact_phone: null, request_mode: 'self', victim_name: null, victim_phone: null,
    people_affected: 1, priority_needs: ['child', 'senior'], guest_check: null,
    created_at: new Date().toISOString(), integrity_sig: null,
  }
}

function legacyDigest(fields) {
  return createHmac('sha256', SIGNING_KEY).update(JSON.stringify(fields)).digest('hex')
}

async function loadReportIntegrity(row) {
  const call = await loadEdgeHandler('report-integrity', {
    createClient: (_url, key) => ({
      auth: { getUser: async () => ({ data: { user: { id: PERSON_ID } } }) },
      rpc: async () => ({ data: 'admin' }),
      from(table) {
        assert.equal(table, 'incident_reports')
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: row }) }),
            in: async () => ({ data: [row] }),
          }),
          update: (update) => ({
            eq: () => ({ is: async () => {
              assert.equal(key, 'service')
              Object.assign(row, update)
              return {}
            } }),
          }),
        }
      },
    }),
  })
  return {
    sign: () => call({ action: 'sign', reportId: row.id }),
    verify: async () => {
      const response = await call({ action: 'verify', ids: [row.id] })
      assert.equal(response.status, 200)
      return (await response.json()).statuses[row.id]
    },
  }
}

test('v3 signs submitted content that remains verifiable after household changes and account deletion', async () => {
  const row = makeReport()
  const handler = await loadReportIntegrity(row)
  assert.equal(await handler.verify(), 'unsigned')
  assert.equal((await handler.sign()).status, 200)
  assert.match(row.integrity_sig, /^v3:[a-f0-9]{64}$/)
  row.priority_needs = ['pwd']
  row.reporter_id = null
  assert.equal(await handler.verify(), 'valid')
  row.people_affected = 2
  assert.equal(await handler.verify(), 'tampered')
})

test('legacy v2 verifies its original household categories and still detects changes in submitted content', async () => {
  const row = makeReport()
  row.integrity_sig = `v2:${legacyDigest([
    row.id, row.reporter_id, row.report_type, null, row.location, row.notes, row.latitude, row.longitude,
    null, row.contact_name, null, 'self', null, null, 1, ['child', 'senior'], null, row.created_at,
  ])}`
  const handler = await loadReportIntegrity(row)
  assert.equal(await handler.verify(), 'valid')
  row.priority_needs = []
  assert.equal(await handler.verify(), 'valid')
  row.notes = 'Changed content'
  assert.equal(await handler.verify(), 'tampered')
  row.notes = 'Need assistance'
  row.reporter_id = null
  assert.equal(await handler.verify(), 'unverifiable')
})

test('v1 verification accepts prefixed and unprefixed signatures and handles deleted reporter attribution', async () => {
  const row = makeReport()
  row.integrity_sig = legacyDigest([
    row.id, row.reporter_id, row.report_type, row.location, row.notes, row.latitude, row.longitude,
    null, row.contact_name, null, row.created_at,
  ])
  const handler = await loadReportIntegrity(row)
  assert.equal(await handler.verify(), 'valid')
  row.integrity_sig = `v1:${row.integrity_sig}`
  assert.equal(await handler.verify(), 'valid')
  row.reporter_id = null
  assert.equal(await handler.verify(), 'unverifiable')
})

test('the client blocks unsafe storage paths before trying to contact Supabase', async (t) => {
  const app = await createServer({
    configFile: false, envDir: false, logLevel: 'silent',
    define: { 'import.meta.env.VITE_SUPABASE_URL': 'undefined', 'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': 'undefined' },
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, ws: false, watch: null },
  })
  t.after(() => app.close())
  const client = await app.ssrLoadModule('/src/lib/supabase.js')
  for (const file of ['../photo.jpg', 'folder/photo.jpg', 'a\\photo.jpg', 'a..b.jpg', 'a%2Fb.jpg', 'photo.jpg\n']) {
    const path = `${PERSON_ID}/${file}`
    assert.equal(await client.getAvatarUrl(path), null)
    assert.equal(await client.getRescuerAvatarUrl(path), null)
    await assert.rejects(client.getReportPhotoUrl(path), /Could not load the photo/)
    await assert.rejects(client.getPriorityProofUrl(path), /Could not open the proof/)
  }
  await assert.rejects(client.getReportPhotoUrl(`${PERSON_ID}/file.pdf`), /Could not load the photo/)
  await assert.rejects(client.getReportPhotoUrl(`${PERSON_ID}/file_1.jpg`), /Supabase is not configured/)
  await assert.rejects(client.getPriorityProofUrl(`${PERSON_ID}/file_1.pdf`), /Supabase is not configured/)
})

test('only a recent personal SOS suppresses a family check-in push', async () => {
  let claimed = 0
  let mode = 'other'
  const call = await loadEdgeHandler('send-push', {
    familyCheckinNotice: () => ({}),
    createClient: () => ({
      async rpc(name) {
        if (name === 'notification_worker_authorized') return { data: true }
        if (name === 'family_of') return { data: ['family member'] }
        if (name === 'push_claim') {
          claimed += 1
          return { data: true }
        }
        if (name === 'push_subscribers') return { data: [] }
        assert.fail(`Unexpected RPC ${name}`)
      },
      from(table) {
        const filters = new Map()
        return {
          select() { return this },
          eq(key, value) { filters.set(key, value); return this },
          async maybeSingle() {
            if (table === 'safety_checkins') return { data: { status: 'Need help', updated_at: new Date().toISOString() } }
            assert.equal(table, 'profiles')
            return { data: { display_name: 'Resident' } }
          },
          async gte() {
            assert.equal(table, 'incident_reports')
            const report = { reporter_id: PERSON_ID, report_type: 'SOS', request_mode: mode }
            return { count: [...filters].every(([key, value]) => report[key] === value) ? 1 : 0 }
          },
        }
      },
    }),
  })
  const send = () => call({ type: 'checkin', id: PERSON_ID }, { 'X-Ligtas-Worker-Ticket': 'test' })
  assert.equal((await send()).status, 200)
  assert.equal(claimed, 1)
  mode = 'self'
  assert.equal((await send()).status, 200)
  assert.equal(claimed, 1)
})
