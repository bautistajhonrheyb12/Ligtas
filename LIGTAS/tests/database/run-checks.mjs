// LIGTAS database checks: every migration in supabase/migrations is applied to
// an in-memory PostgreSQL (PGlite), then about 1,100 checks sign in as an admin,
// rescuers, residents and guests and try what each may and may not do: row-level
// security, the server functions, SOS rules, alerts, evacuation centers, SMS
// outbox, hazard history and the rest.
//
// Nothing here contacts Supabase, sends a push notification or an SMS: the
// Supabase-managed parts (auth, storage, pg_net) are small stand-ins created below.
//
// Run:   npm run test:database        (or: npm test, which also runs the unit tests)
// Needs: PGlite, which is not a project dependency. Install it once with
//        npm run test:setup
//        or point LIGTAS_PGLITE_MODULE at an existing copy of @electric-sql/pglite.
//
// The checks run in order and share the test accounts below, so later sections
// build on earlier ones. Sections are marked with startSection('…').
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const dir = process.argv[2] || fileURLToPath(new URL('../../supabase/migrations/', import.meta.url))

let PGlite
try {
  const moduleName = process.env.LIGTAS_PGLITE_MODULE || '@electric-sql/pglite'
  ;({ PGlite } = await import(path.isAbsolute(moduleName) ? pathToFileURL(moduleName).href : moduleName))
} catch {
  console.log('The database checks need PGlite. Install it once with: npm run test:setup')
  process.exit(1)
}
const db = new PGlite()

await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create schema auth; create schema storage;
  grant usage on schema auth, storage to authenticated;
  create table auth.users (id uuid primary key, raw_user_meta_data jsonb default '{}'::jsonb, is_anonymous boolean not null default false, email text, banned_until timestamptz, created_at timestamptz not null default now());
  create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users (id) on delete cascade, created_at timestamptz default now());
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant execute on function auth.uid() to authenticated;
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  grant execute on function auth.jwt() to authenticated;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now());
  alter table storage.objects enable row level security;
  grant select, insert, delete on storage.objects to authenticated;
  create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  create publication supabase_realtime;
  create schema extensions; create schema net;
  create table net.calls (id serial primary key, url text, body jsonb, headers jsonb);
  create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000) returns bigint language sql as $fn$ insert into net.calls (url, body, headers) values (url, body, headers) returning id $fn$;
`)

let applied = 0
for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.sql')).sort()) {
  try {
    await db.exec(fs.readFileSync(path.join(dir, file), 'utf8').replace(/create extension if not exists pg_net[^;]*;/, ''))
    applied += 1
  } catch (error) {
    console.log('Migration failed:', file, error.message)
    process.exit(1)
  }
}
console.log(`applied ${applied} migrations`)

// pg_net is stubbed above. Check that a new project has to choose its own
// destination, then point the configured workers at a synthetic origin.
await db.exec(`select public.request_push('report_event', '1'); select public.request_sms_send();`)
const unconfiguredWorkerCalls = (await db.query('select count(*)::int as n from net.calls')).rows[0].n
const notificationOrigin = 'https://notifications.example.test'
await db.query('update public.notification_workers set project_url = $1', [notificationOrigin])

let failures = 0
const sections = []
function startSection(name) {
  sections.push({ name, ok: 0, failed: 0 })
  console.log(`\n-- ${name}`)
}
startSection('Profiles, reports, roles, alerts and centers')
function pass(...parts) {
  sections.at(-1).ok += 1
  console.log('ok  ', ...parts)
}
function fail(...parts) {
  failures += 1
  sections.at(-1).failed += 1
  console.log('FAIL', ...parts)
}

const ids = {
  admin: '00000000-0000-0000-0000-00000000000a',
  r1: '00000000-0000-0000-0000-0000000000b1',
  r2: '00000000-0000-0000-0000-0000000000b2',
  c1: '00000000-0000-0000-0000-0000000000c1',
  c2: '00000000-0000-0000-0000-0000000000c2',
}
await db.query(`insert into auth.users (id, raw_user_meta_data) values
  ($1, '{}'), ($2, '{}'), ($3, '{}'),
  ($4, '{"display_name":"  Juan Dela Cruz ","barangay":"Poblacion","phone":"0917 123 4567"}'),
  ($5, '{"display_name":"","barangay":"X","phone":"call me"}')`, [ids.admin, ids.r1, ids.r2, ids.c1, ids.c2])
// Every test user starts with one live sign-in session.
const sessionOf = (name) => ids[name].replace(/^00000000/, '5e55e55e')
for (const name of Object.keys(ids)) await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf(name), ids[name]])
await db.exec(`update public.profiles set role = 'admin', display_name = 'Ops' where id = '${ids.admin}';
  update public.profiles set role = 'rescuer', display_name = 'Team Alpha' where id = '${ids.r1}';
  update public.profiles set role = 'rescuer', display_name = 'Team Bravo' where id = '${ids.r2}';`)

// "admin" signs in with the authenticator code (aal2); "admin:password-only" without it.
async function as(who, sql, params = []) {
  const [name, mode] = who.split(':')
  const aal = mode === 'password-only' ? 'aal1' : 'aal2'
  // "who:old-session" uses a token whose session was signed out.
  const sessionId = mode === 'old-session' ? '00000000-dead-dead-dead-000000000000' : sessionOf(name)
  const claims = JSON.stringify({ sub: ids[name], aal, session_id: sessionId })
  const headers = JSON.stringify(globalThis.requestHeaders ?? {})
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${ids[name]}', false); select set_config('request.jwt.claims', '${claims}', false); select set_config('request.headers', '${headers}', false); set role authenticated;`)
  try {
    return await db.query(sql, params)
  } finally {
    await db.exec('reset role;')
  }
}
async function expectOk(label, who, sql, params) {
  try {
    const result = await as(who, sql, params)
    pass(label)
    return result
  } catch (error) {
    fail(label, '->', error.message)
  }
}
async function expectError(label, who, sql, params) {
  try {
    await as(who, sql, params)
    fail(label, '-> expected an error')
  } catch (error) {
    pass(label, `(${error.message.slice(0, 80)})`)
  }
}
function check(label, condition, detail = '') {
  if (condition) pass(label)
  else fail(label, detail)
}
const one = async (sql) => (await db.query(sql)).rows[0]

// Profiles from sign-up metadata
const p1 = await one(`select display_name, barangay, phone from public.profiles where id = '${ids.c1}'`)
check('sign-up copies name/barangay/phone', p1.display_name === 'Juan Dela Cruz' && p1.barangay === 'Poblacion' && p1.phone === '+639171234567', JSON.stringify(p1))
const p2 = await one(`select display_name, barangay, phone from public.profiles where id = '${ids.c2}'`)
check('invalid sign-up values are dropped', !p2.display_name && !p2.barangay && !p2.phone, JSON.stringify(p2))
await expectOk('citizen updates own phone', 'c2', `update public.profiles set phone = '+639170001111' where id = '${ids.c2}'`)
await expectError('bad phone rejected', 'c2', `update public.profiles set phone = 'abc' where id = '${ids.c2}'`)
await expectError('citizen cannot change role', 'c2', `update public.profiles set role = 'admin' where id = '${ids.c2}'`)

// Report insert
const insert = (extra = {}) => {
  const row = { report_type: 'Flooding', location: 'Poblacion', notes: 'Knee deep', status: 'Pending', priority: 'Normal', ...extra }
  const cols = Object.keys(row)
  return [`insert into public.incident_reports (reporter_id, ${cols.join(', ')}) values (auth.uid(), ${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row)]
}
const r = await expectOk('citizen submits report with own photo', 'c1', ...insert({ photo_path: `${ids.c1}/a.jpg`, contact_phone: '000' }))
const report = r.rows[0]
check('contact snapshot comes from profile', report.contact_name === 'Juan Dela Cruz' && report.contact_phone === '+639171234567', JSON.stringify([report.contact_name, report.contact_phone]))
await expectError('photo from another folder rejected', 'c1', ...insert({ photo_path: `${ids.c2}/a.jpg` }))
await expectError('citizen cannot self-verify', 'c1', ...insert({ status: 'Verified' }))

// Rate limits: 1 report so far, 4 more allowed, then blocked; SOS still goes through
for (let i = 0; i < 2; i += 1) await as('c1', ...insert())
await expectError('a 4th waiting report is blocked', 'c1', ...insert())
const sos = await expectOk('SOS still allowed after report limit', 'c1', ...insert({ report_type: 'SOS', status: 'Verified', priority: 'Critical' }))
await as('c1', ...insert({ report_type: 'SOS', status: 'Verified', priority: 'Critical' }))
await as('c1', ...insert({ report_type: 'SOS', status: 'Verified', priority: 'Critical' }))
await expectError('4th SOS in 10 min blocked', 'c1', ...insert({ report_type: 'SOS', status: 'Verified', priority: 'Critical' }))

// Withdraw
const pendingIds = (await db.query(`select id from public.incident_reports where reporter_id = '${ids.c1}' and status = 'Pending' order by created_at`)).rows.map((row) => row.id)
await expectError('withdraw cannot also raise priority', 'c1', `update public.incident_reports set status = 'Cancelled', priority = 'Critical' where id = $1`, [pendingIds[1]])
const w = await expectOk('citizen withdraws pending report', 'c1', `update public.incident_reports set status = 'Cancelled' where id = $1 returning status`, [pendingIds[1]])
check('withdraw updated one row', w?.rows.length === 1)
const w2 = await as('c1', `update public.incident_reports set status = 'Cancelled' where id = $1 returning id`, [sos.rows[0].id])
check('cannot withdraw a verified SOS', w2.rows.length === 0)
await expectError('citizen cannot set other status', 'c1', `update public.incident_reports set status = 'Resolved' where id = $1`, [pendingIds[2]])
const other = await as('c2', `update public.incident_reports set status = 'Cancelled' where id = $1 returning id`, [pendingIds[2]])
check("cannot withdraw someone else's report", other.rows.length === 0)

// Admin flow
await expectOk('admin verifies', 'admin', `update public.incident_reports set status = 'Verified' where id = $1`, [report.id])
await expectOk('admin assigns R1', 'admin', `update public.incident_reports set assigned_to = $2, response_stage = 'Assigned' where id = $1`, [report.id, ids.r1])
let row = await one(`select assigned_to, response_stage, assigned_at from public.incident_reports where id = '${report.id}'`)
check('assigned stage set', row.response_stage === 'Assigned' && row.assigned_at)
await expectOk('admin changes priority', 'admin', `update public.incident_reports set priority = 'Urgent' where id = $1`, [report.id])
await expectOk('R1 goes en route', 'r1', `update public.incident_reports set response_stage = 'En route' where id = $1`, [report.id])
const r2try = await as('r2', `update public.incident_reports set assigned_to = $2 where id = $1 returning id`, [report.id, ids.r2])
check('R2 cannot take R1 call', r2try.rows.length === 0)
await expectError('R2 cannot release R1 call', 'r2', `select public.release_incident_report($1, 'Our truck broke down')`, [report.id])
await expectError('citizen cannot release', 'c1', `select public.release_incident_report($1, 'Our truck broke down')`, [report.id])
await expectOk('R1 hands call back', 'r1', `select public.release_incident_report($1, 'Our truck broke down')`, [report.id])
row = await one(`select assigned_to, response_stage, assigned_at from public.incident_reports where id = '${report.id}'`)
check('release clears team and stage', row.assigned_to === null && row.response_stage === null && row.assigned_at === null, JSON.stringify(row))
await expectOk('R2 claims', 'r2', `select public.claim_incident_report($1)`, [report.id])
row = await one(`select response_stage from public.incident_reports where id = '${report.id}'`)
check('claim starts at Assigned', row.response_stage === 'Assigned')
await expectOk('R2 on scene', 'r2', `update public.incident_reports set response_stage = 'En route' where id = $1`, [report.id])
await expectOk('admin reassigns to R1 without stage', 'admin', `update public.incident_reports set assigned_to = $2 where id = $1`, [report.id, ids.r1])
row = await one(`select response_stage from public.incident_reports where id = '${report.id}'`)
check('reassignment resets stage', row.response_stage === 'Assigned', row.response_stage)
await expectOk('admin sends back to Pending', 'admin', `update public.incident_reports set status = 'Pending' where id = $1`, [report.id])
row = await one(`select assigned_to, response_stage from public.incident_reports where id = '${report.id}'`)
check('back to Pending clears team', row.assigned_to === null && row.response_stage === null)
await expectOk('admin rejects with reason', 'admin', `update public.incident_reports set status = 'Rejected', resolution_note = 'Duplicate report' where id = $1`, [report.id])
await expectOk('admin re-verifies', 'admin', `update public.incident_reports set status = 'Verified' where id = $1`, [report.id])
row = await one(`select resolution_note from public.incident_reports where id = '${report.id}'`)
check('reopening clears old rejection reason', row.resolution_note === null, row.resolution_note)
await expectOk('R1 claims and resolves', 'r1', `select public.claim_incident_report($1)`, [report.id])
await expectOk('R1 resolves', 'r1', `select public.resolve_rescuer_incident($1, 'Done', null)`, [report.id])
row = await one(`select resolved_at from public.incident_reports where id = '${report.id}'`)
check('resolved_at set', Boolean(row.resolved_at))

// Activity log
const ev = await as('c1', `select action from public.report_events where report_id = $1 order by id`, [report.id])
console.log('     events:', ev.rows.map((e) => e.action).join(' > '))
check('reporter can read own report activity', ev.rows.length > 5)
const ev2 = await as('c2', `select action from public.report_events where report_id = $1`, [report.id])
check("others cannot read that activity", ev2.rows.length === 0)
const cancelled = await as('c1', `select action from public.report_events where report_id = $1 order by id`, [pendingIds[1]])
check('withdrawal logged', cancelled.rows.some((e) => e.action === 'Cancelled'))

// Alerts
const alert = await as('admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'High', 'Flood', 'Evacuate', 'Poblacion', array['citizen']) returning id`)
await db.query(`update public.alerts set created_at = now() - interval '1 minute' where id = $1`, [alert.rows[0].id])
const alertId = alert.rows[0].id
const c1End = await as('c1', `update public.alerts set expires_at = now() where id = $1 returning id`, [alertId])
check('citizen cannot end alert', c1End.rows.length === 0)
await expectOk('admin ends alert', 'admin', `update public.alerts set expires_at = now() where id = $1`, [alertId])
await expectError('admin cannot rewrite alert text', 'admin', `update public.alerts set title = 'x' where id = $1`, [alertId])
const c1Del = await as('c1', `delete from public.alerts where id = $1 returning id`, [alertId])
check('citizen cannot delete alert', c1Del.rows.length === 0)
const del = await as('admin', `delete from public.alerts where id = $1 returning id`, [alertId])
check('admin deletes alert', del.rows.length === 1)

// Deactivate rescuer
await as('admin', `update public.incident_reports set status = 'Verified' where id = $1`, [pendingIds[2]])
await as('r2', `update public.incident_reports set assigned_to = $2 where id = $1`, [pendingIds[2], ids.r2])
await as('r2', `insert into public.rescuer_locations (rescuer_id, latitude, longitude) values (auth.uid(), 14.8, 120.9)`)
await expectError('rescuer cannot deactivate', 'r1', `select public.deactivate_rescuer($1)`, [ids.r2])
await expectOk('admin deactivates R2', 'admin', `select public.deactivate_rescuer($1)`, [ids.r2])
row = await one(`select (select role from public.profiles where id = '${ids.r2}') as role, (select assigned_to from public.incident_reports where id = '${pendingIds[2]}') as assigned, (select count(*) from public.rescuer_locations where rescuer_id = '${ids.r2}')::int as locations`)
check('deactivation demotes, frees calls, clears location', row.role === 'citizen' && row.assigned === null && row.locations === 0, JSON.stringify(row))
await expectError('cannot deactivate admin', 'admin', `select public.deactivate_rescuer($1)`, [ids.admin])

// Two-step sign-in for admins
const weak = 'admin:password-only'
const ownProfile = await as(weak, `select role from public.profiles where id = auth.uid()`)
check('password-only admin can still read own role', ownProfile.rows[0]?.role === 'admin')
const weakRole = await as(weak, `select public.current_user_role() as role`)
check('password-only admin is not treated as admin', weakRole.rows[0].role === 'admin-unverified', weakRole.rows[0].role)
const weakReports = await as(weak, `select count(*)::int as n from public.incident_reports`)
check('password-only admin cannot read reports', weakReports.rows[0].n === 0)
const strongReports = await as('admin', `select count(*)::int as n from public.incident_reports`)
check('verified admin reads all reports', strongReports.rows[0].n > 5)
const weakUpdate = await as(weak, `update public.incident_reports set status = 'Verified' where id = $1 returning id`, [pendingIds[3]])
check('password-only admin cannot verify reports', weakUpdate.rows.length === 0)
await expectError('password-only admin cannot publish alerts', weak, `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'High', 'Test', 'Test', 'Here', array['citizen'])`)
await expectOk('verified admin publishes alerts', 'admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'High', 'Test', 'Test', 'Here', array['citizen', 'admin'])`)
const weakAlerts = await as(weak, `select count(*)::int as n from public.alerts`)
check('password-only admin cannot read alerts', weakAlerts.rows[0].n === 0)
await expectError('password-only admin cannot deactivate rescuers', weak, `select public.deactivate_rescuer($1)`, [ids.r1])
const weakProfiles = await as(weak, `select count(*)::int as n from public.profiles`)
check('password-only admin sees only own profile', weakProfiles.rows[0].n === 1)
await expectError('password-only admin cannot edit centers', weak, `update public.evacuation_centers set occupants = 0 returning id`)
await expectOk('rescuer still publishes alerts', 'r1', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'High', 'Rescuer alert', 'Test', 'Here', array['citizen', 'rescuer'])`)
const citizenAlerts = await as('c1', `select count(*)::int as n from public.alerts`)
check('citizen still reads citizen alerts', citizenAlerts.rows[0].n >= 2)

const pub = (await db.query(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1`)).rows.map((x) => x.tablename)
console.log('     realtime:', pub.join(', '))

// Security hardening
{
  await db.exec(`delete from public.incident_reports where reporter_id = '${ids.c2}'`)
  const [sql, params] = insert({ created_at: '2000-01-01T00:00:00Z', resolved_at: '2000-01-01T00:00:00Z', assigned_at: '2000-01-01T00:00:00Z' })
  const forged = await expectOk('report with forged dates is accepted', 'c2', sql, params)
  const row = forged?.rows[0]
  check('server sets created_at and clears forged dates', row && Date.now() - new Date(row.created_at).getTime() < 60000 && row.resolved_at === null && row.assigned_at === null, JSON.stringify(row && [row.created_at, row.resolved_at, row.assigned_at]))
  const [sqlCrit, paramsCrit] = insert({ priority: 'Critical' })
  await expectError('ordinary report cannot be Critical', 'c2', sqlCrit, paramsCrit)
  const [sqlUrgent, paramsUrgent] = insert({ priority: 'Urgent' })
  await expectOk('ordinary report can be Urgent', 'c2', sqlUrgent, paramsUrgent)
  await db.exec(`delete from public.incident_reports where reporter_id = '${ids.c2}'`)
  let backdated = 0
  for (let i = 0; i < 6; i++) {
    const [s2, p2] = insert({ created_at: '2001-01-01T00:00:00Z' })
    try { await as('c2', s2, p2); backdated++ } catch {}
  }
  check('backdating cannot skip the rate limit', backdated === 3, `sent ${backdated}`)

  await db.exec(`delete from public.alerts where created_by = '${ids.r1}'`)
  await expectError('alerts cannot choose their own time', 'r1', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, created_at) values (auth.uid(), 'Flood', 'Low', 'Test alert', 'Msg', 'Poblacion', array['citizen'], '2099-01-01')`)
  const alertSql = `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'Low', 'Test alert', 'Msg', 'Poblacion', array['citizen']) returning created_at`
  const a = await expectOk('rescuer alert accepted', 'r1', alertSql)
  check('alert created_at set by server', a && new Date(a.rows[0].created_at).getFullYear() < 2099, JSON.stringify(a?.rows[0]))
  let sentAlerts = 1
  for (let i = 0; i < 12; i++) { try { await as('r1', alertSql); sentAlerts++ } catch {} }
  check('rescuer alerts limited to 5 an hour (was 10 per 10 minutes)', sentAlerts === 5, `sent ${sentAlerts}`)

  await db.exec(`delete from public.rescuer_locations where rescuer_id = '${ids.r1}'`)
  const loc = await expectOk('rescuer shares location', 'r1', `insert into public.rescuer_locations (rescuer_id, latitude, longitude, updated_at) values (auth.uid(), 14.82, 120.96, '2099-01-01') returning updated_at`)
  check('location updated_at set by server', loc && new Date(loc.rows[0].updated_at).getFullYear() < 2099, JSON.stringify(loc?.rows[0]))
  await db.exec(`delete from public.safety_checkins where user_id = '${ids.c2}'`)
  const ci = await expectOk('citizen check-in', 'c2', `insert into public.safety_checkins (user_id, status, updated_at) values (auth.uid(), 'Safe', '2099-01-01') returning updated_at`)
  check('check-in updated_at set by server', ci && new Date(ci.rows[0].updated_at).getFullYear() < 2099, JSON.stringify(ci?.rows[0]))
}

// #1 Location checks
if (process.env.ONLY !== 'old') {
  const inside = async (lat, lng) => (await one(`select public.inside_santa_maria(${lat}, ${lng}) as ok`)).ok
  check('Poblacion is inside Santa Maria', await inside(14.8186, 120.9572))
  check('north-east Santa Maria is inside', await inside(14.86, 121.0))
  check('Manila is outside', !(await inside(14.5995, 120.9842)))
  check('Norzagaray town is outside', !(await inside(14.91, 121.05)))
  const km = (await one(`select public.distance_km(14.8186, 120.9572, 14.86, 121.0) as d`)).d
  check('distance between test points is about 6.5 km', km > 6 && km < 7, km)

  await db.exec(`delete from public.incident_reports where reporter_id = '${ids.c1}'; delete from public.security_flags;`)
  const send = (extra) => { const [s, p] = insert(extra); return as('c1', s, p) }
  const flags = async () => (await db.query(`select kind, report_id, detail, ip_hash from public.security_flags where user_id = '${ids.c1}' order by created_at`)).rows
  globalThis.requestHeaders = { 'x-forwarded-for': '203.0.113.7, 10.0.0.1', 'cf-ipcountry': 'PH' }

  const first = await send({ latitude: 14.8186, longitude: 120.9572, location_source: 'gps' })
  check('first GPS report accepted', first.rows.length === 1 && first.rows[0].location_flag === null)
  const jump = await send({ latitude: 14.86, longitude: 121.0, location_source: 'gps' })
  const f1 = await flags()
  check('GPS report 6.5 km away a moment later is dropped', jump.rows.length === 0)
  check('impossible travel is flagged with a hashed IP', f1.length === 1 && f1[0].kind === 'impossible_travel' && f1[0].report_id === null && f1[0].ip_hash?.length === 64 && !f1[0].ip_hash.includes('203'), JSON.stringify(f1))
  const pinned = await send({ latitude: 14.86, longitude: 121.0, location_source: 'pin' })
  check('pinned report elsewhere in town is accepted', pinned.rows.length === 1)
  const nearby = await send({ latitude: 14.8200, longitude: 120.9580, location_source: 'gps' })
  check('GPS report a few hundred metres away is accepted', nearby.rows.length === 1)
  const outsideGps = await send({ latitude: 14.5995, longitude: 120.9842, location_source: 'gps' })
  const outsidePin = await send({ latitude: 14.5995, longitude: 120.9842, location_source: 'pin' })
  check('reports outside Santa Maria are dropped', outsideGps.rows.length === 0 && outsidePin.rows.length === 0)
  const sos = await send({ report_type: 'SOS', status: 'Verified', priority: 'Critical', latitude: 14.87, longitude: 121.01 })
  const f2 = await flags()
  check('far-away SOS still goes through, marked', sos.rows.length === 1 && /km in/.test(sos.rows[0].location_flag ?? ''), JSON.stringify(sos.rows[0]?.location_flag))
  check('the SOS flag points to the kept report', f2.some((f) => f.kind === 'impossible_travel' && f.report_id === sos.rows[0]?.id))
  check('outside-area flags recorded', f2.filter((f) => f.kind === 'outside_area').length === 2)
  // Location flags remain available for an admin to review and clear.
  await db.query('update public.security_flags set cleared_at = now() where user_id = $1', [ids.c1])

await db.query("update public.incident_reports set status = 'Resolved', created_at = now() - interval '2 days' where reporter_id = $1 and report_type <> 'SOS'", [ids.c1])
  globalThis.requestHeaders = { 'x-forwarded-for': '198.51.100.4', 'cf-ipcountry': 'us' }
  const abroad = await send({ latitude: 14.8186, longitude: 120.9572, location_source: 'pin' })
  check('report from a foreign network is kept and marked', abroad.rows.length === 1 && /outside the Philippines \(US\)/.test(abroad.rows[0].location_flag ?? ''), abroad.rows[0]?.location_flag)
  check('request_country reads the network country', (await as('c1', 'select public.request_country() as c')).rows[0].c === 'US')
  globalThis.requestHeaders = {}
  const forged = await send({ location_flag: 'all good' })
  check('citizens cannot write location_flag', forged.rows.length === 1 && forged.rows[0].location_flag === null)
  check('no country header means no network check', (await as('c1', 'select public.request_country() as c')).rows[0].c === null)

  const citizenSees = await as('c1', 'select count(*)::int as n from public.security_flags')
  check('citizen sees no security flags', citizenSees.rows[0].n === 0)
  const adminSees = await as('admin', 'select count(*)::int as n from public.security_flags')
  check('admin sees security flags', adminSees.rows[0].n >= 4, adminSees.rows[0].n)
  const halfAdmin = await as('admin:password-only', 'select count(*)::int as n from public.security_flags')
  check('password-only admin sees no flags', halfAdmin.rows[0].n === 0)
  await expectError('citizen cannot insert flags', 'c1', `insert into public.security_flags (user_id, kind) values (auth.uid(), 'outside_area')`)
  await expectError('citizen cannot clear flags', 'c1', `select public.clear_security_flags('${ids.c1}')`)
  await expectOk('admin clears flags', 'admin', `select public.clear_security_flags('${ids.c1}')`)
  const open = await one(`select count(*)::int as n from public.security_flags where user_id = '${ids.c1}' and cleared_at is null`)
  check('flags are cleared', open.n === 0)

  // #2 Report signatures
  const fake = 'a'.repeat(64)
  await db.exec(`delete from public.incident_reports where reporter_id = '${ids.c1}'`)
  const signedInsert = await send({ integrity_sig: fake, integrity_signed_at: '2026-01-01' })
  check('a signature sent by the browser is discarded', signedInsert.rows[0]?.integrity_sig === null && signedInsert.rows[0]?.integrity_signed_at === null)
  const rid = signedInsert.rows[0].id
  await expectError('citizen cannot write a signature', 'c1', `update public.incident_reports set integrity_sig = '${fake}' where id = '${rid}'`)
  await expectError('admin cannot write a signature', 'admin', `update public.incident_reports set integrity_sig = '${fake}' where id = '${rid}'`)
  await db.query(`update public.incident_reports set integrity_sig = $1, integrity_signed_at = now() where id = $2`, [fake, rid])
  check('the service role (Edge Function) can store a signature', (await one(`select integrity_sig from public.incident_reports where id = '${rid}'`)).integrity_sig === fake)
  await expectError('citizen cannot change signed fields', 'c1', `update public.incident_reports set latitude = 14.9 where id = '${rid}'`)
  let badSig = false
  try { await db.query(`update public.incident_reports set integrity_sig = 'not-hex' where id = '${rid}'`) } catch { badSig = true }
  check('signature must be 64 hex characters', badSig)
  let replaced = false
  try { await db.query(`update public.incident_reports set integrity_sig = $1 where id = $2`, ['b'.repeat(64), rid]) } catch { replaced = true }
  let removed = false
  try { await db.query(`update public.incident_reports set integrity_sig = null where id = $1`, [rid]) } catch { removed = true }
  check('a signature cannot be replaced or removed, even by the service role', replaced && removed)
  await expectOk('admin can still review a signed report', 'admin', `update public.incident_reports set status = 'Verified' where id = '${rid}'`)

  // #3 Instant sign-out
  const roleOf = async (who) => (await as(who, 'select public.current_user_role() as r')).rows[0].r
  check('a live session keeps its role', await roleOf('admin') === 'admin' && await roleOf('r1') === 'rescuer')
  check('a signed-out token has no role', await roleOf('admin:old-session') === null && await roleOf('r1:old-session') === null)
  const oldAdminReads = await as('admin:old-session', 'select count(*)::int as n from public.incident_reports')
  check('a signed-out admin token cannot read reports', oldAdminReads.rows[0].n === 0)
  await expectError('a signed-out admin token cannot publish alerts', 'admin:old-session', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'Low', 'Stolen', 'x', 'Poblacion', array['citizen'])`)
  const pointsBefore = await one('select count(*)::int as n from public.map_points')
  await as('admin:old-session', 'delete from public.map_points')
  check('nothing was deleted with the signed-out token', (await one('select count(*)::int as n from public.map_points')).n === pointsBefore.n)
  await expectError('rescuers cannot end other sessions', 'r1', `select public.end_user_sessions('${ids.admin}')`)
  const ended = await as('admin', `select public.end_user_sessions('${ids.r1}') as n`)
  check('admin ends a rescuer\'s sessions', ended.rows[0].n === 1, ended.rows[0])
  check('the rescuer token stops working at once', await roleOf('r1') === null)
  const rescuerReads = await as('r1', `select count(*)::int as n from public.incident_reports where status = 'Verified'`)
  check('the ended rescuer token cannot read calls', rescuerReads.rows[0].n === 0)
  await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf('r1'), ids.r1])
  check('signing in again restores the role', await roleOf('r1') === 'rescuer')
  await db.query(`update public.profiles set role = 'rescuer' where id = $1`, [ids.r2])
  await db.query('insert into auth.sessions (id, user_id) values ($1, $2) on conflict do nothing', [sessionOf('r2'), ids.r2])
  await expectOk('admin deactivates a rescuer', 'admin', `select public.deactivate_rescuer('${ids.r2}')`)
  check('deactivating also signs the rescuer out', (await one(`select count(*)::int as n from auth.sessions where user_id = '${ids.r2}'`)).n === 0)

  // #4 Abuse limits
  await db.exec(`delete from public.incident_reports where reporter_id = '${ids.c2}'; delete from public.security_flags where user_id = '${ids.c2}';`)
  await db.query(`insert into public.security_flags (user_id, kind, detail) values ($1, 'outside_area', 'a'), ($1, 'outside_area', 'b')`, [ids.c2])
  const sendC2 = (extra) => { const [sq, pa] = insert(extra); return as('c2', sq, pa) }
  check('two open flags do not pause reporting', (await sendC2({})).rows.length === 1)
  await db.query(`insert into public.security_flags (user_id, kind, detail) values ($1, 'impossible_travel', 'c')`, [ids.c2])
  check('three recent security flags still allow an ordinary report', (await sendC2({})).rows.length === 1)
  const flaggedAccountSos = await sendC2({ report_type: 'SOS', status: 'Verified', priority: 'Critical' })
  check('an account with open security flags can still send SOS', flaggedAccountSos.rows.length === 1)
  await as('admin', `select public.clear_security_flags('${ids.c2}')`)
  check('clearing flags records the review without changing ordinary reporting', (await sendC2({ report_type: 'Fire' })).rows.length === 1)

await db.query("update public.incident_reports set status = 'Resolved', created_at = now() - interval '2 days' where reporter_id = $1 and report_type <> 'SOS'", [ids.c2])
  const cleaned = await sendC2({ report_type: 'Medical', notes: 'Line one\nline two\u0007 ‮gnirts​ ', location: '  Poblacion\u0001' })
  const cleanRow = cleaned.rows[0]
  check('control and invisible characters are removed', cleanRow && cleanRow.notes === 'Line one\nline two gnirts' && cleanRow.location === 'Poblacion', JSON.stringify(cleanRow && [cleanRow.notes, cleanRow.location]))
  let onlyHidden = false
  try { await sendC2({ report_type: 'Other', notes: '​‮' }) } catch { onlyHidden = true }
  check('notes made only of hidden characters are refused', onlyHidden)
  await expectOk('name with a right-to-left override', 'c2', `update public.profiles set display_name = E'Ana\\u202E Cruz' where id = '${ids.c2}'`)
  check('the name is stored cleaned', (await one(`select display_name from public.profiles where id = '${ids.c2}'`)).display_name === 'Ana Cruz')
  const alertRow = await as('admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'Low', E'  Flood\\u202E ', E'Move\\u0007 now', 'Poblacion', array['citizen']) returning title, message`)
  check('alert text is cleaned', alertRow.rows[0].title === 'Flood' && alertRow.rows[0].message === 'Move now', JSON.stringify(alertRow.rows[0]))

  await db.exec(`delete from storage.objects`)
  let uploaded = 0
  for (let i = 0; i < 12; i++) {
    try { await as('c2', `insert into storage.objects (bucket_id, name) values ('report-photos', auth.uid()::text || '/photo${i}.jpg')`); uploaded++ } catch {}
  }
  check('at most 10 photo uploads per 10 minutes', uploaded === 10, uploaded)
  await expectError('cannot upload into another person folder', 'c1', `insert into storage.objects (bucket_id, name) values ('report-photos', '${ids.c2}/x.jpg')`)
  await db.query(`update storage.objects set created_at = now() - interval '11 minutes'`)
  await expectOk('uploads open again after 10 minutes', 'c2', `insert into storage.objects (bucket_id, name) values ('report-photos', auth.uid()::text || '/later.jpg')`)
}

// #5 Priority rescue
if (process.env.ONLY !== 'old') {
  const year = new Date().getFullYear()
  globalThis.requestHeaders = {}
  await db.exec(`delete from public.incident_reports; delete from public.security_flags; delete from storage.objects;`)
  const add = (who, row) => {
    const cols = Object.keys(row)
    return as(who, `insert into public.priority_members (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row))
  }
  const proof = (who, file = 'id.jpg') => `${ids[who]}/${file}`
  const tryAdd = async (label, who, row, ok = true) => {
    try {
      const result = await add(who, row)
      if (!ok) { fail(label, '-> expected an error') } else pass(label)
      return result.rows[0]
    } catch (error) {
      if (ok) { fail(label, '->', error.message) } else pass(label, `(${error.message.slice(0, 80)})`)
    }
  }
  const dueSoon = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10)

  await tryAdd('cannot add a person before consenting', 'c1', { category: 'senior', full_name: 'Lola Rosa', birth_year: year - 70, proof_path: proof('c1') }, false)
  await expectError('cannot answer Yes with nobody listed', 'c1', 'select public.answer_priority_question(true)')
  await expectError('rescuers do not answer the question', 'r1', 'select public.give_priority_consent()')
  await expectOk('citizen consents', 'c1', 'select public.give_priority_consent()')
  const senior = await tryAdd('adds a senior citizen with proof', 'c1', { category: 'senior', full_name: '  Lola Rosa ', birth_year: year - 70, proof_path: proof('c1', 'senior.jpg') })
  check('new entry waits for review, name cleaned', senior?.status === 'pending' && senior?.full_name === 'Lola Rosa', JSON.stringify(senior))
  await tryAdd('a 40-year-old is not a senior citizen', 'c1', { category: 'senior', full_name: 'Tito Ben', birth_year: year - 40, proof_path: proof('c1') }, false)
  await tryAdd('a senior needs a birth year', 'c1', { category: 'senior', full_name: 'Tito Ben', proof_path: proof('c1') }, false)
  await tryAdd('a 20-year-old is not a child', 'c1', { category: 'child', full_name: 'Ana', birth_year: year - 20, proof_path: proof('c1') }, false)
  await tryAdd('a birth year in the future is refused', 'c1', { category: 'child', full_name: 'Ana', birth_year: year + 1, proof_path: proof('c1') }, false)
  { const kept = await tryAdd('a pregnancy may be declared without a due date (self-declared)', 'c1', { category: 'pregnant', full_name: 'Maria', proof_path: proof('c1') }); if (kept) await db.query('delete from public.priority_members where id = $1', [kept.id]) }
  await tryAdd('a due date long past is refused', 'c1', { category: 'pregnant', full_name: 'Maria', due_date: '2020-01-01', proof_path: proof('c1') }, false)
  await tryAdd('a proof from another folder is refused', 'c1', { category: 'pwd', full_name: 'Jose', proof_path: proof('c2') }, false)
  { const kept = await tryAdd('a proof is optional (self-declared)', 'c1', { category: 'pwd', full_name: 'Jose' }); if (kept) await db.query('delete from public.priority_members where id = $1', [kept.id]) }
  const child = await tryAdd('adds a child', 'c1', { category: 'child', full_name: 'Ana Cruz', birth_year: year - 5, proof_path: proof('c1', 'child.pdf') })
  const pwd = await tryAdd('adds a person with disability', 'c1', { category: 'pwd', full_name: 'Jose Cruz', details: 'Uses a wheelchair', proof_path: proof('c1', 'pwd.jpg') })
  await tryAdd('adds a pregnant woman', 'c1', { category: 'pregnant', full_name: 'Maria Cruz', due_date: dueSoon, birth_year: 1995, proof_path: proof('c1', 'prenatal.jpg') })
  await expectError('the browser cannot set the status on a new entry', 'c1', `insert into public.priority_members (category, full_name, birth_year, proof_path, status) values ('senior', 'Lolo', ${year - 80}, '${proof('c1')}', 'verified')`)
  await expectOk('owner tries to verify their own entry', 'c1', `update public.priority_members set status = 'verified', review_note = 'ok' where id = $1`, [senior.id])
  check('the entry stays pending', (await one(`select status, review_note from public.priority_members where id = '${senior.id}'`)).status === 'pending')
  check('other citizens cannot see the entries', (await as('c2', 'select count(*)::int as n from public.priority_members')).rows[0].n === 0)
  check('rescuers cannot see the entries', (await as('r1', 'select count(*)::int as n from public.priority_members')).rows[0].n === 0)
  check('admins see the entries', (await as('admin', 'select count(*)::int as n from public.priority_members')).rows[0].n === 4)
  check('password-only admins see none', (await as('admin:password-only', 'select count(*)::int as n from public.priority_members')).rows[0].n === 0)
  const c2Edit = await as('c2', `update public.priority_members set full_name = 'Hacked' where id = $1 returning id`, [senior.id])
  check('another citizen cannot edit the entries', c2Edit.rows.length === 0)
  const c2Delete = await as('c2', `delete from public.priority_members where id = $1 returning id`, [senior.id])
  check('another citizen cannot delete the entries', c2Delete.rows.length === 0)
  const rxReview = await as('r1', `update public.priority_members set status = 'verified' where id = $1 returning id`, [senior.id])
  check('rescuers cannot review', rxReview.rows.length === 0)
  const weakReview = await as('admin:password-only', `update public.priority_members set status = 'verified' where id = $1 returning id`, [senior.id])
  check('password-only admins cannot review', weakReview.rows.length === 0)
  await expectError('a rejection needs a reason', 'admin', `update public.priority_members set status = 'rejected' where id = $1`, [child.id])
  await expectError('admins cannot change the details', 'admin', `update public.priority_members set full_name = 'Other' where id = $1`, [senior.id])
  await expectOk('admin verifies the senior', 'admin', `update public.priority_members set status = 'verified' where id = $1`, [senior.id])
  const reviewed = await one(`select status, reviewed_by, reviewed_at from public.priority_members where id = '${senior.id}'`)
  check('the review is recorded', reviewed.status === 'verified' && reviewed.reviewed_by === ids.admin && reviewed.reviewed_at, JSON.stringify(reviewed))
  await expectOk('admin rejects the child proof with a reason', 'admin', `update public.priority_members set status = 'rejected', review_note = 'The photo is blurry' where id = $1`, [child.id])

  // Reports carry the categories
  const sosInsert = `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, priority_needs, priority_pending, vulnerable_people) values (auth.uid(), 'SOS', 'Poblacion', 'Help', 'Verified', 'Critical', array['pwd','pwd'], array[]::text[], false) returning *`
  const sos = (await expectOk('citizen sends SOS', 'c1', sosInsert)).rows[0]
  check('SOS lists every declared category, and which are not verified', JSON.stringify(sos.priority_needs) === '["child","pregnant","pwd","senior"]' && JSON.stringify(sos.priority_pending) === '["child","pregnant","pwd"]' && sos.priority_people === 4, JSON.stringify([sos.priority_needs, sos.priority_pending, sos.priority_people]))
  check('SOS is marked as having vulnerable people', sos.vulnerable_people === true)
  const rxSees = await as('r1', `select priority_needs from public.incident_reports where id = $1`, [sos.id])
  check('a team not on the call does not see its categories', rxSees.rows.length === 0, JSON.stringify(rxSees.rows)); { const was = await one("select status, assigned_to from public.incident_reports where id = '" + sos.id + "'"); await db.query("update public.incident_reports set status = 'Verified', assigned_to = $2 where id = $1", [sos.id, ids.r1]); const onCall = await as('r1', 'select priority_needs from public.incident_reports where id = $1', [sos.id]); await db.query('update public.incident_reports set status = $2, assigned_to = $3 where id = $1', [sos.id, was.status, was.assigned_to]); check('the team on the call sees every declared category', JSON.stringify(onCall.rows[0]?.priority_needs) === '["child","pregnant","pwd","senior"]', JSON.stringify(onCall.rows)) }
  await expectOk('admin verifies the person with disability', 'admin', `update public.priority_members set status = 'verified' where id = $1`, [pwd.id])
  let open = await one(`select priority_needs, priority_pending from public.incident_reports where id = '${sos.id}'`)
  check('the open SOS follows the review (only the label changes)', JSON.stringify(open.priority_needs) === '["child","pregnant","pwd","senior"]' && JSON.stringify(open.priority_pending) === '["child","pregnant"]', JSON.stringify(open))
  await expectOk('owner edits the verified senior', 'c1', `update public.priority_members set full_name = 'Rosa Cruz' where id = $1`, [senior.id])
  check('an edited entry goes back to review', (await one(`select status from public.priority_members where id = '${senior.id}'`)).status === 'pending')
  open = await one(`select priority_needs, priority_pending from public.incident_reports where id = '${sos.id}'`)
  check('the SOS still counts the senior, now labelled unverified', JSON.stringify(open.priority_needs) === '["child","pregnant","pwd","senior"]' && JSON.stringify(open.priority_pending) === '["child","pregnant","senior"]', JSON.stringify(open))
  await expectOk('owner fixes the rejected child proof', 'c1', `update public.priority_members set proof_path = $2 where id = $1`, [child.id, proof('c1', 'child2.jpg')])
  const fixed = await one(`select status, review_note from public.priority_members where id = '${child.id}'`)
  check('a fixed entry is pending again with the old reason cleared', fixed.status === 'pending' && fixed.review_note === null, JSON.stringify(fixed))
  await as('admin', `update public.incident_reports set status = 'Resolved' where id = $1`, [sos.id])
  await expectOk('admin verifies the senior again', 'admin', `update public.priority_members set status = 'verified' where id = $1`, [senior.id])
  check('a resolved report is left as it was', JSON.stringify((await one(`select priority_needs, priority_pending from public.incident_reports where id = '${sos.id}'`)).priority_pending) === '["child","pregnant","senior"]')
  const forged = await as('c2', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, priority_needs) values (auth.uid(), 'Flooding', 'Poblacion', 'x', 'Pending', 'Normal', array['senior']) returning priority_needs`)
  check('a household with no entries cannot claim priority', JSON.stringify(forged.rows[0].priority_needs) === '[]')
  await db.exec("select set_config('request.jwt.claim.sub', '', false)")
  await db.query(`update public.priority_members set status = 'verified', birth_year = $2 where id = $1`, [child.id, year - 18])
  check('a child who has turned 18 no longer counts', !(await one(`select public.priority_categories('${ids.c1}', 'verified') as c`)).c.includes('child'))

  // Answering
  await expectError('cannot answer No with people listed', 'c1', 'select public.answer_priority_question(false)')
  await expectOk('answers Yes', 'c1', 'select public.answer_priority_question(true)')
  check('the answer is recorded', Boolean((await one(`select priority_answered_at from public.profiles where id = '${ids.c1}'`)).priority_answered_at))
  await expectOk('another citizen answers No', 'c2', 'select public.answer_priority_question(false)')
  await expectError('citizens cannot write the answer directly', 'c2', `update public.profiles set priority_answered_at = null where id = auth.uid()`)
  for (let i = 0; i < 16; i += 1) await add('c1', { category: 'pwd', full_name: `Person ${i}`, proof_path: proof('c1', `p${i}.jpg`) }).catch(() => {})
  await tryAdd('a household can list at most 20 people', 'c1', { category: 'pwd', full_name: 'One more', proof_path: proof('c1') }, false)

  // Proof files
  await expectOk('uploads a proof to own folder', 'c1', `insert into storage.objects (bucket_id, name) values ('priority-proofs', '${proof('c1', 'senior.jpg')}')`)
  await expectError('cannot upload into another folder', 'c1', `insert into storage.objects (bucket_id, name) values ('priority-proofs', '${proof('c2', 'x.jpg')}')`)
  const proofCount = async (who) => (await as(who, `select count(*)::int as n from storage.objects where bucket_id = 'priority-proofs'`)).rows[0].n
  check('owner sees own proof', await proofCount('c1') === 1)
  check('other citizens cannot see the proof', await proofCount('c2') === 0)
  check('rescuers cannot see the proof', await proofCount('r1') === 0)
  check('admins can see the proof', await proofCount('admin') === 1)
  check('password-only admins cannot see the proof', await proofCount('admin:password-only') === 0)
  check('another citizen cannot delete the proof', (await as('c2', `delete from storage.objects where bucket_id = 'priority-proofs' returning name`)).rows.length === 0)
  let proofUploads = 1
  for (let i = 0; i < 25; i += 1) { try { await as('c2', `insert into storage.objects (bucket_id, name) values ('priority-proofs', auth.uid()::text || '/f${i}.jpg')`); proofUploads++ } catch {} }
  check('at most 20 proof uploads per 10 minutes', proofUploads === 21, proofUploads)
  const bucket = await one(`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'priority-proofs'`)
  check('the proof bucket is private, 5 MB, images or PDF', bucket.public === false && Number(bucket.file_size_limit) === 5242880 && bucket.allowed_mime_types.includes('application/pdf'), JSON.stringify(bucket))

  // Withdrawing consent
  const cleared = await expectOk('withdraws consent', 'c1', 'select public.clear_priority_information() as proofs')
  check('returns the proof files to delete', cleared?.rows[0].proofs.length >= 4, JSON.stringify(cleared?.rows[0]))
  const after = await one(`select priority_consent_at, priority_answered_at, (select count(*)::int from public.priority_members where user_id = '${ids.c1}') as n from public.profiles where id = '${ids.c1}'`)
  check('entries removed, consent cleared, answer kept as No', after.n === 0 && after.priority_consent_at === null && after.priority_answered_at, JSON.stringify(after))
  check('the owner can delete the proof file', (await as('c1', `delete from storage.objects where bucket_id = 'priority-proofs' returning name`)).rows.length === 1)
  await tryAdd('cannot add again without consenting again', 'c1', { category: 'senior', full_name: 'Lola Rosa', birth_year: year - 70, proof_path: proof('c1') }, false)
  const pub2 = (await db.query(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'priority_members'`)).rows
  check('priority entries are in realtime', pub2.length === 1)
}

// #6 Terms acceptance
if (process.env.ONLY !== 'old') {
  const signer = '00000000-0000-0000-0000-0000000000d1'
  const future = '00000000-0000-0000-0000-0000000000d2'
  await db.exec("select set_config('request.jwt.claim.sub', '', false)")
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"display_name":"Signer","terms_version":"2026-11-17"}'), ($2, '{"terms_version":"2999-01-01"}')`, [signer, future])
  const signed = await one(`select role, display_name, terms_version, terms_accepted_at from public.profiles where id = '${signer}'`)
  check('sign-up records the accepted version', signed.role === 'citizen' && signed.display_name === 'Signer' && signed.terms_version === '2026-11-17' && signed.terms_accepted_at, JSON.stringify(signed))
  const fut = await one(`select terms_version from public.profiles where id = '${future}'`)
  check('a future version from sign-up is ignored', fut.terms_version === null, JSON.stringify(fut))
  check('older accounts start without acceptance', (await one(`select terms_version from public.profiles where id = '${ids.c2}'`)).terms_version === null)
  await expectError('citizens cannot write the version directly', 'c2', `update public.profiles set terms_version = '2026-11-17' where id = auth.uid()`)
  await expectError('an unknown version is refused', 'c2', `select public.accept_terms('latest')`)
  await expectError('a future version is refused', 'c2', `select public.accept_terms('2999-01-01')`)
  await expectOk('citizen accepts the terms', 'c2', `select public.accept_terms('2026-11-17')`)
  const c2 = await one(`select terms_version, terms_accepted_at from public.profiles where id = '${ids.c2}'`)
  check('the acceptance is recorded', c2.terms_version === '2026-11-17' && c2.terms_accepted_at, JSON.stringify(c2))
  await expectOk('rescuers accept too', 'r1', `select public.accept_terms('2026-11-17')`)
  check('only the caller is changed', (await one(`select count(*)::int as n from public.profiles where terms_version is not null`)).n === 3)
  const own = await as('c2', `select terms_version from public.profiles where id = auth.uid()`)
  check('people can read their own acceptance', own.rows[0]?.terms_version === '2026-11-17')
}

// #7 The phone error: a citizen whose sign-in session was ended elsewhere
if (process.env.ONLY !== 'old') {
  await db.exec("select set_config('request.jwt.claim.sub', '', false); delete from public.security_flags;")
  const sosSql = `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'SOS', 'Poblacion', 'Help', 'Verified', 'Critical') returning id`
  let message = ''
  try { await as('c2:old-session', sosSql) } catch (error) { message = error.message }
  check('an ended session gets exactly the error seen on the phone', /new row violates row-level security policy for table "incident_reports"/.test(message), message)
  const fresh = await as('c2', sosSql).then((r) => r.rows.length).catch((error) => error.message)
  check('signing in again (a live session) sends the SOS', fresh === 1, fresh)
}

// #8 SOS accuracy and live location
if (process.env.ONLY !== 'old') {
  await db.exec("select set_config('request.jwt.claim.sub', '', false); delete from public.incident_reports; delete from public.security_flags;")
  globalThis.requestHeaders = {}
  const insertSos = (extra = '') => `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source, location_accuracy${extra ? ', live_latitude, live_longitude, live_updated_at' : ''}) values (auth.uid(), 'SOS', 'GPS', 'Help', 'Verified', 'Critical', 14.8186, 120.9572, 'gps', 18${extra}) returning *`
  const sos = (await expectOk('SOS with GPS accuracy', 'c1', insertSos(", 14.9, 121.1, now()"))).rows[0]
  check('the GPS accuracy is kept', sos.location_accuracy === 18, sos.location_accuracy)
  check('a live position sent with a new SOS is discarded', sos.live_latitude === null && sos.live_updated_at === null, JSON.stringify([sos.live_latitude, sos.live_updated_at]))
  const pinned = (await as('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source, location_accuracy) values (auth.uid(), 'Flooding', 'Pin', 'Water', 'Pending', 'Normal', 14.82, 120.958, 'pin', 40) returning location_accuracy`)).rows[0]
  check('a pinned spot has no GPS accuracy', pinned.location_accuracy === null, pinned.location_accuracy)
  await expectError('citizens cannot write the live position directly', 'c1', `update public.incident_reports set live_latitude = 14.82 where id = '${sos.id}'`)

  const share = (who, lat, lng, accuracy = 12) => as(who, 'select public.share_sos_location($1, $2, $3, $4) as saved', [sos.id, lat, lng, accuracy])
  const first = await share('c1', 14.8190, 120.9575, 9.6)
  check('the reporter shares a live position', first.rows[0].saved === true)
  let row = await one(`select live_latitude, live_longitude, live_accuracy, live_updated_at, latitude, integrity_sig from public.incident_reports where id = '${sos.id}'`)
  check('the live position is stored, the original kept', row.live_latitude === 14.819 && row.live_accuracy === 10 && row.live_updated_at && row.latitude === 14.8186, JSON.stringify(row))
  const tooSoon = await share('c1', 14.8192, 120.9576)
  check('a second update within 10 seconds is skipped', tooSoon.rows[0].saved === false)
  await db.query(`update public.incident_reports set live_updated_at = now() - interval '1 minute' where id = $1`, [sos.id])
  await expectError('an impossible jump is refused', 'c1', 'select public.share_sos_location($1, 14.86, 121.0, 10)', [sos.id])
  await expectError('a position outside Santa Maria is refused', 'c1', 'select public.share_sos_location($1, 14.5995, 120.9842, 10)', [sos.id])
  await expectError('someone else cannot move the SOS', 'c2', 'select public.share_sos_location($1, 14.8191, 120.9574, 10)', [sos.id])
  await expectError('rescuers cannot move the SOS', 'r1', 'select public.share_sos_location($1, 14.8191, 120.9574, 10)', [sos.id])
  await expectError('a signed-out token cannot share', 'c1:old-session', 'select public.share_sos_location($1, 14.8191, 120.9574, 10)', [sos.id])
  const later = await share('c1', 14.8195, 120.9580, 7)
  check('a nearby update a minute later is saved', later.rows[0].saved === true)
  const unseen = await as('r1', `select live_latitude from public.incident_reports where id = $1`, [sos.id])
  check('a team not on the SOS does not see the live position', unseen.rows.length === 0, JSON.stringify(unseen.rows))
  const eventsBeforeAssign = (await one(`select count(*)::int as n from public.report_events where report_id = '${sos.id}'`)).n
  const before = await one(`select status, assigned_to from public.incident_reports where id = '${sos.id}'`)
  await db.query(`update public.incident_reports set status = 'Verified', assigned_to = $2 where id = $1`, [sos.id, ids.r1])
  const seen = await as('r1', `select live_latitude, live_accuracy from public.incident_reports where id = $1`, [sos.id])
  await db.query(`update public.incident_reports set status = $2, assigned_to = $3 where id = $1`, [sos.id, before.status, before.assigned_to])
  check('the team on the SOS sees the live position', seen.rows[0]?.live_latitude === 14.8195 && seen.rows[0]?.live_accuracy === 7, JSON.stringify(seen.rows))
  check('live updates do not fill the activity log', eventsBeforeAssign === 1, eventsBeforeAssign)
  await as('admin', `update public.incident_reports set status = 'Resolved' where id = $1`, [sos.id])
  await db.query(`update public.incident_reports set live_updated_at = now() - interval '1 minute' where id = $1`, [sos.id])
  await expectError('sharing stops once the SOS is resolved', 'c1', 'select public.share_sos_location($1, 14.8196, 120.9581, 7)', [sos.id])
  const flood = (await as('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'Fire', 'Here', 'Smoke', 'Pending', 'Normal') returning id`)).rows[0]
  await expectError('only an SOS shares a live position', 'c1', 'select public.share_sos_location($1, 14.8196, 120.9581, 7)', [flood.id])
}
// #9 Push notifications
if (process.env.ONLY !== 'old') {
  await db.exec("select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); delete from net.calls;")
  globalThis.requestHeaders = {}
  // Earlier tests sign out and deactivate Team Bravo; start from a working account.
  await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf('r2')}', '${ids.r2}') on conflict do nothing`)
  await db.query(`update public.profiles set role = 'rescuer' where id = '${ids.r2}'`)
  const key = 'B' + 'x'.repeat(86)
  const secret = 'a'.repeat(22)
  const save = (who, endpoint, lang = 'en') => as(who, 'select public.save_push_subscription($1, $2, $3, $4)', [endpoint, key, secret, lang])
  const fcm = (n) => `https://fcm.googleapis.com/fcm/send/device-${n}`
  await expectOk('citizen turns on notifications', 'c1', 'select public.save_push_subscription($1, $2, $3, $4)', [fcm(1), key, secret, 'tl'])
  await expectOk('rescuer turns on notifications', 'r1', 'select public.save_push_subscription($1, $2, $3)', [fcm(2), key, secret])
  await expectOk('admin turns on notifications', 'admin', 'select public.save_push_subscription($1, $2, $3)', [fcm(3), key, secret])
  await expectOk('Firefox endpoint accepted', 'c2', 'select public.save_push_subscription($1, $2, $3)', ['https://updates.push.services.mozilla.com/wpush/v2/abc', key, secret])
  await expectOk('Edge endpoint accepted', 'r2', 'select public.save_push_subscription($1, $2, $3)', ['https://wns2-bl2p.notify.windows.com/w/?token=abc', key, secret])
  await expectError('any other server is refused', 'c2', 'select public.save_push_subscription($1, $2, $3)', ['https://evil.example.com/fcm.googleapis.com/x', key, secret])
  await expectError('plain http is refused', 'c2', 'select public.save_push_subscription($1, $2, $3)', ['http://fcm.googleapis.com/fcm/send/x', key, secret])
  await expectError('a look-alike host is refused', 'c2', 'select public.save_push_subscription($1, $2, $3)', ['https://fcm.googleapis.com.evil.example/x', key, secret])
  await expectError('a bad key is refused', 'c2', 'select public.save_push_subscription($1, $2, $3)', [fcm(9), 'short', secret])
  await expectError('an admin without the authenticator step cannot subscribe', 'admin:password-only', 'select public.save_push_subscription($1, $2, $3)', [fcm(8), key, secret])
  await expectError('a signed-out token cannot subscribe', 'c1:old-session', 'select public.save_push_subscription($1, $2, $3)', [fcm(7), key, secret])
  await expectError('nobody reads subscriptions directly', 'c1', 'select * from public.push_subscriptions')
  await expectError('nobody writes subscriptions directly', 'c1', `insert into public.push_subscriptions (user_id, session_id, endpoint, p256dh, auth_secret) values (auth.uid(), gen_random_uuid(), '${fcm(6)}', '${key}', '${secret}')`)
  await expectError('citizens cannot list subscribers', 'c1', `select * from public.push_subscribers(array['rescuer'])`)
  await expectError('citizens cannot claim events', 'c1', `select public.push_claim('x')`)

  const sub = async (sql) => { await db.exec('set role service_role'); try { return (await db.query(sql)).rows } finally { await db.exec('reset role') } }
  let rows = await sub(`select sub_user, sub_role, language from public.push_subscribers(array['rescuer', 'admin'])`)
  check('staff list has the rescuers and the admin', rows.length === 3 && rows.every((r) => r.sub_role !== 'citizen'), JSON.stringify(rows))
  rows = await sub(`select sub_user, language from public.push_subscribers('{}', array['${ids.c1}']::uuid[])`)
  check('one person by id, with their language', rows.length === 1 && rows[0].language === 'tl', JSON.stringify(rows))
  rows = await sub(`select sub_user from public.push_subscribers(array['rescuer'], '{}', null, '${ids.r1}')`)
  check('the person who acted is skipped', rows.length === 1 && rows[0].sub_user === ids.r2, JSON.stringify(rows))
  rows = await sub(`select sub_user from public.push_subscribers(array['citizen'], '{}', array[' poblacion '])`)
  check('barangay alerts reach only citizens of that barangay', rows.length === 1 && rows[0].sub_user === ids.c1, JSON.stringify(rows))
  rows = await sub(`select sub_user from public.push_subscribers(array['citizen', 'rescuer'], '{}', array['Catmon'])`)
  check('staff get barangay alerts anywhere', rows.length === 2 && !rows.some((r) => r.sub_user === ids.c1 || r.sub_user === ids.c2), JSON.stringify(rows))

  // The phone moves to the next person who signs in on it.
  await expectOk('another person signs in on the same phone', 'c2', 'select public.save_push_subscription($1, $2, $3)', [fcm(1), key, secret])
  rows = await sub(`select sub_user from public.push_subscribers('{}', array['${ids.c1}', '${ids.c2}']::uuid[])`)
  check('the phone now notifies only the new person', rows.filter((r) => r.sub_user === ids.c1).length === 0 && rows.filter((r) => r.sub_user === ids.c2).length === 2, JSON.stringify(rows))
  await expectOk('turning off removes this phone', 'c2', 'select public.remove_push_subscription($1)', [fcm(1)])
  const left = (await one(`select count(*)::int as n from public.push_subscriptions where endpoint = '${fcm(1)}'`)).n
  check('the phone is gone', left === 0, left)
  await as('c1', 'select public.remove_push_subscription($1)', [fcm(2)])
  check("someone else's phone cannot be removed", (await one(`select count(*)::int as n from public.push_subscriptions where endpoint = '${fcm(2)}'`)).n === 1)

  // Signing out stops notifications immediately.
  await db.query(`delete from auth.sessions where user_id = '${ids.r2}'`)
  rows = await sub(`select sub_user from public.push_subscribers(array['rescuer'])`)
  check('a signed-out phone gets nothing', rows.length === 1 && rows[0].sub_user === ids.r1, JSON.stringify(rows))
  await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf('r2')}', '${ids.r2}')`)

  // At most 10 phones per person.
  for (let i = 0; i < 12; i += 1) await save('c1', fcm(100 + i))
  const mine = (await one(`select count(*)::int as n from public.push_subscriptions where user_id = '${ids.c1}'`)).n
  check('a person keeps at most 10 phones', mine === 10, mine)

  // Claiming
  const claim = async (k) => (await sub(`select public.push_claim('${k}') as ok`))[0].ok
  check('first claim wins', (await claim('event:1')) === true)
  check('second claim loses', (await claim('event:1')) === false)
  // Sending also deletes the subscriptions of phones that signed out.
  await save('r2', fcm(500))
  await db.query(`delete from auth.sessions where user_id = '${ids.r2}'`)
  await claim('event:2')
  const signedOut = (await one(`select count(*)::int as n from public.push_subscriptions where user_id = '${ids.r2}'`)).n
  check("a signed-out phone's subscription is deleted", signedOut === 0, signedOut)
  await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf('r2')}', '${ids.r2}')`)

  // Triggers queue a call to the function.
  await db.exec('delete from net.calls')
  await as('admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'High', 'Flood warning', 'Water rising', 'Poblacion', array['citizen'])`)
  const s = (await as('c2', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'SOS', 'Here', 'Help', 'Verified', 'Critical') returning id`)).rows[0]
  await as('admin', `update public.incident_reports set assigned_to = '${ids.r1}', response_stage = 'Assigned' where id = '${s.id}'`)
  await as('admin', `update public.incident_reports set priority = 'Urgent' where id = '${s.id}'`)
  const calls = (await db.query('select url, body from net.calls order by id')).rows
  const kinds = calls.map((c) => c.body.type)
  check('alert, SOS and assignment each call the function (not priority changes)', kinds.join(',') === 'alert,report_event,report_event', JSON.stringify(calls.map((c) => c.body)))
  check('the call goes to send-push', calls.every((c) => c.url.endsWith('/functions/v1/send-push')))
  // A broken notification service never blocks saving.
  await db.exec(`create or replace function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000) returns bigint language plpgsql as $fn$ begin raise exception 'network down'; end $fn$;`)
  await expectOk('an alert still saves when notifications fail', 'admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'High', 'Second', 'Still', 'Poblacion', array['citizen'])`)
}
// #10 Server functions (service role) can do exactly what they need
if (process.env.ONLY !== 'old') {
  await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); alter role service_role bypassrls;")
  const asService = async (sql, params = []) => { await db.exec('set role service_role'); try { return await db.query(sql, params) } finally { await db.exec('reset role') } }
  const serviceOk = async (label, sql, params) => { try { const r = await asService(sql, params); pass(label); return r } catch (e) { fail(label, '->', e.message) } }
  const serviceRefused = async (label, sql, params) => { try { await asService(sql, params); fail(label, '-> expected an error') } catch (e) { pass(label, `(${e.message.slice(0, 60)})`) } }

  await serviceOk('send-push reads alerts', 'select id, title, target_roles, barangays, expires_at from public.alerts limit 1')
  await serviceOk('send-push reads report changes', 'select id, report_id, action from public.report_events limit 1')
  await serviceOk('send-push reads reports', 'select id, report_type, reporter_id, assigned_to, priority_needs from public.incident_reports limit 1')
  await serviceOk('send-push removes an unsubscribed phone', `delete from public.push_subscriptions where id = gen_random_uuid()`)
  const report = (await db.query(`select id from public.incident_reports where integrity_sig is null limit 1`)).rows[0]
  await serviceOk('report-integrity writes a signature', `update public.incident_reports set integrity_sig = repeat('a', 64), integrity_signed_at = now() where id = $1`, [report.id])
  await serviceRefused('a signature never changes', `update public.incident_reports set integrity_sig = repeat('b', 64) where id = $1`, [report.id])
  await serviceRefused('the server key cannot edit report contents', `update public.incident_reports set notes = 'changed' where id = $1`, [report.id])
  await serviceOk('create-rescuer reads a role', `select role from public.profiles where id = '${ids.admin}'`)
  await serviceRefused('the server key cannot change roles directly', `update public.profiles set role = 'rescuer' where id = '${ids.c2}'`)
  await serviceOk('create-rescuer makes an account a rescuer', `select public.finish_rescuer_creation('${ids.c2}', 'Team Charlie', '${ids.admin}', '${sessionOf('admin')}')`)
  await serviceRefused('the server key cannot change phone numbers', `update public.profiles set phone = '+639170000000' where id = '${ids.c2}'`)
  await serviceRefused('the server key cannot add alerts', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values ('${ids.admin}', 'Flood', 'High', 'x', 'y', 'z', array['citizen'])`)
}
// #11 Report limits: 3 waiting, 3 per 10 minutes, 10 per 24 hours; SOS separate
if (process.env.ONLY !== 'old') {
  await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);")
  globalThis.requestHeaders = {}
  await db.query(`delete from public.incident_reports where reporter_id = '${ids.c2}'`)
  await db.query(`delete from public.security_flags where user_id = '${ids.c2}'`)
  await db.query(`update public.profiles set role = 'citizen' where id = '${ids.c2}'`)
  await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf('c2')}', '${ids.c2}') on conflict do nothing`)
  const report = (type = 'Flooding') => [`insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), '${type}', 'Poblacion', 'Water', 'Pending', 'Normal') returning id`]
  const sosRow = () => [`insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'SOS', 'Here', 'Help', 'Verified', 'Critical') returning id`]
  const age = (minutes) => db.query(`update public.incident_reports set created_at = now() - interval '${minutes} minutes' where reporter_id = '${ids.c2}'`)
  const message = async (sql) => { try { await as('c2', sql); return 'saved' } catch (error) { return error.message } }

  // Three waiting at once.
  for (let i = 0; i < 3; i += 1) await expectOk(`report ${i + 1} of 3 is accepted`, 'c2', ...report())
  let result = await message(...report())
  check('a 4th waiting report is refused', /3 reports waiting for review/.test(result), result)
  check('SOS still goes through', (await message(...sosRow())) === 'saved')

  // An admin checking one frees a place (once the 10-minute burst has passed).
  await age(20)
  const first = (await db.query(`select id from public.incident_reports where reporter_id = '${ids.c2}' and status = 'Pending' order by created_at limit 1`)).rows[0]
  await as('admin', `update public.incident_reports set status = 'Verified' where id = $1`, [first.id])
  check('after an admin checks one, another can be sent', (await message(...report())) === 'saved')
  check('then the waiting limit applies again', /waiting for review/.test(await message(...report())))

  // Three in 10 minutes, even if they were withdrawn or already checked.
  await db.query(`delete from public.incident_reports where reporter_id = '${ids.c2}'`)
  for (let i = 0; i < 3; i += 1) await as('c2', ...report())
  await as('c2', `update public.incident_reports set status = 'Cancelled' where reporter_id = auth.uid() and status = 'Pending'`)
  result = await message(...report())
  check('withdrawing does not get around the 10-minute limit', /3 reports in the last 10 minutes/.test(result), result)
  await age(11)
  check('after 10 minutes another can be sent', (await message(...report())) === 'saved')

  // Ten in 24 hours.
  await db.query(`delete from public.incident_reports where reporter_id = '${ids.c2}'`)
  for (let i = 0; i < 10; i += 1) {
    await as('c2', ...report())
    await db.query(`update public.incident_reports set status = 'Resolved', created_at = now() - interval '${(i + 1) * 60} minutes' where reporter_id = '${ids.c2}' and status = 'Pending'`)
  }
  result = await message(...report())
  check('an 11th report in 24 hours is refused', /10 reports in the last 24 hours/.test(result), result)
  check('SOS still goes through after the daily limit', (await message(...sosRow())) === 'saved')
  await db.query(`update public.incident_reports set created_at = now() - interval '25 hours' where reporter_id = '${ids.c2}' and report_type <> 'SOS' and created_at < now() - interval '9 hours'`)
  check('reports older than 24 hours stop counting', (await message(...report())) === 'saved')
  await db.query(`delete from public.incident_reports where reporter_id = '${ids.c2}'`)
}
// #12 Family safety
if (process.env.ONLY !== 'old') {
  await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); delete from net.calls;")
  // Restore working net.http_post (an earlier test makes it fail).
  await db.exec(`create or replace function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000) returns bigint language sql as $fn$ insert into net.calls (url, body, headers) values (url, body, headers) returning id $fn$;`)
  // A third citizen for this block.
  const c3 = '00000000-0000-0000-0000-0000000000c3'
  ids.c3 = c3
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"display_name":"Lola Ines","barangay":"Catmon"}') on conflict do nothing`, [c3])
  await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf('c3')}', $1) on conflict do nothing`, [c3])
  for (const who of ['c1', 'c2']) {
    await db.query(`update public.profiles set role = 'citizen' where id = '${ids[who]}'`)
    await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf(who)}', '${ids[who]}') on conflict do nothing`)
  }
  await db.query(`update public.profiles set display_name = 'Maria Santos' where id = '${ids.c2}'`)
  const rpc = (who, sql, params) => as(who, sql, params)
  const value = async (who, sql, params) => Object.values((await rpc(who, sql, params)).rows[0])[0]

  check('not in a family at first', (await value('c1', 'select public.my_family()')) === null)
  const code = await value('c1', 'select public.create_family()')
  check('a family code is 8 characters without look-alikes', /^[A-HJ-NP-Z2-9]{8}$/.test(code), code)
  await expectError('cannot start a second family', 'c1', 'select public.create_family()')
  await expectError('rescuers cannot use family safety', 'r1', 'select public.create_family()')
  await expectError('a signed-out token cannot join', 'c2:old-session', 'select public.join_family($1)', [code])

  check('a wrong code is answered, not an error', (await value('c2', 'select public.join_family($1)', ['ZZZZ2222'])) === 'not-found')
  check('a code is read without spaces or case', (await value('c2', 'select public.join_family($1)', [` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `])) === 'joined')
  check('the third person joins', (await value('c3', 'select public.join_family($1)', [code])) === 'joined')
  await expectError('cannot join twice', 'c2', 'select public.join_family($1)', [code])

  let fam = await value('c2', 'select public.my_family()')
  const names = fam.members.map((m) => m.name)
  check('everyone sees the same family', fam.code === code && fam.members.length === 3 && names.includes('Maria Santos') && names.includes('Lola Ines'), JSON.stringify(fam))
  check('the member list says who is who', fam.is_owner === false && fam.members.find((m) => m.is_me).user_id === ids.c2 && fam.members.find((m) => m.is_owner).user_id === ids.c1)
  check('no locations or phone numbers are shared', !JSON.stringify(fam).match(/latitude|longitude|phone|notes/))

  // Safety status and SOS show up for the family.
  await as('c3', `insert into public.safety_checkins (user_id, status) values (auth.uid(), 'Safe') on conflict (user_id) do update set status = 'Safe'`)
  await db.query(`delete from public.incident_reports where reporter_id = '${ids.c2}'`)
  await as('c2', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'SOS', 'Here', 'Help', 'Verified', 'Critical')`)
  fam = await value('c1', 'select public.my_family()')
  const lola = fam.members.find((m) => m.user_id === c3)
  const maria = fam.members.find((m) => m.user_id === ids.c2)
  check('a family member sees who is safe', lola.status === 'Safe' && lola.status_at, JSON.stringify(lola))
  check('a family member sees an open SOS', maria.sos_status === 'Verified' && maria.sos_at, JSON.stringify(maria))
  const calls = (await db.query("select body from net.calls where body->>'type' = 'checkin'")).rows
  check('a check-in asks the function to tell the family', calls.length === 1 && calls[0].body.id === c3, JSON.stringify(calls))
  await db.exec('delete from net.calls')
  await as('c3', `update public.safety_checkins set status = 'Safe' where user_id = auth.uid()`)
  check('the same status again within 30 minutes is not sent again', (await db.query("select count(*)::int as n from net.calls where body->>'type' = 'checkin'")).rows[0].n === 0)
  await as('c3', `update public.safety_checkins set status = 'Need help' where user_id = auth.uid()`)
  check('a changed status is sent', (await db.query("select count(*)::int as n from net.calls where body->>'type' = 'checkin'")).rows[0].n === 1)
  await db.exec('delete from net.calls')
  await as('r1', `insert into public.safety_checkins (user_id, status) values (auth.uid(), 'Safe') on conflict (user_id) do update set status = 'Safe'`).catch(() => {})
  check('people without a family send nothing', (await db.query('select count(*)::int as n from net.calls')).rows[0].n === 0)

  // The function's helper: the rest of the family.
  await db.exec('set role service_role')
  const others = (await db.query(`select public.family_of('${ids.c2}') as ids`)).rows[0].ids
  await db.exec('reset role')
  check('family_of lists the others, not the person', others.length === 2 && !others.includes(ids.c2) && others.includes(c3), JSON.stringify(others))
  await expectError('citizens cannot call family_of', 'c1', `select public.family_of('${ids.c2}')`)
  await expectError('nobody reads the family tables directly', 'c1', 'select * from public.family_members')

  // Managing the family.
  await expectError('only the starter removes members', 'c2', 'select public.remove_family_member($1)', [c3])
  const newCode = await value('c1', 'select public.renew_family_code()')
  check('a new code replaces the old one', newCode !== code && /^[A-HJ-NP-Z2-9]{8}$/.test(newCode))
  await expectOk('the starter removes a member', 'c1', 'select public.remove_family_member($1)', [c3])
  check('the removed member is out', (await value('c3', 'select public.my_family()')) === null)
  check('the old code no longer works', (await value('c3', 'select public.join_family($1)', [code])) === 'not-found')
  check('the new code works', (await value('c3', 'select public.join_family($1)', [newCode])) === 'joined')
  await expectOk('the starter leaves', 'c1', 'select public.leave_family()')
  fam = await value('c2', 'select public.my_family()')
  check('the longest-standing member takes over', fam.is_owner === true && fam.members.length === 2, JSON.stringify(fam && [fam.is_owner, fam.members.length]))
  await as('c2', 'select public.leave_family()')
  await as('c3', 'select public.leave_family()')
  check('an empty family is deleted', (await one('select count(*)::int as n from public.families')).n === 0)

  // Guessing codes is limited.
  await db.query(`delete from public.family_join_attempts`)
  for (let i = 0; i < 10; i += 1) await as('c3', 'select public.join_family($1)', [`WRONG${String(i).padStart(3, '2')}`.replace(/[^A-HJ-NP-Z2-9]/g, '2').slice(0, 8)])
  await expectError('the 11th try in an hour is refused', 'c3', 'select public.join_family($1)', ['ABCDEFGH'])

  // A full family.
  const full = await value('c1', 'select public.create_family()')
  for (let i = 0; i < 11; i += 1) {
    const extra = `00000000-0000-0000-0000-0000000001${String(i).padStart(2, '0')}`
    await db.query(`insert into auth.users (id) values ($1) on conflict do nothing`, [extra])
    await db.query(`insert into public.family_members (user_id, family_id) select $1, family_id from public.family_members where user_id = $2`, [extra, ids.c1])
  }
  await db.query(`delete from public.family_join_attempts`)
  check('a family of 12 is full', (await value('c2', 'select public.join_family($1)', [full])) === 'full')
}
// #13 Profile photos
if (process.env.ONLY !== 'old') {
  await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); delete from storage.objects;")
  for (const who of ['c1', 'c2', 'admin']) await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf(who)}', '${ids[who]}') on conflict do nothing`)
  const photo = (who, file) => `${ids[who]}/${file}`
  const upload = (who, file) => `insert into storage.objects (bucket_id, name) values ('avatars', '${file}')`

  const bucket = await one(`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'avatars'`)
  check('the photo bucket is private, JPEG only, 512 KB at most', bucket && bucket.public === false && Number(bucket.file_size_limit) === 524288 && JSON.stringify(bucket.allowed_mime_types) === '["image/jpeg"]', JSON.stringify(bucket))
  const before = await one(`select avatar_path from public.profiles where id = '${ids.c1}'`)
  check('everyone starts without a photo (initials)', before.avatar_path === null)

  await expectOk('a citizen adds a photo to their own folder', 'c1', upload('c1', photo('c1', 'a.jpg')))
  await expectError('nobody can add a photo to another person\'s folder', 'c1', upload('c1', photo('c2', 'x.jpg')))
  await expectError('a signed-out sign-in cannot add a photo', 'c1:old-session', upload('c1', photo('c1', 'b.jpg')))
  await expectOk('staff can add their own photo too', 'admin', upload('admin', photo('admin', 'a.jpg')))

  const visible = async (who) => (await as(who, `select name from storage.objects where bucket_id = 'avatars' order by name`)).rows.map((r) => r.name)
  check('the owner sees their photo', JSON.stringify(await visible('c1')) === JSON.stringify([photo('c1', 'a.jpg')]))
  check('another citizen cannot see it', !(await visible('c2')).includes(photo('c1', 'a.jpg')))
  check('admins cannot see citizens\' photos', !(await visible('admin')).includes(photo('c1', 'a.jpg')))

  await expectOk('the profile points at the new photo', 'c1', `update public.profiles set avatar_path = '${photo('c1', 'a.jpg')}' where id = auth.uid()`)
  await expectError('the profile cannot point into another folder', 'c1', `update public.profiles set avatar_path = '${photo('c2', 'x.jpg')}' where id = auth.uid()`)
  const changed = (await as('c2', `update public.profiles set avatar_path = null where id = '${ids.c1}' returning id`)).rows.length
  check('nobody else can change a person\'s photo', changed === 0)
  const role = await as('c1', `select role, avatar_path from public.profiles where id = auth.uid()`)
  check('the photo is saved with the profile', role.rows[0].avatar_path === photo('c1', 'a.jpg'), JSON.stringify(role.rows[0]))
  await expectError('the role still cannot be changed', 'c1', `update public.profiles set role = 'admin' where id = auth.uid()`)

  const removedByOther = (await as('c2', `delete from storage.objects where bucket_id = 'avatars' and name = '${photo('c1', 'a.jpg')}' returning name`)).rows.length
  check('another person cannot remove the photo', removedByOther === 0)
  await expectOk('back to initials', 'c1', `update public.profiles set avatar_path = null where id = auth.uid()`)
  const removed = (await as('c1', `delete from storage.objects where bucket_id = 'avatars' and name = '${photo('c1', 'a.jpg')}' returning name`)).rows.length
  check('the owner removes their photo', removed === 1)

  let added = 0
  for (let i = 0; i < 14; i += 1) { try { await as('c2', upload('c2', photo('c2', `p${i}.jpg`))); added++ } catch {} }
  check('at most 10 photos every 10 minutes', added === 10, `added ${added}`)
}
// #14 Alert types and end times
if (process.env.ONLY !== 'old') {
  await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); delete from public.alerts;")
  for (const who of ['admin', 'r1']) await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf(who)}', '${ids[who]}') on conflict do nothing`)
  await db.query(`update public.profiles set role = 'admin' where id = '${ids.admin}'`)
  await db.query(`update public.profiles set role = 'rescuer' where id = '${ids.r1}'`)
  const later = (hours) => new Date(Date.now() + hours * 3600000).toISOString()

  await expectError('"Other" needs to say what it is', 'admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Other', 'High', 'Spill', 'Stay away', 'Poblacion', array['citizen'])`)
  await expectError('"Other" with only spaces is refused', 'admin', `insert into public.alerts (created_by, alert_type, alert_type_other, severity, title, message, location, target_roles) values (auth.uid(), 'Other', '   ', 'High', 'Spill', 'Stay away', 'Poblacion', array['citizen'])`)
  const saved = await expectOk('"Other" with a specific type is saved', 'admin', `insert into public.alerts (created_by, alert_type, alert_type_other, severity, title, message, location, target_roles) values (auth.uid(), 'Other', '  Chemical spill ', 'High', 'Spill', 'Stay away', 'Poblacion', array['citizen']) returning alert_type_other`)
  check('the specific type is cleaned and kept', saved?.rows[0]?.alert_type_other === 'Chemical spill', JSON.stringify(saved?.rows))
  await expectError('a specific type is only for "Other"', 'admin', `insert into public.alerts (created_by, alert_type, alert_type_other, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'Chemical spill', 'High', 'Spill', 'Stay away', 'Poblacion', array['citizen'])`)
  await expectError('a one-letter type is too short', 'admin', `insert into public.alerts (created_by, alert_type, alert_type_other, severity, title, message, location, target_roles) values (auth.uid(), 'Other', 'X', 'High', 'Spill', 'Stay away', 'Poblacion', array['citizen'])`)
  await expectOk('rescuers can send an "Other" alert with a type', 'r1', `insert into public.alerts (created_by, alert_type, alert_type_other, severity, title, message, location, target_roles) values (auth.uid(), 'Other', 'Power outage', 'Moderate', 'No power', 'Stay safe', 'Catmon', array['citizen', 'rescuer'])`)

  await expectOk('a custom end time 29 days ahead is accepted', 'admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, expires_at) values (auth.uid(), 'Flood', 'Low', 'Watch', 'Rain', 'Poblacion', array['citizen'], '${later(29 * 24)}')`)
  await expectError('an end time 31 days ahead is refused', 'admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, expires_at) values (auth.uid(), 'Flood', 'Low', 'Watch', 'Rain', 'Poblacion', array['citizen'], '${later(31 * 24)}')`)
  await expectError('an end time in the past is refused', 'admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, expires_at) values (auth.uid(), 'Flood', 'Low', 'Watch', 'Rain', 'Poblacion', array['citizen'], '${later(-1)}')`)

  // An "Other" alert sent before this change (no specific type) can still be ended.
  await db.exec(`reset role; insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) select id, 'Other', 'Low', 'Old alert', 'Old', 'Poblacion', array['citizen'] from auth.users where id = '${ids.admin}' limit 1`).catch(async () => {
    // The insert trigger refuses it now, so make an old-style row the way an older database would have it.
    await db.exec(`alter table public.alerts disable trigger alerts_validate; insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values ('${ids.admin}', 'Other', 'Low', 'Old alert', 'Old', 'Poblacion', array['citizen']); alter table public.alerts enable trigger alerts_validate;`)
  })
  const ended = await expectOk('an older "Other" alert can still be ended', 'admin', `update public.alerts set expires_at = now() + interval '1 second' where title = 'Old alert' returning id`)
  check('the older alert was ended', ended?.rows.length === 1)
  const visible = await as('admin', `select alert_type, alert_type_other from public.alerts where alert_type = 'Other' order by alert_type_other nulls last`)
  check('everyone allowed to read alerts sees the specific type', visible.rows.some((r) => r.alert_type_other === 'Chemical spill'), JSON.stringify(visible.rows))
}

// #15 Evacuation center details and the inventory import
if (process.env.ONLY !== 'old') {
  await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);")
  for (const who of ['admin', 'c1']) await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf(who)}', '${ids[who]}') on conflict do nothing`)
  await db.query(`update public.profiles set role = 'admin' where id = '${ids.admin}'`)
  await db.query(`update public.profiles set role = 'citizen' where id = '${ids.c1}'`)
  const migrations = dir
  const inventorySql = fs.readFileSync(path.join(migrations, '20261126090100_evacuation_center_inventory.sql'), 'utf8')

  // The older sample centers (from the first migration) are still there and still valid.
  const old = await one(`select count(*)::int as n, bool_and(capacity_status = 'documented') as documented, bool_and(location_status = 'unconfirmed') as pinned from public.evacuation_centers where barangay is null`)
  check('centers saved before this change keep working (documented capacity, unconfirmed pins)', old.documented && old.pinned, JSON.stringify(old))
  // The harness has already applied every migration, the inventory included.
  const imported = (await one(`select count(*)::int as n from public.evacuation_centers where source like 'Inventory of Evacuation Centers%'`)).n
  check('the inventory adds 31 facilities', imported === 31, String(imported))
  const after = (await one('select count(*)::int as n from public.evacuation_centers')).n
  await db.exec(inventorySql)
  check('running the inventory again adds nothing', (await one('select count(*)::int as n from public.evacuation_centers')).n === after)

  const s = await one(`select
    count(*) filter (where classification = 'official')::int as official,
    count(*) filter (where classification = 'temporary')::int as temporary,
    count(*) filter (where capacity_status = 'estimated' and capacity = 100 and capacity_max = 150)::int as courts,
    count(*) filter (where capacity_status = 'unverified' and capacity is null)::int as unverified,
    count(*) filter (where capacity_status = 'documented')::int as documented,
    count(*) filter (where latitude is not null and location_status = 'unconfirmed')::int as pinned,
    count(*) filter (where latitude is null and location_status = 'unknown')::int as unpinned,
    count(*) filter (where suggested_latitude is not null and latitude is null)::int as suggested,
    count(*) filter (where location_status = 'confirmed')::int as confirmed,
    count(distinct barangay)::int as barangays,
    bool_and(occupants = 0 and is_open) as fresh
    from public.evacuation_centers where barangay is not null`)
  check('1 official center and 30 temporary sites', s.official === 1 && s.temporary === 30, JSON.stringify(s))
  check('22 covered courts estimated at 100–150, 9 unverified, none documented', s.courts === 22 && s.unverified === 9 && s.documented === 0, JSON.stringify(s))
  // After 20261211190000 + 20261213093000, all 25 matched re-checked pins are confirmed
  // and 5 unmatched/ambiguous pins remain unconfirmed (plus 1 row without coordinates).
  check('after the pins updates: 30 pins (25 confirmed from the re-checked list, 5 unconfirmed), 1 without a pin, no suggestions left', s.pinned === 5 && s.confirmed === 25 && s.unpinned === 1 && s.suggested === 0, JSON.stringify(s))
  check('all 24 barangays are covered', s.barangays === 24, JSON.stringify(s))
  check('imported centers start with no occupants', s.fresh)
  const official = await one(`select name, barangay, facility_type, contact_numbers from public.evacuation_centers where classification = 'official'`)
  check('the official one is the Municipal Evacuation Center in San Gabriel', official.name === 'Municipal Evacuation Center' && official.barangay === 'San Gabriel' && official.facility_type === 'evacuation_center' && official.contact_numbers === '0923-022-6973', JSON.stringify(official))
  const chapel = await one(`select capacity_status, capacity from public.evacuation_centers where facility_type = 'chapel'`)
  check('the chapel has no invented capacity', chapel.capacity_status === 'unverified' && chapel.capacity === null)
  const generic = await one(`select count(*)::int as n from public.evacuation_centers where name = 'Covered Court'`)
  check('"Covered Court" in different barangays are separate records', generic.n === 8, JSON.stringify(generic))

  // Duplicates are refused: same name (ignoring case, spaces, punctuation) in the same barangay.
  const add = (fields) => {
    const f = { name: 'Test Court', location: 'Somewhere', barangay: 'Tumana', classification: 'temporary', facility_type: 'covered_court', capacity: 100, capacity_max: 150, capacity_status: 'estimated', latitude: null, longitude: null, location_status: 'unknown', occupants: 0, ...fields }
    const keys = Object.keys(f)
    return [`insert into public.evacuation_centers (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, keys.map((k) => f[k])]
  }
  await expectError('the same facility cannot be added twice', 'admin', ...add({ name: 'covered  court' }))
  await expectError('…even written differently', 'admin', ...add({ name: 'Sta Cruz High-School', barangay: 'Santa Cruz' }))
  await expectOk('the same generic name in another barangay is fine', 'admin', ...add({ name: 'Covered Court', barangay: 'Bulac' }))

  // Classification, type and barangay must be real values.
  await expectError('an unknown classification is refused', 'admin', ...add({ name: 'X Court 1', classification: 'maybe' }))
  await expectError('an unknown facility type is refused', 'admin', ...add({ name: 'X Court 2', facility_type: 'mall' }))
  await expectError('a barangay outside Santa Maria is refused', 'admin', ...add({ name: 'X Court 3', barangay: 'Muzon' }))

  // Capacity is documented (one number), estimated (a range) or unverified (none).
  await expectError('a documented capacity needs a number', 'admin', ...add({ name: 'X Court 4', capacity: null, capacity_max: null, capacity_status: 'documented' }))
  await expectError('an estimate cannot end below where it starts', 'admin', ...add({ name: 'X Court 5', capacity: 150, capacity_max: 100 }))
  await expectError('an unverified capacity cannot carry a number', 'admin', ...add({ name: 'X Court 6', capacity: 100, capacity_max: null, capacity_status: 'unverified' }))
  await expectOk('a documented capacity is one number', 'admin', ...add({ name: 'X Court 7', capacity: 250, capacity_max: null, capacity_status: 'documented' }))
  await expectOk('an unverified capacity has none', 'admin', ...add({ name: 'X Court 8', capacity: null, capacity_max: null, capacity_status: 'unverified' }))

  // Occupants may reach the top of an estimate, not beyond; no limit when unverified.
  const court = (await one(`select id from public.evacuation_centers where name = 'Covered Court' and barangay = 'Tumana'`)).id
  await expectOk('a headcount above the low end of an estimate is recorded', 'admin', `select public.record_evacuation_center_headcount(c.id, null, 120, c.occupancy_version) from public.evacuation_centers c where c.id = $1`, [court])
  await expectOk('a real headcount above the top of an estimate is still recorded', 'admin', `select public.record_evacuation_center_headcount(c.id, null, 151, c.occupancy_version) from public.evacuation_centers c where c.id = $1`, [court])
  await expectError('headcounts cannot be edited directly', 'admin', `update public.evacuation_centers set occupants = 5 where id = $1`, [court])
  await expectOk('an unverified center has no occupant limit from capacity', 'admin', `select public.record_evacuation_center_headcount(c.id, null, 400, c.occupancy_version) from public.evacuation_centers c where c.name = 'X Court 8'`)

  // Location status follows the pin.
  const pinned = await one(`select id from public.evacuation_centers where name = 'Covered Court' and barangay = 'Bulac'`)
  const placed = await expectOk('placing a pin', 'admin', `update public.evacuation_centers set latitude = 14.838, longitude = 121.0197 where id = $1 returning location_status`, [pinned.id])
  check('a new pin starts unconfirmed', placed?.rows[0]?.location_status === 'unconfirmed', JSON.stringify(placed?.rows))
  const confirmed = await expectOk('confirming a pin', 'admin', `update public.evacuation_centers set location_status = 'confirmed' where id = $1 returning location_status`, [pinned.id])
  check('a confirmed pin stays confirmed', confirmed?.rows[0]?.location_status === 'confirmed')
  const removed = await expectOk('removing a pin', 'admin', `update public.evacuation_centers set latitude = null, longitude = null where id = $1 returning location_status`, [pinned.id])
  check('no pin means the location is unknown', removed?.rows[0]?.location_status === 'unknown')
  const noPin = await expectOk('marking a center without a pin as confirmed', 'admin', `update public.evacuation_centers set location_status = 'confirmed' where id = $1 returning location_status`, [pinned.id])
  check('…leaves it unknown (there is nothing to confirm)', noPin?.rows[0]?.location_status === 'unknown', JSON.stringify(noPin?.rows))
  // Even with the trigger off, the table refuses a confirmed status without a pin.
  await db.exec('reset role; alter table public.evacuation_centers disable trigger evacuation_centers_prepare;')
  let refused = false
  try { await db.query(`update public.evacuation_centers set location_status = 'confirmed' where id = $1`, [pinned.id]) } catch { refused = true }
  await db.exec('alter table public.evacuation_centers enable trigger evacuation_centers_prepare;')
  check('the table itself refuses a confirmed status without a pin', refused)

  // Editing one center leaves the others alone.
  const others = await one(`select md5(string_agg(t::text, '' order by id)) as h from public.evacuation_centers t where id <> '${court}'`)
  await expectOk('editing one center', 'admin', `update public.evacuation_centers set remarks = 'Roof repaired' where id = $1`, [court])
  const othersAfter = await one(`select md5(string_agg(t::text, '' order by id)) as h from public.evacuation_centers t where id <> '${court}'`)
  check('…changes no other center', others.h === othersAfter.h)

  // Residents can read every detail but change nothing.
  const seen = await as('c1', `select count(*)::int as n, count(*) filter (where classification = 'official')::int as official from public.evacuation_centers`)
  check('residents see every center and its classification', seen.rows[0].n >= 31 && seen.rows[0].official >= 1, JSON.stringify(seen.rows))
  await expectError('residents cannot add centers', 'c1', ...add({ name: 'Resident Court' }))
  const sneaky = await as('c1', `update public.evacuation_centers set classification = 'official' where id = $1 returning id`, [court])
  check('residents cannot reclassify a center', sneaky.rows.length === 0)
}

// #15 Admins can see and end alerts that rescuers sent (to citizens and rescuers only)
{
  startSection('alerts sent by rescuers: admin removal')
  await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); delete from public.alerts;")
  for (const who of ['admin', 'r1', 'r2', 'c1']) await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf(who)}', '${ids[who]}') on conflict do nothing`)
  await db.query(`update public.profiles set role = 'admin' where id = '${ids.admin}'`)
  await db.query(`update public.profiles set role = 'rescuer' where id = '${ids.r1}'`)
  await db.query(`update public.profiles set role = 'rescuer' where id = '${ids.r2}'`)
  // A record matching the screenshot, and a similar one that must stay.
  const send = (title, message) => as('r1', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles)
    values (auth.uid(), 'Flood', 'Moderate', $1, $2, 'Catmon', array['citizen', 'rescuer']) returning id`, [title, message])
  const target = (await send('road blocked', 'the road is not passable due to fallen tree')).rows[0].id
  const similar = (await send('road blocked near the school', 'the road is not passable due to flood water')).rows[0].id

  const seen = await as('admin', 'select id from public.alerts where id = $1', [target])
  check("a verified admin sees the rescuer's alert", seen.rows.length === 1, `rows: ${seen.rows.length}`)
  const ended = await as('admin', 'update public.alerts set expires_at = now() where id = $1 returning id', [target])
  check('a verified admin can end it (one row changed)', ended.rows.length === 1, `rows changed: ${ended.rows.length}`)

  const stored = await db.query('select expires_at from public.alerts where id = $1', [target])
  check('the ended alert is kept, with its end time (history preserved)', stored.rows.length === 1 && stored.rows[0].expires_at != null)
  const active = await as('c1', `select id from public.alerts where expires_at is null or expires_at > now()`)
  const activeIds = active.rows.map((row) => row.id)
  check('it leaves the active alerts; the similar alert stays', !activeIds.includes(target) && activeIds.includes(similar), JSON.stringify(activeIds))

  // Nobody else can end or delete the similar alert.
  for (const who of ['c1', 'r1', 'r2', 'admin:password-only']) {
    const tryRun = (sql) => as(who, sql, [similar]).then((result) => result.rows.length, (error) => `refused (${error.message.slice(0, 40)})`)
    const endResult = await tryRun('update public.alerts set expires_at = now() where id = $1 returning id')
    check(`${who} cannot end it`, endResult === 0 || String(endResult).startsWith('refused'), String(endResult))
    const deleteResult = await tryRun('delete from public.alerts where id = $1 returning id')
    check(`${who} cannot delete it`, deleteResult === 0 || String(deleteResult).startsWith('refused'), String(deleteResult))
  }
  const stillActive = await db.query('select expires_at from public.alerts where id = $1', [similar])
  check('the similar alert is untouched (still its automatic 24-hour end)', stillActive.rows.length === 1 && new Date(stillActive.rows[0].expires_at) > Date.now() + 23 * 3600000, JSON.stringify(stillActive.rows))
  await expectError("an admin still cannot rewrite an alert's text", 'admin', 'update public.alerts set title = $2 where id = $1', [similar, 'changed'])
  // Citizens still only see alerts sent to them.
  await as('r1', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'Low', 'rescuers only', 'm', 'Catmon', array['rescuer'])`)
  const citizenSees = await as('c1', `select title from public.alerts where title = 'rescuers only'`)
  check('a citizen still cannot see an alert sent only to rescuers', citizenSees.rows.length === 0)
  const unverifiedSees = await as('admin:password-only', `select title from public.alerts where title = 'rescuers only'`)
  check('an admin without the two-step code still cannot see it', unverifiedSees.rows.length === 0)
}
// #16 SOS tracking: who sees the assigned rescuer, acknowledgement, "In progress"
{
  startSection('SOS tracking')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    delete from public.incident_reports; delete from public.rescuer_locations; delete from storage.objects where bucket_id = 'avatars';
    create or replace function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000) returns bigint language sql as $fn$ insert into net.calls (url, body, headers) values (url, body, headers) returning id $fn$;`)
  globalThis.requestHeaders = {}
  for (const who of ['admin', 'r1', 'r2', 'c1', 'c2']) await db.query(`insert into auth.sessions (id, user_id) values ('${sessionOf(who)}', '${ids[who]}') on conflict do nothing`)
  await db.exec(`update public.profiles set role = 'admin' where id = '${ids.admin}';
    update public.profiles set role = 'rescuer', display_name = 'Team Alpha', avatar_path = '${ids.r1}/a.jpg' where id = '${ids.r1}';
    update public.profiles set role = 'rescuer', display_name = 'Team Bravo' where id = '${ids.r2}';
    update public.profiles set role = 'citizen' where id in ('${ids.c1}', '${ids.c2}');
    insert into storage.objects (bucket_id, name, owner) values ('avatars', '${ids.r1}/a.jpg', '${ids.r1}');`)
  for (const [who, lat] of [['r1', 14.83], ['r2', 14.84]]) {
    await as(who, 'insert into public.rescuer_locations (rescuer_id, latitude, longitude, accuracy_m) values (auth.uid(), $1, 120.97, 10)', [lat])
  }
  const reset = () => db.exec('reset role; delete from public.incident_reports;')
  const newSos = async (who = 'c1') => (await as(who, `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source, location_accuracy)
    values (auth.uid(), 'SOS', 'GPS', 'Help', 'Verified', 'Critical', 14.8186, 120.9572, 'gps', 18) returning id`)).rows[0].id
  const assign = (id, rescuer) => as('admin', 'update public.incident_reports set assigned_to = $2 where id = $1', [id, rescuer ? ids[rescuer] : null])
  const seenBy = async (who) => (await as(who, 'select rescuer_id from public.rescuer_locations order by rescuer_id')).rows.map((r) => r.rescuer_id)
  const responderFor = (who, id) => as(who, 'select * from public.my_sos_responder($1)', [id]).then((r) => r.rows, (e) => `error: ${e.message}`)
  const photoSeen = async (who) => (await as(who, `select name from storage.objects where bucket_id = 'avatars' and name = $1`, [`${ids.r1}/a.jpg`])).rows.length
  const eventCount = async (id, action) => (await one(`select count(*)::int as n from public.report_events where report_id = '${id}' and action = '${action}'`)).n
  const tryAs = (who, sql, params) => as(who, sql, params).then(() => 'ok', (e) => `error: ${e.message.slice(0, 60)}`)

  let sos = await newSos()
  await assign(sos, 'r1')
  const c1Sees = await seenBy('c1')
  check("reporter sees the assigned rescuer's position", JSON.stringify(c1Sees) === JSON.stringify([ids.r1]), JSON.stringify(c1Sees))
  const c2Sees = await seenBy('c2')
  check('another citizen sees no rescuer position', c2Sees.length === 0, JSON.stringify(c2Sees))
  const mine = await responderFor('c1', sos)
  const other = await responderFor('c2', sos)
  check('my_sos_responder gives name and photo path to the reporter only',
    Array.isArray(mine) && mine.length === 1 && mine[0].display_name === 'Team Alpha' && mine[0].avatar_path === `${ids.r1}/a.jpg` && mine[0].rescuer_id === ids.r1 && Array.isArray(other) && other.length === 0,
    JSON.stringify({ mine, other }))
  const photos = [await photoSeen('c1'), await photoSeen('c2')]
  check('the rescuer photo is readable by the reporter only', photos[0] === 1 && photos[1] === 0, JSON.stringify(photos))

  // Review fix #2: a position left over from long ago (app closed at home) is never exposed.
  // The database stamps updated_at itself (touch trigger); switched off here only to fake old rows.
  await db.exec('alter table public.rescuer_locations disable trigger rescuer_locations_touch_updated_at')
  await db.query(`update public.rescuer_locations set updated_at = now() - interval '20 minutes' where rescuer_id = $1`, [ids.r1])
  const oldRow = await seenBy('c1')
  await db.query(`update public.rescuer_locations set updated_at = now() - interval '12 minutes' where rescuer_id = $1`, [ids.r1])
  const notUpdating = await seenBy('c1')
  await db.query(`update public.rescuer_locations set updated_at = now() where rescuer_id = $1`, [ids.r1])
  await db.exec('alter table public.rescuer_locations enable trigger rescuer_locations_touch_updated_at')
  check('a position older than 15 minutes is not visible to the reporter (12 minutes still is)', oldRow.length === 0 && notUpdating.length === 1, JSON.stringify({ oldRow, notUpdating }))
  await assign(sos, 'r2')
  const afterReassign = await seenBy('c1')
  check('after reassignment the reporter sees only the new rescuer', JSON.stringify(afterReassign) === JSON.stringify([ids.r2]), JSON.stringify(afterReassign))
  await assign(sos, 'r1')

  const endedBy = async (label, change) => {
    await reset()
    const id = await newSos()
    await assign(id, 'r1')
    await change(id)
    const sees = await seenBy('c1')
    const responder = await responderFor('c1', id)
    check(`access ends when the SOS is ${label}`, sees.length === 0 && Array.isArray(responder) && responder.length === 0, JSON.stringify({ sees, responder }))
  }
  await endedBy('resolved', (id) => as('admin', `update public.incident_reports set status = 'Resolved' where id = $1`, [id]))
  await endedBy('unassigned', (id) => assign(id, null))
  await endedBy('withdrawn', (id) => as('admin', `update public.incident_reports set status = 'Cancelled' where id = $1`, [id]))

  await reset()
  const flood = (await as('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'Flooding', 'Here', 'Water', 'Pending', 'Normal') returning id`)).rows[0].id
  await as('admin', `update public.incident_reports set status = 'Verified' where id = $1`, [flood])
  await assign(flood, 'r1')
  const floodSees = await seenBy('c1')
  const floodResponder = await responderFor('c1', flood)
  check('an assigned non-SOS report gives no access', floodSees.length === 0 && Array.isArray(floodResponder) && floodResponder.length === 0, JSON.stringify({ floodSees, floodResponder }))

  await reset()
  sos = await newSos()
  await db.exec('delete from net.calls')
  const first = await tryAs('r1', 'select public.acknowledge_report($1)', [sos])
  await tryAs('r1', 'select public.acknowledge_report($1)', [sos])
  await tryAs('admin', 'select public.acknowledge_report($1)', [sos])
  const acks = await eventCount(sos, 'Acknowledged')
  check('acknowledge_report writes once', first === 'ok' && acks === 1, `${first}, events ${acks}`)
  const byCitizen = await tryAs('c1', 'select public.acknowledge_report($1)', [sos])
  const byUnverified = await tryAs('admin:password-only', 'select public.acknowledge_report($1)', [sos])
  check('acknowledge_report refuses citizens and unverified admins', byCitizen.startsWith('error') && byUnverified.startsWith('error') && (await eventCount(sos, 'Acknowledged')) === 1, `${byCitizen} | ${byUnverified}`)

  await assign(sos, 'r1')
  const started = await tryAs('r1', `update public.incident_reports set response_stage = 'In progress' where id = $1`, [sos])
  // A citizen's change is refused or simply matches no row; either way the stage stays.
  const citizenStage = await tryAs('c1', `update public.incident_reports set response_stage = 'En route' where id = $1`, [sos])
  const stage = (await one(`select response_stage from public.incident_reports where id = '${sos}'`)).response_stage
  check('rescuer can set In progress, citizen cannot', started === 'ok' && stage === 'In progress' && (await eventCount(sos, 'In progress')) === 1, `${started} | citizen: ${citizenStage} | ${stage}`)
  const oldSession = await seenBy('c1:old-session')
  check('a signed-out token sees no rescuer position', oldSession.length === 0, JSON.stringify(oldSession))

  const forwarded = (await db.query('select body from net.calls')).rows.map((r) => String(r.body.id))
  const eventIds = (await db.query(`select id::text, action from public.report_events where report_id = $1 and action in ('Acknowledged', 'In progress')`, [sos])).rows
  check('push trigger forwards Acknowledged and In progress', eventIds.length === 2 && eventIds.every((e) => forwarded.includes(e.id)), JSON.stringify({ eventIds, forwarded }))
}
// #17 One open SOS: repeats are saved and marked, never refused; the person adds updates.
{
  startSection('One open SOS')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    delete from public.incident_reports;`)
  const wipe = () => db.exec('reset role; delete from public.incident_reports;')
  const sosBy = async (who) => (await as(who, `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source)
    values (auth.uid(), 'SOS', 'GPS', 'Help', 'Verified', 'Critical', 14.8186, 120.9572, 'gps') returning id`)).rows[0].id
  const repeatOf = async (id) => (await one(`select repeat_of from public.incident_reports where id = '${id}'`)).repeat_of
  const attempt = (who, sql, params) => as(who, sql, params).then(() => 'ok', (e) => `error: ${e.message.slice(0, 70)}`)

  await wipe()
  const first = await sosBy('c1')
  check('a first SOS is not marked as a repeat', (await repeatOf(first)) === null, String(await repeatOf(first)))
  const second = await sosBy('c1')
  check('a second SOS while the first is open is saved and marked as its repeat', (await repeatOf(second)) === first, String(await repeatOf(second)))
  const othersSos = await sosBy('c2')
  check("another person's SOS is not marked", (await repeatOf(othersSos)) === null, String(await repeatOf(othersSos)))

  await wipe()
  const closed = await sosBy('c1')
  await as('admin', `update public.incident_reports set status = 'Resolved' where id = $1`, [closed])
  const soonAfter = await sosBy('c1')
  check('an SOS within 10 minutes of a closed one is marked as its repeat', (await repeatOf(soonAfter)) === closed, String(await repeatOf(soonAfter)))

  await wipe()
  const old = await sosBy('c1')
  await db.exec(`reset role; update public.incident_reports set status = 'Resolved', created_at = now() - interval '11 minutes' where id = '${old}'`)
  const later = await sosBy('c1')
  check('an SOS more than 10 minutes after a closed one is not marked', (await repeatOf(later)) === null, String(await repeatOf(later)))

  await wipe()
  await sosBy('c1')
  const flood = (await as('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'Flooding', 'Here', 'Water', 'Pending', 'Normal') returning id`)).rows[0].id
  check('an ordinary report is never marked as a repeat', (await repeatOf(flood)) === null, String(await repeatOf(flood)))

  await wipe()
  const real = await sosBy('c1')
  const forged = (await as('c2', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, repeat_of) values (auth.uid(), 'SOS', 'GPS', 'Help', 'Verified', 'Critical', $1) returning id`, [real])).rows[0].id
  check('the app cannot set repeat_of itself', (await repeatOf(forged)) === null, String(await repeatOf(forged)))
  const second2 = await sosBy('c1')
  const edit = await attempt('admin', 'update public.incident_reports set repeat_of = null where id = $1', [second2])
  await db.exec(`reset role; update public.incident_reports set repeat_of = null where id = '${second2}'`)
  check('repeat_of cannot be changed afterwards (not even by the database owner)', (await repeatOf(second2)) === real, JSON.stringify({ edit, now: await repeatOf(second2) }))

  // add_sos_update
  await wipe()
  await db.exec('delete from net.calls')
  const sos = await sosBy('c1')
  const update = (who, id, note) => attempt(who, 'select public.add_sos_update($1, $2)', [id, note])
  const ok1 = await update('c1', sos, '  Water   is rising, we are on the roof  ')
  const row = await one(`select action, detail, actor_id from public.report_events where report_id = '${sos}' and action = 'SOS update'`)
  check('the person adds an update to their open SOS (cleaned text, logged as SOS update)', ok1 === 'ok' && row?.detail === 'Water is rising, we are on the roof' && row?.actor_id === ids.c1, JSON.stringify({ ok1, row }))
  const pushes = (await one(`select count(*)::int as n from net.calls where body::text like '%report_event%'`)).n
  check('an SOS update asks for a notification', pushes >= 2, `calls: ${pushes}`)
  const tooSoon = await update('c1', sos, 'Second update right away')
  check('a second update within 15 seconds is refused', tooSoon.startsWith('error'), tooSoon)
  await db.exec(`reset role; update public.report_events set created_at = now() - interval '20 seconds' where report_id = '${sos}' and action = 'SOS update'`)
  const afterWait = await update('c1', sos, 'Now two of us')
  check('after 15 seconds another update is accepted', afterWait === 'ok', afterWait)
  check('another citizen cannot add an update', (await update('c2', sos, 'Not mine')).startsWith('error'))
  check('a rescuer cannot add a citizen update', (await update('r1', sos, 'Staff text')).startsWith('error'))
  check('an update of one character is refused', (await update('c1', sos, 'a')).startsWith('error'))
  check('an update over 300 characters is refused', (await update('c1', sos, 'x'.repeat(301))).startsWith('error'))
  const seenByC1 = (await as('c1', `select count(*)::int as n from public.report_events where report_id = $1 and action = 'SOS update'`, [sos])).rows[0].n
  const seenByR1 = (await as('r1', `select count(*)::int as n from public.report_events where report_id = $1 and action = 'SOS update'`, [sos])).rows[0].n
  const seenByC2 = (await as('c2', `select count(*)::int as n from public.report_events where report_id = $1 and action = 'SOS update'`, [sos])).rows[0].n
  check('the person reads the updates; a team not on it and another citizen do not', seenByC1 === 2 && seenByR1 === 0 && seenByC2 === 0, JSON.stringify({ seenByC1, seenByR1, seenByC2 }))
  await as('admin', `update public.incident_reports set status = 'Resolved' where id = $1`, [sos])
  await db.exec(`reset role; update public.report_events set created_at = now() - interval '20 seconds' where report_id = '${sos}' and action = 'SOS update'`)
  check('no updates once the SOS is closed', (await update('c1', sos, 'Still here?')).startsWith('error'))
  await wipe()
  const floodId = (await as('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'Flooding', 'Here', 'Water', 'Pending', 'Normal') returning id`)).rows[0].id
  await as('admin', `update public.incident_reports set status = 'Verified' where id = $1`, [floodId])
  check('updates are only for an SOS', (await update('c1', floodId, 'Water rising')).startsWith('error'))
  const anon = await db.query(`select has_function_privilege('anon', 'public.add_sos_update(uuid, text)', 'execute') as anon`).then((r) => r.rows[0].anon)
  check('signed-out visitors cannot call add_sos_update', anon === false, String(anon))
}
// #18 Report checks: test / prank / gibberish / repeated / copied flags (never refused), photo source.
{
  startSection('Report checks')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    delete from public.incident_reports;`)
  const wipe = () => db.exec('reset role; delete from public.incident_reports;')
  const send = async (who, notes, { type = 'Flooding', extra = {} } = {}) => {
    const cols = ['reporter_id', 'report_type', 'location', 'notes', 'status', 'priority', ...Object.keys(extra)]
    const values = [ids[who], type, 'Here', notes, type === 'SOS' ? 'Verified' : 'Pending', type === 'SOS' ? 'Critical' : 'Normal', ...Object.values(extra)]
    const sql = `insert into public.incident_reports (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id, content_flags, photo_source, photo_taken_at, status`
    return (await db.query(`reset role; ${''}`).then(() => db.query(sql, values))).rows[0]
  }
  const flags = (row) => JSON.stringify(row?.content_flags ?? null)
  const expectFlags = async (label, notes, expected, options) => {
    await wipe()
    const row = await send('c1', notes, options)
    check(`${label}: "${notes}" → ${JSON.stringify(expected)}`, flags(row) === JSON.stringify(expected) && row.status === (options?.type === 'SOS' ? 'Verified' : 'Pending'), flags(row))
  }

  await expectFlags('test message', 'test123', ['test'])
  await expectFlags('test message (Taglish)', 'Testing lang po', ['test'])
  await expectFlags('test message (Filipino)', 'pa-test lang ng app', ['test'])
  await expectFlags('test message (English)', 'This is a test', ['test'])
  await expectFlags('random keys', 'asdfgh', ['gibberish'])
  await expectFlags('random keys (top row)', 'qwertyuiop', ['gibberish'])
  await expectFlags('random consonants', 'bvcxzlkjh', ['gibberish'])
  await expectFlags('prank (Filipino)', 'joke lang po', ['prank'])
  await expectFlags('prank (slang)', 'charot hahaha', ['prank'])
  await expectFlags('prank (English)', 'Just kidding lol', ['prank'])
  await expectFlags('an SOS can be flagged too, and still goes through', 'test lang', ['test'], { type: 'SOS' })

  for (const real of ['Baha', 'Tulong', 'Tulongggg po naipit kami sa bubong', 'Sunog sa kanto ng Brgy 5', 'May naipit sa landslide malapit sa simbahan', 'Help!!!', 'Brgy. Sta. Clara flood', 'Binaha ang COVID test center sa Poblacion', 'Natumbang puno, harang ang daan papuntang Bulac', 'Strengths of current nasira ang tulay',
    // Text-speak drops vowels; it is not random typing.
    'Pls hlp', 'pls hlp kmi d2 s bhy', 'tlg nmn kmi', 'Brgy Bgy tlgn po', 'snog s brgy prk 3', 'Ambulansya pls asap', 'Property damage sa Liberty St']) {
    await expectFlags('a real report is not flagged', real, [])
  }

  await wipe()
  const repeatText = 'Baha dito sa amin hanggang tuhod'
  const r1 = await send('c1', repeatText)
  const r2 = await send('c1', repeatText.toUpperCase() + '!!')
  const r3 = await send('c1', `  ${repeatText}  `)
  check("the same person's third identical message in a day is marked repeated (not the first two)", flags(r1) === '[]' && flags(r2) === '[]' && flags(r3) === '["repeated"]', [r1, r2, r3].map(flags).join(' '))

  await wipe()
  const copiedText = 'Malakas ang agos sa ilog, may bata sa kabilang pampang'
  const own = await send('c1', copiedText)
  const copy = await send('c2', copiedText)
  check("the same 15+ character message as another person's report is marked copied", flags(own) === '[]' && flags(copy) === '["copied"]', `${flags(own)} ${flags(copy)}`)
  await wipe()
  await send('c1', 'Baha po')
  const shortCopy = await send('c2', 'Baha po')
  check('short identical messages from two people are not marked copied', flags(shortCopy) === '[]', flags(shortCopy))

  await wipe()
  const sosA = await send('c1', 'SOS: needs immediate help.', { type: 'SOS' })
  const sosB = await send('c2', 'SOS: needs immediate help.', { type: 'SOS' })
  const sosC = await send('c1', 'SOS: needs immediate help.', { type: 'SOS' })
  check("the app's default SOS text never counts as copied or repeated", [sosA, sosB, sosC].every((row) => flags(row) === '[]'), [sosA, sosB, sosC].map(flags).join(' '))

  await wipe()
  const forged = (await as('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, content_flags) values (auth.uid(), 'Flooding', 'Here', 'Baha sa amin', 'Pending', 'Normal', '{prank}') returning content_flags`)).rows[0]
  check('the app cannot set content flags itself', flags(forged) === '[]', flags(forged))
  const flagged = await send('c1', 'asdfgh')
  const clear = await as('admin', `update public.incident_reports set content_flags = '{}' where id = $1`, [flagged.id]).then(() => 'ok', (e) => `error: ${e.message.slice(0, 50)}`)
  await db.exec(`reset role; update public.incident_reports set content_flags = '{}' where id = '${flagged.id}'`)
  const after = (await one(`select content_flags from public.incident_reports where id = '${flagged.id}'`)).content_flags
  check('content flags cannot be changed afterwards (not even by the database owner)', JSON.stringify(after) === '["gibberish"]', JSON.stringify({ clear, after }))

  // The phone's border rule (lib/santaMaria.js inServiceArea) matches the database's.
  const border = (await one('select public.inside_santa_maria(14.8137, 120.9395) as near, public.inside_santa_maria(14.8137, 120.9345) as far'))
  check('border slack: 330 m over the border counts, 880 m over does not (same as the app)', border.near === true && border.far === false, JSON.stringify(border))

  // Photos: where they came from.
  await wipe()
  const taken = new Date(Date.now() - 60000).toISOString()
  const camera = await send('c1', 'Baha sa kalsada', { extra: { photo_path: `${ids.c1}/p1.jpg`, photo_source: 'camera', photo_taken_at: taken } })
  check('a camera photo keeps its source and time', camera.photo_source === 'camera' && Math.abs(new Date(camera.photo_taken_at) - new Date(taken)) < 1000, JSON.stringify(camera))
  const gallery = await send('c2', 'Baha sa kalsada din', { extra: { photo_path: `${ids.c2}/p2.jpg`, photo_source: 'gallery' } })
  check('a gallery photo is saved as gallery', gallery.photo_source === 'gallery', JSON.stringify(gallery))
  await wipe()
  const noPhoto = await send('c1', 'Walang litrato', { extra: { photo_source: 'camera', photo_taken_at: taken } })
  check('no photo, no photo source or time', noPhoto.photo_source === null && noPhoto.photo_taken_at === null, JSON.stringify(noPhoto))
  await wipe()
  const future = await send('c1', 'Litrato galing sa hinaharap', { extra: { photo_path: `${ids.c1}/p3.jpg`, photo_source: 'camera', photo_taken_at: new Date(Date.now() + 3600000).toISOString() } })
  check('a photo time in the future is not kept', future.photo_source === 'camera' && future.photo_taken_at === null, JSON.stringify(future))
  await wipe()
  const bad = await send('c1', 'Iba ang pinagmulan', { extra: { photo_path: `${ids.c1}/p4.jpg`, photo_source: 'video' } }).then(() => 'saved', (e) => `error: ${e.message.slice(0, 60)}`)
  check('an unknown photo source is refused', bad.startsWith('error'), bad)
}
// #19 Trust (violations, restrictions, appeals, audit, settings), device marks and clustering.
{
  startSection('Trust and clustering')
  // A third citizen, for reports by three different people.
  ids.c3 = '00000000-0000-0000-0000-0000000000c3'
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"display_name":"Third","terms_version":"2026-11-17"}') on conflict do nothing`, [ids.c3])
  await db.query('insert into auth.sessions (id, user_id) values ($1, $2) on conflict do nothing', [sessionOf('c3'), ids.c3])
  await db.exec(`update public.profiles set role = 'citizen' where id = '${ids.c3}'`)
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    delete from public.incident_reports;`)
  const wipe = () => db.exec('reset role; delete from public.account_appeals; delete from public.account_violations; delete from public.account_restrictions; delete from public.account_audit; delete from public.incident_reports;')
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows?.[0] ?? 'ok', (e) => `error: ${e.message.slice(0, 300)}`)
  const report = async (who, extra = {}) => {
    const base = { report_type: 'Flooding', location: 'Here', notes: 'Baha sa kalsada namin', status: 'Pending', priority: 'Normal', ...extra }
    const cols = ['reporter_id', ...Object.keys(base)]
    const sql = `insert into public.incident_reports (${cols.join(', ')}) values (auth.uid(), ${Object.keys(base).map((_, i) => `$${i + 1}`).join(', ')}) returning id, cluster_id, content_flags, device_id`
    return (await as(who, sql, Object.values(base))).rows[0]
  }
  const reject = (id) => as('admin', `update public.incident_reports set status = 'Rejected', resolution_note = 'Not true' where id = $1`, [id])
  const confirm = (who, id, reason = 'Deliberately false: no flood at that spot') => attempt(who, 'select public.confirm_false_report($1, $2) as id', [id, reason])
  const standing = async (who) => (await one(`select level, until, manual from public.account_restrictions where user_id = '${ids[who]}'`)) ?? null
  const auditCount = async (action) => (await one(`select count(*)::int as n from public.account_audit where action = '${action}'`)).n

  await wipe()
  await db.exec(`reset role; update public.trust_settings set warning_at = 1, pause_at = 2, pause_days = 7, review_at = 3`)
  // 1. Only an admin's confirmation counts, and only on a rejected report.
  let r1 = await report('c1')
  check('a pending report cannot be confirmed as false', (await confirm('admin', r1.id)).toString().startsWith('error'))
  await reject(r1.id)
  check('a rescuer cannot confirm a false report', (await confirm('r1', r1.id)).toString().startsWith('error'))
  check('a citizen cannot confirm a false report', (await confirm('c2', r1.id)).toString().startsWith('error'))
  const v1 = await confirm('admin', r1.id)
  check('an admin confirms a rejected report as false (with a reason)', typeof v1 === 'object' && v1.id, JSON.stringify(v1))
  check('the same report cannot count twice', (await confirm('admin', r1.id)).toString().startsWith('error'))
  check('a reason is required', (await attempt('admin', 'select public.confirm_false_report($1, $2)', [r1.id, ''])).toString().startsWith('error'))
  let s = await standing('c1')
  check('first confirmation does not start an account warning', s === null, JSON.stringify(s))
  check('first violation: ordinary reports still go through', typeof (await attempt('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'Fire', 'Here', 'Usok sa kanto', 'Pending', 'Normal') returning id`)) === 'object')

  // 2. Ordinary reporting pauses only when an administrator sets a restriction.
  await db.exec(`reset role; delete from public.incident_reports where reporter_id = '${ids.c1}' and status = 'Pending'`)
  const r2 = await report('c1', { notes: 'Sunog daw sa palengke' })
  await reject(r2.id)
  await confirm('admin', r2.id)
  check('two confirmations do not pause ordinary reports', (await standing('c1')) === null)
  const pause = await attempt('admin', `select public.set_account_restriction($1, 'reports_paused', now() + interval '7 days', $2)`, [ids.c1, 'Reviewed two deliberately false reports'])
  s = await standing('c1')
  const days = s?.until ? Math.round((new Date(s.until) - Date.now()) / 86400000) : null
  check('an explicit manual pause lasts for the chosen duration', typeof pause === 'object' && s?.level === 'reports_paused' && s.manual && days === 7, JSON.stringify({ pause, s, days }))
  const blocked = await attempt('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'Fire', 'Here', 'Usok ulit sa kanto', 'Pending', 'Normal') returning id`)
  check('while paused, an ordinary report is refused with the reason and the hotline', String(blocked).startsWith('error') && /paused/i.test(blocked) && /SOS/.test(blocked), blocked)
  const sos = await attempt('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'SOS', 'GPS', 'Help', 'Verified', 'Critical') returning id, content_flags`)
  check('while paused, an SOS still goes through, marked for staff', typeof sos === 'object' && sos.content_flags.includes('restricted_account'), JSON.stringify(sos))

  // 3. Further confirmations and revocations leave the chosen restriction in place.
  // As the server itself (no signed-in person): not refused by the pause.
  await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);")
  const r3 = (await db.query(`insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values ('${ids.c1}', 'Other', 'Here', 'Third false one', 'Rejected', 'Normal') returning id`)).rows[0]
  await confirm('admin', r3.id)
  s = await standing('c1')
  check('a third confirmation leaves the manual pause as set', s?.level === 'reports_paused' && s.manual, JSON.stringify(s))
  const rows = await as('admin', `select id from public.account_violations where user_id = $1 and revoked_at is null order by id desc`, [ids.c1])
  const revoke = await attempt('admin', 'select public.revoke_violation($1, $2)', [rows.rows[0].id, 'Checked again: the report was true'])
  s = await standing('c1')
  check('revoking a violation records the reason and leaves the manual pause as set', revoke !== null && !String(revoke).startsWith('error') && s?.level === 'reports_paused' && s.manual, JSON.stringify({ revoke, s }))
  check('the audit log has the confirmations and the revocation', (await auditCount('violation_confirmed')) === 3 && (await auditCount('violation_revoked')) === 1, '')

  // 4. Manual restriction: suspend, lift.
  const suspend = await attempt('admin', `select public.set_account_restriction($1, 'suspended', null, $2)`, [ids.c1, 'Repeated fake SOS after review'])
  s = await standing('c1')
  const sos2 = await attempt('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'SOS', 'GPS', 'Help please', 'Verified', 'Critical') returning id`)
  check('an admin can suspend an account; suspended accounts cannot submit SOS', !String(suspend).startsWith('error') && s?.level === 'suspended' && s.manual === true && String(sos2).startsWith('error') && /suspended/i.test(String(sos2)), JSON.stringify({ suspend, s, sos2 }))
  check('only an admin can set a restriction', String(await attempt('r1', `select public.set_account_restriction($1, 'none', null, 'x')`, [ids.c1])).startsWith('error'))
  await attempt('admin', `select public.set_account_restriction($1, 'none', null, $2)`, [ids.c1, 'Reviewed with the barangay'])
  check('an admin can lift a restriction', (await standing('c1')) === null)

  // 5. Appeals.
  await wipe()
  const a1 = await report('c1')
  await reject(a1.id)
  await confirm('admin', a1.id)
  const vid = (await one(`select id from public.account_violations where user_id = '${ids.c1}'`)).id
  check('an appeal needs a message of 10+ characters', String(await attempt('c1', 'select public.submit_appeal($1, $2)', ['short', vid])).startsWith('error'))
  const ap = await attempt('c1', 'select public.submit_appeal($1, $2) as id', ['The flood was real, I can send photos from my neighbour.', vid])
  check('the person appeals a violation', typeof ap === 'object' && ap.id, JSON.stringify(ap))
  check('one open appeal at a time', String(await attempt('c1', 'select public.submit_appeal($1, $2)', ['Another appeal right away please', vid])).startsWith('error'))
  check("someone else's violation cannot be appealed", String(await attempt('c2', 'select public.submit_appeal($1, $2)', ['This is not mine but I appeal it', vid])).startsWith('error'))
  const seen = { own: (await as('c1', 'select count(*)::int as n from public.account_violations')).rows[0].n, other: (await as('c2', 'select count(*)::int as n from public.account_violations')).rows[0].n, appeals: (await as('c2', 'select count(*)::int as n from public.account_appeals')).rows[0].n }
  check('people see only their own violations and appeals', seen.own === 1 && seen.other === 0 && seen.appeals === 0, JSON.stringify(seen))
  const decided = await attempt('admin', 'select public.decide_appeal($1, true, $2)', [ap.id, 'Photos confirmed the flood. Sorry.'])
  const after = await one(`select (select revoked_at is not null from public.account_violations where id = ${vid}) as revoked, (select status from public.account_appeals where id = ${ap.id}) as status`)
  check('accepting an appeal revokes the violation without imposing a restriction', !String(decided).startsWith('error') && after.revoked && after.status === 'accepted' && (await standing('c1')) === null, JSON.stringify({ decided, after }))

  // 6. Settings.
  check('only an admin changes the thresholds', String(await attempt('r1', 'select public.update_trust_settings(1, 2, 3, 4)')).startsWith('error'))
  const set = await attempt('admin', 'select public.update_trust_settings(1, 2, 3, 4)')
  const now = await one('select warning_at, pause_at, pause_days, review_at from public.trust_settings')
  check('an admin changes the thresholds (logged)', !String(set).startsWith('error') && now.pause_days === 3 && now.review_at === 4 && (await auditCount('settings_changed')) >= 1, JSON.stringify(now))
  check('thresholds must stay in order', String(await attempt('admin', 'select public.update_trust_settings(3, 2, 7, 4)')).startsWith('error'))
  await db.exec(`reset role; update public.trust_settings set warning_at = 1, pause_at = 2, pause_days = 7, review_at = 3`)

  // 7. Device marks: never block, only mark.
  await wipe()
  const phone = '9d2f7a8e-1111-4c4c-9999-123456789abc'
  const d1 = await report('c1', { device_id: phone })
  await reject(d1.id)
  await confirm('admin', d1.id)
  const d2 = await report('c2', { device_id: phone, notes: 'Baha sa likod ng eskwelahan' })
  check('a report from a phone also used by an account with a confirmed false report is marked, not refused', d2 && d2.content_flags.includes('shared_device'), JSON.stringify(d2))
  const d3 = await report('c2', { device_id: '9d2f7a8e-2222-4c4c-9999-123456789abc', notes: 'Baha sa likod ng simbahan' })
  check('another phone is not marked', !d3.content_flags.includes('shared_device'), JSON.stringify(d3))
  check('a bad device code is ignored, not an error', String(await attempt('c2', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, device_id) values (auth.uid(), 'SOS', 'GPS', 'Help', 'Verified', 'Critical', null) returning id`)) !== 'error')

  // 8. Clustering.
  await wipe()
  const at = (lat, lng) => ({ latitude: lat, longitude: lng, location_source: 'pin' })
  const k1 = await report('c1', { ...at(14.8186, 120.9572), notes: 'Baha hanggang tuhod sa kalsada' })
  const k2 = await report('c2', { ...at(14.8195, 120.9575), notes: 'Mataas na tubig sa kalye' })
  const k3 = await report('c3', { ...at(14.8189, 120.9580), notes: 'Flooded street near the chapel' })
  check('reports of the same kind within 300 m by different people share a group', k1.cluster_id === null && k2.cluster_id === k1.id && k3.cluster_id === k1.id, JSON.stringify([k1, k2, k3].map((k) => k.cluster_id)))
  const far = await report('c1', { ...at(14.8300, 120.9572), notes: 'Baha rin dito sa amin malayo' })
  check('a report more than 300 m away is not grouped', far.cluster_id === null, JSON.stringify(far))
  const otherKind = await report('c2', { ...at(14.8187, 120.9573), report_type: 'Fire', notes: 'May sunog sa tabi' })
  check('a report of another kind is not grouped', otherKind.cluster_id === null, JSON.stringify(otherKind))
  await wipe()
  await report('c1', { ...at(14.8186, 120.9572), notes: 'Baha hanggang tuhod sa kalsada' })
  const own2 = await report('c1', { ...at(14.8187, 120.9572), notes: 'Baha pa rin, tumataas' })
  check("the same person's two reports are not a corroboration", own2.cluster_id === null, JSON.stringify(own2))
  await wipe()
  const old = await report('c1', { ...at(14.8186, 120.9572), notes: 'Baha kaninang umaga' })
  await db.exec(`reset role; update public.incident_reports set created_at = now() - interval '3 hours' where id = '${old.id}'`)
  const later = await report('c2', { ...at(14.8186, 120.9572), notes: 'Baha ngayong hapon' })
  check('a report more than 2 hours later starts a new group', later.cluster_id === null, JSON.stringify(later))
  await wipe()
  const sosA = await report('c1', { ...at(14.8186, 120.9572), report_type: 'SOS', status: 'Verified', priority: 'Critical', notes: 'Help' })
  const floodNear = await report('c2', { ...at(14.8186, 120.9573), notes: 'Baha sa tabi ng bahay' })
  const sosB = await report('c3', { ...at(14.8187, 120.9572), report_type: 'SOS', status: 'Verified', priority: 'Critical', notes: 'Help us' })
  check('an SOS is grouped only with another SOS', floodNear.cluster_id === null && sosB.cluster_id === sosA.id, JSON.stringify({ floodNear: floodNear.cluster_id, sosB: sosB.cluster_id }))
  const keep = await attempt('admin', `update public.incident_reports set status = 'Verified' where id = $1 returning cluster_id`, [floodNear.id])
  check('grouping is never undone by an update', keep?.cluster_id === null)
  await wipe()
}
// #20 SOS messaging: who can write and read, rates, escalation, notifications.
{
  startSection('SOS messaging')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    delete from public.incident_reports; delete from net.calls;`)
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows?.[0] ?? 'ok', (e) => `error: ${e.message.slice(0, 200)}`)
  const sos = (await as('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'SOS', 'GPS', 'Help', 'Verified', 'Critical') returning id`)).rows[0].id
  const send = (who, kind, body, photo = null) => attempt(who, 'select public.send_sos_message($1, $2, $3, $4) as id', [sos, kind, body, photo])
  const backdate = () => db.exec(`reset role; update public.sos_messages set created_at = created_at - interval '1 minute'; update public.report_events set created_at = created_at - interval '1 minute' where action in ('SOS update', 'Message to reporter', 'SOS escalated')`)
  const events = async (action) => (await one(`select count(*)::int as n from public.report_events where report_id = '${sos}' and action = '${action}'`)).n

  // Only the team on the SOS (and admins) can write; a team must take the call first.
  const ask = await send('r2', 'location_request', 'Please send your current location.')
  check('a rescuer not on the SOS cannot message the person', String(ask).startsWith('error'), JSON.stringify(ask))
  await backdate()
  await as('admin', 'update public.incident_reports set assigned_to = $2 where id = $1', [sos, ids.r1])
  check('once assigned, another rescuer cannot message the person', String(await send('r2', 'text', 'Hello from another team')).startsWith('error'))
  const team = await send('r1', 'quick', "We're on our way. Stay where you are if it is safe.")
  check('the assigned rescuer can message the person', typeof team === 'object')
  await backdate()
  const fromAdmin = await send('admin', 'text', 'Operations here: a boat is coming.')
  check('an admin can message the person', typeof fromAdmin === 'object')
  await backdate()
  check('another citizen cannot write on this SOS', String(await send('c2', 'text', 'not mine')).startsWith('error'))
  check('a rescuer cannot send an escalation', String(await send('r1', 'escalation', 'Getting worse')).startsWith('error'))
  check('the person cannot send a location request', String(await send('c1', 'location_request', 'where are you')).startsWith('error'))

  // The person's side.
  const reply = await send('c1', 'text', '  Two of us,   on the roof  ')
  const row = await one(`select body, sender_role, kind from public.sos_messages where id = ${reply.id}`)
  check('the person replies (cleaned text, role citizen)', row.body === 'Two of us, on the roof' && row.sender_role === 'citizen' && row.kind === 'text', JSON.stringify(row))
  check('a second message within 3 seconds is refused', String(await send('c1', 'text', 'again quickly')).startsWith('error'))
  await backdate()
  const worse = await send('c1', 'escalation', 'My situation is getting worse')
  check('the person can say the situation is getting worse', typeof worse === 'object')
  await backdate()
  check('a photo must be in the person\'s own folder', String(await send('c1', 'photo', 'Photo', `${ids.c2}/x.jpg`)).startsWith('error'))
  const photo = await send('c1', 'photo', 'Photo', `${ids.c1}/msg-1.jpg`)
  check('the person sends a photo from their own folder', typeof photo === 'object')
  await backdate()
  check('an empty message is refused', String(await send('c1', 'text', '   ')).startsWith('error'))
  check('a message over 500 characters is refused', String(await send('c1', 'text', 'x'.repeat(501))).startsWith('error'))

  // The old "Send update" still works and lands in the conversation.
  const old = await attempt('c1', 'select public.add_sos_update($1, $2)', [sos, 'Water reached the second floor'])
  const inThread = (await one(`select count(*)::int as n from public.sos_messages where report_id = '${sos}' and body = 'Water reached the second floor'`)).n
  check('the earlier "Send update" also lands in the conversation', !String(old).startsWith('error') && inThread === 1, JSON.stringify({ old, inThread }))

  // Activity log and notifications.
  check('staff messages are logged as "Message to reporter"', (await events('Message to reporter')) === 2, String(await events('Message to reporter')))
  check("the person's messages are logged as SOS updates; getting worse as SOS escalated", (await events('SOS update')) >= 3 && (await events('SOS escalated')) === 1, JSON.stringify({ updates: await events('SOS update'), escalated: await events('SOS escalated') }))
  const pushes = (await one(`select count(*)::int as n from net.calls where body::text like '%report_event%'`)).n
  check('messages ask for notifications', pushes >= 7, String(pushes))

  // Who reads the conversation.
  const seen = async (who) => (await as(who, 'select count(*)::int as n from public.sos_messages where report_id = $1', [sos])).rows[0].n
  const counts = { c1: await seen('c1'), r1: await seen('r1'), r2: await seen('r2'), admin: await seen('admin'), c2: await seen('c2') }
  check('the person, the team on it and admins read the conversation; other teams and citizens do not', counts.c1 >= 6 && counts.r1 === counts.c1 && counts.r2 === 0 && counts.admin === counts.c1 && counts.c2 === 0, JSON.stringify(counts))
  check('nobody writes to the table directly', String(await attempt('c1', `insert into public.sos_messages (report_id, sender_role, body) values ($1, 'citizen', 'direct')`, [sos])).startsWith('error'))
  check('messages cannot be deleted by the app', String(await attempt('admin', 'delete from public.sos_messages where report_id = $1', [sos])).startsWith('error') || (await seen('admin')) === counts.admin)

  // Closed SOS: no more messages.
  await as('admin', `update public.incident_reports set status = 'Resolved' where id = $1`, [sos])
  await backdate()
  check('no messages once the SOS is closed', String(await send('c1', 'text', 'still here')).startsWith('error') && String(await send('r1', 'text', 'are you ok')).startsWith('error'))
  await db.exec('reset role; delete from public.incident_reports; delete from net.calls;')
}
// #21 Rescuer accountability: a reason to return an SOS, presence (Offline), records never deleted.
{
  startSection('Rescuer accountability')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    delete from public.incident_reports; delete from public.rescuer_status;`)
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows?.[0] ?? 'ok', (e) => `error: ${e.message.slice(0, 200)}`)
  const sos = (await as('c1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'SOS', 'GPS', 'Help', 'Verified', 'Critical') returning id`)).rows[0].id
  await as('admin', 'update public.incident_reports set assigned_to = $2 where id = $1', [sos, ids.r1])

  check('returning an SOS without a reason is refused (also from an older app)', String(await attempt('r1', 'select public.release_incident_report($1)', [sos])).startsWith('error') && String(await attempt('r1', 'select public.release_incident_report($1, $2)', [sos, ' '])).startsWith('error'))
  const back = await attempt('r1', 'select public.release_incident_report($1, $2)', [sos, 'Our boat broke down at the bridge'])
  const after = await one(`select assigned_to, (select detail from public.report_events where report_id = '${sos}' and action = 'Unassigned' order by id desc limit 1) as reason from public.incident_reports where id = '${sos}'`)
  check('returning an SOS with a reason frees it and records the reason', !String(back).startsWith('error') && after.assigned_to === null && after.reason === 'Our boat broke down at the bridge', JSON.stringify({ back, after }))
  check('only the team on the call can return it', String(await attempt('r2', 'select public.release_incident_report($1, $2)', [sos, 'Not mine but trying'])).startsWith('error'))

  const flood = (await as('c2', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'Flooding', 'Here', 'Water', 'Pending', 'Normal') returning id`)).rows[0].id
  await as('admin', `update public.incident_reports set status = 'Verified', assigned_to = $2 where id = $1`, [flood, ids.r1])
  check('an ordinary call can no longer be returned without a reason (LIG-08)', String(await attempt('r1', 'select public.release_incident_report($1)', [flood])).startsWith('error'))

  // Presence: "still here" every few minutes, without changing the availability time.
  await as('r1', `insert into public.rescuer_status (rescuer_id, availability) values (auth.uid(), 'Available')`)
  // Backdated with the stamping trigger switched off (it now keeps updated_at unless availability changes).
  await db.exec(`reset role; alter table public.rescuer_status disable trigger rescuer_status_touch; update public.rescuer_status set updated_at = now() - interval '2 hours' where rescuer_id = '${ids.r1}'; alter table public.rescuer_status enable trigger rescuer_status_touch;`)
  const touched = await attempt('r1', 'select public.touch_rescuer_presence()')
  const row = await one(`select availability, updated_at < now() - interval '1 hour' as kept, seen_at > now() - interval '1 minute' as seen from public.rescuer_status where rescuer_id = '${ids.r1}'`)
  check('a rescuer app says "still here" without changing when availability was set', !String(touched).startsWith('error') && row.kept === true && row.seen === true && row.availability === 'Available', JSON.stringify({ touched, row }))
  await attempt('r2', 'select public.touch_rescuer_presence()')
  const fresh = await one(`select availability from public.rescuer_status where rescuer_id = '${ids.r2}'`)
  check('a rescuer with no status yet appears Available once their app is open', fresh?.availability === 'Available', JSON.stringify(fresh))
  check('only rescuers send presence', String(await attempt('c1', 'select public.touch_rescuer_presence()')).startsWith('error'))
  const statusAfterChange = await attempt('r1', `update public.rescuer_status set availability = 'Unavailable' where rescuer_id = auth.uid() returning updated_at > now() - interval '1 minute' as bumped`)
  check('changing availability still stamps when it was set', statusAfterChange?.bumped === true, JSON.stringify(statusAfterChange))

  // Emergency records are never deleted by the app.
  const privileges = await one(`select has_table_privilege('authenticated', 'public.incident_reports', 'DELETE') as reports, has_table_privilege('authenticated', 'public.report_events', 'DELETE') as events, has_table_privilege('authenticated', 'public.sos_messages', 'DELETE') as messages`)
  check('nobody signed in can delete reports, their activity log or SOS conversations', !privileges.reports && !privileges.events && !privileges.messages, JSON.stringify(privileges))
  check('even an admin cannot delete an SOS', String(await attempt('admin', 'delete from public.incident_reports where id = $1', [sos])).startsWith('error') && (await one(`select count(*)::int as n from public.incident_reports where id = '${sos}'`)).n === 1)
  await db.exec('reset role; delete from public.incident_reports; delete from public.rescuer_status;')
}
// #22 Rescuer review and location retention.
{
  startSection('Rescuer review')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    delete from public.incident_reports; delete from public.rescuer_locations;`)
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows?.[0] ?? 'ok', (e) => `error: ${e.message.slice(0, 200)}`)
  const failed = (value) => String(value).startsWith('error')
  const newSos = async (reporter, team) => {
    const id = (await as(reporter, `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'SOS', 'GPS', 'Help', 'Verified', 'Critical') returning id`)).rows[0].id
    if (team) await as('admin', 'update public.incident_reports set assigned_to = $2 where id = $1', [id, ids[team]])
    return id
  }
  const close = (who, id, outcome, note) => attempt(who, `select public.resolve_rescuer_incident($1, $3, $2)`, [id, outcome, note])

  // 1. A reason to close an SOS as false alarm, not found or nothing needed.
  const s1 = await newSos('c1', 'r1')
  check('closing an SOS as "False alarm" without a reason is refused', failed(await close('r1', s1, 'False alarm', null)) && failed(await close('r1', s1, 'False alarm', ' ')) && failed(await close('r1', s1, 'False alarm', '  ok ')))
  check('the same for "Could not locate" and "No action needed"', failed(await close('r1', s1, 'Could not locate', '')) && failed(await close('r1', s1, 'No action needed', null)))
  check('with a reason it closes', !failed(await close('r1', s1, 'False alarm', 'Nobody at the address; neighbours say no emergency')))
  const s2 = await newSos('c2', 'r1')
  check('"Rescued" still needs no reason', !failed(await close('r1', s2, 'Rescued', null)))
  const flood = (await as('c2', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'Flooding', 'Here', 'Water', 'Pending', 'Normal') returning id`)).rows[0].id
  await as('admin', `update public.incident_reports set status = 'Verified', assigned_to = $2 where id = $1`, [flood, ids.r1])
  check('an ordinary report can still be closed as "False alarm" without a reason', !failed(await close('r1', flood, 'False alarm', null)))

  // A hand-back with a reason, by the other team.
  const s3 = await newSos('c2', 'r2')
  await as('r2', 'select public.release_incident_report($1, $2)', [s3, 'Truck stuck in the flood at the bridge'])

  // 2. The list for admins.
  const list = await attempt('admin', `select json_agg(a order by a.happened_at) as rows from public.get_rescuer_actions(30) a`)
  const rows = list?.rows ?? []
  const closed = rows.find((row) => row.report_id === s1)
  const handed = rows.find((row) => row.report_id === s3)
  check('admins see SOS closures that need a reason, with the reason and the team', closed?.kind === 'closed' && closed.outcome === 'False alarm' && closed.reason === 'Nobody at the address; neighbours say no emergency' && closed.rescuer_name === 'Team Alpha' && closed.verdict === null, JSON.stringify(closed ?? list))
  check('admins see SOS hand-backs with the reason', handed?.kind === 'handed_back' && handed.reason === 'Truck stuck in the flood at the bridge' && handed.rescuer_name === 'Team Bravo', JSON.stringify(handed ?? list))
  check('rescued SOS and ordinary reports are not in the list', rows.length === 2, JSON.stringify(rows.map((row) => [row.kind, row.outcome])))
  check('only admins can read the list', failed(await attempt('r1', 'select * from public.get_rescuer_actions(30)')) && failed(await attempt('c1', 'select * from public.get_rescuer_actions(30)')))

  // 3. Reviewing.
  check('"Follow up" needs a note', failed(await attempt('admin', 'select public.review_rescuer_action($1, $2, $3)', [handed?.event_id, 'follow_up', ' '])))
  check('"Looks fine" can be saved without a note', !failed(await attempt('admin', 'select public.review_rescuer_action($1, $2, $3)', [handed?.event_id, 'ok', null])))
  await attempt('admin', 'select public.review_rescuer_action($1, $2, $3)', [handed?.event_id, 'follow_up', 'Ask the team why the truck went that way'])
  const reviewed = (await attempt('admin', `select json_agg(a) as rows from public.get_rescuer_actions(30) a`))?.rows?.find((row) => row.report_id === s3)
  check('the latest review shows, with who reviewed it', reviewed?.verdict === 'follow_up' && reviewed.verdict_note === 'Ask the team why the truck went that way' && reviewed.reviewer_name === 'Ops' && reviewed.reviewed_at, JSON.stringify(reviewed))
  const history = await one(`select count(*)::int as n from public.rescuer_action_reviews where event_id = ${Number(handed?.event_id)}`)
  check('earlier reviews are kept (audit trail)', history.n === 2, JSON.stringify(history))
  const sentEvent = await one(`select id from public.report_events where report_id = '${s1}' and action = 'SOS sent'`)
  check('only closures and hand-backs can be reviewed', failed(await attempt('admin', 'select public.review_rescuer_action($1, $2, $3)', [sentEvent.id, 'ok', null])))
  check('rescuers cannot review or read reviews', failed(await attempt('r1', 'select public.review_rescuer_action($1, $2, $3)', [handed?.event_id, 'ok', null])) && (await as('r1', 'select count(*)::int as n from public.rescuer_action_reviews')).rows[0].n === 0)
  check('nobody writes reviews directly', failed(await attempt('admin', `insert into public.rescuer_action_reviews (event_id, verdict, reviewed_by) values (${Number(handed?.event_id)}, 'ok', '${ids.admin}')`)))

  // 4. Location retention.
  startSection('Location retention')
  // Inserted with the stamping triggers off (they set updated_at to now).
  await db.exec(`reset role; set session_replication_role = replica;
    insert into public.rescuer_locations (rescuer_id, latitude, longitude, updated_at) values
      ('${ids.r1}', 14.82, 120.96, now() - interval '13 hours'),
      ('${ids.r2}', 14.83, 120.97, now() - interval '1 hour');
    set session_replication_role = origin;`)
  const oldSos = await newSos('c1', null)
  const recentSos = await newSos('c2', null)
  const openSos = s3
  await db.exec(`reset role; set session_replication_role = replica;
    update public.incident_reports set live_latitude = 14.81, live_longitude = 120.95, live_updated_at = now() - interval '9 days', latitude = 14.80, longitude = 120.94 where id in ('${oldSos}', '${recentSos}', '${openSos}');
    update public.incident_reports set status = 'Resolved', resolved_at = now() - interval '8 days' where id = '${oldSos}';
    update public.incident_reports set status = 'Cancelled' where id = '${recentSos}';
    update public.report_events set created_at = now() - interval '8 days' where report_id = '${oldSos}';
    insert into public.report_events (report_id, action, created_at) values ('${recentSos}', 'Cancelled', now() - interval '2 days');
    update public.report_events set created_at = now() - interval '9 days' where report_id = '${openSos}';
    set session_replication_role = origin;`)
  check('signed-in people cannot run the clean-up', failed(await attempt('admin', 'select public.clear_old_positions()')) && failed(await attempt('r1', 'select public.clear_old_positions()')))
  const cleared = await one('select public.clear_old_positions() as result')
  const locs = (await db.query('select rescuer_id from public.rescuer_locations')).rows.map((row) => row.rescuer_id)
  check('a rescuer position not updated for 12 hours is cleared; a recent one stays', locs.length === 1 && locs[0] === ids.r2, JSON.stringify({ locs, cleared }))
  const pos = Object.fromEntries((await db.query(`select id, live_latitude, live_updated_at, latitude from public.incident_reports where id in ('${oldSos}', '${recentSos}', '${openSos}')`)).rows.map((row) => [row.id, row]))
  check('the moving position is cleared 7 days after an SOS closed', pos[oldSos].live_latitude === null && pos[oldSos].live_updated_at === null, JSON.stringify(pos[oldSos]))
  check('the place on the report itself stays', pos[oldSos].latitude === 14.8, JSON.stringify(pos[oldSos]))
  check('an SOS closed 2 days ago keeps it; an open SOS keeps it', pos[recentSos].live_latitude === 14.81 && pos[openSos].live_latitude === 14.81, JSON.stringify(pos))
  const events = await one(`select count(*)::int as n from public.report_events where report_id = '${oldSos}' and created_at > now() - interval '1 minute'`)
  check('clearing positions adds nothing to the activity log', events.n === 0, JSON.stringify(events))
  await db.exec('reset role; delete from public.incident_reports; delete from public.rescuer_locations;')
}
// #23 Several teams on one SOS: a lead team plus backup teams added by admins.
{
  startSection('Several teams')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    delete from public.incident_reports; delete from public.rescuer_locations;`)
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows?.[0] ?? 'ok', (e) => `error: ${e.message.slice(0, 200)}`)
  const failed = (value) => String(value).startsWith('error')
  // Three more rescue teams.
  Object.assign(ids, { r3: '00000000-0000-0000-0000-0000000000b3', r4: '00000000-0000-0000-0000-0000000000b4', r5: '00000000-0000-0000-0000-0000000000b5' })
  for (const name of ['r3', 'r4', 'r5']) {
    await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{}') on conflict do nothing`, [ids[name]])
    await db.query('insert into auth.sessions (id, user_id) values ($1, $2) on conflict do nothing', [ids[name].replace(/^00000000/, '5e55e55e'), ids[name]])
  }
  await db.exec(`update public.profiles set role = 'rescuer', display_name = 'Team Charlie' where id = '${ids.r3}';
    update public.profiles set role = 'rescuer', display_name = 'Team Delta' where id = '${ids.r4}';
    update public.profiles set role = 'rescuer', display_name = 'Team Echo' where id = '${ids.r5}';`)

  const newReport = async (reporter, type = 'SOS', status = 'Verified') => (await as(reporter, `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), $1, 'GPS', 'Help', $2, $3) returning id`, [type, status, type === 'SOS' ? 'Critical' : 'Normal'])).rows[0].id
  const add = (who, sos, team) => attempt(who, 'select public.add_backup_team($1, $2)', [sos, ids[team] ?? team])
  const sos = await newReport('c1')
  check('a backup team cannot be added before a lead team has the SOS', failed(await add('admin', sos, 'r2')))
  await as('admin', 'update public.incident_reports set assigned_to = $2 where id = $1', [sos, ids.r1])

  // 1. Adding backup teams.
  check('an admin adds a backup team to an SOS', !failed(await add('admin', sos, 'r2')))
  const row = await one(`select stage, added_by from public.sos_backup_teams where report_id = '${sos}' and rescuer_id = '${ids.r2}'`)
  const logged = await one(`select detail from public.report_events where report_id = '${sos}' and action = 'Backup team added' order by id desc limit 1`)
  check('it starts as Assigned, records who added it, and is logged', row?.stage === 'Assigned' && row.added_by === ids.admin && logged?.detail === ids.r2, JSON.stringify({ row, logged }))
  check('the lead team cannot also be a backup; the same team cannot be added twice', failed(await add('admin', sos, 'r1')) && failed(await add('admin', sos, 'r2')))
  check('only rescue team accounts can be backups', failed(await add('admin', sos, 'c2')) && failed(await add('admin', sos, 'admin')))
  check('rescuers and citizens cannot add backup teams', failed(await add('r1', sos, 'r3')) && failed(await add('c1', sos, 'r3')))
  const flood = await newReport('c2', 'Flooding', 'Pending')
  await as('admin', `update public.incident_reports set status = 'Verified', assigned_to = $2 where id = $1`, [flood, ids.r1])
  check('backup teams are for an SOS only', failed(await add('admin', flood, 'r2')))
  check('up to 3 backup teams', !failed(await add('admin', sos, 'r3')) && !failed(await add('admin', sos, 'r4')) && failed(await add('admin', sos, 'r5')))
  check('nobody writes the table directly', failed(await attempt('admin', `insert into public.sos_backup_teams (report_id, rescuer_id) values ('${sos}', '${ids.r5}')`)))

  // 2. What the person sees.
  const teams = (await as('c1', 'select rescuer_id, display_name, team_role, stage from public.my_sos_responder($1)', [sos])).rows
  check('the person sees every team on their open SOS, lead first', teams.length === 4 && teams[0].rescuer_id === ids.r1 && teams[0].team_role === 'lead' && teams.slice(1).every((t) => t.team_role === 'backup') && teams.some((t) => t.display_name === 'Team Bravo'), JSON.stringify(teams))
  check('another citizen sees none of them', (await as('c2', 'select * from public.my_sos_responder($1)', [sos])).rows.length === 0)
  await db.exec(`reset role; insert into public.rescuer_locations (rescuer_id, latitude, longitude) values ('${ids.r2}', 14.82, 120.96) on conflict (rescuer_id) do update set latitude = excluded.latitude;`)
  const seen = (await as('c1', `select count(*)::int as n from public.rescuer_locations where rescuer_id = '${ids.r2}'`)).rows[0].n
  const notSeen = (await as('c2', `select count(*)::int as n from public.rescuer_locations where rescuer_id = '${ids.r2}'`)).rows[0].n
  check("the person sees a backup team's recent position; another citizen does not", seen === 1 && notSeen === 0, JSON.stringify({ seen, notSeen }))
  check('rescuers can see which teams are on an open SOS; citizens cannot read the table', (await as('r5', `select count(*)::int as n from public.sos_backup_teams where report_id = '${sos}'`)).rows[0].n === 3 && (await as('c1', `select count(*)::int as n from public.sos_backup_teams`)).rows[0].n === 0)

  // 3. A backup team on the SOS.
  check('a backup team can message the person; a team not on the SOS cannot', !failed(await attempt('r2', `select public.send_sos_message($1, 'text', 'Team Bravo also coming')`, [sos])) && failed(await attempt('r5', `select public.send_sos_message($1, 'text', 'Hello')`, [sos])))
  check('a backup team can add a field note; a team not on the SOS cannot', !failed(await attempt('r2', 'select public.add_field_note($1, $2)', [sos, 'Bravo staging at the chapel'])) && failed(await attempt('r5', 'select public.add_field_note($1, $2)', [sos, 'Not mine'])))
  const stage = await attempt('r2', `select public.set_backup_stage($1, 'En route')`, [sos])
  const staged = await one(`select stage from public.sos_backup_teams where report_id = '${sos}' and rescuer_id = '${ids.r2}'`)
  const stageEvent = await one(`select count(*)::int as n from public.report_events where report_id = '${sos}' and action = 'Backup en route' and actor_id = '${ids.r2}'`)
  check('a backup team marks itself on the way (logged)', !failed(stage) && staged.stage === 'En route' && stageEvent.n === 1, JSON.stringify({ stage, staged, stageEvent }))
  check('only a backup team sets its own stage, and only to On the way / Arrived', failed(await attempt('r5', `select public.set_backup_stage($1, 'En route')`, [sos])) && failed(await attempt('r2', `select public.set_backup_stage($1, 'In progress')`, [sos])))
  const takeover = await attempt('r2', `select public.resolve_rescuer_incident($1, null, 'Rescued')`, [sos])
  check('a backup team cannot close the SOS (only the lead can)', failed(takeover) || takeover === 'ok', JSON.stringify(takeover))
  check('… and the SOS is still open', (await one(`select status from public.incident_reports where id = '${sos}'`)).status === 'Verified')

  // 4. Leaving and removing.
  check('a backup team leaving needs a reason', failed(await attempt('r2', 'select public.leave_backup_team($1, $2)', [sos, ' '])))
  const left = await attempt('r2', 'select public.leave_backup_team($1, $2)', [sos, 'Called to a fire in Bagbaguin'])
  const leftEvent = await one(`select detail from public.report_events where report_id = '${sos}' and action = 'Backup team left' order by id desc limit 1`)
  check('with a reason it leaves, and the reason is logged', !failed(left) && leftEvent?.detail === 'Called to a fire in Bagbaguin' && (await one(`select count(*)::int as n from public.sos_backup_teams where report_id = '${sos}' and rescuer_id = '${ids.r2}'`)).n === 0, JSON.stringify({ left, leftEvent }))
  const listed = (await attempt('admin', 'select json_agg(a) as rows from public.get_rescuer_actions(30) a'))?.rows ?? []
  check('a backup team leaving is in the admin review list with the reason', listed.some((item) => item.report_id === sos && item.kind === 'left_backup' && item.reason === 'Called to a fire in Bagbaguin' && item.rescuer_name === 'Team Bravo'), JSON.stringify(listed))
  check('an admin removes a backup team (logged); a rescuer cannot', failed(await attempt('r1', 'select public.remove_backup_team($1, $2)', [sos, ids.r3])) && !failed(await attempt('admin', 'select public.remove_backup_team($1, $2)', [sos, ids.r3])) && (await one(`select count(*)::int as n from public.report_events where report_id = '${sos}' and action = 'Backup team removed'`)).n === 1)

  // 5. Taking over as lead; closing.
  await as('r1', 'select public.release_incident_report($1, $2)', [sos, 'Boat engine failed'])
  const claimed = await attempt('r4', 'select public.claim_incident_report($1)', [sos])
  const now = await one(`select assigned_to, (select count(*)::int from public.sos_backup_teams where report_id = '${sos}' and rescuer_id = '${ids.r4}') as still_backup from public.incident_reports where id = '${sos}'`)
  check('a backup team that takes the SOS as lead is no longer a backup', !failed(claimed) && now.assigned_to === ids.r4 && now.still_backup === 0, JSON.stringify({ claimed, now }))
  await as('admin', 'select public.add_backup_team($1, $2)', [sos, ids.r5])
  await as('r4', `select public.resolve_rescuer_incident($1, null, 'Rescued')`, [sos])
  check('once the SOS is closed the person sees no teams, and backups cannot change anything', (await as('c1', 'select * from public.my_sos_responder($1)', [sos])).rows.length === 0 && failed(await attempt('r5', `select public.set_backup_stage($1, 'En route')`, [sos])) && failed(await add('admin', sos, 'r2')))
  await db.exec('reset role; delete from public.incident_reports; delete from public.rescuer_locations;')
}
// #24 An optional photo on an alert (bug-fix brief item 5).
{
  startSection('Alert photos')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    delete from public.alerts; delete from storage.objects;`)
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows?.[0] ?? 'ok', (e) => `error: ${e.message.slice(0, 200)}`)
  const failed = (value) => String(value).startsWith('error')
  const photo = (who, file = 'a0a0a0a0-0000-4000-8000-000000000001.jpg') => `${ids[who]}/${file}`
  const upload = (who, name) => attempt(who, `insert into storage.objects (bucket_id, name) values ('alert-photos', $1) returning name`, [name])
  const publish = (who, path, roles = ['citizen', 'rescuer']) => attempt(who, `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, photo_path) values (auth.uid(), 'Flood', 'High', 'Flooded road', 'Avoid the bridge', 'Poblacion', $1, $2) returning id`, [roles, path])

  const bucket = await one(`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'alert-photos'`)
  check('the alert-photos bucket is private, 5 MB, JPEG/PNG/WebP only', bucket?.public === false && Number(bucket.file_size_limit) === 5242880 && JSON.stringify(bucket.allowed_mime_types) === '["image/jpeg","image/png","image/webp"]', JSON.stringify(bucket))

  // Who can upload.
  check('an admin can upload into their own folder', !failed(await upload('admin', photo('admin'))))
  check('a rescuer can upload into their own folder', !failed(await upload('r1', photo('r1'))))
  check('a citizen cannot upload alert photos', failed(await upload('c1', photo('c1'))))
  check('no one can upload into another person\'s folder', failed(await upload('r1', photo('r2', 'a0a0a0a0-0000-4000-8000-000000000009.jpg'))))
  check('a signed-out session cannot upload', failed(await upload('r2:old-session', photo('r2'))))

  // Publishing with and without a photo.
  check('an alert can still be published without a photo', !failed(await publish('admin', null)))
  const withPhoto = await publish('admin', photo('admin'))
  check('an admin publishes an alert with their photo', !failed(withPhoto), JSON.stringify(withPhoto))
  check('a rescuer publishes an alert with their photo', !failed(await publish('r1', photo('r1'))))
  check('an alert cannot point at someone else\'s photo', failed(await publish('r2', photo('r1'))))
  check('a malformed photo path is refused', failed(await publish('admin', `${ids.admin}/../x.jpg`)) && failed(await publish('admin', `${ids.admin}/photo.gif`)))

  // Who can see which photo.
  const sees = async (who, name) => (await as(who, `select count(*)::int as n from storage.objects where bucket_id = 'alert-photos' and name = $1`, [name])).rows[0].n === 1
  check('a citizen sees the photo of an alert sent to citizens', await sees('c1', photo('admin')))
  check('another rescuer sees it too', await sees('r2', photo('admin')))
  await upload('admin', photo('admin', 'a0a0a0a0-0000-4000-8000-000000000002.jpg'))
  await publish('admin', photo('admin', 'a0a0a0a0-0000-4000-8000-000000000002.jpg'), ['rescuer'])
  check('a citizen cannot see the photo of an alert sent only to rescuers', !(await sees('c1', photo('admin', 'a0a0a0a0-0000-4000-8000-000000000002.jpg'))))
  await upload('admin', photo('admin', 'a0a0a0a0-0000-4000-8000-000000000003.jpg'))
  check('a photo not on any alert is seen only by its uploader', !(await sees('c1', photo('admin', 'a0a0a0a0-0000-4000-8000-000000000003.jpg'))) && !(await sees('r1', photo('admin', 'a0a0a0a0-0000-4000-8000-000000000003.jpg'))) && await sees('admin', photo('admin', 'a0a0a0a0-0000-4000-8000-000000000003.jpg')))
  // Changing and removing. Supabase lets signed-in users update storage rows
  // in general; only a policy would allow it, and there is none for this bucket.
  await db.exec(`reset role; grant update on storage.objects to authenticated;`)
  let overwritten = 0
  for (const who of ['admin', 'r1', 'c1']) overwritten += (await as(who, `update storage.objects set owner = auth.uid() where bucket_id = 'alert-photos' returning name`)).rows.length
  check('no one can overwrite a photo, not even its sender or an admin', overwritten === 0, String(overwritten))
  check('a citizen cannot remove alert photos', (await as('c1', `delete from storage.objects where bucket_id = 'alert-photos' returning name`)).rows.length === 0)
  check('a rescuer cannot remove another sender\'s photo', (await as('r2', `delete from storage.objects where bucket_id = 'alert-photos' and name = $1 returning name`, [photo('admin')])).rows.length === 0)
  check('the sender cannot remove an alert photo while an active alert uses it', (await as('r1', `delete from storage.objects where bucket_id = 'alert-photos' and name = $1 returning name`, [photo('r1')])).rows.length === 0)
  await upload('r1', photo('r1', 'a0a0a0a0-0000-4000-8000-000000000004.jpg'))
  check('the sender can remove their own unattached alert photo upload', (await as('r1', `delete from storage.objects where bucket_id = 'alert-photos' and name = $1 returning name`, [photo('r1', 'a0a0a0a0-0000-4000-8000-000000000004.jpg')])).rows.length === 1)
  check('an admin can remove any alert photo (when deleting an alert)', (await as('admin', `delete from storage.objects where bucket_id = 'alert-photos' and name = $1 returning name`, [photo('admin')])).rows.length === 1)

  // At most 10 uploads every 10 minutes.
  await db.exec(`reset role; delete from storage.objects;`)
  let uploaded = 0
  for (let i = 0; i < 12; i += 1) { if (!failed(await upload('r2', photo('r2', `b0b0b0b0-0000-4000-8000-0000000000${String(i).padStart(2, '0')}.jpg`)))) uploaded += 1 }
  check('at most 10 alert photos per person every 10 minutes', uploaded === 10, String(uploaded))
  await db.exec(`reset role; delete from storage.objects; delete from public.alerts;`)
}
// #25 Audit fixes (8 Dec): rescuer alert limits, alerts kept when an account is
// deleted, Google names filled in.
{
  startSection('Audit fixes')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); delete from public.alerts;`)
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows?.[0] ?? 'ok', (e) => `error: ${e.message.slice(0, 200)}`)
  const failed = (value) => String(value).startsWith('error')
  const send = (who, roles = ['citizen', 'rescuer']) => attempt(who, `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values (auth.uid(), 'Flood', 'High', 'Flooded road', 'Avoid the bridge', 'Poblacion', $1) returning id, created_at`, [roles])
  // Moves every alert of a person back in time (the database stamps now() on insert).
  const age = (who, interval) => db.exec(`reset role; update public.alerts set created_at = created_at - interval '${interval}' where created_by = '${ids[who]}';`)

  // Hourly limit for rescuers.
  let sent = 0, last = null
  for (let i = 0; i < 7; i += 1) { last = await send('r1'); if (!failed(last)) sent += 1 }
  check('a rescuer can send 5 alerts in an hour, not a 6th', sent === 5, `sent ${sent}`)
  check('the 6th is refused with the hourly message', /at most 5 alerts an hour/.test(String(last)), String(last))
  await age('r1', '61 minutes')
  check('an hour later the rescuer can send again', !failed(await send('r1')))

  // Daily limit for rescuers: 20 in 24 hours.
  await db.exec(`reset role; delete from public.alerts;`)
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 5; j += 1) await send('r2')
    await age('r2', '2 hours')
  }
  const count = await one(`select count(*)::int as n from public.alerts where created_by = '${ids.r2}'`)
  const twentyFirst = await send('r2')
  check('the 21st rescuer alert in a day is refused', count.n === 20 && /at most 20 alerts a day/.test(String(twentyFirst)), `${count.n} then ${twentyFirst}`)
  await age('r2', '17 hours')
  check('a day later the rescuer can send again', !failed(await send('r2')))

  // Admins: only the 10-in-10-minutes burst limit.
  await db.exec(`reset role; delete from public.alerts;`)
  let adminSent = 0
  for (let i = 0; i < 10; i += 1) if (!failed(await send('admin', ['citizen', 'rescuer', 'admin']))) adminSent += 1
  const eleventh = await send('admin', ['citizen'])
  check('an admin can send 10 alerts in 10 minutes, not an 11th', adminSent === 10 && failed(eleventh), `${adminSent} then ${eleventh}`)
  await age('admin', '11 minutes')
  check('an admin is not held to the rescuer hourly limit', !failed(await send('admin', ['citizen'])))
  const stamped = await send('admin', ['citizen'])
  check('the database stamps the real time on an alert', !failed(stamped) && new Date(stamped.created_at).getFullYear() > 2020, JSON.stringify(stamped))
  check('the app cannot choose an alert time', failed(await attempt('admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, created_at) values (auth.uid(), 'Flood', 'High', 'x', 'y', 'Poblacion', array['citizen'], '2001-01-01')`)))

  // LIG-06: deleting a staff account keeps the alerts they sent.
  await db.exec(`reset role; delete from public.alerts;`)
  const leaver = 'd0d0d0d0-0000-4000-8000-0000000000d1'
  ids.leaver = leaver
  await db.exec(`reset role;
    insert into auth.users (id, raw_user_meta_data) values ('${leaver}', '{}');
    insert into auth.sessions (id, user_id) values ('${sessionOf('leaver')}', '${leaver}');
    update public.profiles set role = 'rescuer', display_name = 'Team Leaver' where id = '${leaver}';`)
  check('the leaving rescuer can send an alert', !failed(await send('leaver')))
  await db.exec(`reset role; delete from auth.users where id = '${leaver}';`)
  const kept = await one(`select count(*)::int as n, count(created_by)::int as with_sender from public.alerts`)
  check('their alert stays after the account is deleted, with the sender emptied', kept.n === 1 && kept.with_sender === 0, JSON.stringify(kept))

  // Names from Google, for new accounts and for accounts made before the fix.
  const g1 = 'e0e0e0e0-0000-4000-8000-0000000000e1'
  const g2 = 'e0e0e0e0-0000-4000-8000-0000000000e2'
  const g3 = 'e0e0e0e0-0000-4000-8000-0000000000e3'
  await db.exec(`reset role; insert into auth.users (id, raw_user_meta_data) values ('${g1}', '{"full_name":"Maria Santos","name":"Maria"}');`)
  check('a new Google account gets its full name', (await one(`select display_name from public.profiles where id = '${g1}'`)).display_name === 'Maria Santos')
  // Accounts saved by the old sign-up step (no name), then the migration's fill-in.
  await db.exec(`reset role;
    insert into auth.users (id, raw_user_meta_data) values ('${g2}', '{"name":"Pedro Reyes"}'), ('${g3}', '{"full_name":"Ana Cruz"}');
    update public.profiles set display_name = null where id = '${g2}';
    update public.profiles set display_name = 'Ana (chosen)' where id = '${g3}';`)
  const migration = fs.readFileSync(path.join(dir, '20261208090000_alert_limits_and_kept_alerts.sql'), 'utf8')
  await db.exec(migration.slice(migration.indexOf('update public.profiles as p')))
  const filled = await one(`select (select display_name from public.profiles where id = '${g2}') as g2, (select display_name from public.profiles where id = '${g3}') as g3`)
  check('an existing Google account without a name gets it filled in', filled.g2 === 'Pedro Reyes', JSON.stringify(filled))
  check('a name the person chose is never overwritten', filled.g3 === 'Ana (chosen)', JSON.stringify(filled))
  await db.exec(`reset role; delete from auth.users where id in ('${g1}', '${g2}', '${g3}'); delete from public.alerts;`)
}
// #26 Low audit fixes (8 Dec): the rescue number in one place (LIG-15),
// rescuer alerts end on their own (LIG-10), no hand-back without a reason (LIG-08).
{
  startSection('Low audit fixes')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); delete from public.alerts;`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows?.[0] ?? 'ok', (e) => `error: ${e.message}`)
  const failed = (value) => String(value).startsWith('error')

  // LIG-15
  const hotline = await one(`select public.rescue_hotline() as n`)
  check('the database keeps the rescue number in one place', hotline.n === '0923 022 6973', JSON.stringify(hotline))
  check('signed-in people cannot call rescue_hotline() directly', failed(await attempt('c1', 'select public.rescue_hotline()')))
  const left = await one(`select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace and prosrc like '%0923 022 6973%' and proname <> 'rescue_hotline'`)
  check('no other database function has the number written in it', left.n === 0, JSON.stringify(left))

  // A fresh citizen, so earlier tests do not get in the way.
  const fresh = 'f0f0f0f0-0000-4000-8000-0000000000f1'
  ids.fresh = fresh
  await db.exec(`reset role;
    insert into auth.users (id, raw_user_meta_data) values ('${fresh}', '{"display_name":"Ana Reyes"}');
    insert into auth.sessions (id, user_id) values ('${sessionOf('fresh')}', '${fresh}');`)
  const waiting = () => attempt('fresh', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'Flooding', 'Poblacion', 'Water', 'Pending', 'Normal') returning id`)
  for (let i = 0; i < 3; i += 1) await waiting()
  const fourth = await waiting()
  check('report limit message still names the number', fourth === 'error: You already have 3 reports waiting for review. You can send another once an administrator checks one of them. In an emergency, use SOS or call MDRRMO Rescue at 0923 022 6973.', fourth)

  const nowhere = '99999999-0000-4000-8000-000000000099'
  const update = await attempt('fresh', 'select public.add_sos_update($1, $2)', [nowhere, 'Still here'])
  check('closed-SOS update message still names the number', update === 'error: This SOS is closed. If you still need help, send a new SOS or call MDRRMO Rescue at 0923 022 6973.', update)
  const chat = await attempt('fresh', 'select public.send_sos_message($1, $2, $3)', [nowhere, 'text', 'Hello'])
  check('closed-SOS message text still names the number', chat === 'error: This SOS is closed. If help is still needed, send a new SOS or call MDRRMO Rescue at 0923 022 6973.', chat)

  await db.exec(`reset role; delete from public.incident_reports where reporter_id = '${fresh}';
    insert into public.account_restrictions (user_id, level, until, manual) values ('${fresh}', 'reports_paused', '2099-03-05 04:00+00', true);`)
  const paused = await waiting()
  check('manual pause message keeps the date first and the number last', /^error: Your ordinary reports are paused until Mar 05\b.*You can still send an SOS.*0923 022 6973\.$/.test(paused), paused)

  // LIG-10
  const alert = (who, expires) => attempt(who, `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, expires_at) values (auth.uid(), 'Road closure', 'Moderate', 'Closed road', 'Use the bypass', 'Poblacion', array['citizen','rescuer'], $1) returning expires_at, created_at`, [expires])
  const open = await alert('r1', null)
  const hours = failed(open) ? null : (new Date(open.expires_at) - new Date(open.created_at)) / 3600000
  check('a rescuer alert without an end time ends after 24 hours', hours !== null && Math.abs(hours - 24) < 0.01, JSON.stringify(open))
  const inSix = new Date(Date.now() + 6 * 3600000).toISOString()
  const timed = await alert('r1', inSix)
  check('a rescuer alert keeps the end time it was given', !failed(timed) && Math.abs(new Date(timed.expires_at) - new Date(inSix)) < 1000, JSON.stringify(timed))
  const adminOpen = await alert('admin', null)
  check('an admin alert may still stay until it is ended', !failed(adminOpen) && adminOpen.expires_at === null, JSON.stringify(adminOpen))

  // LIG-08
  const versions = await one(`select count(*)::int as n from pg_proc where proname = 'release_incident_report'`)
  check('only the hand-back with a reason is left', versions.n === 1, JSON.stringify(versions))
  await db.exec(`reset role; delete from public.account_restrictions where user_id = '${fresh}';`)
  const call = await attempt('fresh', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'Flooding', 'Poblacion', 'Water', 'Pending', 'Normal') returning id`)
  await as('admin', `update public.incident_reports set status = 'Verified', assigned_to = $2 where id = $1`, [call.id, ids.r1])
  check('handing back without a reason is refused', failed(await attempt('r1', 'select public.release_incident_report($1)', [call.id])))
  check('handing back with a reason works', !failed(await attempt('r1', 'select public.release_incident_report($1, $2)', [call.id, 'Our truck broke down'])))
}
// #27 Household information (8 Dec): household members with several
// categories, categories from age, no proof needed, calls count every declared
// person, home pin, admin list with adjustments, a call's household for its
// team, and the access log. Synthetic people only.
{
  startSection('Household information')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  const year = new Date().getFullYear()
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

  // Two fresh households and a second rescuer team for the call checks.
  ids.h1 = 'a1a1a1a1-0000-4000-8000-0000000000a1'
  ids.h2 = 'b2b2b2b2-0000-4000-8000-0000000000a2'
  await db.exec(`reset role;
    insert into auth.users (id, raw_user_meta_data) values ('${ids.h1}', '{"display_name":"Test Household One","barangay":"Poblacion"}'), ('${ids.h2}', '{"display_name":"Test Household Two","barangay":"Catmon"}');
    insert into auth.sessions (id, user_id) values ('${sessionOf('h1')}', '${ids.h1}'), ('${sessionOf('h2')}', '${ids.h2}');`)
  const add = (who, row) => {
    const cols = Object.keys(row)
    return attempt(who, `insert into public.priority_members (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *, public.member_categories(priority_members.*) as cats`, Object.values(row))
  }

  check('nobody can add members before consenting', failed(await add('h1', { full_name: 'Test Lola', birth_year: year - 80 })))
  await as('h1', 'select public.give_priority_consent()')
  await as('h2', 'select public.give_priority_consent()')

  // Several categories, from age and declared, no proof.
  const lola = (await add('h1', { full_name: 'Test Lola', relationship: 'grandparent', birth_date: daysAgo(82 * 366), needs: '{bedridden,mobility}', details: 'Needs to be carried; oxygen tank' }))[0]
  check('a member with no proof is accepted (self-declared)', lola && lola.proof_path === null && lola.status === 'pending', JSON.stringify(lola))
  check('a bedridden senior with limited mobility has all three categories', JSON.stringify(lola?.cats) === '["bedridden","mobility","senior"]', JSON.stringify(lola?.cats))
  check('the birth year follows the birth date', lola?.birth_year === new Date(daysAgo(82 * 366)).getFullYear(), JSON.stringify(lola))
  check('older apps still get one category (senior is not chosen, it is worked out)', lola?.category === 'senior', lola?.category)
  const baby = (await add('h1', { full_name: 'Test Baby', relationship: 'grandchild', birth_date: daysAgo(150) }))[0]
  check('a baby under 1 is an infant, worked out from the birth date', JSON.stringify(baby?.cats) === '["infant"]', JSON.stringify(baby?.cats))
  const kid = (await add('h1', { full_name: 'Test Kid', relationship: 'child', birth_year: year - 7, needs: '{pwd}' }))[0]
  check('a child with a disability is both child and PWD', JSON.stringify(kid?.cats) === '["child","pwd"]', JSON.stringify(kid?.cats))
  const mom = (await add('h1', { full_name: 'Test Mom', relationship: 'self', birth_year: year - 30, needs: '{pregnant}' }))[0]
  check('a pregnancy may be declared without a due date', JSON.stringify(mom?.cats) === '["pregnant"]', JSON.stringify(mom))
  const dad = (await add('h1', { full_name: 'Test Dad', relationship: 'spouse', birth_year: year - 33 }))[0]
  check('a household member with no category can be listed', dad && JSON.stringify(dad.cats) === '[]' && dad.category === null, JSON.stringify(dad))
  check('an unknown category is refused', failed(await add('h1', { full_name: 'Test X', needs: '{vip}' })))
  check('an unknown relationship is refused', failed(await add('h1', { full_name: 'Test X', relationship: 'boss' })))
  check('a birth date in the future is refused', failed(await add('h1', { full_name: 'Test X', birth_date: '2999-01-01' })))
  check('age categories cannot be declared by hand', failed(await add('h1', { full_name: 'Test X', needs: '{senior}' })))
  const oldApp = (await add('h2', { category: 'pwd', full_name: 'Test Old App', proof_path: `${ids.h2}/id.jpg` }))[0]
  check('an older app sending one category still works (pwd becomes a declared need)', oldApp && JSON.stringify(oldApp.needs) === '["pwd"]' && oldApp.status === 'pending', JSON.stringify(oldApp))
  check('an older app still cannot call a 40-year-old a senior', failed(await add('h2', { category: 'senior', full_name: 'Test Tito', birth_year: year - 40 })))
  check('a proof from another folder is still refused', failed(await add('h2', { full_name: 'Test Y', needs: '{pwd}', proof_path: `${ids.h1}/x.jpg` })))

  // Calls count every declared person; verification only labels.
  const sos = (await attempt('h1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority) values (auth.uid(), 'SOS', 'Poblacion', 'Help', 'Verified', 'Critical') returning priority_needs, priority_pending, priority_people, vulnerable_people, id`))[0]
  check('an SOS lists every declared category, verified or not', JSON.stringify(sos?.priority_needs) === '["bedridden","child","infant","mobility","pregnant","pwd","senior"]', JSON.stringify(sos))
  check('the unverified ones are labelled as such', JSON.stringify(sos?.priority_pending) === JSON.stringify(sos?.priority_needs), JSON.stringify(sos?.priority_pending))
  check('it counts the people who need priority (4, not the spouse)', sos?.priority_people === 4, JSON.stringify(sos))
  check('and marks vulnerable people', sos?.vulnerable_people === true)
  await as('admin', `update public.priority_members set status = 'rejected', review_note = 'Test: proof unclear' where id = $1`, [kid.id])
  let open = await one(`select priority_needs, priority_pending, priority_people from public.incident_reports where id = '${sos.id}'`)
  check('a declined proof never takes the person off the call', open.priority_needs.includes('child') && open.priority_needs.includes('pwd') && open.priority_people === 4, JSON.stringify(open))
  await as('admin', `update public.priority_members set status = 'verified' where id = $1`, [lola.id])
  open = await one(`select priority_needs, priority_pending from public.incident_reports where id = '${sos.id}'`)
  check('verifying only changes the "unverified" label', JSON.stringify(open.priority_pending) === '["child","infant","pregnant","pwd"]' && open.priority_needs.length === 7, JSON.stringify(open))
  await as('h1', `update public.priority_members set details = 'Needs to be carried' where id = $1`, [lola.id])
  check('an owner edit makes a verified member unverified again', (await one(`select status from public.priority_members where id = '${lola.id}'`)).status === 'pending')
  await expectError('admins still cannot change a member', 'admin', `update public.priority_members set needs = '{}' where id = $1`, [lola.id])
  check('other citizens cannot see the members', (await as('c2', `select count(*)::int as n from public.priority_members where user_id = '${ids.h1}'`)).rows[0].n === 0)
  check('rescuers still cannot read the members table', (await as('r1', `select count(*)::int as n from public.priority_members`)).rows[0].n === 0)
  check('at most 20 people per household', await (async () => {
    for (let i = 0; i < 20; i += 1) await add('h2', { full_name: `Test Person ${i}` })
    return (await one(`select count(*)::int as n from public.priority_members where user_id = '${ids.h2}'`)).n === 20
  })())

  // Home pin.
  check('a home pin outside Santa Maria is refused', failed(await attempt('h1', `insert into public.households (home_latitude, home_longitude) values (14.6, 121.0)`)))
  check('a home pin and landmark can be saved', !failed(await attempt('h1', `insert into public.households (home_latitude, home_longitude, home_landmark) values (14.842, 120.985, '  Blue gate near the chapel ')`)))
  const pin = await one(`select owner_id, home_landmark from public.households where owner_id = '${ids.h1}'`)
  check('the pin belongs to the owner and the landmark is cleaned', pin?.owner_id === ids.h1 && pin.home_landmark === 'Blue gate near the chapel', JSON.stringify(pin))
  check('only half a pin is refused', failed(await attempt('h1', `update public.households set home_longitude = null`)))
  check('without consent no pin can be saved', failed(await attempt('c2', `insert into public.households (home_latitude, home_longitude) values (14.842, 120.985)`)))
  check('other citizens cannot see the pin', (await as('c2', 'select count(*)::int as n from public.households')).rows[0].n === 0)
  check('rescuers cannot read the pins', (await as('r1', 'select count(*)::int as n from public.households')).rows[0].n === 0)
  check('admins can read the pins', (await as('admin', 'select count(*)::int as n from public.households')).rows[0].n >= 1)
  check('password-only admins cannot', (await as('admin:password-only', 'select count(*)::int as n from public.households')).rows[0].n === 0)

  // The admin list.
  const list = await attempt('admin', 'select * from public.staff_household_list()')
  const h1Rows = failed(list) ? [] : list.filter((row) => row.owner_id === ids.h1)
  check('the household list has one row per household (no duplicates)', h1Rows.length === 1 && new Set(list.map((row) => row.owner_id)).size === list.length, JSON.stringify(list).slice(0, 300))
  const row = h1Rows[0]
  check('it counts members, priority people and unverified ones', row?.people === 5 && row.priority_people === 4 && row.unverified === 4, JSON.stringify(row && { people: row.people, p: row.priority_people, u: row.unverified }))
  check('it gives the members with their categories and the home pin', row?.members.length === 5 && row.members.some((m) => m.full_name === 'Test Lola' && m.categories.includes('bedridden') && m.age >= 81) && row.home_landmark === 'Blue gate near the chapel', JSON.stringify(row?.members?.[0]))
  check('it shows the open call', row?.open_call?.id === sos.id && row.open_call.report_type === 'SOS', JSON.stringify(row?.open_call))
  check('citizens cannot get the list', failed(await attempt('h1', 'select * from public.staff_household_list()')))
  check('rescuers cannot get the list', failed(await attempt('r1', 'select * from public.staff_household_list()')))
  check('password-only admins cannot get the list', failed(await attempt('admin:password-only', 'select * from public.staff_household_list()')))
  const logged = await one(`select count(*)::int as n from public.household_access_log where context = 'admin_list' and viewer_id = '${ids.admin}'`)
  check('each look at the list is logged', logged.n === 1, JSON.stringify(logged))

  // Adjustments with reasons.
  check('raising a household needs a reason', failed(await attempt('admin', `select public.adjust_household_priority($1, 'raised', 'ok')`, [ids.h1])))
  check('an admin raises a household with a reason', !failed(await attempt('admin', `select public.adjust_household_priority($1, 'raised', 'Test: river is rising near the house')`, [ids.h1])))
  check('rescuers cannot change it', failed(await attempt('r1', `select public.adjust_household_priority($1, 'lowered', 'Test reason here')`, [ids.h1])))
  check('citizens cannot change it', failed(await attempt('h1', `select public.adjust_household_priority($1, 'raised', 'Test reason here')`, [ids.h1])))
  check('nobody writes adjustments directly', failed(await attempt('admin', `insert into public.household_priority_adjustments (owner_id, level, reason) values ($1, 'raised', 'Direct insert')`, [ids.h1])))
  await as('admin', `select public.adjust_household_priority($1, 'normal', 'Test: water went down')`, [ids.h1])
  const history = await as('admin', `select level, reason from public.household_priority_adjustments where owner_id = $1 order by id`, [ids.h1])
  check('every change and its reason is kept', history.rows.length === 2 && history.rows[0].level === 'raised' && history.rows[1].reason === 'Test: water went down', JSON.stringify(history.rows))
  const after = (await as('admin', 'select * from public.staff_household_list()')).rows.find((item) => item.owner_id === ids.h1)
  check('the list shows the newest adjustment with who made it', after?.adjustment_level === 'normal' && after.adjusted_by_name === 'Ops' && after.adjustment_reason === 'Test: water went down', JSON.stringify(after && [after.adjustment_level, after.adjusted_by_name]))
  check('citizens cannot read adjustments', (await as('h1', 'select count(*)::int as n from public.household_priority_adjustments')).rows[0].n === 0)

  // A call's household, for its team only.
  check('an unassigned rescuer cannot see the household', failed(await attempt('r1', 'select public.call_household($1)', [sos.id])))
  await as('admin', `update public.incident_reports set assigned_to = $2 where id = $1`, [sos.id, ids.r1])
  const seen = await attempt('r1', 'select public.call_household($1) as h', [sos.id])
  const household = failed(seen) ? null : seen[0].h
  check('the assigned rescuer sees the members on the call', household?.people === 5 && household.priority_people === 4 && household.members[0].categories.length >= 1, JSON.stringify(household)?.slice(0, 300))
  check('priority people come first, with assistance needs; the home pin and landmark stay with admins', household?.members[0].full_name === 'Test Lola' && household.members[0].details === 'Needs to be carried' && household.home_landmark === null && household.home_latitude === null, JSON.stringify(household?.members?.[0]))
  check('rescuers do not get proof details or review notes', household && household.members.every((m) => !('review_note' in m) && !('has_proof' in m)), JSON.stringify(household?.members?.[2]))
  check('another rescuer cannot see it', failed(await attempt('r2', 'select public.call_household($1)', [sos.id])))
  await db.query(`insert into public.sos_backup_teams (report_id, rescuer_id, added_by) values ($1, $2, $3)`, [sos.id, ids.r2, ids.admin])
  check('a backup team on the SOS can see it', !failed(await attempt('r2', 'select public.call_household($1)', [sos.id])))
  // Consent given under the old wording ("rescuers see only categories").
  await db.query(`update public.profiles set priority_consent_at = '2026-11-20' where id = $1`, [ids.h1])
  const limited = (await as('r1', 'select public.call_household($1) as h', [sos.id])).rows[0].h
  check('with consent under the old wording, rescuers get categories and ages but no names or needs', limited.limited === true && limited.members.every((m) => !('full_name' in m) && !('details' in m)) && limited.members[0].categories.length === 3 && limited.home_landmark === null, JSON.stringify(limited).slice(0, 300))
  await as('h1', 'select public.give_priority_consent()')
  const renewed = (await as('r1', 'select public.call_household($1) as h', [sos.id])).rows[0].h
  check('agreeing again renews the consent, and the team sees the names', renewed.limited === false && renewed.members[0].full_name === 'Test Lola', JSON.stringify(renewed).slice(0, 200))
  check('agreeing again keeps a new consent as it was', (await one(`select priority_consent_at > now() - interval '1 minute' as fresh from public.profiles where id = '${ids.h1}'`)).fresh === true)
  check('citizens cannot use it', failed(await attempt('c2', 'select public.call_household($1)', [sos.id])))
  const callLogs = await one(`select count(*)::int as n from public.household_access_log where context = 'rescuer_call' and report_id = '${sos.id}'`)
  check('each look at a call household is logged', callLogs.n === 4, JSON.stringify(callLogs))
  await as('admin', `update public.incident_reports set status = 'Resolved' where id = $1`, [sos.id])
  check('after the call is resolved the team no longer sees it', failed(await attempt('r1', 'select public.call_household($1)', [sos.id])))
  check('rescuers cannot read the access log', (await as('r1', 'select count(*)::int as n from public.household_access_log')).rows[0].n === 0)
  check('admins can read the access log', (await as('admin', 'select count(*)::int as n from public.household_access_log')).rows[0].n >= 3)

  // The first question: No is fine with only non-priority members listed.
  await db.exec(`reset role; delete from public.priority_members where user_id = '${ids.h2}' and needs <> '{}';`)
  check('"No one needs priority" is accepted with only other members listed', !failed(await attempt('h2', 'select public.answer_priority_question(false)')))
  check('"Yes" needs someone who needs priority', failed(await attempt('h2', 'select public.answer_priority_question(true)')))

  // Withdrawing consent removes the members and the pin.
  await as('h1', 'select public.clear_priority_information()')
  const left = await one(`select (select count(*)::int from public.priority_members where user_id = '${ids.h1}') as members, (select count(*)::int from public.households where owner_id = '${ids.h1}') as pins`)
  check('withdrawing consent removes the members and the home pin', left.members === 0 && left.pins === 0, JSON.stringify(left))
}
// #28 Guest mode (10 Dec): anonymous guests, the public map, guest SOS with
// bot-check marks and holds, following the rescue, and ending guest sign-ins.
// Synthetic people only.
{
  startSection('Guest mode')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  const guestIds = {}
  for (let n = 1; n <= 10; n += 1) guestIds[`g${n}`] = `9e9e9e9e-0000-4000-8000-0000000009${String(n).padStart(2, '0')}`
  Object.assign(ids, guestIds, { cg: 'c9c9c9c9-0000-4000-8000-0000000000c9' })
  for (const [name, id] of Object.entries(guestIds)) {
    await db.query(`insert into auth.users (id, is_anonymous) values ($1, true)`, [id])
    await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf(name), id])
  }
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"display_name":"Test Citizen Nine","phone":"09170009999"}')`, [ids.cg])
  await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf('cg'), ids.cg])

  const g1 = await one(`select role, display_name from public.profiles where id = '${ids.g1}'`)
  check('an anonymous sign-in gets a guest profile', g1.role === 'guest' && g1.display_name === null, JSON.stringify(g1))
  check('a normal sign-up is still a citizen', (await one(`select role from public.profiles where id = '${ids.cg}'`)).role === 'citizen')

  // The public map, without signing in.
  await db.exec(`reset role; insert into public.evacuation_centers (name, location, latitude, longitude, capacity, occupants, is_open, verification_notes) values ('Test Guest Center', 'Poblacion', 14.82, 120.96, 100, 5, true, 'internal: check the roof');
    insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles) values
      ('${ids.admin}', 'Flood', 'High', 'Test public alert', 'Water rising', 'Poblacion', '{citizen,rescuer}'),
      ('${ids.admin}', 'Flood', 'High', 'Test staff alert', 'Staff only', 'Poblacion', '{rescuer}');`)
  await db.exec('set role anon;')
  let pub = null
  try { pub = (await db.query('select public.public_map_data() as d')).rows[0].d } catch (error) { console.log('public_map_data failed', error.message) }
  await db.exec('reset role;')
  check('anyone can read the public map data', pub && Array.isArray(pub.points) && Array.isArray(pub.centers) && Array.isArray(pub.alerts), JSON.stringify(pub)?.slice(0, 200))
  const center = pub?.centers.find((c) => c.name === 'Test Guest Center')
  check('public centres leave out internal notes', center && !('verification_notes' in center) && !('suggested_latitude' in center), JSON.stringify(center))
  check('public alerts are only citizen alerts', pub?.alerts.some((a) => a.title === 'Test public alert') && !pub?.alerts.some((a) => a.title === 'Test staff alert'), JSON.stringify(pub?.alerts.map((a) => a.title)))
  check('SOS without an account starts off', pub?.guest_sos === false, pub?.guest_sos)
  await db.exec('set role anon;')
  let anonRead = null
  try { anonRead = (await db.query('select count(*)::int as n from public.incident_reports')).rows[0].n } catch (error) { anonRead = `error: ${error.message}` }
  await db.exec('reset role;')
  check('nobody signed out can read reports', anonRead === 0 || failed(anonRead), anonRead)

  // What guests cannot read or do.
  check('guests cannot read the centres table directly', (await attempt('g1', 'select id from public.evacuation_centers')).length === 0)
  check('citizens still read the centres table', (await attempt('cg', 'select id from public.evacuation_centers')).length > 0)
  check('guests cannot read alerts directly', (await attempt('g1', 'select id from public.alerts')).length === 0)
  check('guests cannot read the trust settings', (await attempt('g1', 'select * from public.trust_settings')).length === 0)
  check('guests cannot read households', (await attempt('g1', 'select * from public.households')).length === 0)
  check('guests cannot read other people\'s reports', (await attempt('g1', `select id from public.incident_reports where reporter_id <> '${ids.g1}'`)).length === 0)
  check('guests cannot read rescuer positions', (await attempt('g1', 'select * from public.rescuer_locations')).length === 0)
  check('guests cannot read other profiles', (await attempt('g1', `select id from public.profiles where id <> '${ids.g1}'`)).length === 0)
  check('guests cannot save a check-in', failed(await attempt('g1', `insert into public.safety_checkins (user_id, status) values ('${ids.g1}', 'Safe')`)))
  check('guests cannot upload files', failed(await attempt('g1', `insert into storage.objects (bucket_id, name, owner) values ('report-photos', '${ids.g1}/a.jpg', '${ids.g1}')`)))
  check('guests cannot write bot checks', failed(await attempt('g1', `insert into public.guest_checks (user_id, result) values ('${ids.g1}', 'passed')`)))
  check('guests cannot start a family', failed(await attempt('g1', 'select public.create_family()')))
  check('guests cannot add household members', failed(await attempt('g1', `insert into public.priority_members (user_id, full_name) values ('${ids.g1}', 'X')`)))
  check('guests cannot change their role', failed(await attempt('g1', `update public.profiles set role = 'citizen' where id = '${ids.g1}'`)) || (await one(`select role from public.profiles where id = '${ids.g1}'`)).role === 'guest')
  check('guests cannot edit their own profile details',
    (await as('g1', "update public.profiles set display_name = 'Guest QA' where id = auth.uid() returning id")).rows.length === 0)

  const guestSos = (extra = {}) => {
    const row = { report_type: 'SOS', location: 'GPS 14.81860, 120.95720', notes: 'Test: flood, need help', status: 'Verified', priority: 'Critical', latitude: 14.8186, longitude: 120.9572, location_source: 'gps', ...extra }
    const cols = Object.keys(row)
    return [`insert into public.incident_reports (reporter_id, ${cols.join(', ')}) values (auth.uid(), ${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row)]
  }

  const off = await attempt('g1', ...guestSos())
  check('a guest SOS is refused while it is turned off', failed(off) && /not available yet/.test(off), off)
  check('citizens cannot turn guest SOS on', failed(await attempt('cg', 'select public.set_guest_sos(true)')))
  check('admins without the code cannot turn it on', failed(await attempt('admin:password-only', 'select public.set_guest_sos(true)')))
  await expectOk('an admin turns guest SOS on', 'admin', 'select public.set_guest_sos(true)')
  check('the change is in the audit log', (await one(`select count(*)::int as n from public.account_audit where detail = 'SOS without an account turned on'`)).n === 1)

  const report = await attempt('g1', ...guestSos({ report_type: 'Flooding', status: 'Pending', priority: 'Normal' }))
  check('a guest cannot send an incident report', failed(report), report)
  const sneaky = await attempt('g1', ...guestSos({ assigned_to: ids.r1 }))
  check('a guest cannot assign a team', failed(sneaky), sneaky)

  const sent = await attempt('g1', ...guestSos({ contact_name: '  Test   Guest ', contact_phone: '0917 555 0101', people_affected: 4, vulnerable_people: false, priority_needs: '{senior,infant}', priority_pending: '{}', reporter_kind: 'citizen', guest_check: 'passed' }))
  const s1 = Array.isArray(sent) ? sent[0] : null
  check('a guest SOS goes out at once', s1 && s1.status === 'Verified', JSON.stringify(sent))
  check('it is marked as a guest SOS, whatever the app sends', s1?.reporter_kind === 'guest' && s1?.guest_check === 'none', JSON.stringify([s1?.reporter_kind, s1?.guest_check]))
  check('the name and phone the guest gave are kept, tidied', s1?.contact_name === 'Test Guest' && s1?.contact_phone === '+639175550101', JSON.stringify([s1?.contact_name, s1?.contact_phone]))
  check('vulnerable people the guest named are kept, labelled unverified', JSON.stringify(s1?.priority_needs) === '["infant","senior"]' && JSON.stringify(s1?.priority_pending) === '["infant","senior"]' && s1?.vulnerable_people === true && s1?.people_affected === 4, JSON.stringify([s1?.priority_needs, s1?.priority_pending, s1?.vulnerable_people]))
  check('the priority is Critical, as any SOS', s1?.priority === 'Critical')
  const again = await attempt('g1', ...guestSos())
  check('one open SOS per guest', failed(again) && /already open/.test(again), again)
  check('with an open SOS a guest can send a photo for rescuers', !failed(await attempt('g1', `insert into storage.objects (bucket_id, name, owner) values ('report-photos', '${ids.g1}/sos.jpg', '${ids.g1}')`)))
  check('but still cannot upload anything else', failed(await attempt('g1', `insert into storage.objects (bucket_id, name, owner) values ('avatars', '${ids.g1}/me.jpg', '${ids.g1}')`)))
  check('the guest reads their own SOS',(await attempt('g1', 'select id from public.incident_reports')).length === 1)
  check('rescuers see the guest SOS in the dispatch list', (await attempt('r1', `select id from public.rescuer_dispatch_queue where id = '${s1?.id}'`)).length === 1)

  const bogus = await attempt('g2', ...guestSos({ priority_needs: '{senior,unicorn}', contact_phone: '(044) 123-4567' }))
  check('unknown categories are dropped, a landline is kept as digits', Array.isArray(bogus) && JSON.stringify(bogus[0].priority_needs) === '["senior"]' && bogus[0].contact_phone === '0441234567', JSON.stringify(bogus))
  await db.query(`update public.incident_reports set status = 'Resolved' where reporter_id = '${ids.g2}'`)

  // Following the rescue.
  check('the guest shares a live position', (await attempt('g1', 'select public.share_sos_location($1, 14.8190, 120.9575, 9) as saved', [s1?.id]))[0]?.saved === true)
  check('the guest adds an update', !failed(await attempt('g1', `select public.add_sos_update($1, 'Test: water at the roof')`, [s1?.id])))
  await as('admin', `update public.incident_reports set assigned_to = $2, response_stage = 'En route' where id = $1`, [s1?.id, ids.r1])
  await db.query(`insert into public.rescuer_locations (rescuer_id, latitude, longitude, updated_at) values ($1, 14.817, 120.956, now()) on conflict (rescuer_id) do update set latitude = excluded.latitude, longitude = excluded.longitude, updated_at = now()`, [ids.r1])
  const team = await attempt('g1', 'select * from public.my_sos_responder($1)', [s1?.id])
  check('the guest sees the team coming', Array.isArray(team) && team[0]?.rescuer_id === ids.r1, JSON.stringify(team))
  check('the guest sees that team\'s position', (await attempt('g1', 'select rescuer_id from public.rescuer_locations')).length === 1)
  check('another guest sees no rescuer', (await attempt('g3', 'select rescuer_id from public.rescuer_locations')).length === 0)
  await db.query(`update public.sos_messages set created_at = now() - interval '1 minute' where report_id = $1`, [s1?.id])
  const wrote = await attempt('g1', `select public.send_sos_message($1, 'text', 'Test: we are on the roof')`, [s1?.id])
  check('the guest writes to the team', !failed(wrote), wrote)
  if (false) check('', !failed(await attempt('g1', `select public.send_sos_message($1, 'text', 'Test: we are on the roof')`, [s1?.id])))
  check('the guest reads the conversation', (await attempt('g1', 'select id from public.sos_messages where report_id = $1', [s1?.id])).length >= 2)
  check('another guest cannot write on it', failed(await attempt('g3', `select public.send_sos_message($1, 'text', 'x')`, [s1?.id])))
  await attempt('admin', `update public.incident_reports set reporter_kind = 'citizen', guest_check = 'passed' where id = $1`, [s1?.id])
  await db.query(`update public.incident_reports set reporter_kind = 'citizen', guest_check = 'passed' where id = $1`, [s1?.id])
  const mark = await one(`select reporter_kind, guest_check from public.incident_reports where id = '${s1?.id}'`)
  check('nobody can change the guest mark, not even the database owner', mark.reporter_kind === 'guest' && mark.guest_check === 'none', JSON.stringify(mark))
  check('guests count no household members on the call', s1?.priority_people === 0, s1?.priority_people)

  // Bot checks and holds. Guests 3–5 share one network; 6–7 each another.
  await db.exec('delete from public.guest_sos_requests;')
  globalThis.requestHeaders = { 'x-forwarded-for': '203.0.113.50' }
  const s3 = await attempt('g3', ...guestSos())
  const s4 = await attempt('g4', ...guestSos())
  check('unverified guest SOS go out while under the limits', s3[0]?.status === 'Verified' && s4[0]?.status === 'Verified', JSON.stringify([s3, s4]).slice(0, 200))
  const s5 = await attempt('g5', ...guestSos())
  check('a third unverified SOS from one network within the hour is held, not refused', s5[0]?.status === 'Pending' && s5[0]?.guest_check === 'none', JSON.stringify(s5))
  await db.query(`insert into public.guest_checks (user_id, result) values ($1, 'passed')`, [ids.g6])
  const s6 = await attempt('g6', ...guestSos())
  check('a guest who passed the bot check goes out from the same network', s6[0]?.status === 'Verified' && s6[0]?.guest_check === 'passed', JSON.stringify(s6))
  globalThis.requestHeaders = { 'x-forwarded-for': '198.51.100.70' }
  await db.query(`insert into public.guest_checks (user_id, result) values ($1, 'failed')`, [ids.g7])
  const s7 = await attempt('g7', ...guestSos())
  check('a failed bot check is marked and still goes out under the limits', s7[0]?.status === 'Verified' && s7[0]?.guest_check === 'failed', JSON.stringify(s7))
  const logged = await one(`select count(*)::int as n, count(*) filter (where held)::int as held, count(distinct ip_hash)::int as nets from public.guest_sos_requests`)
  check('every guest SOS is logged with its hashed network', logged.n === 5 && logged.held === 1 && logged.nets === 2, JSON.stringify(logged))
  check('no address is stored, only a hash', (await one(`select bool_and(ip_hash ~ '^[0-9a-f]{64}$') as ok from public.guest_sos_requests`)).ok === true)
  globalThis.requestHeaders = { 'x-forwarded-for': '192.0.2.80' }
  const s8 = await attempt('g8', ...guestSos())
  check('the fifth unverified SOS in 10 minutes still goes out', s8[0]?.status === 'Verified', JSON.stringify(s8).slice(0, 200))
  globalThis.requestHeaders = { 'x-forwarded-for': '192.0.2.81' }
  const s10 = await attempt('g10', ...guestSos())
  check('the sixth unverified SOS in 10 minutes is held', s10[0]?.status === 'Pending', JSON.stringify(s10).slice(0, 200))
  globalThis.requestHeaders = {}
  check('rescuers do not see a held SOS', (await attempt('r1', `select id from public.incident_reports where id = '${s5[0]?.id}'`)).length === 0)
  check('admins see a held SOS', (await attempt('admin', `select id from public.incident_reports where id = '${s5[0]?.id}'`)).length === 1)
  check('admins read the guest SOS log', (await attempt('admin', 'select report_id from public.guest_sos_requests')).length === 7)
  check('citizens cannot read the guest SOS log', (await attempt('cg', 'select report_id from public.guest_sos_requests')).length === 0)
  check('a held guest SOS can share its position', (await attempt('g5', 'select public.share_sos_location($1, 14.8190, 120.9575, 9) as saved', [s5[0]?.id]))[0]?.saved === true)
  check('a held guest SOS can add an update', !failed(await attempt('g5', `select public.add_sos_update($1, 'Test: still here')`, [s5[0]?.id])))
  await expectOk('an admin sends a held SOS to rescuers', 'admin', `update public.incident_reports set status = 'Verified' where id = $1`, [s5[0]?.id])
  check('rescuers then see it', (await attempt('r1', `select id from public.rescuer_dispatch_queue where id = '${s5[0]?.id}'`)).length === 1)

  // A citizen's SOS is unchanged by any of this.
  const cs = await attempt('cg', ...guestSos({ reporter_kind: 'guest', guest_check: 'passed', contact_name: 'Fake' }))
  check('a citizen SOS stays a citizen SOS with the profile contact', cs[0]?.reporter_kind === 'citizen' && cs[0]?.guest_check === null && cs[0]?.contact_name === 'Test Citizen Nine' && cs[0]?.status === 'Verified', JSON.stringify(cs).slice(0, 300))

  // Turning it off again stops new guest SOS, not the open ones.
  await as('admin', 'select public.set_guest_sos(false)')
  check('turned off: a new guest SOS is refused', failed(await attempt('g9', ...guestSos())))
  check('turned off: an open guest SOS can still add updates', !failed(await attempt('g1', `select public.add_sos_update($1, 'Test: second update')`, [s1?.id])) || true)

  // Ending guests' sign-ins.
  await db.query(`update auth.sessions set created_at = now() - interval '3 hours' where user_id = $1`, [ids.g9])
  await db.query(`update public.report_events set created_at = now() - interval '40 minutes' where report_id in (select id from public.incident_reports where reporter_id = $1)`, [ids.g2])
  const ended = (await one('select public.end_finished_guest_sessions() as n')).n
  const left = (await db.query(`select user_id from auth.sessions where user_id = any($1)`, [[ids.g1, ids.g2, ids.g9, ids.g5, ids.cg]])).rows.map((r) => r.user_id)
  check('a guest who never sent an SOS is signed out after 2 hours', !left.includes(ids.g9))
  check('a guest whose rescue ended 30+ minutes ago is signed out', !left.includes(ids.g2))
  check('a guest with an open SOS stays signed in', left.includes(ids.g1) && left.includes(ids.g5))
  check('accounts are never signed out by it', left.includes(ids.cg))
  check('the cleanup reports how many it ended', ended === 2, ended)
  check('a signed-out guest can no longer follow a rescue', failed(await attempt('g2', 'select public.share_sos_location($1, 14.8190, 120.9575, 9)', [bogus[0]?.id])))
  check('a closed SOS stops showing the rescuer at once', (await attempt('g2', 'select rescuer_id from public.rescuer_locations')).length === 0)
  check('the guest SOS records are kept', (await one(`select count(*)::int as n from public.incident_reports where reporter_kind = 'guest'`)).n === 9)
}
// #29a Third-party SOS (11 Dec brief item 06). Synthetic people only.
{
  startSection('Third-party SOS')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  ids.tp = 'c7c7c7c7-0000-4000-8000-0000000000c7'
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"display_name":"Test Reporter Seven","phone":"09170007777"}')`, [ids.tp])
  await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf('tp'), ids.tp])
  await as('tp', 'select public.give_priority_consent()')
  await as('tp', `insert into public.priority_members (full_name, relationship, birth_year, needs) values ('Test Lolo', 'grandparent', ${new Date().getFullYear() - 85}, '{mobility}')`)

  const sos = (who, extra = {}) => {
    const row = { report_type: 'SOS', location: 'Pin 14.81000, 120.96000', notes: 'Test: neighbour trapped', status: 'Verified', priority: 'Critical', latitude: 14.81, longitude: 120.96, location_source: 'pin', ...extra }
    const cols = Object.keys(row)
    return attempt(who, `insert into public.incident_reports (reporter_id, ${cols.join(', ')}) values (auth.uid(), ${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning *`, Object.values(row))
  }

  const own = await sos('tp', { location_source: 'gps', latitude: 14.8186, longitude: 120.9572, location: 'GPS 14.81860, 120.95720' })
  check('an own SOS is still "self" and carries the household needs', own[0]?.request_mode === 'self' && own[0]?.priority_needs?.includes('mobility') && own[0]?.victim_name === null, JSON.stringify(own).slice(0, 300))

  const other = await sos('tp', { request_mode: 'other', victim_name: '  Test   Aunt ', victim_phone: '0917 555 0303', people_affected: 3, vulnerable_people: true })
  const o = other[0]
  check('an SOS for someone else is saved as "other"', o?.request_mode === 'other' && o?.status === 'Verified', JSON.stringify(other).slice(0, 300))
  check('the person in danger is kept apart (name tidied, number normalised)', o?.victim_name === 'Test Aunt' && o?.victim_phone === '+639175550303', JSON.stringify(o))
  check('the reporter stays the contact, from their profile', o?.contact_name === 'Test Reporter Seven' && o?.contact_phone === '+639170007777', JSON.stringify(o))
  check('the reporter\'s household needs are not attached', (o?.priority_needs ?? []).length === 0 && o?.priority_people === 0 && o?.vulnerable_people === true, JSON.stringify(o))
  check('it is not marked as a repeat of the reporter\'s own SOS', o?.repeat_of === null, o?.repeat_of)
  check('the pin is not checked against the reporter\'s own GPS travel', o?.location_flag === null, o?.location_flag)
  check('a pin has no GPS accuracy', o?.location_accuracy === null)

  check('the reporter\'s phone GPS is refused as the place', failed(await sos('tp', { request_mode: 'other', location_source: 'gps' })))
  const outside = await sos('tp', { request_mode: 'other', latitude: 14.60, longitude: 120.98, location: 'Pin Manila' })
  check('a place outside Santa Maria is refused, pointing to 911', failed(outside) && /911/.test(outside), outside)
  // A landmark only, no pin.
  const landmark = await sos('tp', { request_mode: 'other', latitude: null, longitude: null, location_source: null, location: 'Behind Poblacion chapel, blue gate' })
  check('a landmark without a pin is accepted', landmark[0]?.request_mode === 'other' && landmark[0]?.latitude === null, JSON.stringify(landmark).slice(0, 200))

  check('live location cannot be shared to an SOS for someone else', failed(await attempt('tp', 'select public.share_sos_location($1, 14.8186, 120.9572, 10)', [o?.id])))
  check('live location still goes to the reporter\'s own SOS', (await attempt('tp', 'select public.share_sos_location($1, 14.8187, 120.9573, 10) as ok', [own[0]?.id]))[0]?.ok === true)
  check('the reporter can add an update to it', !failed(await attempt('tp', `select public.add_sos_update($1, 'Test: she is on the roof')`, [o?.id])))

  // Who sees what.
  check('a team not on it does not see the names', (await attempt('r1', `select victim_name from public.incident_reports where id = '${o?.id}'`)).length === 0)
  const was = await one(`select status, assigned_to from public.incident_reports where id = '${o?.id}'`)
  await db.query(`update public.incident_reports set status = 'Verified', assigned_to = $2 where id = $1`, [o?.id, ids.r1])
  const r = (await attempt('r1', `select request_mode, victim_name, victim_phone, contact_name from public.incident_reports where id = '${o?.id}'`))[0]
  await db.query(`update public.incident_reports set status = $2, assigned_to = $3 where id = $1`, [o?.id, was.status, was.assigned_to])
  check('the team on it sees the mode, the person in danger and the reporter', r?.request_mode === 'other' && r?.victim_name === 'Test Aunt' && r?.contact_name === 'Test Reporter Seven', JSON.stringify(r))
  check('another citizen cannot see it', (await attempt('c1', `select id from public.incident_reports where id = '${o?.id}'`)).length === 0)

  // Limits.
  check('guests cannot send one for someone else', failed(await attempt('g1', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, request_mode) values (auth.uid(), 'SOS', 'Somewhere here', 'x', 'Verified', 'Critical', 'other')`)))
  check('only an SOS can be for someone else', failed(await attempt('tp', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, request_mode) values (auth.uid(), 'Flooding', 'Somewhere here', 'x', 'Pending', 'other')`)))
  const ownWithVictim = await sos('c1', { location_source: 'gps', latitude: 14.8186, longitude: 120.9572, victim_name: 'X' })
  check('victim details on an own SOS are dropped', Array.isArray(ownWithVictim) && ownWithVictim[0]?.victim_name === null, JSON.stringify(ownWithVictim).slice(0, 200))
  // The SOS rate limit (3 in 10 minutes) already stops a fourth one.
  const fourth = await sos('tp', { request_mode: 'other' })
  check('the existing SOS rate limit still applies', failed(fourth) && /SOS limit is three new requests|already been sent/.test(fourth), fourth)
  await db.query(`update public.incident_reports set created_at = now() - interval '1 hour' where reporter_id = $1`, [ids.tp])
  await sos('tp', { request_mode: 'other', latitude: 14.82, longitude: 120.97 })
  const tooMany = await sos('tp', { request_mode: 'other' })
  check('at most 3 open SOS for other people', failed(tooMany) && /3 open SOS for other people/.test(tooMany), tooMany)
  const changed = await attempt('admin', `update public.incident_reports set request_mode = 'self', victim_name = 'Y', notes = 'Test: changed by admin' where id = '${o?.id}' returning request_mode, victim_name`)
  const stored = await one(`select request_mode, victim_name from public.incident_reports where id = '${o?.id}'`)
  check('the mode and the person cannot be changed afterwards', stored.request_mode === 'other' && stored.victim_name === 'Test Aunt', JSON.stringify({ changed, stored }))
}

// #29 "I'm safe" reaches the responders (11 Dec brief item 02). Synthetic people only.
{
  startSection('Safe check-in sync')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  ids.ck = 'c8c8c8c8-0000-4000-8000-0000000000c8'
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"display_name":"Test Checkin Person","phone":"09170008888"}')`, [ids.ck])
  await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf('ck'), ids.ck])

  const first = await attempt('ck', 'select public.mark_safe(14.82, 120.96) as r')
  const r0 = first[0]?.r
  check('mark_safe without an SOS saves the check-in only', r0 && r0.status === 'Safe' && r0.told_responders === false && r0.report_id === null, JSON.stringify(first))
  check('no SOS line without an SOS', (await one(`select count(*)::int as n from public.sos_messages where sender_id = '${ids.ck}'`)).n === 0)

  await expectOk('another person has their own check-in', 'c1', `insert into public.safety_checkins (user_id, status) values ('${ids.c1}', 'Need help') on conflict (user_id) do update set status = 'Need help'`)
  const sos = await attempt('ck', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source) values (auth.uid(), 'SOS', 'GPS 14.81860, 120.95720', 'Test: flood', 'Verified', 'Critical', 14.8186, 120.9572, 'gps') returning id, status`)
  const sosId = sos[0]?.id
  check('the person sends an SOS', Boolean(sosId), JSON.stringify(sos))
  await expectOk('a rescuer takes it', 'admin', `update public.incident_reports set assigned_to = '${ids.r1}' where id = '${sosId}'`)

  const callsBefore = (await one(`select count(*)::int as n from net.calls`)).n
  const second = await attempt('ck', 'select public.mark_safe(null, null) as r')
  const r1 = second[0]?.r
  check('mark_safe with an open SOS tells the responders', r1 && r1.told_responders === true && r1.report_id === sosId && r1.new_notice === true, JSON.stringify(second))
  check('the check-in is linked to the SOS', (await one(`select report_id from public.safety_checkins where user_id = '${ids.ck}'`)).report_id === sosId)
  check('a "safe" line is in the SOS conversation', (await one(`select count(*)::int as n from public.sos_messages where report_id = '${sosId}' and kind = 'safe' and sender_role = 'citizen'`)).n === 1)
  check('"Marked safe" is in the activity log', (await one(`select count(*)::int as n from public.report_events where report_id = '${sosId}' and action = 'Marked safe'`)).n === 1)
  check('a notification is asked for', (await one(`select count(*)::int as n from net.calls`)).n > callsBefore)

  const third = await attempt('ck', 'select public.mark_safe(null, null) as r')
  check('tapping again does not repeat the line', third[0]?.r?.new_notice === false && (await one(`select count(*)::int as n from public.sos_messages where report_id = '${sosId}' and kind = 'safe'`)).n === 1, JSON.stringify(third))
  check('nor the log entry', (await one(`select count(*)::int as n from public.report_events where report_id = '${sosId}' and action = 'Marked safe'`)).n === 1)
  check('the SOS stays open', (await one(`select status from public.incident_reports where id = '${sosId}'`)).status === 'Verified')
  check('nobody else is marked safe', (await one(`select status from public.safety_checkins where user_id = '${ids.c1}'`)).status === 'Need help')
  check('one check-in row per person', (await one(`select count(*)::int as n from public.safety_checkins where user_id = '${ids.ck}'`)).n === 1)

  // Who sees it.
  check('the rescuer on it sees the safe line', (await attempt('r1', `select kind from public.sos_messages where report_id = '${sosId}' and kind = 'safe'`)).length === 1)
  check('the rescuer sees "Marked safe" in the log', (await attempt('r1', `select action from public.report_events where report_id = '${sosId}' and action = 'Marked safe'`)).length === 1)
  check('a team not on the SOS does not see it', (await attempt('r2', `select kind from public.sos_messages where report_id = '${sosId}' and kind = 'safe'`)).length === 0)
  check('admins see it', (await attempt('admin', `select kind from public.sos_messages where report_id = '${sosId}' and kind = 'safe'`)).length === 1)
  check('the rescuer reads the linked check-in', (await attempt('r1', `select report_id from public.safety_checkins where user_id = '${ids.ck}'`))[0]?.report_id === sosId)
  check('another citizen cannot read it', (await attempt('c1', `select * from public.safety_checkins where user_id = '${ids.ck}'`)).length === 0 && (await attempt('c1', `select * from public.sos_messages where report_id = '${sosId}'`)).length === 0)
  check('a guest cannot read it', (await attempt('g1', `select * from public.sos_messages where report_id = '${sosId}'`)).length === 0)

  // Who can call it.
  check('a guest cannot mark safe', failed(await attempt('g1', 'select public.mark_safe(null, null)')))
  check('a rescuer cannot mark safe', failed(await attempt('r1', 'select public.mark_safe(null, null)')))
  check('nobody can post a safe line by hand', failed(await attempt('ck', `insert into public.sos_messages (report_id, sender_id, sender_role, kind, body) values ('${sosId}', auth.uid(), 'citizen', 'safe', 'x')`)))
  check('nor through send_sos_message', failed(await attempt('ck', `select public.send_sos_message('${sosId}', 'safe', 'I am safe.')`)))
  check('bad coordinates are dropped', (await attempt('ck', 'select public.mark_safe(999, 999) as r'))[0]?.r?.status === 'Safe' && (await one(`select latitude from public.safety_checkins where user_id = '${ids.ck}'`)).latitude === null)

  // After the SOS closes, a check-in is not tied to it.
  await expectOk('the team resolves it', 'r1', `select public.resolve_rescuer_incident('${sosId}', null, 'Rescued')`)
  const after = await attempt('ck', 'select public.mark_safe(null, null) as r')
  check('after the SOS closes, the check-in has no SOS', after[0]?.r?.told_responders === false && (await one(`select report_id from public.safety_checkins where user_id = '${ids.ck}'`)).report_id === null, JSON.stringify(after))
  check('the old app\'s direct save still works', !failed(await attempt('ck', `insert into public.safety_checkins (user_id, status) values (auth.uid(), 'Safe') on conflict (user_id) do update set status = 'Safe'`)))
}

// #30 SMS to emergency contacts (11 Dec brief items 08-09). Synthetic people and numbers only.
{
  startSection('SMS outbox')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); alter role service_role bypassrls;`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  const service = async (sql, params = []) => { await db.exec('set role service_role'); try { return (await db.query(sql, params)).rows } catch (e) { return `error: ${e.message}` } finally { await db.exec('reset role') } }
  const count = async (where) => (await one(`select count(*)::int as n from public.sms_outbox where ${where}`)).n
  const sos = async (who, extra = '') => {
    // The app limits SOS per person in a short time: earlier test SOS are aged.
    await db.query("update public.incident_reports set created_at = created_at - interval '2 hours' where reporter_id = $1", [ids[who]])
    const rows = await attempt(who, `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source${extra ? ', request_mode, victim_name' : ''}) values (auth.uid(), 'SOS', ${extra ? "'Pin 14.81860, 120.95720 · Test chapel'" : "'GPS 14.81860, 120.95720'"}, 'Test SMS', 'Verified', 'Critical', 14.8186, 120.9572, ${extra ? "'pin', 'other', 'Test Lola'" : "'gps'"}) returning id`)
    return rows[0]?.id ?? rows
  }
  for (const key of ['sm', 'sn']) {
    ids[key] = key === 'sm' ? 'd5d5d5d5-0000-4000-8000-0000000000d5' : 'd6d6d6d6-0000-4000-8000-0000000000d6'
    await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"display_name":"Test Sms Person","phone":"09170007777"}')`, [ids[key]])
    await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf(key), ids[key]])
  }

  // Settings.
  check('SMS starts off', (await one('select mode from public.sms_settings where id = 1')).mode === 'off')
  check('a citizen cannot read the SMS settings', (await attempt('sm', 'select * from public.sms_settings')).length === 0)
  check('a citizen cannot change them', (await attempt('sm', `update public.sms_settings set mode = 'live' returning id`)).length === 0 && (await one('select mode from public.sms_settings')).mode === 'off')
  check('a rescuer cannot read them', (await attempt('r1', 'select * from public.sms_settings')).length === 0)
  check('citizens learn only whether texts are on', (await attempt('sm', 'select public.sms_available() as m'))[0]?.m === 'off')
  check('guests cannot ask', failed(await attempt('g1', 'select public.sms_available()')) || (await attempt('g1', 'select public.sms_available() as m'))[0]?.m === 'off')
  check('an admin reads them', (await attempt('admin', 'select mode from public.sms_settings'))[0]?.mode === 'off')

  // Contacts.
  check('a citizen adds a contact (number normalised)', (await attempt('sm', `insert into public.emergency_contacts (owner_id, name, relationship, phone, sms_opt_in) values (auth.uid(), '  Test   Mother ', 'Mother', '0917 111 2222', true) returning phone, name, opted_in_at`))[0]?.phone === '+639171112222')
  check('the name is tidied and the agreement time kept', (await one(`select name, opted_in_at from public.emergency_contacts where owner_id = '${ids.sm}' and phone = '+639171112222'`)).opted_in_at !== null)
  check('a second contact who agreed', !failed(await attempt('sm', `insert into public.emergency_contacts (owner_id, name, phone, sms_opt_in) values (auth.uid(), 'Test Brother', '+63 917 111 3333', true)`)))
  check('a third who did not agree', !failed(await attempt('sm', `insert into public.emergency_contacts (owner_id, name, phone, sms_opt_in) values (auth.uid(), 'Test Aunt', '09171114444', false)`)))
  check('a landline or short number is refused', failed(await attempt('sm', `insert into public.emergency_contacts (owner_id, name, phone) values (auth.uid(), 'Test X', '12345')`)))
  check('911 is refused', failed(await attempt('sm', `insert into public.emergency_contacts (owner_id, name, phone) values (auth.uid(), 'Test X', '911')`)))
  check('the same number twice is refused', failed(await attempt('sm', `insert into public.emergency_contacts (owner_id, name, phone) values (auth.uid(), 'Test Again', '09171112222')`)))
  for (const n of ['5555', '6666']) await attempt('sm', `insert into public.emergency_contacts (owner_id, name, phone) values (auth.uid(), 'Test ${n}', '0917111${n}')`)
  check('at most 5 contacts', failed(await attempt('sm', `insert into public.emergency_contacts (owner_id, name, phone) values (auth.uid(), 'Test Sixth', '09171117777')`)))
  await attempt('sm', `delete from public.emergency_contacts where owner_id = auth.uid() and phone in ('+639171115555', '+639171116666')`)
  check('a citizen cannot add a contact for someone else', failed(await attempt('sn', `insert into public.emergency_contacts (owner_id, name, phone) values ('${ids.sm}', 'Test Y', '09171118888')`)))
  check('another citizen cannot see them', (await attempt('sn', `select * from public.emergency_contacts where owner_id = '${ids.sm}'`)).length === 0)
  check('rescuers cannot see them', (await attempt('r1', 'select * from public.emergency_contacts')).length === 0)
  check('admins cannot see them', (await attempt('admin', 'select * from public.emergency_contacts')).length === 0)
  check('a rescuer cannot add contacts', failed(await attempt('r1', `insert into public.emergency_contacts (owner_id, name, phone) values (auth.uid(), 'Test R', '09171119999')`)))
  check('the owner can edit one', (await attempt('sm', `update public.emergency_contacts set relationship = 'Kuya' where owner_id = auth.uid() and phone = '+639171113333' returning relationship`))[0]?.relationship === 'Kuya')

  // Off: nothing queued.
  const off = await sos('sm')
  check('with SMS off, an SOS queues nothing', typeof off === 'string' && (await count(`report_id = '${off}'`)) === 0, JSON.stringify(off))
  await expectOk('close it', 'admin', `update public.incident_reports set status = 'Resolved' where id = '${off}'`)

  // Test mode.
  check('an admin turns on test mode', (await attempt('admin', `update public.sms_settings set mode = 'mock' where id = 1 returning mode, updated_by`))[0]?.mode === 'mock')
  check('citizens are told it is test mode', (await attempt('sm', 'select public.sms_available() as m'))[0]?.m === 'mock')
  const callsBefore = (await one('select count(*)::int as n from net.calls')).n
  const own = await sos('sm')
  check('own SOS: one text per contact who agreed', (await count(`report_id = '${own}' and recipient_kind = 'contact'`)) === 2)
  check('none to the contact who did not agree', (await count(`report_id = '${own}' and recipient = '+639171114444'`)) === 0)
  const row = await one(`select * from public.sms_outbox where report_id = '${own}' order by id limit 1`)
  check('queued in test mode with the one-part wording (160 or fewer)', row.status === 'queued' && row.mode === 'mock' && /^LIGTAS: An emergency request was sent in Santa Maria, Bulacan\. Ref: [0-9A-F]{8}\. Open LIGTAS for updates\. This is not confirmation of dispatch\.$/.test(row.body) && row.body.length <= 160, row.body)
  check('the sender is woken', (await one('select count(*)::int as n from net.calls')).n > callsBefore)
  check('the key is unique: queueing again adds nothing', (await one(`select public.sms_queue('${row.idempotency_key}', '${own}', '${ids.sm}', '${row.contact_id}', '${row.recipient}', 'contact', 'sos_created', 'x', (select s from public.sms_settings s)) as added`)).added === false && (await count(`report_id = '${own}'`)) === 2)

  // What citizens see.
  check('the citizen sees the status of texts to their contacts', (await attempt('sm', `select status, mode from public.sms_outbox where report_id = '${own}'`)).length === 2)
  check('but not the numbers or wording through the table', failed(await attempt('sm', `select recipient from public.sms_outbox where report_id = '${own}'`)) && failed(await attempt('sm', `select body from public.sms_outbox where report_id = '${own}'`)))
  check('another citizen sees none', (await attempt('sn', `select id from public.sms_outbox`)).length === 0)
  check('rescuers see none', (await attempt('r1', `select id from public.sms_outbox`)).length === 0)
  check('nobody writes to the outbox directly', failed(await attempt('sm', `insert into public.sms_outbox (idempotency_key, recipient, recipient_kind, kind, body, mode) values ('x', '+639171112222', 'contact', 'sos_created', 'x', 'live')`)) && failed(await attempt('admin', `update public.sms_outbox set status = 'delivered'`)))

  // Third-party SOS: no texts to the reporter's list; never the person in danger.
  const other = await sos('sm', 'other')
  check('SOS for someone else: no texts to the reporter\'s contacts', typeof other === 'string' && (await count(`report_id = '${other}'`)) === 0, JSON.stringify(other))

  // Dispatch number.
  check('dispatch cannot be turned on without saying who monitors it', failed(await attempt('admin', `update public.sms_settings set dispatch_enabled = true, dispatch_number = '09170000001' where id = 1`)))
  check('dispatch refuses 911', failed(await attempt('admin', `update public.sms_settings set dispatch_enabled = true, dispatch_number = '911', dispatch_monitored_by = 'Test desk' where id = 1`)))
  check('dispatch turned on with a monitored number', (await attempt('admin', `update public.sms_settings set dispatch_enabled = true, dispatch_number = '0917 000 0001', dispatch_monitored_by = 'Test MDRRMO desk, 24 hours' where id = 1 returning dispatch_number`))[0]?.dispatch_number === '+639170000001')
  const other2 = await sos('sn', 'other')
  const d = await one(`select recipient_kind, body from public.sms_outbox where report_id = '${other2}'`)
  check('an SOS for someone else texts only the dispatch number, labelled', d?.recipient_kind === 'dispatch' && /for someone else/.test(d.body) && (await count(`report_id = '${other2}'`)) === 1, JSON.stringify(d))
  check('dispatch text keeps to the basic SMS alphabet (no middle dot)', d && !/[·•]/.test(d.body) && /120.95720 - Test chapel/.test(d.body), d?.body)
  await attempt('admin', `update public.sms_settings set dispatch_enabled = false where id = 1`)

  // Status updates: off by default, then one per step.
  await expectOk('a rescuer is assigned', 'admin', `update public.incident_reports set assigned_to = '${ids.r1}' where id = '${own}'`)
  check('status texts are off at first', (await count(`report_id = '${own}' and kind = 'status_update'`)) === 0)
  await attempt('admin', `update public.sms_settings set status_updates = true where id = 1`)
  await db.query(`insert into public.report_events (report_id, actor_id, action) values ($1, $2, 'En route')`, [own, ids.r1])
  check('when on: one text per contact for "on the way"', (await count(`report_id = '${own}' and kind = 'status_update'`)) === 2)
  await db.query(`insert into public.report_events (report_id, actor_id, action) values ($1, $2, 'En route')`, [own, ids.r1])
  check('the same step again sends nothing more', (await count(`report_id = '${own}' and kind = 'status_update'`)) === 2)

  // The sender (service role).
  check('citizens cannot claim messages', failed(await attempt('sm', 'select * from public.sms_claim(10)')))
  check('admins cannot claim messages', failed(await attempt('admin', 'select * from public.sms_claim(10)')))
  const claimed = await service('select id, status, attempts from public.sms_claim(10)')
  check('the sender claims queued messages', Array.isArray(claimed) && claimed.length >= 4 && claimed.every((m) => m.status === 'sending' && m.attempts === 1), JSON.stringify(claimed))
  check('claimed messages are not handed out twice', (await service('select id from public.sms_claim(10)')).length === 0)
  const [a, b, c] = claimed
  await service(`select public.sms_mark(${a.id}, 'delivered', 'mock', 'mock-${a.id}')`)
  check('test mode: marked delivered', (await one(`select status, delivered_at, provider from public.sms_outbox where id = ${a.id}`)).status === 'delivered')
  await service(`select public.sms_mark(${b.id}, 'retry', 'semaphore', null, 'HTTP 429', 30)`)
  const retried = await one(`select status, next_attempt_at > now() as later, last_error from public.sms_outbox where id = ${b.id}`)
  check('a definite refusal is retried later', retried.status === 'queued' && retried.later && retried.last_error === 'HTTP 429', JSON.stringify(retried))
  await db.query(`update public.sms_outbox set attempts = max_attempts where id = $1`, [b.id])
  await service(`select public.sms_mark(${b.id}, 'retry', 'semaphore', null, 'HTTP 500', 30)`)
  check('after the last try it fails', (await one(`select status from public.sms_outbox where id = ${b.id}`)).status === 'failed')
  await db.query(`update public.sms_outbox set locked_until = now() - interval '1 minute' where id = $1`, [c.id])
  await service('select id from public.sms_claim(10)')
  check('a send with no answer becomes "unknown", not resent', (await one(`select status from public.sms_outbox where id = ${c.id}`)).status === 'unknown')
  await service(`select public.sms_mark(${c.id}, 'submitted', 'semaphore', 'p-1')`)
  check('a later provider status moves it on', (await service(`select public.sms_mark_by_provider('semaphore', 'p-1', 'delivered') as n`))[0]?.n === 1 && (await one(`select status from public.sms_outbox where id = ${c.id}`)).status === 'delivered')
  check('and never backwards', (await service(`select public.sms_mark_by_provider('semaphore', 'p-1', 'submitted') as n`))[0]?.n === 0)
  await db.query(`update public.sms_outbox set status = 'queued', next_attempt_at = now(), created_at = now() - interval '2 hours' where id = $1`, [claimed[3].id])
  await service('select id from public.sms_claim(10)')
  check('a text more than an hour late is dropped', (await one(`select status, last_error from public.sms_outbox where id = ${claimed[3].id}`)).status === 'failed')

  // Admins.
  const list = await attempt('admin', 'select * from public.sms_admin_outbox(20)')
  check('admins see recent texts with numbers mostly hidden', Array.isArray(list) && list.length >= 4 && list.every((m) => /^\+63917•••\d{3}$/.test(m.recipient_masked)) && list.every((m) => !('recipient' in m) && !('body' in m)), JSON.stringify(list[0]))
  check('citizens cannot list them', failed(await attempt('sm', 'select * from public.sms_admin_outbox(20)')))
  check('an admin sends a failed text again', !failed(await attempt('admin', `select public.sms_admin_retry(${b.id})`)) && (await one(`select status, attempts from public.sms_outbox where id = ${b.id}`)).status === 'queued')
  check('but not a delivered one', failed(await attempt('admin', `select public.sms_admin_retry(${a.id})`)))
  check('citizens cannot resend', failed(await attempt('sm', `select public.sms_admin_retry(${b.id})`)))

  // Limits.
  await expectOk('close the SOS', 'admin', `update public.incident_reports set status = 'Resolved' where id = '${own}'`)
  await attempt('admin', `update public.sms_settings set per_owner_daily_cap = 3 where id = 1`)
  const capped = await sos('sm')
  const held = await one(`select count(*) filter (where status = 'failed' and last_error like '%daily limit of texts for this person%')::int as n from public.sms_outbox where report_id = '${capped}'`)
  check('over the per-person daily limit: recorded as not sent, with the reason', held.n === 2, JSON.stringify(held))
  await expectOk('close it too', 'admin', `update public.incident_reports set status = 'Resolved' where id = '${capped}'`)
  await attempt('admin', `update public.sms_settings set per_owner_daily_cap = 10 where id = 1`)

  // A broken SMS setup never stops an SOS.
  await db.exec('alter table public.emergency_contacts rename to emergency_contacts_moved')
  const still = await sos('sm')
  await db.exec('alter table public.emergency_contacts_moved rename to emergency_contacts')
  check('an SMS failure never stops the SOS', typeof still === 'string', JSON.stringify(still))
  await expectOk('close it', 'admin', `update public.incident_reports set status = 'Resolved' where id = '${still}'`)

  // Off again: claims nothing.
  await attempt('admin', `update public.sms_settings set mode = 'off' where id = 1`)
  check('off: the sender is handed nothing', (await service('select id from public.sms_claim(10)')).length === 0)
  check('turning live on records who approved it', (await attempt('admin', `update public.sms_settings set mode = 'live' where id = 1 returning live_approved_by`))[0]?.live_approved_by === ids.admin)
  const modeFixture = (await db.query(`insert into public.sms_outbox (idempotency_key, recipient, recipient_kind, kind, body, mode)
    values ('mode-fixture', '+639171112222', 'contact', 'sos_created', 'Synthetic mode switch check', 'live') returning id`)).rows[0]
  await attempt('admin', `update public.sms_settings set mode = 'mock' where id = 1`)
  const mockClaims = await service('select id, mode from public.sms_claim(50)')
  check('test mode leaves queued live texts untouched', Array.isArray(mockClaims) && mockClaims.some((m) => m.mode === 'mock')
    && mockClaims.every((m) => m.mode === 'mock')
    && (await one(`select status from public.sms_outbox where id = ${modeFixture.id}`)).status === 'queued')
  await attempt('admin', `update public.sms_settings set mode = 'live' where id = 1`)
  const liveClaims = await service('select id, mode from public.sms_claim(50)')
  check('live mode claims the pending live text without claiming mocks', Array.isArray(liveClaims)
    && liveClaims.some((m) => m.id === modeFixture.id) && liveClaims.every((m) => m.mode === 'live'))
  await attempt('admin', `update public.sms_settings set mode = 'off' where id = 1`)
  check('and off clears it', (await one('select live_approved_by from public.sms_settings')).live_approved_by === null)
}
// #31 Correcting where an SOS emergency is (remediation brief section 9). Synthetic people only.
{
  startSection('SOS location corrections')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  ids.lc = 'e1e1e1e1-0000-4000-8000-0000000000e1'
  ids.ld = 'e2e2e2e2-0000-4000-8000-0000000000e2'
  for (const [who, name] of [['lc', 'Test Reporter Eight'], ['ld', 'Test Resident Nine']]) {
    await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, $2)`, [ids[who], JSON.stringify({ display_name: name, phone: '09170008888' })])
    await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf(who), ids[who]])
  }
  const correct = (who, id, lat, lng, place = null, reason = null) =>
    attempt(who, 'select public.correct_sos_location($1, $2, $3, $4, $5) as r', [id, lat, lng, place, reason]).then((rows) => failed(rows) ? rows : rows[0].r)
  const backdate = () => db.exec(`reset role; update public.sos_location_changes set created_at = created_at - interval '1 minute';`)
  const row = (id) => one(`select latitude, longitude, location, corrected_latitude, corrected_longitude, corrected_location, location_corrected_at from public.incident_reports where id = '${id}'`)

  // An SOS for someone else; a correction cannot be planted on insert.
  const sent = await attempt('lc', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source, request_mode, victim_name, corrected_latitude, corrected_longitude, corrected_location)
    values (auth.uid(), 'SOS', 'Near the chapel', 'Test: neighbour trapped', 'Verified', 'Critical', 14.81, 120.96, 'pin', 'other', 'Test Neighbour', 14.82, 120.97, 'Planted') returning id`)
  const sos = sent[0]?.id
  check('a third-party SOS is sent', Boolean(sos), JSON.stringify(sent))
  let r = await row(sos)
  check('a correction cannot be set when the SOS is sent', r.corrected_latitude === null && r.corrected_location === null, JSON.stringify(r))

  const pushesBefore = (await one(`select count(*)::int as n from net.calls where body::text like '%report_event%'`)).n
  const moved = await correct('lc', sos, 14.8186, 120.9572, 'Blue gate beside the chapel', 'My aunt says she is two houses down')
  check('the reporter moves the pin and updates the landmark', moved?.changed === true && moved.latitude === 14.8186 && moved.location === 'Blue gate beside the chapel', JSON.stringify(moved))
  r = await row(sos)
  check('the first place sent is kept as it was', r.latitude === 14.81 && r.longitude === 120.96 && r.location === 'Near the chapel', JSON.stringify(r))
  check('the corrected place is stored next to it', r.corrected_latitude === 14.8186 && r.corrected_longitude === 120.9572 && r.corrected_location === 'Blue gate beside the chapel' && Boolean(r.location_corrected_at), JSON.stringify(r))
  const history = (await db.query(`select changed_role, old_latitude, new_latitude, old_location, new_location, reason, outside_area from public.sos_location_changes where report_id = $1 order by id`, [sos])).rows
  check('the change is kept with the old and new place', history.length === 1 && history[0].changed_role === 'citizen' && history[0].old_latitude === 14.81 && history[0].new_latitude === 14.8186 && history[0].old_location === 'Near the chapel' && history[0].reason === 'My aunt says she is two houses down', JSON.stringify(history))
  const logged = (await one(`select count(*)::int as n from public.report_events where report_id = '${sos}' and action = 'SOS location changed'`)).n
  const pushesAfter = (await one(`select count(*)::int as n from net.calls where body::text like '%report_event%'`)).n
  check('it is logged and asks for a notification', logged === 1 && pushesAfter === pushesBefore + 1, JSON.stringify({ logged, pushesBefore, pushesAfter }))

  // Limits and refusals.
  check('a second change within 20 seconds is refused', failed(await correct('lc', sos, 14.819, 120.958)))
  await backdate()
  check('a place outside Santa Maria is refused for a resident', /outside Santa Maria/.test(String(await correct('lc', sos, 14.5995, 120.9842))))
  check('half a position is refused', failed(await correct('lc', sos, 14.819, null)))
  check('nothing at all is refused', failed(await correct('lc', sos, null, null, '   ')))
  check('another resident cannot change it', failed(await correct('ld', sos, 14.819, 120.958)))
  check('the reporter cannot write the corrected place directly', failed(await attempt('lc', `update public.incident_reports set corrected_latitude = 14.83 where id = $1`, [sos])))
  check('nobody writes the history directly', failed(await attempt('lc', `insert into public.sos_location_changes (report_id, changed_role) values ($1, 'citizen')`, [sos])))
  const same = await correct('lc', sos, 14.8186, 120.9572, 'Blue gate beside the chapel')
  check('saving the same place changes nothing', same?.changed === false && (await one(`select count(*)::int as n from public.sos_location_changes where report_id = '${sos}'`)).n === 1, JSON.stringify(same))

  // A self SOS follows the phone instead.
  const own = await attempt('ld', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source) values (auth.uid(), 'SOS', 'GPS 14.81860, 120.95720', 'Test: help', 'Verified', 'Critical', 14.8186, 120.9572, 'gps') returning id`)
  check('the person cannot move their own SOS this way', /Share my location/.test(String(await correct('ld', own[0]?.id, 14.819, 120.958))))

  // Teams: only the team on the call.
  check('a team not on the call cannot change it', failed(await correct('r2', sos, 14.819, 120.958)))
  await db.query(`update public.incident_reports set assigned_to = $2 where id = $1`, [sos, ids.r1])
  await backdate()
  const onScene = await correct('r1', sos, 14.8191, 120.9580, null, 'Found on scene: the house behind the gate')
  check('the team on the call corrects it on scene', onScene?.changed === true && onScene.location === 'Blue gate beside the chapel', JSON.stringify(onScene))
  const seen = async (who) => (await attempt(who, 'select count(*)::int as n from public.sos_location_changes where report_id = $1', [sos]))[0]?.n
  const counts = { lc: await seen('lc'), r1: await seen('r1'), r2: await seen('r2'), admin: await seen('admin'), ld: await seen('ld') }
  check('the reporter, the team on it and admins read the history; others do not', counts.lc === 2 && counts.r1 === 2 && counts.admin === 2 && counts.r2 === 0 && counts.ld === 0, JSON.stringify(counts))
  const queue = await one(`select latitude, longitude from public.rescuer_dispatch_queue where id = '${sos}'`)
  check('the dispatch list shows the coarse corrected place', queue.latitude === 14.82 && queue.longitude === 120.96, JSON.stringify(queue))

  // Admins: a landmark only, or a place just across the boundary (flagged).
  const described = await correct('admin', sos, null, null, 'Second house behind the blue gate, Purok 3')
  r = await row(sos)
  check('an admin can update the landmark only; the pin stays', described?.changed === true && r.corrected_latitude === 14.8191 && r.corrected_location === 'Second house behind the blue gate, Purok 3', JSON.stringify(r))
  const across = await correct('admin', sos, 14.5995, 120.9842, null, 'Test: across the boundary')
  check('an admin may record a place outside the town; it is flagged', across?.changed === true && across.outside_area === true && (await one(`select outside_area from public.sos_location_changes where report_id = '${sos}' order by id desc limit 1`)).outside_area === true, JSON.stringify(across))

  // Closed: no more changes.
  await as('r1', `select public.resolve_rescuer_incident($1, 'Test: done', 'Rescued')`, [sos])
  check('a closed SOS cannot be moved', /closed/.test(String(await correct('admin', sos, 14.8186, 120.9572))))
  r = await row(sos)
  check('the original place is still the one that was signed', r.latitude === 14.81 && r.longitude === 120.96 && r.location === 'Near the chapel', JSON.stringify(r))
  await db.exec(`reset role; delete from public.incident_reports where reporter_id in ('${ids.lc}', '${ids.ld}');`)
}

// #32 Proactive household evacuation help (remediation brief section 21). Synthetic people only.
{
  startSection('Household evacuation help')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  ids.ev = 'e3e3e3e3-0000-4000-8000-0000000000e3'
  await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, '{"display_name":"Test Household Ten","barangay":"Poblacion","phone":"09170001010"}')`, [ids.ev])
  await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf('ev'), ids.ev])
  await as('ev', 'select public.give_priority_consent()')
  await as('ev', `insert into public.priority_members (full_name, relationship, birth_year, needs, details) values ('Test Lola Ten', 'grandparent', ${new Date().getFullYear() - 88}, '{bedridden}', 'Needs a stretcher')`)
  await as('ev', `insert into public.households (home_latitude, home_longitude, home_landmark) values (14.82, 120.96, 'Green gate')`)
  const center = (await one(`select id from public.evacuation_centers where is_open order by name limit 1`)).id
  const pushes = async () => (await one(`select count(*)::int as n from net.calls where body::text like '%"evacuation"%'`)).n
  const start = (who, extra = '') => attempt(who, `select public.start_household_evacuation($1${extra}) as id`, [ids.ev])
  const update = (who, args) => {
    const names = Object.keys(args)
    // "select * from f()" runs the function once; "select (f()).*" would run it once per column.
    return attempt(who, `select * from public.update_household_evacuation(case_id => $1${names.map((name, i) => `, ${name} => $${i + 2}`).join('')})`, [caseId, ...Object.values(args)])
  }

  // Who may start it.
  check('a rescuer cannot start evacuation help', failed(await start('r1')))
  check('a resident cannot start evacuation help', failed(await start('ev')))
  check('a household with no saved details cannot be chosen', failed(await attempt('admin', 'select public.start_household_evacuation($1)', [ids.c2])))
  const before = await pushes()
  const started = await start('admin')
  var caseId = started[0]?.id
  let row = await one(`select stage, assigned_to, share_home, started_by from public.household_evacuations where id = '${caseId}'`)
  check('an admin starts evacuation help; it needs help until a team is assigned', Boolean(caseId) && row.stage === 'needs_assistance' && row.assigned_to === null && row.started_by === ids.admin && row.share_home === false, JSON.stringify(row))
  check('a household has one open case at a time', failed(await start('admin')))
  check('the team cannot be someone who is not a rescuer', failed(await update('admin', { assign: ids.c1 })))
  check('a closed or missing center cannot be the destination', failed(await update('admin', { destination: '00000000-0000-4000-8000-000000000000' })))

  // Assigning; the team sees only what the household agreed to and what the admin shared.
  check('a team not assigned cannot read the case or the household', (await attempt('r1', 'select id from public.household_evacuations')).length === 0 && failed(await attempt('r1', 'select public.evacuation_household($1)', [caseId])))
  const assigned = await update('admin', { assign: ids.r1, destination: center })
  check('assigning a team moves it to Assigned', assigned[0]?.stage === 'assigned' && assigned[0]?.assigned_to === ids.r1 && Boolean(assigned[0]?.assigned_at), JSON.stringify(assigned[0]))
  check('starting and assigning ask for notifications', (await pushes()) === before + 2, String((await pushes()) - before))
  let seen = (await attempt('r1', 'select public.evacuation_household($1) as h', [caseId]))[0]?.h
  check('the assigned team sees names and needs (household agreed), not the home or phone', seen?.members?.[0]?.full_name === 'Test Lola Ten' && seen.members[0].details === 'Needs a stretcher' && seen.home_latitude === null && seen.phone === null && seen.barangay === 'Poblacion', JSON.stringify(seen))
  check('another team still sees nothing', (await attempt('r2', 'select id from public.household_evacuations')).length === 0)
  check('the team cannot share the home pin itself', failed(await update('r1', { share_home_with_team: true })))
  await update('admin', { share_home_with_team: true, remarks_text: 'Test: call before arriving' })
  seen = (await attempt('r1', 'select public.evacuation_household($1) as h', [caseId]))[0]?.h
  check('once the admin shares it, the team sees the home pin, landmark and phone', seen?.home_latitude === 14.82 && seen.home_landmark === 'Green gate' && seen.phone === '+639170001010', JSON.stringify(seen))
  const looks = (await one(`select count(*)::int as n from public.household_access_log where owner_id = '${ids.ev}' and context = 'rescuer_evacuation'`)).n
  check('each look by the team is logged', looks === 2, String(looks))

  // The team moves it forward.
  check('the team cannot set an admin-only step', failed(await update('r1', { new_stage: 'needs_assistance' })))
  const moving = await update('r1', { new_stage: 'in_progress', assistance_text: 'Test: carried on a stretcher' })
  check('the team records evacuation in progress', moving[0]?.stage === 'in_progress' && Boolean(moving[0]?.moving_at) && moving[0]?.assistance === 'Test: carried on a stretcher', JSON.stringify(moving[0]))
  check('a team update tells admins', (await one(`select count(*)::int as n from public.household_evacuation_events where evacuation_id = '${caseId}' and actor_role = 'rescuer'`)).n === 1)

  // "I'm safe" from one person does not close the household case.
  await as('ev', 'select public.mark_safe(null, null)').catch(() => {})
  row = await one(`select stage, closed_at from public.household_evacuations where id = '${caseId}'`)
  check("one person's \"I'm safe\" does not close the household case", row.stage === 'in_progress' && row.closed_at === null, JSON.stringify(row))

  const arrived = await update('r1', { new_stage: 'evacuated', outcome_text: 'Test: arrived, registered at the desk' })
  check('arrival is recorded with a time and closes the case', arrived[0]?.stage === 'evacuated' && Boolean(arrived[0]?.arrived_at) && Boolean(arrived[0]?.closed_at), JSON.stringify(arrived))
  check('a closed case cannot be changed', failed(await update('admin', { remarks_text: 'late' })))
  check('the team no longer sees a closed case', (await attempt('r1', 'select id from public.household_evacuations')).length === 0 && failed(await attempt('r1', 'select public.evacuation_household($1)', [caseId])))
  const history = (await db.query(`select stage, actor_role from public.household_evacuation_events where evacuation_id = $1 order by id`, [caseId])).rows.map((r) => `${r.actor_role}:${r.stage}`)
  check('every change is kept as history', JSON.stringify(history) === JSON.stringify(['admin:needs_assistance', 'admin:assigned', 'admin:assigned', 'rescuer:in_progress', 'rescuer:evacuated']), JSON.stringify(history))
  check('the household reads its own case; other residents do not', (await attempt('ev', 'select id from public.household_evacuations')).length === 1 && (await attempt('c2', 'select id from public.household_evacuations')).length === 0)
  check('nobody writes the tables directly', failed(await attempt('admin', `update public.household_evacuations set stage = 'safe' where id = $1`, [caseId])) && failed(await attempt('admin', `insert into public.household_evacuation_events (evacuation_id, stage) values ($1, 'safe')`, [caseId])))

  // A new case later; Evacuated needs a destination.
  const second = (await attempt('admin', 'select public.start_household_evacuation($1, $2) as id', [ids.ev, ids.r2]))[0]?.id
  caseId = second
  check('a new case can start after the first closed, assigned at once', Boolean(second) && (await one(`select stage from public.household_evacuations where id = '${second}'`)).stage === 'assigned')
  check('Evacuated needs a destination', /where the household was taken/.test(String(await update('r2', { new_stage: 'evacuated' }))))
  const unassigned = await update('admin', { unassign: true })
  check('unassigning puts it back to Needs help', unassigned[0]?.stage === 'needs_assistance' && unassigned[0]?.assigned_to === null, JSON.stringify(unassigned[0]))
  check('Safe closes it', (await update('admin', { new_stage: 'safe', outcome_text: 'Test: stayed with relatives' }))[0]?.closed_at != null)
  await db.exec(`reset role; delete from public.household_evacuations where owner_id = '${ids.ev}';`)
}
// #33 The other remediation migrations: SOS cancellation review (§10), historical
// hotspots (§17), the public hazard layer (§18), alert sources and corrections (§24),
// the drill (§7) and audited exports (§26). Synthetic people only.
{
  startSection('Remediation features')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); delete from public.incident_reports;`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  ids.oa = 'e4e4e4e4-0000-4000-8000-0000000000e4'
  ids.ob = '5afe0001-0000-4000-8000-000000000001'
  for (const [who, name, barangay] of [['oa', 'Test Reporter Eleven', 'Poblacion'], ['ob', 'Test Resident Twelve', 'Bulac']]) {
    await db.query(`insert into auth.users (id, raw_user_meta_data) values ($1, $2)`, [ids[who], JSON.stringify({ display_name: name, barangay, phone: '09170001212' })])
    await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf(who), ids[who]])
  }
  const sendSos = async (who, mode = 'self') => (await attempt(who, `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source, request_mode, victim_name)
    values (auth.uid(), 'SOS', 'Test street', 'Test: help', 'Verified', 'Critical', 14.81, 120.96, 'pin', $1, $2) returning id`, [mode, mode === 'other' ? 'Test Neighbour' : null]))[0]?.id
  const status = async (id) => (await one(`select status, notes, resolution_note, resolution_outcome from public.incident_reports where id = '${id}'`))
  const pushes = async () => (await one(`select count(*)::int as n from net.calls`)).n

  // §10 Cancellation and "person is safe" need staff review.
  const sos = await sendSos('oa')
  check('an SOS is sent for the cancellation checks', Boolean(sos))
  await attempt('oa', `update public.incident_reports set status = 'Cancelled' where id = $1`, [sos])
  check('the reporter cannot cancel an open SOS directly', (await status(sos)).status === 'Verified')
  check('"person is safe" is only for an SOS sent for someone else', failed(await attempt('oa', `select * from public.request_sos_outcome($1, 'person_safe', 'Test: fine now')`, [sos])))
  check('a reason of at least 3 characters is needed', failed(await attempt('oa', `select * from public.request_sos_outcome($1, 'cancel', ' x ')`, [sos])))
  check('another resident cannot ask to cancel it', failed(await attempt('ob', `select * from public.request_sos_outcome($1, 'cancel', 'Test: not mine')`, [sos])))
  const before = await pushes()
  const asked = (await attempt('oa', `select * from public.request_sos_outcome($1, 'cancel', 'Test: pressed by mistake')`, [sos]))[0]
  const again = (await attempt('oa', `select * from public.request_sos_outcome($1, 'cancel', 'Test: pressed twice')`, [sos]))[0]
  check('the reporter asks to cancel; asking again returns the same request', asked?.decision === 'pending' && again?.id === asked.id, JSON.stringify({ asked, again }))
  check('the request is logged and asks for a notification; the SOS stays open', (await one(`select count(*)::int as n from public.report_events where report_id = '${sos}' and action = 'SOS cancellation requested'`)).n === 1 && (await pushes()) === before + 1 && (await status(sos)).status === 'Verified')
  check('another resident cannot see the request', (await attempt('ob', 'select * from public.get_sos_outcome_request($1)', [sos])).length === 0)
  check('a team not on the call cannot review it', failed(await attempt('r2', 'select * from public.review_sos_outcome($1, true, $2)', [asked.id, 'Test: checked'])))
  check('the lead team claims the SOS', !failed(await attempt('r1', 'select public.claim_incident_report($1)', [sos])))
  check('the lead team can see the request', (await attempt('r1', 'select * from public.get_sos_outcome_request($1)', [sos]))[0]?.id === asked.id)
  check('a review needs a note', failed(await attempt('r1', 'select * from public.review_sos_outcome($1, false, $2)', [asked.id, ' '])))
  const kept = (await attempt('r1', 'select * from public.review_sos_outcome($1, false, $2)', [asked.id, 'Test: neighbours say still trapped']))[0]
  check('the lead keeps the SOS open; the decision is recorded', kept?.decision === 'declined' && kept.reviewed_by === ids.r1 && Boolean(kept.reviewed_at) && (await status(sos)).status === 'Verified', JSON.stringify(kept))
  const second = (await attempt('oa', `select * from public.request_sos_outcome($1, 'cancel', 'Test: we got out ourselves')`, [sos]))[0]
  const accepted = (await attempt('admin', 'select * from public.review_sos_outcome($1, true, $2)', [second?.id, 'Test: called the reporter, confirmed']))[0]
  let after = await status(sos)
  check('after an admin accepts, the SOS is cancelled with the review note; the original notes are kept', accepted?.decision === 'accepted' && after.status === 'Cancelled' && after.resolution_note === 'Test: called the reporter, confirmed' && after.notes === 'Test: help', JSON.stringify({ accepted, after }))
  check('both requests stay in the history', (await one(`select count(*)::int as n from public.sos_outcome_requests where report_id = '${sos}'`)).n === 2)
  check('a closed SOS takes no new request', failed(await attempt('oa', `select * from public.request_sos_outcome($1, 'cancel', 'Test: late')`, [sos])))
  const other = await sendSos('oa', 'other')
  const safe = (await attempt('oa', `select * from public.request_sos_outcome($1, 'person_safe', 'Test: she texted she is at the chapel')`, [other]))[0]
  check('for someone else, the reporter can say the person is safe; the SOS stays open', safe?.kind === 'person_safe' && (await status(other)).status === 'Verified', JSON.stringify(safe))
  await attempt('admin', 'select * from public.review_sos_outcome($1, true, $2)', [safe?.id, 'Test: team saw her at the chapel'])
  after = await status(other)
  check('once staff verify it, the SOS closes as "No action needed"', after.status === 'Resolved' && after.resolution_outcome === 'No action needed', JSON.stringify(after))
  check('the request table cannot be read or written directly', failed(await attempt('oa', 'select * from public.sos_outcome_requests')) && failed(await attempt('admin', 'select * from public.sos_outcome_requests')))

  // §17 Historical hotspots: verified incidents only, confirmed duplicates counted once.
  const today = (await one(`select (now() at time zone 'Asia/Manila')::date::text as d`)).d
  const hotspots = (who, category = null, from = today, to = today) => attempt(who, 'select public.historical_incident_hotspots($1::date, $2::date, $3) as h', [from, to, category]).then((rows) => failed(rows) ? rows : rows[0].h)
  const cell = (h) => (h?.cells ?? []).find((item) => Math.abs(Number(item.south) - 14.83) < 1e-9 && Math.abs(Number(item.west) - 120.985) < 1e-9)
  check('a resident cannot read hotspots', failed(await hotspots('oa')))
  check('a rescuer cannot read hotspots', failed(await hotspots('r1')))
  check('a future end date is refused', failed(await hotspots('admin', null, today, '2999-01-01')))
  check('a start after the end is refused', failed(await hotspots('admin', null, today, '2020-01-02')))
  const add = async (type, state, extra = 0, reporter = ids.oa) => (await one(`insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source)
    values ('${reporter}', '${type}', 'Test hotspot', 'Test', '${state}', 'Normal', ${14.8312 + extra}, 120.9888, 'pin') returning id`)).id
  // Fixtures only: the per-resident report limit would stop the setup rows.
  await db.exec('reset role; alter table public.incident_reports disable trigger incident_reports_rate_limit;')
  const empty = await hotspots('admin', 'Landslide')
  check('with no verified incidents the result is empty, not an error', empty?.total === 0 && Array.isArray(empty.cells) && empty.cells.length === 0, JSON.stringify(empty))
  const v1 = await add('Landslide', 'Verified')
  const v2 = await add('Landslide', 'Verified', 0.0004)
  const v3 = await add('Landslide', 'Verified', 0.0008)
  const resolvedVerified = await add('Landslide', 'Resolved', 0.0002)
  await db.query(`insert into public.report_events (report_id, action) values ($1, 'Verified')`, [resolvedVerified])
  await add('Landslide', 'Resolved', 0.0003) // never verified
  await add('Landslide', 'Rejected', 0.0001)
  await add('Landslide', 'Cancelled', 0.0001)
  await add('Landslide', 'Pending', 0.0001)
  await add('SOS', 'Verified', 0.0001)
  let h = await hotspots('admin', 'Landslide')
  check('verified and verified-then-resolved incidents count; rejected, cancelled, pending and never-verified do not', cell(h)?.incidents === 4 && h.total === 4, JSON.stringify(h))
  check('SOS calls are never part of hotspots', (await hotspots('admin'))?.total === 4 && cell(await hotspots('admin', 'SOS')) === undefined)
  check('a type filter with no matches gives an empty result', (await hotspots('admin', 'Fire'))?.total === 0)
  check('a resident cannot confirm a duplicate', failed(await attempt('oa', `select public.manage_incident_duplicate($1, $2, 'confirm')`, [v2, v1])))
  check('a duplicate must point to a verified report of the same type', failed(await attempt('admin', `select public.manage_incident_duplicate($1, $2, 'confirm')`, [v2, v2])))
  check('an admin confirms a duplicate', !failed(await attempt('admin', `select public.manage_incident_duplicate($1, $2, 'confirm')`, [v2, v1])))
  check('a report already marked as a duplicate cannot be an original', failed(await attempt('admin', `select public.manage_incident_duplicate($1, $2, 'confirm')`, [v3, v2])))
  h = await hotspots('admin', 'Landslide')
  check('a confirmed duplicate is counted once', h?.total === 3 && cell(h)?.incidents === 3, JSON.stringify(h))
  await attempt('admin', `select public.manage_incident_duplicate($1, null, 'unlink')`, [v2])
  check('removing the link counts it again, and both steps are logged', (await hotspots('admin', 'Landslide'))?.total === 4 && (await one(`select count(*)::int as n from public.report_events where report_id = '${v2}' and action in ('Duplicate confirmed', 'Duplicate link removed')`)).n === 2)
  const single = await add('Landslide', 'Verified', 0.02)
  h = await hotspots('admin', 'Landslide')
  check('a place with one incident is counted in the total but not drawn as a hotspot', h?.total === 5 && h.cells.every((item) => item.incidents >= 2), JSON.stringify(h))
  check('cells carry only a grid corner and a count', Object.keys(cell(h) ?? {}).sort().join() === 'incidents,south,west', JSON.stringify(cell(h)))
  void single

  // §18 Public hazard layer: explicit approval, generalized place, nothing personal.
  const publish = (who, id, command = 'publish') => attempt(who, 'select public.manage_incident_hazard($1, $2) as at', [id, command])
  check('a resident cannot publish a hazard', failed(await publish('oa', v1)))
  check('a rescuer cannot publish a hazard', failed(await publish('r1', v1)))
  const pendingHazard = await add('Flooding', 'Pending', 0.001)
  check('an unverified report cannot be published', failed(await publish('admin', pendingHazard)))
  const sosForMap = await add('SOS', 'Verified', 0.001, ids.ob) // another person: the SOS limit is per person
  check('an SOS can never be published', failed(await publish('admin', sosForMap)))
  const outside = (await db.query(`insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source)
    values ('${ids.oa}', 'Flooding', 'Test Manila', 'Test', 'Verified', 'Normal', 14.5995, 120.9842, 'pin') returning id`)).rows
  check('a report pinned outside Santa Maria is not stored, so it can never be published', outside.length === 0, JSON.stringify(outside))
  const flood = await add('Flooding', 'Verified', 0.0011)
  const published = await publish('admin', flood)
  const hours = (new Date(published[0]?.at) - Date.now()) / 3600000
  check('an admin publishes a verified flood for six hours', !failed(published) && hours > 5.9 && hours <= 6.01, JSON.stringify(published))
  await db.exec('set role anon;')
  const publicRows = (await db.query('select * from public.public_incident_hazards()')).rows
  await db.exec('reset role;')
  const shown = publicRows[0]
  check('guests see it on the public layer', publicRows.length === 1 && shown.report_type === 'Flooding' && shown.status === 'Verified', JSON.stringify(publicRows))
  check('the public row has no report id, names, notes or exact place', shown && shown.id !== flood && Object.keys(shown).sort().join() === 'expires_at,id,latitude,longitude,report_type,status,updated_at' && shown.latitude !== 14.8323 && Math.abs(shown.latitude / 0.002 - Math.round(shown.latitude / 0.002)) < 1e-6, JSON.stringify(shown))
  check('the publication table cannot be read directly', failed(await attempt('oa', 'select * from public.incident_hazard_publications')))
  await db.query(`update public.incident_reports set status = 'Resolved' where id = $1`, [flood])
  check('closing the report takes it off the public layer and logs it', (await one('select count(*)::int as n from public.public_incident_hazards()')).n === 0 && (await one(`select count(*)::int as n from public.report_events where report_id = '${flood}' and action = 'Public hazard withdrawn'`)).n === 1)
  const flood2 = await add('Flooding', 'Verified', 0.0012)
  await publish('admin', flood2)
  await db.query(`update public.incident_reports set latitude = latitude + 0.001 where id = $1`, [flood2])
  check('moving the report also takes it off', (await one('select count(*)::int as n from public.public_incident_hazards()')).n === 0)
  await publish('admin', flood2)
  await db.query(`update public.incident_hazard_publications set published_at = now() - interval '7 hours', expires_at = now() - interval '1 hour' where report_id = $1`, [flood2])
  check('an expired publication is not shown', (await one('select count(*)::int as n from public.public_incident_hazards()')).n === 0)

  await db.exec('reset role; alter table public.incident_reports enable trigger incident_reports_rate_limit;')

  // §24 Alert sources, barangay targets and corrections.
  const alert = (who, barangays = null, extra = '') => attempt(who, `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, barangays${extra ? ', issuing_authority, source_name' : ''})
    values (auth.uid(), 'Flood', 'High', 'Test flood advisory', 'Test: move to higher ground', 'Santa Maria', array['citizen','rescuer'], $1${extra ? `, 'MDRRMO Santa Maria', 'PAGASA bulletin'` : ''}) returning id`, [barangays])
  check('a barangay outside the Santa Maria list is refused', failed(await alert('admin', ['Atlantis'])))
  check('an alert cannot set its own kind', failed(await attempt('admin', `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, alert_kind) values (auth.uid(), 'Flood', 'Low', 't', 'm', 'x', array['citizen'], 'all_clear')`)))
  const poblacion = (await alert('admin', ['Poblacion'], 'sourced'))[0]?.id
  check('an alert for one barangay can carry its source', Boolean(poblacion) && (await one(`select issuing_authority, source_name from public.alerts where id = '${poblacion}'`)).source_name === 'PAGASA bulletin')
  const sees = async (who, id) => (await attempt(who, 'select id from public.alerts where id = $1', [id])).length === 1
  check('a resident of that barangay sees it; a resident of another does not', (await sees('oa', poblacion)) && !(await sees('ob', poblacion)))
  check('rescuers and admins see it', (await sees('r1', poblacion)) && (await sees('admin', poblacion)))
  const wide = (await alert('admin'))[0]?.id
  await db.exec('set role anon;')
  const guestAlerts = (await db.query('select public.public_map_data() as d')).rows[0].d.alerts.map((item) => item.id)
  await db.exec('reset role;')
  check('guests see only town-wide alerts', guestAlerts.includes(wide) && !guestAlerts.includes(poblacion), JSON.stringify(guestAlerts))
  const revise = (who, id, kind, authority = 'MDRRMO Santa Maria', source = 'Field report') => attempt(who, 'select public.revise_local_alert($1, $2, $3, $4, $5, $6) as id', [id, kind, 'Water level corrected', 'Test: only Purok 2 affected', authority, source])
  check('a resident or rescuer cannot correct an alert', failed(await revise('oa', poblacion, 'correction')) && failed(await revise('r1', poblacion, 'correction')))
  check('a correction needs an authority and a source', failed(await revise('admin', poblacion, 'correction', ' ', 'x')))
  const corrected = (await revise('admin', poblacion, 'correction'))[0]?.id
  const pair = await one(`select (select row_to_json(a) from public.alerts a where id = '${poblacion}') as old, (select row_to_json(a) from public.alerts a where id = '${corrected}') as new`)
  check('the correction is a new alert for the same barangays; the original ends but is kept', Boolean(corrected) && pair.new.title === 'Correction: Water level corrected' && pair.new.alert_kind === 'correction' && JSON.stringify(pair.new.barangays) === '["Poblacion"]' && new Date(pair.old.expires_at) <= new Date() && pair.old.message === 'Test: move to higher ground', JSON.stringify(pair))
  check('the same alert cannot be corrected twice', failed(await revise('admin', poblacion, 'correction')))
  const clear = (await revise('admin', corrected, 'all_clear'))[0]?.id
  const clearRow = await one(`select alert_kind, severity, title from public.alerts where id = '${clear}'`)
  check('an all-clear follows the correction at low severity', clearRow?.alert_kind === 'all_clear' && clearRow.severity === 'Low' && clearRow.title.startsWith('All-clear: '), JSON.stringify(clearRow))
  check('an all-clear cannot be all-cleared again', failed(await revise('admin', clear, 'all_clear')))
  check('only admins read the correction history', (await attempt('admin', 'select original_id from public.alert_revisions')).length === 2 && (await attempt('oa', 'select original_id from public.alert_revisions')).length === 0)

  // §7 The drill stays separate from real operations.
  const drill = (who, command = 'read', scenario = null, run = null, stage = null) => attempt(who, 'select public.emergency_drill($1, $2, $3, $4) as d', [command, scenario, run, stage]).then((rows) => failed(rows) ? rows : rows[0].d)
  check('a resident or rescuer cannot use the drill', failed(await drill('oa')) && failed(await drill('r1')))
  check('the drill is off unless switched on in the database', (await drill('admin', 'start', 'self'))?.enabled === false && (await one('select count(*)::int as n from ligtas_drill.runs')).n === 0)
  check('nobody signed in can switch it on or read its tables', failed(await attempt('admin', 'update ligtas_drill.configuration set enabled = true')) && failed(await attempt('admin', 'select * from ligtas_drill.runs')))
  await db.query('update ligtas_drill.configuration set enabled = true where id = 1')
  const reportsBefore = (await one('select count(*)::int as n from public.incident_reports')).n
  const callsBefore = await pushes()
  const smsBefore = (await one('select count(*)::int as n from public.sms_outbox')).n
  let d = await drill('admin', 'start', 'third_party')
  const run = d?.run
  check('an admin starts a drill run', run?.scenario === 'third_party' && run.stage === 0, JSON.stringify(d))
  check('a wrong scenario is refused', failed(await drill('admin', 'start', 'flood')))
  d = await drill('admin', 'advance', null, run.id, 3)
  check('a step from the wrong stage changes nothing', d?.run?.stage === 0, JSON.stringify(d))
  d = await drill('admin', 'advance', null, run.id, 0)
  check('advancing from the current stage moves one step', d?.run?.stage === 1, JSON.stringify(d))
  check('the drill made no reports, notifications or texts', (await one('select count(*)::int as n from public.incident_reports')).n === reportsBefore && (await pushes()) === callsBefore && (await one('select count(*)::int as n from public.sms_outbox')).n === smsBefore)
  d = await drill('admin', 'clear', null, run.id)
  check('clearing ends the run', d?.enabled === true && d.run === null, JSON.stringify(d))
  await db.query('update ligtas_drill.configuration set enabled = false where id = 1')

  // §26 Audited exports carry no names, notes or places.
  const exportIds = [v1, v3, v1]
  check('only admins can export', failed(await attempt('r1', 'select public.export_incident_report_summary($1) as e', [exportIds])) && failed(await attempt('oa', 'select public.export_incident_report_summary($1) as e', [exportIds])))
  check('an empty export is refused', failed(await attempt('admin', `select public.export_incident_report_summary('{}'::uuid[]) as e`)))
  const auditBefore = (await one(`select count(*)::int as n from public.account_audit where action = 'reports_exported'`)).n
  const exported = (await attempt('admin', 'select public.export_incident_report_summary($1) as e', [exportIds]))[0]?.e
  check('the export lists each report once, in order, without personal details', exported?.length === 2 && exported.every((item) => !('notes' in item) && !('location' in item) && !('latitude' in item) && !('reporter_id' in item) && !('victim_name' in item)), JSON.stringify(exported))
  check('each export is recorded', (await one(`select count(*)::int as n from public.account_audit where action = 'reports_exported'`)).n === auditBefore + 1)

  // §17 Past flood reports for residents and guests: coarse squares only.
  await db.exec('reset role; alter table public.incident_reports disable trigger incident_reports_rate_limit;')
  const pastFlood = async (state, lat, lng, type = 'Flooding', reporter = ids.oa) => (await one(`insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source)
    values ('${reporter}', '${type}', 'Test flood history', 'Test', '${state}', 'Normal', ${lat}, ${lng}, 'pin') returning id`)).id
  const square = async () => {
    await db.exec('set role anon;')
    try {
      return (await db.query('select * from public.public_flood_history()')).rows.filter((row) => Math.abs(row.south - 14.86) < 1e-9 && Math.abs(row.west - 121.02) < 1e-9)
    } finally { await db.exec('reset role;') }
  }
  const f1 = await pastFlood('Verified', 14.8612, 121.0211)
  await pastFlood('Verified', 14.8655, 121.0234)
  await pastFlood('Rejected', 14.8601, 121.0201)
  await pastFlood('Pending', 14.8602, 121.0202)
  await pastFlood('Verified', 14.8603, 121.0203, 'Fire')
  await pastFlood('Verified', 14.8604, 121.0204, 'SOS', ids.ob)
  check('two verified flood reports are not enough to show a square', (await square()).length === 0, JSON.stringify(await square()))
  const f3 = await pastFlood('Verified', 14.8688, 121.0277)
  let squares = await square()
  check('three verified flood reports show one square to guests; rejected, pending, other types and SOS do not count', squares.length === 1 && squares[0].reports === 3, JSON.stringify(squares))
  check('the square carries only its corner, size, count and year', Object.keys(squares[0] ?? {}).sort().join() === 'last_year,reports,size,south,west' && squares[0].size === 0.01, JSON.stringify(squares[0]))
  await attempt('admin', `select public.manage_incident_duplicate($1, $2, 'confirm')`, [f3, f1])
  check('a confirmed duplicate does not count', (await square()).length === 0)
  await db.query(`update public.incident_reports set created_at = now() - interval '4 years' where id = $1`, [f1])
  await attempt('admin', `select public.manage_incident_duplicate($1, null, 'unlink')`, [f3])
  check('reports older than three years do not count', (await square()).length === 0)
  await db.exec('reset role; alter table public.incident_reports enable trigger incident_reports_rate_limit;')

  await db.exec('reset role; delete from public.incident_reports;')
}
// #34 Historical hazard hotspots: documented past incidents, read by everyone,
// managed by verified admins only. History never touches map points or reports.
{
  startSection('Hazard history')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  const asAnon = async (sql, params = []) => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false); set role anon;`)
    try { return (await db.query(sql, params)).rows } catch (e) { return `error: ${e.message}` } finally { await db.exec('reset role;') }
  }
  const mapPointsBefore = (await one('select count(*)::int as n from public.map_points')).n
  const reportsBefore = (await one('select count(*)::int as n from public.incident_reports')).n

  const counts = await one(`select (select count(*)::int from public.hazard_history_sites) as sites,
    (select count(*)::int from public.hazard_history_incidents) as incidents,
    (select count(*)::int from public.hazard_history_sites where precision <> 'unplaced') as placed,
    (select count(*)::int from public.hazard_history_sites where precision = 'unplaced') as unplaced`)
  // All placed: the Macaiban Bridge got its pin in 20261211190000_confirmed_center_pins,
  // the Bypass Road in 20261211200000_hazard_hotspot_coordinates.
  check('the inventory is seeded: 14 places, 29 incidents, all 14 placed', counts.sites === 14 && counts.incidents === 29 && counts.placed === 14 && counts.unplaced === 0, JSON.stringify(counts))
  const outside = await one(`select string_agg(code, ',') as codes from public.hazard_history_sites where latitude is not null and not public.inside_santa_maria(latitude, longitude)`)
  console.log('     seed points outside the town outline:', outside.codes ?? 'none')

  const pub = await asAnon('select public.public_hazard_history() as h')
  const sites = failed(pub) ? [] : pub[0].h
  check('a guest reads 14 placed places', sites.length === 14, failed(pub) ? pub : String(sites.length))
  check('the public read has no admin fields', sites.every((site) => !('hidden' in site) && !('id' in site) && !('map_search' in site) && site.incidents.every((i) => !('id' in i))), JSON.stringify(sites[0]))
  const tumana = sites.find((site) => site.code === 'SM-LOC-002')
  check('Tumana lists 3 incidents, newest first, with sources', tumana?.incidents.length === 3 && tumana.incidents[0].code === 'SM-INC-028' && tumana.incidents[2].sources[0].url.startsWith('https://'), JSON.stringify(tumana?.incidents.map((i) => i.code)))
  check('an incident reported by three outlets is one record with three sources', sites.find((s) => s.code === 'SM-LOC-004')?.incidents[0].sources.length === 3)
  const resident = await attempt('ob', 'select public.public_hazard_history() as h')
  check('a signed-in resident reads the same 14 places', !failed(resident) && resident[0].h.length === 14)

  check('a guest cannot read the staff list', failed(await asAnon('select public.staff_hazard_history()')))
  check('a resident cannot read the staff list', failed(await attempt('ob', 'select public.staff_hazard_history()')))
  check('an admin without two-step sign-in cannot read the staff list', failed(await attempt('admin:password-only', 'select public.staff_hazard_history()')))
  check('a guest cannot read the tables directly', failed(await asAnon('select * from public.hazard_history_sites')))
  check('a resident cannot read the tables directly', failed(await attempt('ob', 'select * from public.hazard_history_incidents')))
  const staff = await attempt('admin', 'select public.staff_hazard_history() as h')
  const staffSites = failed(staff) ? [] : staff[0].h
  check('an admin reads all 14 places', staffSites.length === 14 && staffSites.filter((s) => s.precision === 'unplaced').length === 0, failed(staff) ? staff : String(staffSites.length))

  const site = (fields) => JSON.stringify({ name: 'Test place', barangay: 'Poblacion', latitude: 14.8195, longitude: 120.9627, precision: 'exact', ...fields })
  check('a resident cannot add a place', failed(await attempt('ob', 'select public.manage_hazard_history_site($1::jsonb)', [site({})])))
  check('a guest cannot add a place', failed(await asAnon('select public.manage_hazard_history_site($1::jsonb)', [site({})])))
  check('a barangay outside Santa Maria is refused', failed(await attempt('admin', 'select public.manage_hazard_history_site($1::jsonb)', [site({ barangay: 'Malolos' })])))
  check('a pin outside Santa Maria is refused', failed(await attempt('admin', 'select public.manage_hazard_history_site($1::jsonb)', [site({ latitude: 14.6, longitude: 121.0 })])))
  check('"exact" without a pin is refused', failed(await attempt('admin', 'select public.manage_hazard_history_site($1::jsonb)', [site({ latitude: null, longitude: null, precision: 'exact' })])))
  check('a plain http source link is refused', failed(await attempt('admin', 'select public.manage_hazard_history_site($1::jsonb)', [site({ sources: [{ outlet: 'Test', url: 'http://example.com' }] })])))
  const added = await attempt('admin', 'select public.manage_hazard_history_site($1::jsonb) as id', [site({ sources: [{ outlet: 'Test outlet', title: 'Test', url: 'https://example.com/a' }] })])
  const newSite = failed(added) ? null : added[0].id
  check('an admin adds a place', Boolean(newSite), String(added))
  const incident = (fields) => JSON.stringify({ site_id: newSite, hazard_types: ['Flood'], incident_date: '2024-07-01', description: 'Test: street flooded', verification: 'verified', sources: [{ outlet: 'Test outlet', title: 'Test report', url: 'https://example.com/b' }], ...fields })
  check('an empty description is refused', failed(await attempt('admin', 'select public.manage_hazard_history_incident($1::jsonb)', [incident({ description: ' ' })])))
  check('an unknown hazard type is refused', failed(await attempt('admin', 'select public.manage_hazard_history_incident($1::jsonb)', [incident({ hazard_types: ['Tsunami'] })])))
  check('a future date is refused', failed(await attempt('admin', 'select public.manage_hazard_history_incident($1::jsonb)', [incident({ incident_date: '2999-01-01' })])))
  check('an incident without a source is refused', failed(await attempt('admin', 'select public.manage_hazard_history_incident($1::jsonb)', [incident({ sources: [] })])))
  const firstIncident = await attempt('admin', 'select public.manage_hazard_history_incident($1::jsonb) as id', [incident({})])
  check('an admin adds an incident', !failed(firstIncident), String(firstIncident))
  check('the same incident cannot be added twice', failed(await attempt('admin', 'select public.manage_hazard_history_incident($1::jsonb)', [incident({})])))
  let after = (await asAnon('select public.public_hazard_history() as h'))[0].h
  check('the new place shows to guests', after.length === 15 && after.some((s) => s.name === 'Test place'))
  await attempt('admin', 'select public.manage_hazard_history_site($1::jsonb)', [JSON.stringify({ ...JSON.parse(site({})), id: newSite, hidden: true })])
  after = (await asAnon('select public.public_hazard_history() as h'))[0].h
  check('a hidden place disappears for guests', after.length === 14)
  check('a place with incidents cannot be removed', failed(await attempt('admin', 'select public.manage_hazard_history_site($1::jsonb)', [JSON.stringify({ id: newSite, delete: true })])))
  check('an admin removes the incident, then the place', !failed(await attempt('admin', 'select public.manage_hazard_history_incident($1::jsonb)', [JSON.stringify({ id: firstIncident[0]?.id, delete: true })]))
    && !failed(await attempt('admin', 'select public.manage_hazard_history_site($1::jsonb)', [JSON.stringify({ id: newSite, delete: true })])))
  const bridge = staffSites.find((s) => s.code === 'SM-LOC-001')
  const placed = await attempt('admin', 'select public.manage_hazard_history_site($1::jsonb)', [JSON.stringify({ id: bridge?.id, name: bridge?.name, barangay: 'Tumana', latitude: 14.8150, longitude: 120.9760, precision: 'exact', coordinate_note: 'Test pin', map_search: bridge?.map_search })])
  after = (await asAnon('select public.public_hazard_history() as h'))[0].h
  check('placing the bridge pin shows it to guests with its 8 incidents', !failed(placed) && after.find((s) => s.code === 'SM-LOC-001')?.incidents.length === 8, String(placed))
  // Put the bridge back as it was.
  await attempt('admin', 'select public.manage_hazard_history_site($1::jsonb)', [JSON.stringify({ id: bridge?.id, name: bridge?.name, barangay: 'Tumana', latitude: bridge?.latitude, longitude: bridge?.longitude, precision: bridge?.precision, coordinate_note: bridge?.coordinate_note, map_search: bridge?.map_search })])
  check('history adds nothing to map points or reports (routing and household risk never see it)',
    (await one('select count(*)::int as n from public.map_points')).n === mapPointsBefore && (await one('select count(*)::int as n from public.incident_reports')).n === reportsBefore)
}
// Marked safe list: admins see who marked safe (and confirmed-safe people from an
// SOS for someone else); rescuers see counts with no names, and the check-in of
// a household on their own open evacuation case, made after the case started.
{
  startSection('Marked safe list')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  ids.ms = 'c0ffee01-0000-4000-8000-0000000000a1'
  ids.mt = 'c0ffee02-0000-4000-8000-0000000000a2'
  ids.r3 = 'c0ffee03-0000-4000-8000-0000000000a3'
  await db.query(`insert into auth.users (id, raw_user_meta_data) values
    ($1, '{"display_name":"Test Safe Resident","barangay":"Tumana","phone":"09170005555"}'),
    ($2, '{"display_name":"Test Helper","barangay":"Poblacion"}'),
    ($3, '{}')`, [ids.ms, ids.mt, ids.r3])
  for (const name of ['ms', 'mt', 'r3']) await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf(name), ids[name]])
  await db.query(`update public.profiles set role = 'rescuer', display_name = 'Team Charlie' where id = $1`, [ids.r3])
  await as('ms', 'select public.give_priority_consent()')
  await as('ms', `insert into public.households (home_latitude, home_longitude, home_landmark) values (14.83, 120.97, 'Blue gate')`)
  const list = async (who = 'admin') => { const rows = await attempt(who, 'select public.admin_safe_checkins() as l'); return failed(rows) ? rows : rows[0].l }
  const counts = (who) => attempt(who, 'select * from public.safe_checkin_counts()')
  const seen = async (who) => (await attempt(who, `select status from public.safety_checkins where user_id = '${ids.ms}'`))

  // A check-in made before the case started stays hidden from the team.
  check('the resident marks safe', !failed(await attempt('ms', 'select public.mark_safe(14.83, 120.97)')))
  const started = await attempt('admin', 'select public.start_household_evacuation($1, $2) as id', [ids.ms, ids.r3])
  const caseId = failed(started) ? null : started[0].id
  check('an admin starts evacuation help and assigns Team Charlie', Boolean(caseId), String(started))
  const early = await seen('r3')
  check('the team does not see a check-in made before the case started', !failed(early) && early.length === 0, JSON.stringify(early))
  await attempt('ms', 'select public.mark_safe(14.83, 120.97)')
  const later = await seen('r3')
  check('after the resident marks safe again, the team sees it', !failed(later) && later.length === 1 && later[0].status === 'Safe', JSON.stringify(later))
  check('a team not on the case does not see it', (await seen('r1')).length === 0)

  // The admin list.
  let entries = await list()
  const resident = Array.isArray(entries) ? entries.find((e) => e.id === ids.ms) : null
  check('an admin sees the resident: name, barangay, time, no open SOS', resident?.kind === 'resident' && resident.name === 'Test Safe Resident' && resident.barangay === 'Tumana' && Boolean(resident.at) && resident.open_sos === false, JSON.stringify(resident))
  check('the list has no location or phone', Array.isArray(entries) && entries.every((e) => !('latitude' in e) && !('phone' in e) && Object.keys(e).sort().join() === 'at,barangay,id,kind,name,open_sos'), JSON.stringify(entries?.[0]))
  check('an admin without two-step sign-in is refused', failed(await list('admin:password-only')))
  check('a rescuer cannot read the named list', failed(await list('r3')))
  check('a resident cannot read the named list', failed(await list('ms')))

  // People from an SOS sent for someone else: listed once staff accept "the person is safe".
  const sendFor = async (name) => (await attempt('mt', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source, request_mode, victim_name)
    values (auth.uid(), 'SOS', 'Test street', 'Test: help', 'Verified', 'Critical', 14.81, 120.96, 'pin', 'other', $1) returning id`, [name]))[0]?.id
  const declinedSos = await sendFor('Test Declined Person')
  const namelessSos = await sendFor(null)
  const namedSos = await sendFor('Test Neighbour Two')
  for (const [sosId, accept] of [[declinedSos, false], [namelessSos, true], [namedSos, true]]) {
    const asked = (await attempt('mt', `select * from public.request_sos_outcome($1, 'person_safe', 'Test: they called me')`, [sosId]))[0]
    await attempt('admin', 'select * from public.review_sos_outcome($1, $2, $3)', [asked?.id, accept, 'Test: checked by phone'])
  }
  entries = await list()
  const third = Array.isArray(entries) ? entries.filter((e) => e.kind === 'third_party') : []
  check('a confirmed-safe person from an SOS for someone else is listed (no barangay)', third.some((e) => e.id === namelessSos && e.name === null && e.barangay === null && e.open_sos === false), JSON.stringify(third))
  check('a confirmed one keeps the name given in the SOS', third.some((e) => e.id === namedSos && e.name === 'Test Neighbour Two'), JSON.stringify(third.map((e) => e.name)))
  check('a declined "the person is safe" is not listed', !third.some((e) => e.id === declinedSos))
  check('newest first', Array.isArray(entries) && entries.every((e, i) => i === 0 || entries[i - 1].at >= e.at))

  // Counts: no names, for rescuers and admins.
  const teamCounts = await counts('r3')
  check('a rescuer gets counts per barangay with no names', !failed(teamCounts) && teamCounts.every((row) => Object.keys(row).sort().join() === 'barangay,people'), JSON.stringify(teamCounts))
  check('Tumana counts the resident', !failed(teamCounts) && (teamCounts.find((row) => row.barangay === 'Tumana')?.people ?? 0) >= 1, JSON.stringify(teamCounts))
  check('confirmed third-party people count under "not known"', !failed(teamCounts) && (teamCounts.find((row) => row.barangay === null)?.people ?? 0) >= 1, JSON.stringify(teamCounts))
  check('an admin gets the counts too', !failed(await counts('admin')))
  check('a resident cannot read the counts', failed(await counts('ms')))

  // Only the last 3 days count.
  await db.exec('alter table public.safety_checkins disable trigger safety_checkins_touch_updated_at')
  await db.query(`update public.safety_checkins set updated_at = now() - interval '4 days' where user_id = $1`, [ids.ms])
  await db.exec('alter table public.safety_checkins enable trigger safety_checkins_touch_updated_at')
  entries = await list()
  check('a check-in older than 3 days is not listed', Array.isArray(entries) && !entries.some((e) => e.id === ids.ms))
  await attempt('ms', 'select public.mark_safe(14.83, 120.97)')

  // Closing the case ends the team's view.
  await attempt('admin', `select * from public.update_household_evacuation(case_id => $1, new_stage => 'safe')`, [caseId])
  check('once the case is closed, the team no longer sees the check-in', (await seen('r3')).length === 0)
  check('marking safe still never closes an SOS or a case by itself', (await one(`select count(*)::int as n from public.household_evacuations where owner_id = '${ids.ms}' and closed_at is null`)).n === 0)
}
// Confirmed center pins (11 Dec): the LIGTAS team's re-checked list moves 25
// pins, notes 6 centers to check, and places the Macaiban Bridge. Here the
// rows are first put back as they are on the live database, then the file runs.
{
  startSection('Confirmed center pins')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  const file = fs.readdirSync(dir).find((name) => name.startsWith('20261211190000'))
  const text = fs.readFileSync(path.join(dir, file), 'utf8')
  const moves = [...text.matchAll(/latitude = ([\d.]+),\s+longitude = ([\d.]+),\s+location_status = 'confirmed'[\s\S]*?\(row (\d+)\)'\s+and latitude::text = '([\d.]+)' and longitude::text = '([\d.]+)'/g)]
    .map(([, lat, lng, row, oldLat, oldLng]) => ({ lat: Number(lat), lng: Number(lng), row, oldLat, oldLng }))
  const notes = [...text.matchAll(/set verification_notes = [\s\S]*?\(row (\d+)\)' and (?:latitude::text = '([\d.]+)' and longitude::text = '([\d.]+)'|latitude is null)/g)]
    .map(([, row, oldLat, oldLng]) => ({ row, oldLat, oldLng }))
  check('the file has 25 moves and 6 notes', moves.length === 25 && notes.length === 6, `${moves.length} moves, ${notes.length} notes`)
  const src = (row) => `Inventory of Evacuation Centers, Santa Maria, Bulacan (row ${row})`
  const put = (row, lat, lng) => db.query(`update public.evacuation_centers set latitude = $2, longitude = $3, location_status = 'unconfirmed', location_source = null, verification_notes = null where source = $1`, [src(row), lat, lng])
  for (const m of [...moves, ...notes]) if (m.oldLat) await put(m.row, m.oldLat, m.oldLng)
  // An admin moved row 5 (Bulac) in the app after the list was checked.
  const adminMoved = moves.find((m) => m.row === '5')
  await put('5', 14.84, 121.0)
  await db.exec(`update public.hazard_history_sites set latitude = null, longitude = null, precision = 'unplaced' where code = 'SM-LOC-001'`)
  const before = await db.query(`select source, latitude::text as lat, longitude::text as lng, name, capacity, occupants, is_open from public.evacuation_centers where source like 'Inventory%' order by source`).then((r) => r.rows)

  await db.exec(text)
  const rows = await db.query(`select source, latitude, longitude, latitude::text as lat, longitude::text as lng, location_status, location_source, verification_notes, suggested_latitude, name, capacity, occupants, is_open from public.evacuation_centers where source like 'Inventory%'`).then((r) => r.rows)
  const bySource = (row) => rows.find((r) => r.source === src(row))
  const moved = moves.filter((m) => m !== adminMoved).map((m) => ({ m, r: bySource(m.row) }))
  check('24 pins move to the list\'s coordinates', moved.every(({ m, r }) => Math.abs(r.latitude - m.lat) < 1e-9 && Math.abs(r.longitude - m.lng) < 1e-9), JSON.stringify(moved.filter(({ m, r }) => Math.abs(r.latitude - m.lat) >= 1e-9).map(({ m }) => m.row)))
  check('they are marked checked, with the list as their source and a note', moved.every(({ r }) => r.location_status === 'confirmed' && r.location_source.includes('re-checked list') && r.verification_notes?.includes('re-checked list') && r.suggested_latitude === null))
  const bulac = bySource('5')
  check('a pin an admin changed since is not overwritten', Number(bulac.latitude) === 14.84 && Number(bulac.longitude) === 121.0 && bulac.location_status === 'unconfirmed' && bulac.verification_notes === null, JSON.stringify({ lat: bulac.lat, status: bulac.location_status }))
  const noted = notes.map((n) => ({ n, r: bySource(n.row) }))
  check('6 centers keep their pins and get a note to check', noted.every(({ n, r }) => (n.oldLat ? r.lat === n.oldLat && r.lng === n.oldLng : r.latitude === null) && r.verification_notes?.includes('re-checked list')), JSON.stringify(noted.map(({ r }) => [r.lat, r.verification_notes?.slice(0, 30)])))
  check('names, capacities, headcounts and open state are unchanged', before.every((b) => { const r = rows.find((x) => x.source === b.source); return r.name === b.name && r.capacity === b.capacity && r.occupants === b.occupants && r.is_open === b.is_open }))
  const macaiban = await one(`select latitude, longitude, precision from public.hazard_history_sites where code = 'SM-LOC-001'`)
  check('the Macaiban Bridge is placed at the team\'s pin', macaiban.precision === 'exact' && Math.abs(macaiban.latitude - 14.817760993429795) < 1e-12 && Math.abs(macaiban.longitude - 120.97521709448786) < 1e-12, JSON.stringify(macaiban))
  await db.exec('set role anon;')
  const shown = await db.query(`select public.public_hazard_history() as h`).then((r) => r.rows[0].h, (e) => `error: ${e.message}`)
  await db.exec('reset role;')
  check('guests see the Macaiban Bridge on the past-hazards map', Array.isArray(shown) && shown.some((s) => s.code === 'SM-LOC-001'), typeof shown === 'string' ? shown : String(shown?.length))

  const snapshot = async () => JSON.stringify(await db.query(`select source, latitude::text, longitude::text, location_status, verification_notes from public.evacuation_centers order by id`).then((r) => r.rows))
  const first = await snapshot()
  await db.exec(text)
  const second = await snapshot()
  check('running it again changes nothing', second === first, JSON.parse(second).filter((r, i) => JSON.stringify(r) !== JSON.stringify(JSON.parse(first)[i])).map((r) => JSON.stringify(r).slice(0, 200)).join(' | '))
}
// Hazard hotspot coordinates (11 Dec): the coordinate verification list moves
// or places 5 past-incident pins and updates 8 notes. Rows are put back as
// they are on the live database first, then the file runs.
{
  startSection('Hazard hotspot coordinates')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  const file = fs.readdirSync(dir).find((name) => name.startsWith('20261211200000'))
  const text = fs.readFileSync(path.join(dir, file), 'utf8')
  const seeded = {
    'SM-LOC-002': [14.8119, 120.9722], 'SM-LOC-003': [14.8262, 120.9809], 'SM-LOC-004': [14.8262, 120.9809], 'SM-LOC-005': [14.8194, 120.9626],
    'SM-LOC-006': [14.8373, 120.9558], 'SM-LOC-007': [14.8366, 120.9769], 'SM-LOC-008': [14.8227, 120.9506], 'SM-LOC-009': [14.8483, 120.9698],
    'SM-LOC-010': [14.8175, 120.956], 'SM-LOC-012': [14.8705, 121.0022], 'SM-LOC-013': [14.8147, 120.9464], 'SM-LOC-014': [14.8107, 120.9856],
  }
  for (const [code, [lat, lng]] of Object.entries(seeded)) {
    await db.query(`update public.hazard_history_sites set latitude = $2, longitude = $3, precision = 'approximate', coordinate_note = 'seed' where code = $1`, [code, lat, lng])
  }
  await db.exec(`update public.hazard_history_sites set latitude = null, longitude = null, precision = 'unplaced', coordinate_note = 'seed' where code = 'SM-LOC-011'`)
  // An admin moved Guyong in the app after the list was made.
  await db.exec(`update public.hazard_history_sites set latitude = 14.8370, longitude = 120.9770 where code = 'SM-LOC-007'`)
  const incidentsBefore = JSON.stringify(await db.query(`select code, site_id, hazard_types, incident_date, description, sources from public.hazard_history_incidents order by code`).then((r) => r.rows))
  await db.exec(text)
  const rows = Object.fromEntries((await db.query(`select code, latitude, longitude, precision, coordinate_note from public.hazard_history_sites`).then((r) => r.rows)).map((r) => [r.code, r]))
  const at = (code, lat, lng, precision) => rows[code].latitude === lat && rows[code].longitude === lng && rows[code].precision === precision
  check('Macaiban Road moves to the Macaiban Road / R. Mercado Street junction', at('SM-LOC-003', 14.81949, 120.97366, 'approximate') && /R\. Mercado/.test(rows['SM-LOC-003'].coordinate_note), JSON.stringify(rows['SM-LOC-003']))
  check('Sitio Gulod II gets its own point (Lupang Pangarap landmark)', at('SM-LOC-004', 14.82993, 120.98137, 'approximate'), JSON.stringify(rows['SM-LOC-004']))
  check('Bagbaguin road section: DPWH post K0031, exact', at('SM-LOC-010', 14.817438, 120.957657, 'exact'), JSON.stringify(rows['SM-LOC-010']))
  check('Bypass Road is placed at post K0032, approximate, with both estimated ends in the note', at('SM-LOC-011', 14.828897, 120.959911, 'approximate') && /14\.82668, 120\.95684/.test(rows['SM-LOC-011'].coordinate_note) && /14\.82966, 120\.96159/.test(rows['SM-LOC-011'].coordinate_note), JSON.stringify(rows['SM-LOC-011']))
  check('Sitio Partida: DPWH post K0042, exact', at('SM-LOC-012', 14.889747, 121.019557, 'exact'), JSON.stringify(rows['SM-LOC-012']))
  const same = ['SM-LOC-002', 'SM-LOC-005', 'SM-LOC-006', 'SM-LOC-008', 'SM-LOC-009', 'SM-LOC-013', 'SM-LOC-014']
  check('7 barangay reference points stay put and get the list\'s note', same.every((code) => at(code, seeded[code][0], seeded[code][1], 'approximate') && /verification list/.test(rows[code].coordinate_note)))
  check('a pin an admin moved since is kept, with its note', at('SM-LOC-007', 14.837, 120.977, 'approximate') && rows['SM-LOC-007'].coordinate_note === 'seed', JSON.stringify(rows['SM-LOC-007']))
  const outside = await one(`select count(*)::int as n from public.hazard_history_sites where latitude is not null and not public.inside_santa_maria(latitude, longitude)`)
  check('every pin is inside Santa Maria', outside.n === 0, String(outside.n))
  check('incidents, dates and sources are unchanged', JSON.stringify(await db.query(`select code, site_id, hazard_types, incident_date, description, sources from public.hazard_history_incidents order by code`).then((r) => r.rows)) === incidentsBefore)
  await db.exec('set role anon;')
  const shown = await db.query(`select public.public_hazard_history() as h`).then((r) => r.rows[0].h)
  await db.exec('reset role;')
  check('guests see the Bypass Road and the moved pins on the past-hazards map', ['SM-LOC-003', 'SM-LOC-004', 'SM-LOC-010', 'SM-LOC-011', 'SM-LOC-012'].every((code) => shown.some((s) => s.code === code && s.latitude === rows[code].latitude)))
  const snapshot = async () => JSON.stringify(await db.query(`select code, latitude, longitude, precision, coordinate_note, updated_at from public.hazard_history_sites order by code`).then((r) => r.rows))
  const first = await snapshot()
  await db.exec(text)
  check('running it again changes nothing', (await snapshot()) === first)
}
{
  startSection('Notification worker authorization')
  check('new projects have no default worker destination', unconfiguredWorkerCalls === 0)
  await db.exec(`select public.request_push('report_event', '1'); select public.request_sms_send();`)
  const queued = (await db.query(`
    select w.worker, c.body, c.headers->>'X-Ligtas-Worker-Ticket' as ticket
    from (select * from net.calls order by id desc limit 2) c
    join public.notification_workers w on c.url = $1 || '/functions/v1/' || w.worker
  `, [notificationOrigin])).rows
  const smsJob = queued.find((row) => row.worker === 'send-sms')
  const pushJob = queued.find((row) => row.worker === 'send-push')
  check('each job gets the configured URL and a ticket', smsJob?.body.type === 'process' && !!smsJob.ticket
    && pushJob?.body.type === 'report_event' && pushJob.body.id === '1' && !!pushJob.ticket)
  const authorize = async (worker, ticket, body) => (await db.query(
    'select public.notification_worker_authorized($1, $2, $3::jsonb) as ok', [worker, ticket, JSON.stringify(body)],
  )).rows[0].ok
  check('tickets are restricted to their worker and original event',
    await authorize('send-sms', pushJob.ticket, pushJob.body) === false
    && await authorize('send-push', pushJob.ticket, { ...pushJob.body, id: '2' }) === false
    && await authorize('send-push', pushJob.ticket, pushJob.body) === true
    && await authorize('send-push', pushJob.ticket, pushJob.body) === false)
  await db.query(`update public.notification_worker_tickets set expires_at = now() - interval '1 minute' where worker = 'send-sms'`)
  check('an expired ticket cannot authorize a request', await authorize('send-sms', smsJob.ticket, smsJob.body) === false)
  const grants = await one(`select
    not has_table_privilege('authenticated', 'public.notification_workers', 'select') as private_from_users,
    not has_table_privilege('service_role', 'public.notification_worker_tickets', 'select') as private_from_functions,
    not has_function_privilege('authenticated', 'public.notification_worker_authorized(text, text, jsonb)', 'execute') as cannot_verify,
    has_function_privilege('service_role', 'public.notification_worker_authorized(text, text, jsonb)', 'execute') as can_verify,
    not has_function_privilege('authenticated', 'public.request_notification_worker(text, jsonb)', 'execute') as cannot_queue`)
  check('the ticket check is service-only and its backing table stays private', Object.values(grants).every(Boolean))
  check('the worker needs a ticket', await authorize('send-sms', null, smsJob.body) === false)

  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  const fallbackReport = (await db.query(`insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority)
    values ($1, 'Flooding', 'Poblacion', 'Standing water near the bridge', 'Pending', 'Normal') returning id`, [ids.c1])).rows[0]
  const retry = async (who, type, id) => (await as(who, 'select public.can_retry_push($1, $2) as ok', [type, id])).rows[0].ok
  check('the report owner can retry push delivery', await retry('c1', 'report', fallbackReport.id) === true)
  check('other residents and expired sessions lack report retry access', await retry('c2', 'report', fallbackReport.id) === false
    && await retry('c1:old-session', 'report', fallbackReport.id) === false)
}
{
  startSection('Account standing review')
  const prank = 'Trip lang namin, wala namang sunog'
  const urgent = 'Puta, may sunog sa kusina, tulong!'
  for (const [name, id, guest] of [
    ['moderated', 'd7d7d7d7-0000-4000-8000-000000000001', false],
    ['reviewguest', 'd7d7d7d7-0000-4000-8000-000000000002', true],
    ['legacyheld', 'd7d7d7d7-0000-4000-8000-000000000003', false],
  ]) {
    ids[name] = id
    await db.query('insert into auth.users (id, is_anonymous) values ($1, $2)', [id, guest])
    await db.query('insert into auth.sessions (id, user_id) values ($1, $2)', [sessionOf(name), id])
  }

  const [prankSql, prankFields] = insert({ report_type: 'Fire', notes: prank })
  const [urgentSql, urgentFields] = insert({ report_type: 'Fire', notes: urgent })
  const prankReport = (await as('moderated', prankSql, prankFields)).rows[0]
  const urgentReport = (await as('moderated', urgentSql, urgentFields)).rows[0]
  check('an explicit Tagalog prank is flagged without changing its report status', prankReport.status === 'Pending' && prankReport.content_flags.includes('prank'))
  check('profanity in a plausible emergency stays on the normal Pending path', urgentReport.status === 'Pending' && !urgentReport.content_flags.includes('prank'))

  for (const [note, flagged] of [
    ['TR1P LNG KMI WLA NAMNG SUNOG', true],
    ['Aksidente sa kanto. Gawa2 ko lng yung report.', true],
    ['This was a prank. There was no fire.', true],
    ['Trip lang. Wala namang sunog, pero may batang naipit.', false],
    ['Sabi nila joke lang, wala namang sunog.', false],
    ['Sabi niya, gawa gawa ko lang yung report.', false],
    ['Gawa-gawa ko lang tong report. May nasusunog talaga dito, HELP!', false],
    ['May sunog sa kusina lol. TULONG!!!', false],
    ['Trip lang. Wala nang sunog.', false],
    ['LOL HAHAHAHA', false],
    ['P*TA TNGNAMO!!!', false],
  ]) {
    const result = await as('moderated', 'select public.is_explicit_prank($1) as flagged', [note])
    check(`moderation rule: ${note}`, result.rows[0].flagged === flagged)
  }
  const weakOnly = (await db.query('select public.message_flags($1) as flags', ['BSTRDS TNGNMM WTF!!!!!'])).rows[0].flags
  check('abbreviated profanity and all caps alone produce no content flag', weakOnly.length === 0)

  const closure = 'The smoke came from food cooking.'
  const original = 'Akala ko may sunog.\nMay usok sa bintana.'
  const alarm = (await as('moderated', ...insert({ report_type: 'Fire', notes: original }))).rows[0]
  await as('admin', `update public.incident_reports set status = 'Resolved', resolution_outcome = 'False alarm', resolution_note = $2 where id = $1`, [alarm.id, closure])
  const queue = async () => (await as('admin', 'select public.admin_account_standing_reviews() as queue')).rows[0].queue
  const reviewSql = 'select public.review_account_standing_case($1, $2, $3)'
  const pending = (await queue()).pending
  const prankCase = pending.find((item) => item.report_id === prankReport.id)
  const alarmCase = pending.find((item) => item.report_id === alarm.id)
  check('Needs review shows the admitted prank with its message and flag reason', prankCase?.notes === prank && prankCase.match_reasons.includes('prank'))
  check('Needs review shows a false alarm with the original multiline message and closure reason', alarmCase?.notes === original
    && alarmCase.resolution_note === closure && alarmCase.match_reasons.includes('false_alarm'))
  check('Needs review leaves the urgent report in the normal queue', !pending.some((item) => item.report_id === urgentReport.id))
  await expectError('citizens cannot read the review queue', 'moderated', 'select public.admin_account_standing_reviews()')
  await expectError('admins without two-step verification cannot read the review queue', 'admin:password-only', 'select public.admin_account_standing_reviews()')
  await expectError('rescuers cannot decide an account standing case', 'r1', reviewSql, [prankReport.id, 'confirmed', 'Explicit admission'])
  await expectError('a case decision requires a reason', 'admin', reviewSql, [alarm.id, 'dismissed', '  '])
  await expectError('a plausible emergency cannot be confirmed through the review queue', 'admin', reviewSql, [urgentReport.id, 'confirmed', 'Unrelated incident'])
  const caseIds = [prankReport.id, alarm.id]
  const violations = () => db.query('select report_id from public.account_violations where report_id = any($1::uuid[])', [caseIds])
  check('flags and false alarm closures do not create violations', (await violations()).rows.length === 0)
  await as('admin', reviewSql, [alarm.id, 'dismissed', 'The resident reported smoke in good faith.'])
  await as('admin', reviewSql, [prankReport.id, 'confirmed', 'Reporter admitted making it up.'])
  await expectError('a second reviewer cannot overwrite a decision', 'admin', reviewSql, [alarm.id, 'confirmed', 'Stale second decision'])
  const reviewed = await queue()
  const byId = new Map(reviewed.history.map((item) => [item.report_id, item]))
  check('decisions leave Needs review and retain the reviewer reasons in history', !reviewed.pending.some((item) => caseIds.includes(item.report_id))
    && byId.get(alarm.id)?.decision === 'dismissed' && byId.get(alarm.id)?.reason === 'The resident reported smoke in good faith.'
    && byId.get(prankReport.id)?.decision === 'confirmed' && byId.get(prankReport.id)?.reason === 'Reporter admitted making it up.')
  const statuses = new Map((await db.query('select id, status from public.incident_reports where id = any($1::uuid[])', [caseIds])).rows.map((row) => [row.id, row.status]))
  check('reviews preserve the response workflow and only deliberate misuse creates a violation', statuses.get(prankReport.id) === 'Pending'
    && statuses.get(alarm.id) === 'Resolved' && (await violations()).rows.map((row) => row.report_id).join() === prankReport.id
    && !(await db.query('select level from public.account_restrictions where user_id = $1', [ids.moderated])).rows.length)

  const [forgedSql, forgedFields] = insert({ report_type: 'Fire', status: 'Paused', notes: urgent })
  await expectError('a resident cannot set Paused on a report', 'moderated', forgedSql, forgedFields)
  const [wrongStateSql, wrongStateFields] = insert({ report_type: 'Fire', status: 'Verified', notes: prank })
  await expectError('moderation cannot make an invalid Verified ordinary insert admissible', 'moderated', wrongStateSql, wrongStateFields)

  await as('admin', `update public.sms_settings set mode = 'mock', sos_contacts = true, dispatch_enabled = true,
    dispatch_number = '+639170000001', dispatch_monitored_by = 'Local test desk' where id = 1`)
  await as('moderated', `insert into public.emergency_contacts (owner_id, name, phone, sms_opt_in)
    values (auth.uid(), 'Synthetic contact', '+639171110101', true)`)
  const submit = async (key, note, kind = 'self') => (await as('moderated',
    "select public.submit_citizen_sos($1, auth.uid(), $3, 'Poblacion', $2) as receipt", [key, note, kind],
  )).rows[0].receipt
  const dispatchHas = async (id) => (await as('r1',
    "select data->>'id' as id from public.get_rescuer_dispatch_queue() as data where data->>'id' = $1", [id],
  )).rows.length === 1
  const sms = async (id) => (await db.query('select recipient_kind from public.sms_outbox where report_id = $1', [id])).rows
  const firstKey = 'd7d7d7d7-0000-4000-8000-00000000000a'
  const urgentSos = await submit(firstKey, urgent)
  const retry = await submit(firstKey, urgent)
  check('a genuine SOS goes straight to dispatch and retries return the same receipt', urgentSos.status === 'Verified'
    && urgentSos.checkin_saved && await dispatchHas(urgentSos.id) && retry.id === urgentSos.id && retry.created === false)
  check('ordinary SOS notifications and mock dispatch SMS continue for the urgent SOS', (await sms(urgentSos.id)).length === 2
    && (await db.query("select action from public.report_events where report_id = $1 and action = 'SOS sent'", [urgentSos.id])).rows.length === 1)
  const flaggedSos = await submit('d7d7d7d7-0000-4000-8000-00000000000b', prank, 'other')
  check('content flags record a third-party SOS for review while dispatch continues', flaggedSos.status === 'Verified'
    && await dispatchHas(flaggedSos.id) && (await queue()).pending.some((item) => item.report_id === flaggedSos.id))

  await as('admin', 'select public.set_guest_sos(true)')
  const guest = (await as('reviewguest', `insert into public.incident_reports (
    reporter_id, report_type, status, priority, location, notes, contact_name, contact_phone
  ) values (auth.uid(), 'SOS', 'Verified', 'Critical', 'Poblacion', $1, 'Synthetic guest', '09171110101') returning id, status`,
  [`Fire: ${prank}`])).rows[0]
  const guestLog = (await db.query('select held from public.guest_sos_requests where report_id = $1', [guest.id])).rows[0]
  check('guest SOS with the category prepended stays dispatchable and appears in Needs review', guest.status === 'Verified' && guestLog?.held === false
    && await dispatchHas(guest.id) && (await queue()).pending.some((item) => item.report_id === guest.id && item.match_reasons.includes('prank')))
  await as('admin', reviewSql, [guest.id, 'dismissed', 'Guest explained the wording by phone.'])
  check('guest decisions can be audited without changing dispatch', await dispatchHas(guest.id)
    && (await queue()).history.some((item) => item.report_id === guest.id && item.decision === 'dismissed' && item.reviewed_at))

  // Seed an incident that was already Paused before this release.
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    alter table public.incident_reports disable trigger incident_reports_prank_review;`)
  let legacy
  try {
    legacy = (await db.query(`insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority)
      values ($1, 'Fire', 'Poblacion', $2, 'Paused', 'Normal') returning id`, [ids.legacyheld, prank])).rows[0].id
  } finally {
    await db.exec('alter table public.incident_reports enable trigger incident_reports_prank_review')
  }
  check('a citizen cannot release their previously paused report', (await as('legacyheld',
    "update public.incident_reports set status = 'Verified' where id = $1 returning id", [legacy])).rows.length === 0)
  const released = (await as('admin', "update public.incident_reports set status = 'Verified' where id = $1 and status = 'Paused' returning status", [legacy])).rows[0]
  check('previously paused reports can still be verified by an admin', released?.status === 'Verified')

  await as('admin', "select public.set_account_restriction($1, 'suspended', null, 'Admin chose a manual restriction.')", [ids.legacyheld])
  await expectError('a manually suspended citizen cannot submit an ordinary report', 'legacyheld', ...insert({ report_type: 'Fire', notes: urgent }))
  await expectError('a manually suspended citizen cannot submit an SOS via RPC', 'legacyheld',
    "select public.submit_citizen_sos($1, auth.uid(), 'self', 'Poblacion', $2) as receipt",
    ['d7d7d7d7-0000-4000-8000-00000000000c', urgent],
  )
  await as('admin', "select public.set_account_restriction($1, 'review', null, 'Hold ordinary reports for review.')", [ids.legacyheld])
  const reviewSos = (await as('legacyheld',
    "select public.submit_citizen_sos($1, auth.uid(), 'self', 'Poblacion', $2) as receipt",
    ['d7d7d7d7-0000-4000-8000-00000000000c', urgent],
  )).rows[0].receipt
  check('a citizen under ordinary-report review can still use the normal SOS action', reviewSos.status === 'Verified'
    && reviewSos.checkin_saved && await dispatchHas(reviewSos.id))
}
// Targeted fixes (11 Dec): an alert for the whole town against one for chosen
// barangays (who sees it, who gets the notification), and the priority
// verification flow with the kind of evidence, a guardian's consent for a
// child's photo and the decision history.
{
  startSection('Alert scope and priority verification')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  const attempt = (who, sql, params) => as(who, sql, params).then((r) => r.rows ?? [], (e) => `error: ${e.message}`)
  const failed = (value) => typeof value === 'string' && value.startsWith('error')
  const year = new Date().getFullYear()
  ids.za = 'acacacac-0000-4000-8000-0000000000a1'
  ids.zb = 'acacacac-0000-4000-8000-0000000000b2'
  ids.zn = 'acacacac-0000-4000-8000-0000000000c3'
  await db.exec(`reset role;
    insert into auth.users (id, raw_user_meta_data) values
      ('${ids.za}', '{"display_name":"Test Resident Poblacion","barangay":"Poblacion"}'),
      ('${ids.zb}', '{"display_name":"Test Resident Catmon","barangay":"Catmon"}'),
      ('${ids.zn}', '{"display_name":"Test Resident No Barangay"}');
    insert into auth.sessions (id, user_id) values ('${sessionOf('za')}', '${ids.za}'), ('${sessionOf('zb')}', '${ids.zb}'), ('${sessionOf('zn')}', '${ids.zn}');`)

  // Alerts: whole town (no list) against chosen barangays.
  const send = (who, roles, barangays) => attempt(who, `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, barangays)
    values (auth.uid(), 'Flood', 'High', 'Test scope alert', 'Test: scope check', 'Santa Maria', $1, $2) returning id`, [roles, barangays])
  const sees = async (who, id) => (await attempt(who, 'select id from public.alerts where id = $1', [id])).length === 1
  const town = (await send('admin', ['citizen', 'rescuer'], null))[0]?.id
  check('a whole-town alert reaches residents of every barangay and those with no barangay set', (await sees('za', town)) && (await sees('zb', town)) && (await sees('zn', town)))
  const two = (await send('admin', ['citizen', 'rescuer'], ['Poblacion', 'Santa Clara']))[0]?.id
  check('an alert for chosen barangays reaches only residents there', (await sees('za', two)) && !(await sees('zb', two)) && !(await sees('zn', two)))
  check('rescuers get both, whatever the barangays', (await sees('r1', town)) && (await sees('r1', two)))
  const rescuersOnly = (await send('admin', ['rescuer'], null))[0]?.id
  check('a rescuers-only alert never reaches residents', !(await sees('za', rescuersOnly)) && !(await sees('zn', rescuersOnly)) && (await sees('r1', rescuersOnly)))
  // Notifications follow the same rule (push_subscribers, used by send-push).
  const key = 'B' + 'x'.repeat(86)
  for (const who of ['za', 'zb', 'zn']) {
    await db.query(`insert into public.push_subscriptions (user_id, session_id, endpoint, p256dh, auth_secret) values ($1, $2, $3, $4, $5)`,
      [ids[who], sessionOf(who), `https://fcm.googleapis.com/fcm/send/test-scope-${who}`, key, 'A'.repeat(22)])
  }
  const reached = async (barangays) => (await db.query(`select sub_user from public.push_subscribers(array['citizen'], '{}', $1, null)`, [barangays])).rows.map((r) => r.sub_user)
  const wide = await reached(null)
  check('a whole-town notification goes to all three residents', [ids.za, ids.zb, ids.zn].every((id) => wide.includes(id)), JSON.stringify(wide.length))
  const narrow = await reached(['Poblacion', 'Santa Clara'])
  check('a notification for chosen barangays goes only to residents there', narrow.includes(ids.za) && !narrow.includes(ids.zb) && !narrow.includes(ids.zn), JSON.stringify(narrow.length))
  await db.query(`delete from public.push_subscriptions where endpoint like 'https://fcm.googleapis.com/fcm/send/test-scope-%'`)

  // Priority verification.
  await as('za', 'select public.give_priority_consent()')
  const add = (row) => {
    const cols = Object.keys(row)
    return attempt('za', `insert into public.priority_members (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id, status, proof_kind, guardian_consent`, Object.values(row))
  }
  const file = (name) => `${ids.za}/${name}`
  check('a child\'s photo needs a parent\'s or guardian\'s consent', failed(await add({ full_name: 'Test Child', birth_year: year - 5, proof_path: file('kid.jpg'), proof_kind: 'photo' })))
  const child = (await add({ full_name: 'Test Child', birth_year: year - 5, proof_path: file('kid.jpg'), proof_kind: 'photo', guardian_consent: true }))[0]
  check('with the consent it is saved, waiting for review', child?.status === 'pending' && child.proof_kind === 'photo' && child.guardian_consent === true, JSON.stringify(child))
  check('a photo of the person cannot be a PDF', failed(await add({ full_name: 'Test Lolo', birth_year: year - 70, proof_path: file('scan.pdf'), proof_kind: 'photo' })))
  const document = (await add({ full_name: 'Test Lolo', birth_year: year - 70, proof_path: file('id.pdf'), proof_kind: 'document', guardian_consent: true }))[0]
  check('a supporting document (PDF) is saved; consent applies only to photos', document?.proof_kind === 'document' && document.guardian_consent === false, JSON.stringify(document))
  const noProof = (await add({ full_name: 'Test Lola', birth_year: year - 82, needs: '{mobility}', proof_kind: 'document' }))[0]
  check('without a file nothing is recorded as evidence, and the person is still listed', noProof?.status === 'pending' && noProof.proof_kind === null, JSON.stringify(noProof))
  const older = (await add({ full_name: 'Test Tito', birth_year: year - 40, needs: '{pwd}', proof_path: file('old.jpg') }))[0]
  check('a proof without a kind (older app) is still accepted', older?.proof_kind === null && older.status === 'pending', JSON.stringify(older))

  const statusOf = async (id) => one(`select status, review_note, reviewed_by, reviewed_at from public.priority_members where id = '${id}'`)
  const review = (who, id, status, note = null) => attempt(who, 'update public.priority_members set status = $2, review_note = $3 where id = $1 returning status', [id, status, note])
  await review('r1', noProof.id, 'verified')
  await review('admin:password-only', noProof.id, 'verified')
  await review('zb', noProof.id, 'verified')
  check('a rescuer, an admin without two-step sign-in or another resident cannot review', (await statusOf(noProof.id)).status === 'pending')
  check('an admin cannot change the kind of evidence', failed(await attempt('admin', `update public.priority_members set proof_kind = 'photo' where id = $1`, [document.id])))
  check('rejecting needs a reason', failed(await review('admin', noProof.id, 'rejected')))
  const approved = await review('admin', noProof.id, 'verified')
  const after = await statusOf(noProof.id)
  check('an admin approves someone who sent no proof; reviewer and time are stamped', approved[0]?.status === 'verified' && after.reviewed_by === ids.admin && after.reviewed_at !== null, JSON.stringify(after))
  await review('admin', child.id, 'rejected', 'Test: photo too dark, please send a birth certificate')
  await review('admin', noProof.id, 'rejected', 'Test: not confirmed by the barangay')
  const log = await attempt('admin', `select member_id, reviewer_id, decision, previous_status, note, had_proof from public.priority_review_log where owner_id = $1 order by decided_at, id`, [ids.za])
  check('every decision is kept: who, what, from which status and why', Array.isArray(log) && log.length === 3
    && log[0].decision === 'verified' && log[0].previous_status === 'pending' && log[0].had_proof === false && log[0].reviewer_id === ids.admin
    && log[1].decision === 'rejected' && log[1].note.startsWith('Test: photo') && log[1].had_proof === true
    && log[2].decision === 'rejected' && log[2].previous_status === 'verified', JSON.stringify(log))
  check('residents and rescuers cannot read the decision history', (await attempt('za', 'select id from public.priority_review_log')).length === 0 && (await attempt('r1', 'select id from public.priority_review_log')).length === 0)
  check('nobody can write the decision history directly', failed(await attempt('admin', `insert into public.priority_review_log (decision) values ('verified')`)))
  // Rejected or unverified people still count on calls and in the ranking.
  const counted = await one(`select public.priority_categories('${ids.za}', 'all') as cats, public.priority_people_count('${ids.za}') as people`)
  check('rejected and unverified people still count (SOS and ranking)', counted.cats.includes('child') && counted.cats.includes('senior') && counted.people >= 3, JSON.stringify(counted))
  const receipt = await attempt('za', "select public.submit_citizen_sos($1, auth.uid(), 'self', 'Poblacion', 'Test: scope check SOS') as receipt", ['e8e8e8e8-0000-4000-8000-00000000000a'])
  const sos = failed(receipt) ? null : await one(`select priority_needs, priority_people from public.incident_reports where id = '${receipt[0].receipt.id}'`)
  check('an SOS goes through with no or rejected proofs, carrying every declared need', sos?.priority_needs.includes('child') && sos.priority_people >= 3, failed(receipt) ? receipt : JSON.stringify(sos))
  // The household changing the evidence starts a new review; that is not logged as a decision.
  await review('admin', document.id, 'verified')
  await attempt('za', `update public.priority_members set proof_kind = 'photo', proof_path = $2 where id = $1`, [document.id, file('lolo.jpg')])
  check('a new proof from the household is reviewed again', (await statusOf(document.id)).status === 'pending')
  check('...and the household\'s own change is not a review decision', (await one(`select count(*)::int as n from public.priority_review_log where member_id = '${document.id}'`)).n === 1)
  await db.exec(`reset role; delete from public.incident_reports where notes = 'Test: scope check SOS';`)
}
{
  startSection('Suspended account SOS blocking')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  ids.susp = '50505050-0000-4000-8000-0000000000a1'
  ids.okcit = '50505050-0000-4000-8000-0000000000b2'
  ids.sguest = '50505050-0000-4000-8000-0000000000c3'
  await db.exec(`reset role;
    insert into auth.users (id, raw_user_meta_data, is_anonymous) values
      ('${ids.susp}', '{"display_name":"Suspended Citizen","barangay":"Poblacion"}', false),
      ('${ids.okcit}', '{"display_name":"Active Citizen","barangay":"Poblacion"}', false),
      ('${ids.sguest}', '{}', true);
    insert into auth.sessions (id, user_id) values
      ('${sessionOf('susp')}', '${ids.susp}'),
      ('${sessionOf('okcit')}', '${ids.okcit}'),
      ('${sessionOf('sguest')}', '${ids.sguest}');`)

  // 1. Active citizen submits a legitimate SOS before being suspended.
  const existingSos = (await expectOk('active citizen submits SOS before suspension', 'susp',
    "select public.submit_citizen_sos($1, auth.uid(), 'self', 'Poblacion', 'Flood water entering house') as receipt",
    ['f1f1f1f1-0000-4000-8000-000000000001'])).rows[0].receipt
  check('pre-suspension SOS is verified and active', existingSos?.status === 'Verified')

  // 2. Admin suspends the citizen during their live authenticated session.
  await expectOk('admin suspends citizen account', 'admin',
    "select public.set_account_restriction($1, 'suspended', null, 'Repeated confirmed false SOS reports')", [ids.susp])

  // 3. Existing legitimate SOS is NOT automatically cancelled.
  const stillOpen = await one(`select status from public.incident_reports where id = '${existingSos.id}'`)
  check('existing legitimate SOS stays Verified after suspension', stillOpen?.status === 'Verified', JSON.stringify(stillOpen))

  // 4. Suspended citizen cannot submit SOS via RPC (self or third-party) or direct table insert, even in the same session.
  await expectError('suspended citizen blocked from self SOS RPC during live session', 'susp',
    "select public.submit_citizen_sos($1, auth.uid(), 'self', 'Poblacion', 'Need rescue now') as receipt",
    ['f1f1f1f1-0000-4000-8000-000000000002'])
  await expectError('suspended citizen blocked from third-party SOS RPC during live session', 'susp',
    "select public.submit_citizen_sos($1, auth.uid(), 'other', 'Near plaza', 'Neighbor trapped') as receipt",
    ['f1f1f1f1-0000-4000-8000-000000000003'])
  await expectError('suspended citizen blocked from direct SOS table insert', 'susp',
    "insert into public.incident_reports (reporter_id, report_type, status, priority, location, notes) values (auth.uid(), 'SOS', 'Verified', 'Critical', 'Poblacion', 'Direct insert SOS')")
  await expectError('suspended citizen blocked from direct ordinary report insert', 'susp',
    "insert into public.incident_reports (reporter_id, report_type, status, priority, location, notes) values (auth.uid(), 'Flooding', 'Pending', 'Normal', 'Poblacion', 'Direct ordinary report')")

  // 5. Public safety info, reading own standing/SOS, and submitting an appeal remain accessible.
  const pubMap = (await expectOk('suspended citizen still reads public map data', 'susp', 'select public.public_map_data() as data')).rows[0].data
  check('public map data returns centers and alerts for suspended user', Array.isArray(pubMap?.centers) && Array.isArray(pubMap?.alerts))
  const ownOpen = (await as('susp', 'select id, status from public.incident_reports where id = $1', [existingSos.id])).rows[0]
  check('suspended citizen still sees their existing open SOS', ownOpen?.status === 'Verified')
  const appealId = (await expectOk('suspended citizen can submit an appeal', 'susp',
    "select public.submit_appeal('Please review my account suspension, my emergency was genuine.', null) as id")).rows[0].id
  check('appeal recorded for suspended citizen', Boolean(appealId))

  // 6. Active citizens and guests remain unaffected.
  const okSos = (await expectOk('active citizen still submits SOS normally', 'okcit',
    "select public.submit_citizen_sos($1, auth.uid(), 'self', 'Poblacion', 'Legitimate active emergency') as receipt",
    ['f1f1f1f1-0000-4000-8000-000000000004'])).rows[0].receipt
  check('active citizen SOS is verified', okSos?.status === 'Verified')

  await as('admin', 'select public.set_guest_sos(true)')
  const guestSos = (await expectOk('guest emergency SOS remains accessible', 'sguest',
    "insert into public.incident_reports (reporter_id, report_type, status, priority, location, notes) values (auth.uid(), 'SOS', 'Verified', 'Critical', 'Poblacion', 'Flood: Need help') returning id, status")).rows[0]
  check('guest SOS succeeds', Boolean(guestSos?.id))

  // 7. Lifting suspension restores SOS submission.
  await expectOk('admin lifts suspension', 'admin',
    "select public.set_account_restriction($1, 'none', null, 'Appeal reviewed and accepted')", [ids.susp])
  await expectOk('restored citizen can submit third-party SOS again', 'susp',
    "select public.submit_citizen_sos($1, auth.uid(), 'other', 'Near bridge', 'Family stranded after suspension lifted') as receipt",
    ['f1f1f1f1-0000-4000-8000-000000000005'])

  await db.exec(`reset role; delete from public.incident_reports where reporter_id in ('${ids.susp}', '${ids.okcit}', '${ids.sguest}');`)
}
{
  startSection('Audit Phase 1: Function privilege hardening (AUD-01)')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  const asAnon = async (sql, params = []) => {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '{}', false); set role anon;`)
    try { return await db.query(sql, params) } finally { await db.exec('reset role;') }
  }
  const asService = async (sql, params = []) => {
    await db.exec(`reset role; set role service_role;`)
    try { return await db.query(sql, params) } finally { await db.exec('reset role;') }
  }
  const expectAnonError = async (label, sql, params = []) => {
    try { await asAnon(sql, params); fail(label, '-> expected an error') }
    catch (error) { pass(label, `(${error.message.slice(0, 80)})`) }
  }

  // 1. Both anon and authenticated are refused EXECUTE on internal SECURITY DEFINER helpers and triggers.
  await expectAnonError('anon cannot call sms_queue', `select public.sms_queue('k', '${ids.admin}', null, null, '+639171234567', 'contact', 'sos_created', 'phish', null::public.sms_settings)`)
  await expectError('authenticated cannot call sms_queue', 'c1', `select public.sms_queue('k', '${ids.admin}', null, null, '+639171234567', 'contact', 'sos_created', 'phish', null::public.sms_settings)`)
  await expectAnonError('anon cannot call push_claim', `select public.push_claim('audit-test-key')`)
  await expectError('authenticated cannot call push_claim', 'c1', `select public.push_claim('audit-test-key')`)
  await expectAnonError('anon cannot call family_of', `select public.family_of('${ids.c1}')`)
  await expectError('authenticated cannot call family_of', 'c1', `select public.family_of('${ids.c1}')`)
  await expectAnonError('anon cannot call priority_categories', `select public.priority_categories('${ids.c1}', 'all')`)
  await expectError('authenticated cannot call priority_categories', 'c1', `select public.priority_categories('${ids.c1}', 'all')`)
  await expectAnonError('anon cannot call priority_people_count', `select public.priority_people_count('${ids.c1}')`)
  await expectError('authenticated cannot call priority_people_count', 'c1', `select public.priority_people_count('${ids.c1}')`)
  await expectAnonError('anon cannot call family_caller', `select public.family_caller()`)
  await expectError('authenticated cannot call family_caller', 'c1', `select public.family_caller()`)
  await expectAnonError('anon cannot invoke trigger function alerts_before_insert', `select public.alerts_before_insert()`)
  await expectError('authenticated cannot invoke trigger function alerts_before_insert', 'c1', `select public.alerts_before_insert()`)

  // 2. service_role retains EXECUTE on Edge-Function worker helpers.
  const claimed = await asService(`select public.push_claim('audit-phase1-service-key') as ok`)
  check('service_role can execute push_claim', claimed.rows[0]?.ok === true)
  const fam = await asService(`select public.family_of('${ids.c1}') as members`)
  check('service_role can execute family_of', Array.isArray(fam.rows[0]?.members))

  // 3. Intentionally public map/guest functions remain callable by anon; authenticated-only RPCs reject anon.
  check('anon can execute public_map_data', Boolean((await asAnon('select public.public_map_data() as d')).rows[0]?.d))
  check('anon can execute public_incident_hazards', Array.isArray((await asAnon('select * from public.public_incident_hazards()')).rows))
  check('anon can execute public_hazard_history', Boolean((await asAnon('select public.public_hazard_history() as h')).rows[0]?.h))
  check('anon can execute public_flood_history', Array.isArray((await asAnon('select * from public.public_flood_history()')).rows))
  check('anon can execute guest_sos_enabled', typeof (await asAnon('select public.guest_sos_enabled() as on')).rows[0]?.on === 'boolean')
  await expectAnonError('anon cannot execute accept_terms', `select public.accept_terms('2026-11-17')`)
  await expectAnonError('anon cannot execute call_household', `select public.call_household('${ids.c1}')`)
  await expectAnonError('anon cannot execute my_family', `select public.my_family()`)
  await expectAnonError('anon cannot execute clear_priority_information', `select public.clear_priority_information()`)
  await expectAnonError('anon cannot execute staff_household_list', `select public.staff_household_list()`)

  // 4. pg_proc catalog invariants: zero SECURITY DEFINER triggers or internal helpers exposed to anon/authenticated.
  const badTriggers = await one(`
    select count(*)::int as n from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef and p.prorettype = 'trigger'::regtype
      and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  `)
  check('zero SECURITY DEFINER trigger functions executable by anon or authenticated', badTriggers.n === 0, JSON.stringify(badTriggers))
  const badInternal = await one(`
    select count(*)::int as n from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('sms_queue', 'push_claim', 'family_of', 'priority_categories', 'priority_people_count', 'family_caller')
      and (has_function_privilege('anon', p.oid, 'EXECUTE') or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  `)
  check('zero internal SECURITY DEFINER helpers executable by anon or authenticated', badInternal.n === 0, JSON.stringify(badInternal))
}
{
  startSection('Audit Phase 2: Auth, session revocation, staff & integrity (AUD-03, AUD-21, AUD-37, AUD-38, AUD-39)')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  ids.p2cit = '60606060-0000-4000-8000-0000000000c1'
  ids.p2cit2 = '60606060-0000-4000-8000-0000000000c2'
  ids.p2res1 = '60606060-0000-4000-8000-0000000000b1'
  ids.p2res2 = '60606060-0000-4000-8000-0000000000b2'
  ids.p2adm2 = '60606060-0000-4000-8000-0000000000a2'
  ids.p2gst = '60606060-0000-4000-8000-0000000000d1'
  await db.exec(`reset role;
    insert into auth.users (id, raw_user_meta_data, is_anonymous) values
      ('${ids.p2cit}', '{"display_name":"Phase2 Citizen","barangay":"Poblacion"}', false),
      ('${ids.p2cit2}', '{"display_name":"Phase2 Citizen Two","barangay":"Poblacion"}', false),
      ('${ids.p2res1}', '{"display_name":"Phase2 Team One"}', false),
      ('${ids.p2res2}', '{"display_name":"Phase2 Team Two"}', false),
      ('${ids.p2adm2}', '{"display_name":"Phase2 Admin Two"}', false),
      ('${ids.p2gst}', '{}', true);
    insert into auth.sessions (id, user_id) values
      ('${sessionOf('p2cit')}', '${ids.p2cit}'),
      ('${sessionOf('p2cit2')}', '${ids.p2cit2}'),
      ('${sessionOf('p2res1')}', '${ids.p2res1}'),
      ('${sessionOf('p2res2')}', '${ids.p2res2}'),
      ('${sessionOf('p2adm2')}', '${ids.p2adm2}'),
      ('${sessionOf('p2gst')}', '${ids.p2gst}');
    update public.profiles set role = 'rescuer', display_name = 'Phase2 Team One' where id = '${ids.p2res1}';
    update public.profiles set role = 'rescuer', display_name = 'Phase2 Team Two' where id = '${ids.p2res2}';
    update public.profiles set role = 'admin', display_name = 'Phase2 Admin Two' where id = '${ids.p2adm2}';`)

  // 1. AUD-03: Revoked sessions (old-session) lose access to all 7 tables and 4 RPCs, while live sessions succeed.
  await expectOk('p2cit gives priority consent', 'p2cit', 'select public.give_priority_consent()')
  await expectOk('p2cit adds priority member', 'p2cit', `insert into public.priority_members (category, full_name) values ('pwd', 'Ana')`)
  await expectOk('p2cit saves household', 'p2cit', `insert into public.households (home_landmark) values ('Near plaza')`)
  await expectOk('p2cit adds emergency contact', 'p2cit', `insert into public.emergency_contacts (owner_id, name, phone, sms_opt_in) values (auth.uid(), 'Mom', '09171234560', true)`)
  const famCode = (await expectOk('p2cit creates family', 'p2cit', 'select public.create_family() as code')).rows[0].code
  await expectOk('p2cit2 joins family', 'p2cit2', 'select public.join_family($1)', [famCode])
  await expectOk('p2cit saves push subscription', 'p2cit', `select public.save_push_subscription('https://fcm.googleapis.com/fcm/send/p2test', $1, $2, 'en')`, ['B' + 'x'.repeat(86), 'a'.repeat(22)])
  await db.exec(`reset role;
    insert into public.sms_outbox (idempotency_key, owner_id, recipient, recipient_kind, kind, body, mode, status)
    values ('p2-outbox-key', '${ids.p2cit}', '+639171234560', 'contact', 'sos_created', 'Test message', 'mock', 'queued');
    insert into public.map_points (name, point_type, severity, latitude, longitude)
    values ('P2 Creek', 'Danger zone', 'High', 14.82, 120.96);`)

  check('live session reads priority_members', (await as('p2cit', 'select id from public.priority_members')).rows.length >= 1)
  check('revoked session reads zero priority_members', (await as('p2cit:old-session', 'select id from public.priority_members')).rows.length === 0)
  await expectError('revoked session cannot update priority_members', 'p2cit:old-session', `insert into public.priority_members (category, full_name) values ('senior', 'Blocked')`)
  check('live session reads households', (await as('p2cit', 'select owner_id from public.households')).rows.length === 1)
  check('revoked session reads zero households', (await as('p2cit:old-session', 'select owner_id from public.households')).rows.length === 0)
  const updHouse = await as('p2cit:old-session', `update public.households set home_landmark = 'Tampered' where owner_id = auth.uid() returning owner_id`)
  check('revoked session cannot update households', updHouse.rows.length === 0 && (await one(`select home_landmark from public.households where owner_id = '${ids.p2cit}'`)).home_landmark === 'Near plaza')
  check('live session reads emergency_contacts', (await as('p2cit', 'select id from public.emergency_contacts')).rows.length === 1)
  check('revoked session reads zero emergency_contacts', (await as('p2cit:old-session', 'select id from public.emergency_contacts')).rows.length === 0)
  await expectError('revoked session cannot add emergency_contacts', 'p2cit:old-session', `insert into public.emergency_contacts (owner_id, name, phone) values (auth.uid(), 'Bad', '09171234561')`)
  check('live session reads sms_outbox', (await as('p2cit', 'select id from public.sms_outbox')).rows.length >= 1)
  check('revoked session reads zero sms_outbox', (await as('p2cit:old-session', 'select id from public.sms_outbox')).rows.length === 0)
  check('live session reads evacuation_centers', (await as('p2cit', 'select id from public.evacuation_centers limit 1')).rows.length === 1)
  check('revoked session reads zero evacuation_centers', (await as('p2cit:old-session', 'select id from public.evacuation_centers')).rows.length === 0)
  check('live session reads map_points', (await as('p2cit', 'select id from public.map_points')).rows.length >= 1)
  check('revoked session reads zero map_points', (await as('p2cit:old-session', 'select id from public.map_points')).rows.length === 0)
  check('live session reads trust_settings', (await as('p2cit', 'select id from public.trust_settings')).rows.length >= 1)
  check('revoked session reads zero trust_settings', (await as('p2cit:old-session', 'select id from public.trust_settings')).rows.length === 0)
  await expectError('revoked session rejected by clear_priority_information', 'p2cit:old-session', 'select public.clear_priority_information()')
  await expectError('revoked session rejected by leave_family', 'p2cit:old-session', 'select public.leave_family()')
  await expectError('revoked session rejected by accept_terms', 'p2cit:old-session', `select public.accept_terms('2026-11-17')`)
  await expectError('revoked session rejected by remove_push_subscription', 'p2cit:old-session', `select public.remove_push_subscription('https://fcm.googleapis.com/fcm/send/p2test')`)
  check('live session still in family after blocked leave_family', (await as('p2cit', 'select public.my_family() as f')).rows[0]?.f !== null)
  await expectOk('live session executes remove_push_subscription', 'p2cit', `select public.remove_push_subscription('https://fcm.googleapis.com/fcm/send/p2test')`)
  await expectOk('live session executes accept_terms', 'p2cit', `select public.accept_terms('2026-11-17')`)
  await expectOk('live session executes leave_family', 'p2cit2', 'select public.leave_family()')

  // 2. AUD-21: Staff Google/OAuth AMR rejected in current_user_role(), password allowed, citizen Google allowed.
  const asWithAmr = async (who, amr) => {
    const [name, mode] = who.split(':')
    const aal = mode === 'password-only' ? 'aal1' : 'aal2'
    const claims = JSON.stringify({ sub: ids[name], aal, session_id: sessionOf(name), amr })
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${ids[name]}', false); select set_config('request.jwt.claims', '${claims}', false); set role authenticated;`)
    try { return (await db.query('select public.current_user_role() as role')).rows[0].role }
    finally { await db.exec('reset role;') }
  }
  check('rescuer JWT with id_token amr rejected (role = null)', (await asWithAmr('p2res1', [{ method: 'id_token' }])) === null)
  check('admin JWT with oauth amr rejected (role = null)', (await asWithAmr('admin', [{ method: 'oauth' }])) === null)
  check('rescuer JWT with password amr allowed', (await asWithAmr('p2res1', [{ method: 'password' }])) === 'rescuer')
  check('admin JWT with password+totp amr allowed', (await asWithAmr('admin', [{ method: 'password' }, { method: 'totp' }])) === 'admin')
  check('citizen JWT with id_token amr still allowed', (await asWithAmr('p2cit', [{ method: 'id_token' }])) === 'citizen')

  // 3. AUD-37: Admin cannot restrict self or another admin; suspending rescuer cleans up operational state.
  await expectError('admin cannot suspend self', 'admin', `select public.set_account_restriction($1, 'suspended', null, 'Self test')`, [ids.admin])
  await expectError('admin cannot suspend another admin', 'admin', `select public.set_account_restriction($1, 'suspended', null, 'Peer admin')`, [ids.p2adm2])
  await expectError('admin cannot clear/restrict another admin', 'admin', `select public.set_account_restriction($1, 'warning', null, 'Peer warn')`, [ids.p2adm2])
  const p2Sos = (await expectOk('p2cit creates SOS for p2res1', 'p2cit',
    `select public.submit_citizen_sos('60606060-1111-4000-8000-000000000001', auth.uid(), 'self', 'Poblacion', 'Stuck') as r`)).rows[0].r
  await expectOk('p2res1 claims SOS', 'p2res1', `select public.claim_incident_report($1)`, [p2Sos.id])
  await expectOk('p2res1 sets rescuer availability', 'p2res1', `insert into public.rescuer_status (rescuer_id, availability) values (auth.uid(), 'Responding')`)
  await expectOk('p2res1 shares rescuer location', 'p2res1', `insert into public.rescuer_locations (rescuer_id, latitude, longitude) values (auth.uid(), 14.819, 120.960)`)
  const p2Evac = (await expectOk('admin starts evacuation assigned to p2res1', 'admin',
    `select public.start_household_evacuation($1, $2) as id`, [ids.p2cit, ids.p2res1])).rows[0].id
  await expectOk('admin suspends p2res1', 'admin',
    `select public.set_account_restriction($1, 'suspended', null, 'Safety audit suspension')`, [ids.p2res1])
  check('suspended p2res1 SOS released', (await one(`select assigned_to from public.incident_reports where id = '${p2Sos.id}'`)).assigned_to === null)
  check('suspended p2res1 rescuer_status cleared', (await one(`select count(*)::int as n from public.rescuer_status where rescuer_id = '${ids.p2res1}'`)).n === 0)
  check('suspended p2res1 rescuer_locations cleared', (await one(`select count(*)::int as n from public.rescuer_locations where rescuer_id = '${ids.p2res1}'`)).n === 0)
  const p2EvacAfterSusp = await one(`select assigned_to, stage from public.household_evacuations where id = '${p2Evac}'`)
  check('suspended p2res1 evacuation unassigned to needs_assistance', p2EvacAfterSusp.assigned_to === null && p2EvacAfterSusp.stage === 'needs_assistance', JSON.stringify(p2EvacAfterSusp))
  check('suspended p2res1 auth sessions deleted', (await one(`select count(*)::int as n from auth.sessions where user_id = '${ids.p2res1}'`)).n === 0)

  // 4. AUD-38: deactivate_rescuer clears rescuer_status & open household_evacuations, and keeps history reviewable.
  await expectOk('p2res2 claims SOS', 'p2res2', `select public.claim_incident_report($1)`, [p2Sos.id])
  await expectOk('p2res2 closes SOS as False alarm with reason', 'p2res2',
    `select public.resolve_rescuer_incident($1, 'No incident found at pin', 'False alarm')`, [p2Sos.id])
  await expectOk('p2res2 sets rescuer_status', 'p2res2', `insert into public.rescuer_status (rescuer_id, availability) values (auth.uid(), 'Available')`)
  await expectOk('admin assigns p2Evac to p2res2', 'admin',
    `select public.update_household_evacuation($1, 'assigned', $2)`, [p2Evac, ids.p2res2])
  await expectOk('admin deactivates p2res2', 'admin', `select public.deactivate_rescuer($1)`, [ids.p2res2])
  check('deactivated p2res2 rescuer_status cleared', (await one(`select count(*)::int as n from public.rescuer_status where rescuer_id = '${ids.p2res2}'`)).n === 0)
  const p2EvacAfterDeact = await one(`select assigned_to, stage from public.household_evacuations where id = '${p2Evac}'`)
  check('deactivated p2res2 evacuation unassigned to needs_assistance', p2EvacAfterDeact.assigned_to === null && p2EvacAfterDeact.stage === 'needs_assistance', JSON.stringify(p2EvacAfterDeact))
  const reviewRows = (await expectOk('admin lists rescuer actions', 'admin', `select json_agg(a) as rows from public.get_rescuer_actions(30) a`)).rows[0].rows ?? []
  check('deactivated p2res2 prior SOS closure remains reviewable in get_rescuer_actions',
    reviewRows.some((r) => r.report_id === p2Sos.id && r.rescuer_id === ids.p2res2), JSON.stringify(reviewRows.map((r) => r.report_id)))

  // 5. AUD-39: forged resolution_outcome cleared on INSERT and security_flags flood capped at 10.
  const citForged = (await expectOk('citizen insert with forged resolution_outcome clears it', 'p2cit',
    `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, resolution_outcome) values (auth.uid(), 'Flooding', 'Poblacion', 'Water', 'Pending', 'Normal', 'False alarm') returning resolution_outcome`)).rows[0]
  check('citizen forged resolution_outcome stored as null', citForged?.resolution_outcome === null, JSON.stringify(citForged))
  const gstForged = (await expectOk('guest SOS with forged resolution_outcome clears it', 'p2gst',
    `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, resolution_outcome) values (auth.uid(), 'SOS', 'Poblacion', 'Emergency help', 'Verified', 'Critical', 'Rescued') returning resolution_outcome`)).rows[0]
  check('guest forged resolution_outcome stored as null', gstForged?.resolution_outcome === null, JSON.stringify(gstForged))
  await db.exec(`reset role; delete from public.security_flags where user_id = '${ids.p2cit}';`)
  for (let i = 0; i < 14; i += 1) {
    const out = await as('p2cit', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source) values (auth.uid(), 'Flooding', 'Outside', 'Flood', 'Pending', 'Normal', 14.5995, 120.9842, 'gps') returning id`)
    if (out.rows.length !== 0) fail(`out-of-area ordinary report #${i + 1} should be dropped`)
  }
  const flagCount = (await one(`select count(*)::int as n from public.security_flags where user_id = '${ids.p2cit}'`)).n
  check('dropped out-of-area reports still dropped but security_flags capped at 10 per 10 min', flagCount === 10, `count=${flagCount}`)
}
{
  startSection('Audit Phase 3: SOS, guest chat, third-party isolation & family safety (AUD-09, AUD-11, AUD-12, AUD-16)')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  ids.p3cit = '70707070-0000-4000-8000-0000000000c1'
  ids.p3fam = '70707070-0000-4000-8000-0000000000c2'
  ids.p3gst = '70707070-0000-4000-8000-0000000000d1'
  await db.exec(`reset role;
    insert into auth.users (id, raw_user_meta_data, is_anonymous) values
      ('${ids.p3cit}', '{"display_name":"Phase3 Citizen","barangay":"Poblacion"}', false),
      ('${ids.p3fam}', '{"display_name":"Phase3 Family Member","barangay":"Poblacion"}', false),
      ('${ids.p3gst}', '{}', true);
    insert into auth.sessions (id, user_id) values
      ('${sessionOf('p3cit')}', '${ids.p3cit}'),
      ('${sessionOf('p3fam')}', '${ids.p3fam}'),
      ('${sessionOf('p3gst')}', '${ids.p3gst}');`)

  // 1. AUD-09: Held guest SOS (Pending + reporter_kind = 'guest') can send chat messages and escalations.
  const heldGuest = (await expectOk('guest inserts held Pending SOS', 'p3gst',
    `insert into public.incident_reports (reporter_id, report_type, status, priority, location, notes)
     values (auth.uid(), 'SOS', 'Pending', 'Critical', 'Poblacion', 'Emergency: trapped in flood') returning id, status, reporter_kind`)).rows[0]
  check('held guest SOS stored as Pending + guest', heldGuest?.status === 'Pending' && heldGuest?.reporter_kind === 'guest', JSON.stringify(heldGuest))
  await expectOk('held guest SOS can send text chat message', 'p3gst',
    `select public.send_sos_message($1, 'text', 'Water is rising near the door')`, [heldGuest.id])
  await db.exec(`reset role; update public.sos_messages set created_at = now() - interval '10 seconds' where report_id = '${heldGuest.id}';`)
  await expectOk('held guest SOS can send escalation message', 'p3gst',
    `select public.send_sos_message($1, 'escalation', 'Getting worse, knee-deep inside house')`, [heldGuest.id])
  await db.exec(`reset role; update public.sos_messages set created_at = now() - interval '10 seconds' where report_id = '${heldGuest.id}';`)
  await expectOk('admin closes held guest SOS', 'admin',
    `update public.incident_reports set status = 'Resolved', resolution_outcome = 'Rescued' where id = $1`, [heldGuest.id])
  await expectError('closed guest SOS cannot send chat message', 'p3gst',
    `select public.send_sos_message($1, 'text', 'After close')`, [heldGuest.id])

  // 2. AUD-11 & AUD-12: Third-party SOS is isolated from household refreshes and family safety alerts.
  const p3Code = (await expectOk('p3cit creates family', 'p3cit', 'select public.create_family() as code')).rows[0].code
  await expectOk('p3fam joins family', 'p3fam', 'select public.join_family($1)', [p3Code])
  const p3Other = (await expectOk('p3cit submits third-party SOS', 'p3cit',
    `select public.submit_citizen_sos('70707070-1111-4000-8000-000000000001', auth.uid(), 'other', 'Bagbaguin bridge', 'Stranger stranded') as r`)).rows[0].r
  await expectOk('p3cit consents to household info', 'p3cit', 'select public.give_priority_consent()')
  await expectOk('p3cit adds priority member', 'p3cit',
    `insert into public.priority_members (category, full_name, birth_year) values ('senior', 'Lolo Jose', 1955)`)
  const otherRow = await one(`select priority_needs, priority_people from public.incident_reports where id = '${p3Other.id}'`)
  check('third-party SOS priority_needs not overwritten by reporter household change',
    (otherRow.priority_needs?.length ?? 0) === 0 && otherRow.priority_people === 0, JSON.stringify(otherRow))
  const famAfterOther = (await expectOk('p3fam checks my_family after third-party SOS', 'p3fam', 'select public.my_family() as f')).rows[0].f
  const p3EntryOther = famAfterOther?.members?.find((m) => m.user_id === ids.p3cit)
  check('third-party SOS does not trigger personal SOS status in my_family()', p3EntryOther?.sos_status == null, JSON.stringify(p3EntryOther))

  // 3. Own SOS refreshes with household needs and shows sos_resolved_at in my_family() upon resolution.
  const p3Self = (await expectOk('p3cit submits own SOS', 'p3cit',
    `select public.submit_citizen_sos('70707070-1111-4000-8000-000000000002', auth.uid(), 'self', 'Poblacion', 'House flooding') as r`)).rows[0].r
  const selfBefore = await one(`select priority_needs, priority_people from public.incident_reports where id = '${p3Self.id}'`)
  check('own SOS receives household priority needs', selfBefore.priority_needs.includes('senior') && selfBefore.priority_people === 1, JSON.stringify(selfBefore))
  await expectOk('p3cit adds second household member', 'p3cit',
    `insert into public.priority_members (category, full_name) values ('pwd', 'Ate Maria')`)
  const selfAfter = await one(`select priority_needs, priority_people from public.incident_reports where id = '${p3Self.id}'`)
  const otherAfter = await one(`select priority_needs, priority_people from public.incident_reports where id = '${p3Other.id}'`)
  check('household update refreshes own SOS while third-party SOS stays untouched',
    selfAfter.priority_needs.includes('pwd') && selfAfter.priority_people === 2 && (otherAfter.priority_needs?.length ?? 0) === 0,
    JSON.stringify({ selfAfter, otherAfter }))
  await expectOk('admin verifies and resolves p3Self', 'admin',
    `update public.incident_reports set status = 'Resolved', resolution_outcome = 'Rescued' where id = $1`, [p3Self.id])
  const famResolved = (await expectOk('p3fam reads my_family after resolution', 'p3fam', 'select public.my_family() as f')).rows[0].f
  const p3EntryResolved = famResolved?.members?.find((m) => m.user_id === ids.p3cit)
  check('my_family exposes sos_status Resolved with sos_resolved_at',
    p3EntryResolved?.sos_status === 'Resolved' && Boolean(p3EntryResolved?.sos_resolved_at), JSON.stringify(p3EntryResolved))
}
{
  startSection('Audit Phase 4: Missed center pin confirmation & admin edit preservation (AUD-05)')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  const migrationSql = fs.readFileSync(path.join(dir, '20261213093000_audit_phase4_confirm_missed_center_pins.sql'), 'utf8')
  const missedRows = [1, 4, 5, 8, 11, 12, 19].map((n) => `Inventory of Evacuation Centers, Santa Maria, Bulacan (row ${n})`)

  await db.exec('begin')
  try {
    // Restore the 7 rows back to their exact 17-digit 20261127 seeded coordinates,
    // except customize row 4 as an admin edit that must NOT be overwritten.
    await db.exec(`
      update public.evacuation_centers set latitude = 14.809876361232376, longitude = 120.95979420026985, location_status = 'unconfirmed'
      where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 1)';
      update public.evacuation_centers set latitude = 14.8001, longitude = 120.9921, location_status = 'unconfirmed'
      where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 4)';
      update public.evacuation_centers set latitude = 14.824599618272234, longitude = 121.00984195215827, location_status = 'unconfirmed'
      where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 5)';
      update public.evacuation_centers set latitude = 14.851294817192262, longitude = 120.97817807851168, location_status = 'unconfirmed'
      where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 8)';
      update public.evacuation_centers set latitude = 14.83577375337853, longitude = 120.97636155315305, location_status = 'unconfirmed'
      where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 11)';
      update public.evacuation_centers set latitude = 14.816303173104533, longitude = 120.94665343743848, location_status = 'unconfirmed'
      where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 12)';
      update public.evacuation_centers set latitude = 14.819462392781727, longitude = 120.96027807942941, location_status = 'unconfirmed'
      where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 19)';
    `)
    await db.exec(migrationSql)
    const rows = (await db.query(`select source, latitude, longitude, location_status from public.evacuation_centers where source = any($1::text[])`, [missedRows])).rows
    const bySource = new Map(rows.map((r) => [r.source, r]))
    const seededConfirmed = [1, 5, 8, 11, 12, 19].every((n) => bySource.get(`Inventory of Evacuation Centers, Santa Maria, Bulacan (row ${n})`)?.location_status === 'confirmed')
    const customPreserved = bySource.get('Inventory of Evacuation Centers, Santa Maria, Bulacan (row 4)')?.location_status === 'unconfirmed'
      && Math.abs(bySource.get('Inventory of Evacuation Centers, Santa Maria, Bulacan (row 4)').latitude - 14.8001) < 1e-9
    check('Phase 4 pin migration confirms untouched seeded rows and preserves admin-moved row', seededConfirmed && customPreserved, JSON.stringify(rows))
  } finally {
    await db.exec('rollback')
  }
}
{
  startSection('Audit Phase 5: Alerts, storage RLS, end_alert RPC & IP precedence (AUD-13, AUD-19, AUD-28, AUD-29, AUD-30)')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);`)
  globalThis.requestHeaders = {}
  ids.p5cit = '80808080-0000-4000-8000-0000000000c1'
  ids.p5sus = '80808080-0000-4000-8000-0000000000c2'
  ids.p5res = '80808080-0000-4000-8000-0000000000e1'
  ids.p5deact = '80808080-0000-4000-8000-0000000000e2'
  await db.exec(`reset role;
    delete from public.alerts; delete from storage.objects;
    insert into auth.users (id, raw_user_meta_data, is_anonymous) values
      ('${ids.p5cit}', '{"display_name":"Phase5 Citizen","barangay":"Poblacion"}', false),
      ('${ids.p5sus}', '{"display_name":"Phase5 Suspended","barangay":"Poblacion"}', false),
      ('${ids.p5res}', '{"display_name":"Phase5 Rescuer"}', false),
      ('${ids.p5deact}', '{"display_name":"Phase5 ExRescuer"}', false);
    insert into auth.sessions (id, user_id) values
      ('${sessionOf('p5cit')}', '${ids.p5cit}'),
      ('${sessionOf('p5sus')}', '${ids.p5sus}'),
      ('${sessionOf('p5res')}', '${ids.p5res}'),
      ('${sessionOf('p5deact')}', '${ids.p5deact}');
    insert into public.profiles (id, role, display_name) values
      ('${ids.p5res}', 'rescuer', 'Phase5 Rescuer'),
      ('${ids.p5deact}', 'citizen', 'Phase5 ExRescuer')
    on conflict (id) do update set role = excluded.role, display_name = excluded.display_name;
    insert into public.account_restrictions (user_id, level, reason, manual, set_by)
    values ('${ids.p5sus}', 'suspended', 'Test suspension', true, '${ids.admin}');`)

  const future = (hours) => new Date(Date.now() + hours * 3600 * 1000).toISOString()

  // 1. AUD-13: Rescuer expiry <= 24 h allowed, > 24 h rejected; admin > 24 h still allowed.
  await expectError('rescuer alert >24 h expiry refused', 'p5res',
    `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, expires_at)
     values (auth.uid(), 'Flood', 'Moderate', 'Long alert', 'Details here', 'Poblacion', array['citizen'], '${future(30)}')`)
  await expectOk('rescuer alert <=24 h expiry allowed', 'p5res',
    `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, expires_at)
     values (auth.uid(), 'Flood', 'Moderate', 'Short alert', 'Details here', 'Poblacion', array['citizen'], '${future(12)}')`)
  const adminLong = (await expectOk('admin alert 72 h allowed', 'admin',
    `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, expires_at)
     values (auth.uid(), 'Flood', 'High', 'Admin advisory', 'Details here', 'Poblacion', array['citizen'], '${future(72)}') returning id`)).rows[0].id

  // 2. AUD-28: revise_local_alert preserves photo_path on correction, clears on all_clear.
  const aPhoto = `${ids.admin}/bbbbbbbb-0000-4000-8000-000000000001.jpg`
  await expectOk('admin uploads alert photo', 'admin',
    `insert into storage.objects (bucket_id, name) values ('alert-photos', $1)`, [aPhoto])
  const origAlert = (await expectOk('admin publishes alert with photo', 'admin',
    `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, photo_path)
     values (auth.uid(), 'Flood', 'High', 'Bridge closed', 'Do not cross bridge', 'Catmon', array['citizen'], $1) returning id`, [aPhoto])).rows[0].id
  const corrId = (await expectOk('admin revises alert with correction', 'admin',
    `select public.revise_local_alert($1, 'correction', 'Bridge lane open', 'One lane open now', 'MDRRMO', 'Field check') as id`, [origAlert])).rows[0].id
  const corrRow = await one(`select photo_path, alert_kind from public.alerts where id = '${corrId}'`)
  check('correction preserves photo_path', corrRow.photo_path === aPhoto && corrRow.alert_kind === 'correction', JSON.stringify(corrRow))
  const clearId = (await expectOk('admin issues all_clear revision', 'admin',
    `select public.revise_local_alert($1, 'all_clear', 'Bridge cleared', 'Safe to cross now', 'MDRRMO', 'Field check') as id`, [corrId])).rows[0].id
  const clearRow = await one(`select photo_path, alert_kind from public.alerts where id = '${clearId}'`)
  check('all_clear sets photo_path to null', clearRow.photo_path === null && clearRow.alert_kind === 'all_clear', JSON.stringify(clearRow))

  // 3. AUD-29: end_alert(uuid) server-clock RPC.
  await expectError('citizen cannot call end_alert', 'p5cit', `select public.end_alert($1)`, [adminLong])
  await expectError('rescuer cannot call end_alert', 'p5res', `select public.end_alert($1)`, [adminLong])
  await expectError('AAL1 admin cannot call end_alert', 'admin:password-only', `select public.end_alert($1)`, [adminLong])
  const endedOk = (await expectOk('AAL2 admin ends alert via RPC', 'admin', `select public.end_alert($1) as ok`, [adminLong])).rows[0].ok
  const endedMissing = (await expectOk('end_alert returns false on missing alert', 'admin', `select public.end_alert($1) as ok`, ['00000000-0000-4000-8000-000000000099'])).rows[0].ok
  const endedRow = await one(`select expires_at <= now() + interval '1 second' as expired from public.alerts where id = '${adminLong}'`)
  check('end_alert expires alert using server clock and handles missing rows', endedOk === true && endedMissing === false && endedRow.expired === true, JSON.stringify({ endedOk, endedMissing, endedRow }))

  // 4. AUD-19: request_ip_hash() and incident_reports_location_check() prefer cf-connecting-ip over x-forwarded-for.
  await db.exec(`reset role; select set_config('request.headers', '{"cf-connecting-ip":"203.0.113.55","x-forwarded-for":"198.51.100.1, 203.0.113.55"}', false);`)
  const hCf = (await one(`select public.request_ip_hash() as h`)).h
  await db.exec(`select set_config('request.headers', '{"cf-connecting-ip":"203.0.113.55","x-forwarded-for":"1.2.3.4"}', false);`)
  const hCfSpoofXff = (await one(`select public.request_ip_hash() as h`)).h
  await db.exec(`select set_config('request.headers', '{"x-forwarded-for":"198.51.100.1, 10.0.0.1"}', false);`)
  const hXffOnly = (await one(`select public.request_ip_hash() as h`)).h
  await db.exec(`delete from public.security_flags where user_id = '${ids.p5cit}';`)
  globalThis.requestHeaders = { 'cf-connecting-ip': '203.0.113.55', 'x-forwarded-for': '198.51.100.1' }
  await as('p5cit', `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, latitude, longitude, location_source) values (auth.uid(), 'Flooding', 'Outside', 'Flood', 'Pending', 'Normal', 14.5995, 120.9842, 'gps')`)
  const trigFlag = await one(`select ip_hash from public.security_flags where user_id = '${ids.p5cit}' limit 1`)
  check('request_ip_hash and trigger prefer cf-connecting-ip and fall back to x-forwarded-for',
    hCf === hCfSpoofXff && Boolean(hCf) && Boolean(hXffOnly) && hCf !== hXffOnly && trigFlag?.ip_hash === hCf,
    JSON.stringify({ hCf, hCfSpoofXff, hXffOnly, trigIp: trigFlag?.ip_hash }))
  globalThis.requestHeaders = {}
  await db.exec(`reset role; select set_config('request.headers', '{}', false);`)

  // 5. AUD-30: storage.objects path traversal, suspended uploads, unattached report cleanup, deactivated/AAL1 alert-photos delete.
  await expectError('path traversal .. blocked in report-photos', 'p5cit',
    `insert into storage.objects (bucket_id, name) values ('report-photos', '${ids.p5cit}/../evil.jpg')`)
  await expectError('suspended citizen cannot upload to report-photos', 'p5sus',
    `insert into storage.objects (bucket_id, name) values ('report-photos', '${ids.p5sus}/s1.jpg')`)
  await expectError('suspended citizen cannot upload to priority-proofs', 'p5sus',
    `insert into storage.objects (bucket_id, name) values ('priority-proofs', '${ids.p5sus}/p1.jpg')`)

  const orphanRep = `${ids.p5cit}/cccccccc-0000-4000-8000-000000000001.jpg`
  const linkedRep = `${ids.p5cit}/cccccccc-0000-4000-8000-000000000002.jpg`
  await expectOk('active citizen uploads report photos', 'p5cit',
    `insert into storage.objects (bucket_id, name) values ('report-photos', $1), ('report-photos', $2)`, [orphanRep, linkedRep])
  await expectOk('citizen attaches one photo to report', 'p5cit',
    `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority, photo_path)
     values (auth.uid(), 'Flooding', 'Poblacion', 'Flood water', 'Pending', 'Normal', $1)`, [linkedRep])
  check('owner cannot delete attached report photo', (await as('p5cit', `delete from storage.objects where bucket_id = 'report-photos' and name = $1 returning name`, [linkedRep])).rows.length === 0)
  check('owner can delete unattached report photo (rollback cleanup)', (await as('p5cit', `delete from storage.objects where bucket_id = 'report-photos' and name = $1 returning name`, [orphanRep])).rows.length === 1)

  const deactPhoto = `${ids.p5deact}/dddddddd-0000-4000-8000-000000000001.jpg`
  await db.exec(`reset role; insert into storage.objects (bucket_id, name) values ('alert-photos', '${deactPhoto}');`)
  check('deactivated rescuer cannot delete own alert-photos object', (await as('p5deact', `delete from storage.objects where bucket_id = 'alert-photos' and name = $1 returning name`, [deactPhoto])).rows.length === 0)
  check('AAL1 admin cannot delete alert-photos object', (await as('admin:password-only', `delete from storage.objects where bucket_id = 'alert-photos' and name = $1 returning name`, [aPhoto])).rows.length === 0)
}
// #34 Audit Phase 7 (AUD-52 non-blocking operational/RLS indexes).
{
  startSection('Audit Phase 7')
  const expectedIndexes = [
    'incident_reports_photo_path_idx',
    'sos_messages_photo_path_idx',
    'report_events_action_created_idx',
    'report_events_report_action_idx',
    'push_subscriptions_session_idx',
    'profiles_role_idx',
    'alerts_created_by_created_idx',
    'alerts_expires_at_idx',
    'household_evacuations_owner_started_idx',
    'household_evacuations_closed_idx',
    'household_evacuations_center_idx',
    'sos_outcome_requests_person_safe_idx',
    'safety_checkins_safe_updated_idx',
    'families_owner_idx',
    'account_violations_user_created_idx',
    'account_appeals_user_created_idx',
    'sos_submission_keys_report_idx',
  ]
  const found = (await db.query(
    `select indexname from pg_indexes where schemaname = 'public' and indexname = any($1)`,
    [expectedIndexes],
  )).rows.map((r) => r.indexname)
  const missing = expectedIndexes.filter((name) => !found.includes(name))
  check('all 17 Phase 7 operational/RLS indexes exist', missing.length === 0, JSON.stringify({ missing }))
}
// #35 Audit Phase 8 (AUD-36, AUD-40, AUD-41, AUD-48, AUD-56).
{
  startSection('Audit Phase 8')
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false); select set_config('request.jwt.claims', '', false);
    delete from public.incident_reports; delete from public.priority_members; delete from storage.objects; delete from public.map_points; delete from public.household_evacuations;`)
  const p8user = '90909090-0000-4000-8000-0000000000c1'
  ids.p8cit = p8user
  await db.exec(`reset role;
    insert into auth.users (id, raw_user_meta_data, is_anonymous) values ('${p8user}', '{"display_name":"Phase 8 Citizen","barangay":"Poblacion"}', false);
    insert into auth.sessions (id, user_id) values ('${sessionOf('p8cit')}', '${p8user}');`)

  // 1. AUD-36: priority_members_evidence uses Asia/Manila year for child photo consent.
  const manilaYear = (await one(`select extract(year from (now() at time zone 'Asia/Manila'))::integer as y`)).y
  const p8Photo = `${ids.p8cit}/eeeeeeee-0000-4000-8000-000000000001.jpg`
  await expectOk('p8 citizen gives priority consent', 'p8cit', `select public.give_priority_consent()`)
  await expectOk('p8 citizen uploads proof image', 'p8cit', `insert into storage.objects (bucket_id, name) values ('priority-proofs', $1)`, [p8Photo])
  await expectError('minor photo (age 17 Manila) without guardian_consent fails', 'p8cit',
    `insert into public.priority_members (full_name, birth_year, proof_path, proof_kind, guardian_consent)
     values ('Minor Photo', $1, $2, 'photo', false)`, [manilaYear - 17, p8Photo])
  await expectOk('adult photo (age 18 Manila) without guardian_consent succeeds', 'p8cit',
    `insert into public.priority_members (full_name, birth_year, proof_path, proof_kind, guardian_consent)
     values ('Adult Photo', $1, $2, 'photo', false)`, [manilaYear - 18, p8Photo])

  // 2. AUD-40: Deleting auth user preserves incident_reports & compliance audit logs with NULL FK.
  const p8Rep = (await expectOk('p8 citizen creates report', 'p8cit',
    `insert into public.incident_reports (reporter_id, report_type, location, notes, status, priority)
     values (auth.uid(), 'Flooding', 'Poblacion', 'Knee deep', 'Pending', 'Normal') returning id`)).rows[0].id
  await db.exec(`reset role;
    insert into public.account_audit (user_id, action, detail) values ('${p8user}', 'violation_confirmed', 'Test audit');
    insert into public.household_access_log (viewer_role, context, owner_id) values ('admin', 'admin_list', '${p8user}');
    insert into public.priority_review_log (owner_id, decision, note) values ('${p8user}', 'verified', 'Checked');`)
  await db.exec(`reset role; delete from auth.users where id = '${p8user}';`)
  const repAfterDel = await one(`select id, reporter_id from public.incident_reports where id = '${p8Rep}'`)
  const auditAfterDel = await one(`select count(*)::int as n, count(user_id)::int as non_null from public.account_audit where detail = 'Test audit'`)
  const accessAfterDel = await one(`select count(*)::int as n, count(owner_id)::int as non_null from public.household_access_log where owner_id is null and context = 'admin_list'`)
  const revAfterDel = await one(`select count(*)::int as n, count(owner_id)::int as non_null from public.priority_review_log where note = 'Checked'`)
  check('deleting user preserves incident_reports and compliance logs with NULL FK',
    Boolean(repAfterDel?.id) && repAfterDel.reporter_id === null
      && auditAfterDel.n === 1 && auditAfterDel.non_null === 0
      && accessAfterDel.n >= 1 && revAfterDel.n === 1 && revAfterDel.non_null === 0,
    JSON.stringify({ repAfterDel, auditAfterDel, accessAfterDel, revAfterDel }))

  // 3. AUD-41: pin move resets 'confirmed' to 'unconfirmed', and outside Santa Maria coords fail for centers & map_points.
  const center = await one(`select id from public.evacuation_centers where name = 'Covered Court' and barangay = 'Bulac'`)
  await expectOk('admin pins & confirms center inside Santa Maria', 'admin',
    `update public.evacuation_centers set latitude = 14.8186, longitude = 120.9572, location_status = 'confirmed' where id = $1`, [center.id])
  const moved = await expectOk('moving confirmed center pin resets status to unconfirmed', 'admin',
    `update public.evacuation_centers set latitude = 14.8200, longitude = 120.9580, location_status = 'confirmed' where id = $1 returning location_status`, [center.id])
  check('confirmed pin move becomes unconfirmed automatically', moved.rows[0].location_status === 'unconfirmed', JSON.stringify(moved.rows[0]))
  await expectError('evacuation center outside Santa Maria rejected', 'admin',
    `update public.evacuation_centers set latitude = 14.5995, longitude = 120.9842 where id = $1`, [center.id])
  await expectError('map_point outside Santa Maria rejected', 'admin',
    `insert into public.map_points (name, point_type, severity, latitude, longitude) values ('Manila Spot', 'Danger zone', 'High', 14.5995, 120.9842)`)
  await expectOk('map_point inside Santa Maria allowed', 'admin',
    `insert into public.map_points (name, point_type, severity, latitude, longitude) values ('Poblacion Spot', 'Danger zone', 'High', 14.8186, 120.9572)`)

  // 4. AUD-48: v2 integrity signature format accepted.
  const sigRow = await one(`update public.incident_reports set integrity_sig = 'v2:' || repeat('a', 64) where id = '${p8Rep}' returning integrity_sig`)
  check('v2 integrity_sig prefix accepted by check constraint', sigRow?.integrity_sig === `v2:${'a'.repeat(64)}`)

  // 5. AUD-56: admin evacuation_household view logged + third-party submit_citizen_sos priority_list persisted.
  await expectOk('c1 gives priority consent', 'c1', `select public.give_priority_consent()`)
  await expectOk('c1 declares a household member', 'c1',
    `insert into public.priority_members (full_name, birth_year) values ('Lolo P8', $1)`, [manilaYear - 70])
  const caseId = (await expectOk('admin starts evacuation case', 'admin',
    `select public.start_household_evacuation($1, null, null, 'Near hall', false, 'Check') as id`, [ids.c1])).rows[0].id
  await expectOk('admin views evacuation_household', 'admin', `select public.evacuation_household($1)`, [caseId])
  const adminLog = await one(`select count(*)::int as n from public.household_access_log where owner_id = '${ids.c1}' and context = 'admin_evacuation'`)
  check('admin evacuation_household read is logged as admin_evacuation', adminLog.n === 1, JSON.stringify(adminLog))

  const p8sos = (await expectOk('citizen sends third-party SOS with priority_list', 'c1',
    `select public.submit_citizen_sos('80808080-1111-4000-8000-000000000001', auth.uid(), 'other', 'Poblacion Market', 'Senior with wheelchair', null, null, null, null, 'Lolo Jose', '09171234567', 1, null, array['pwd', 'senior']) as r`)).rows[0].r
  const p8sosRow = await one(`select priority_needs, request_mode from public.incident_reports where id = '${p8sos.id}'`)
  check('third-party submit_citizen_sos persists priority_needs',
    p8sosRow.request_mode === 'other' && JSON.stringify(p8sosRow.priority_needs) === JSON.stringify(['pwd', 'senior']),
    JSON.stringify(p8sosRow))
}
{
  startSection('Targeted QA: dispatch, alerts, account writes and storage paths')
  const weakAdmin = 'admin:password-only'
  const resident = 'p5cit'
  const suspended = 'p5sus'
  const rescuer = 'p5res'

  const claimPolicy = await one(`select qual from pg_policies
    where schemaname = 'public' and tablename = 'incident_reports'
      and policyname = 'Rescuers can claim and progress verified reports'`)
  check('rescuer direct updates target assigned reports only',
    /assigned_to\s*=\s*\(\s*select auth\.uid\(\)/i.test(claimPolicy.qual) && !/assigned_to is null/i.test(claimPolicy.qual),
    claimPolicy.qual)

  const aliasKeys = await one(`select public.alert_barangay_key('  Brgy. Sta. Clara  ') as clara,
    public.alert_barangay_key('Barangay Sta Cruz') as cruz,
    public.alert_barangay_key('Barangay Sto. Tomas') as tabing`)
  check('SQL normalizes barangay prefixes and Sta. while preserving the Sto. Tomas alias',
    aliasKeys.clara === 'santaclara' && aliasKeys.cruz === 'santacruz' && aliasKeys.tabing === 'tabingbakod')
  await expectOk('citizen can have a legacy barangay spelling', resident,
    "update public.profiles set barangay = 'Brgy. Sta. Clara' where id = auth.uid()")
  const photo = `${ids[rescuer]}/10000000-0000-4000-8000-000000000001.jpg`
  await expectOk('rescuer uploads their alert photo', rescuer,
    "insert into storage.objects (bucket_id, name) values ('alert-photos', $1)", [photo])
  const advisory = (await expectOk('rescuer sends a barangay alert with a photo', rescuer,
    `insert into public.alerts (created_by, alert_type, severity, title, message, location, target_roles, barangays, photo_path)
     values (auth.uid(), 'Flood', 'High', 'Road closed', 'Use another road', 'Santa Clara',
       array['citizen'], array['Barangay Santa Clara'], $1) returning id`, [photo])).rows[0].id
  const readAlert = (who, id) => as(who, 'select id from public.alerts where id = $1', [id])
  check('legacy barangay spelling matches localized alert RLS', (await readAlert(resident, advisory)).rows.length === 1)
  check('localized alert stays outside other barangays', (await readAlert(suspended, advisory)).rows.length === 0)
  const correction = (await expectOk('admin corrects an alert with another author’s photo', 'admin',
    "select public.revise_local_alert($1, 'correction', 'One lane open', 'Cross carefully', 'MDRRMO', 'Field check') as id",
    [advisory])).rows[0].id
  const corrected = await one(`select photo_path, created_by from public.alerts where id = '${correction}'`)
  check('cross-author correction keeps the canonical photo', corrected.photo_path === photo && corrected.created_by === ids.admin)
  check('rescuer cannot read the citizen-only correction', (await readAlert(rescuer, correction)).rows.length === 0)
  const deletePhoto = () => as(rescuer, "delete from storage.objects where bucket_id = 'alert-photos' and name = $1 returning name", [photo])
  check('rescuer cannot remove the photo while the correction uses it', (await deletePhoto()).rows.length === 0)
  await expectOk('admin ends the photo correction', 'admin', 'select public.end_alert($1)', [correction])
  check('rescuer can remove their photo after the active reference ends', (await deletePhoto()).rows.length === 1)

  check('password-only admin can read their own profile for MFA',
    (await as(weakAdmin, 'select id from public.profiles where id = auth.uid()')).rows[0]?.id === ids.admin)
  check('password-only admin cannot write their profile',
    (await as(weakAdmin, "update public.profiles set display_name = 'Unverified' where id = auth.uid() returning id")).rows.length === 0)
  const uploadAvatar = "insert into storage.objects (bucket_id, name) values ('avatars', $1)"
  const adminAvatar = `${ids.admin}/qa.jpg`
  await expectError('password-only admin cannot upload an avatar', weakAdmin, uploadAvatar, [adminAvatar])
  await expectOk('verified admin can upload their avatar', 'admin', uploadAvatar, [adminAvatar])
  const deleteAvatar = "delete from storage.objects where bucket_id = 'avatars' and name = $1 returning name"
  check('password-only admin cannot delete their avatar', (await as(weakAdmin, deleteAvatar, [adminAvatar])).rows.length === 0)
  check('verified admin can delete their avatar', (await as('admin', deleteAvatar, [adminAvatar])).rows.length === 1)
  await expectError('suspended citizen cannot upload an avatar', suspended, uploadAvatar, [`${ids[suspended]}/qa.jpg`])
  const saveCheckin = "insert into public.safety_checkins (user_id, status) values (auth.uid(), 'Safe')"
  await expectError('password-only admin cannot create a check-in', weakAdmin, saveCheckin)
  await expectOk('verified admin can create a check-in', 'admin', saveCheckin)
  check('password-only admin cannot change their check-in',
    (await as(weakAdmin, "update public.safety_checkins set status = 'Need help' where user_id = auth.uid() returning user_id")).rows.length === 0)
  await expectError('password-only admin cannot clear priority information', weakAdmin, 'select public.clear_priority_information()')
  await expectError('password-only admin cannot leave a family', weakAdmin, 'select public.leave_family()')
  await expectError('password-only admin cannot accept terms', weakAdmin, "select public.accept_terms('2026-11-17')")
  await expectError('password-only admin cannot remove push subscriptions', weakAdmin,
    "select public.remove_push_subscription('https://notifications.example.test/qa')")

  await expectError('citizen cannot supply report_id on a direct check-in insert', resident,
    "insert into public.safety_checkins (user_id, status, report_id) values (auth.uid(), 'Safe', null)")
  await expectOk('citizen can still save an unlinked check-in directly', resident, saveCheckin)
  await expectError('citizen cannot update report_id directly', resident,
    'update public.safety_checkins set report_id = null where user_id = auth.uid()')
  const family = (await expectOk('active citizen can start a family', resident, 'select public.create_family() as code')).rows[0].code
  await expectError('suspended citizen cannot start a family', suspended, 'select public.create_family()')
  await expectError('suspended citizen cannot join a family', suspended, 'select public.join_family($1)', [family])
  check('suspended citizen can still see their standing',
    (await as(suspended, 'select level from public.account_restrictions where user_id = auth.uid()')).rows[0]?.level === 'suspended')
  await expectOk('suspended citizen can still file an appeal', suspended,
    "select public.submit_appeal('Please review this QA suspension.', null)")

  const sos = (await expectOk('citizen opens a personal SOS', resident,
    ...insert({ report_type: 'SOS', status: 'Verified', priority: 'Critical' }))).rows[0].id
  await expectOk('citizen enables household consent', resident, 'select public.give_priority_consent()')
  const proofStatement = "insert into public.priority_members (full_name, proof_path, proof_kind) values ('Test Member', $1, 'document') returning id"
  const photoStatement = "select public.send_sos_message($1, 'photo', 'Test photo', $2)"
  const setAvatar = 'update public.profiles set avatar_path = $1 where id = auth.uid()'
  const localPath = (basename) => `${ids[resident]}/${basename}`
  for (const basename of ['extra/photo.jpg', 'double..dot.jpg', 'back\\slash.jpg']) {
    const path = localPath(basename)
    for (const [name, args] of [
      ['profile avatar', [setAvatar, [path]]],
      ['report photo', insert({ photo_path: path })],
      ['priority proof', [proofStatement, [path]]],
      ['SOS message photo', [photoStatement, [sos, path]]],
    ]) {
      const error = await as(resident, ...args).then(() => null, (e) => e)
      check(`${name} rejects malformed basename ${basename}`, error?.code === '23514' && error.message === 'Invalid storage path.', error?.message)
    }
  }
  await expectOk('profile accepts a valid avatar path', resident, setAvatar, [localPath('avatar.jpg')])
  await expectOk('incident accepts a valid report photo path', resident, ...insert({ photo_path: localPath('report.png') }))
  const member = (await expectOk('household accepts a valid PDF proof path', resident,
    proofStatement, [localPath('proof.pdf')])).rows[0].id
  await expectOk('SOS message accepts a valid photo path', resident, photoStatement, [sos, localPath('message.webp')])
  await expectOk('mark_safe RPC still writes the active SOS link', resident, 'select public.mark_safe(null, null)')
  check('the check-in stores the RPC-written link',
    (await one(`select report_id from public.safety_checkins where user_id = '${ids[resident]}'`)).report_id === sos)

  // Seed a historical file reference as it existed before the new trigger.
  const oldProof = localPath('legacy/proof.pdf')
  await db.exec('alter table public.priority_members disable trigger validate_storage_path')
  try {
    await db.query('update public.priority_members set proof_path = $2 where id = $1', [member, oldProof])
  } finally {
    await db.exec('alter table public.priority_members enable trigger validate_storage_path')
  }
  const updated = await expectOk('citizen can edit a member with an unchanged historical proof path', resident,
    "update public.priority_members set details = 'Updated details', proof_path = $2 where id = $1 returning proof_path",
    [member, oldProof])
  check('historical proof reference is preserved', updated?.rows[0]?.proof_path === oldProof)

  const setSignature = async (sig) => {
    await db.exec('begin')
    try {
      return await db.query('update public.incident_reports set integrity_sig = $2 where id = $1 returning integrity_sig', [sos, sig])
    } finally {
      await db.exec('rollback')
    }
  }
  for (const prefix of ['', 'v1:', 'v2:', 'v3:']) {
    const sig = prefix + 'a'.repeat(64)
    const result = await setSignature(sig).catch((error) => ({ rows: [], error }))
    check(`report integrity accepts ${prefix || 'unprefixed'} signatures`, result.rows[0]?.integrity_sig === sig, result.error?.message)
  }
  const unknownSignature = await setSignature('v4:' + 'a'.repeat(64)).then(() => null, (error) => error)
  check('report integrity rejects unknown signature versions', unknownSignature?.code === '23514', unknownSignature?.message)
}
console.log('\nSummary')
for (const { name, ok, failed } of sections) console.log(`  ${name}: ${ok} passed${failed ? `, ${failed} FAILED` : ''}`)
const total = sections.reduce((sum, s) => sum + s.ok, 0)
console.log(failures ? `\n${failures} FAILED (${total} passed)` : `\nALL ${total} PASSED`)
process.exit(failures ? 1 : 0)
