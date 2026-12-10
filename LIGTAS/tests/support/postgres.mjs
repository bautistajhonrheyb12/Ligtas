import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'

const migrationDir = new URL('../../supabase/migrations/', import.meta.url)

// Supabase-managed schemas used by the product migrations. This in-memory
// stand-in exercises actual PostgreSQL functions, triggers, privileges and
// RLS without contacting any Auth, Storage, Realtime or notification service.
const platformSchemas = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create schema auth;
  create schema storage;
  create schema extensions;
  create schema net;
  grant usage on schema auth, storage, public to anon, authenticated, service_role;

  create table auth.users (
    id uuid primary key,
    email text,
    created_at timestamptz not null default now(),
    raw_user_meta_data jsonb not null default '{}',
    is_anonymous boolean not null default false,
    banned_until timestamptz
  );
  create table auth.sessions (
    id uuid primary key,
    user_id uuid not null references auth.users(id) on delete cascade,
    created_at timestamptz not null default now()
  );
  create function auth.jwt() returns jsonb language sql stable
    as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable
    as $$ select (auth.jwt() ->> 'sub')::uuid $$;

  create table storage.buckets (
    id text primary key,
    name text not null,
    public boolean not null default false,
    file_size_limit bigint,
    allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text references storage.buckets(id),
    name text not null,
    created_at timestamptz not null default now(),
    unique (bucket_id, name)
  );
  alter table storage.objects enable row level security;
  grant select, insert, update, delete on storage.objects to authenticated, service_role;
  create function storage.foldername(name text) returns text[] language sql immutable
    as $$ select (string_to_array(name, '/'))[1:cardinality(string_to_array(name, '/')) - 1] $$;

  create table net.test_requests (
    id bigint generated always as identity primary key,
    url text not null,
    body jsonb not null
  );
  create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int)
    returns bigint language sql
    as $$ insert into net.test_requests (url, body) values ($1, $2) returning id $$;
  create publication supabase_realtime;
`

export async function createMigratedDatabase() {
  const moduleName = process.env.LIGTAS_PGLITE_MODULE || '@electric-sql/pglite'
  const { PGlite } = await import(isAbsolute(moduleName) ? pathToFileURL(moduleName).href : moduleName)
  const db = new PGlite()
  try {
    await db.exec(platformSchemas)
    const migrations = (await readdir(migrationDir)).filter((file) => file.endsWith('.sql')).sort()
    for (const file of migrations) {
      const sql = await readFile(new URL(file, migrationDir), 'utf8')
      try {
        await db.exec(sql.replace(/^create extension if not exists pg_net with schema extensions;\r?$/m, ''))
      } catch (error) {
        throw new Error(`Migration ${file} failed: ${error.message}`, { cause: error })
      }
    }
    return db
  } catch (error) {
    await db.close()
    throw error
  }
}

export async function resetTestRole(db) {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claims', '{}', false)")
}

export async function assumeTestRole(db, claims, role = 'authenticated') {
  if (!['anon', 'authenticated', 'service_role'].includes(role)) throw new Error('Unknown test database role')
  await db.exec(`set role ${role}`)
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)])
}

export async function createTestAccount(db, {
  role = 'citizen', email, aal = role === 'admin' ? 'aal2' : 'aal1',
  anonymous = role === 'guest', metadata = {},
} = {}) {
  const userId = randomUUID()
  const sessionId = randomUUID()
  await resetTestRole(db)
  await db.query(
    'insert into auth.users (id, email, is_anonymous, raw_user_meta_data) values ($1,$2,$3,$4::jsonb)',
    [userId, email || `${userId}@example.test`, anonymous, JSON.stringify(metadata)],
  )
  await db.query('update public.profiles set role = $1 where id = $2', [role, userId])
  await db.query('insert into auth.sessions (id, user_id) values ($1,$2)', [sessionId, userId])
  const claims = { sub: userId, session_id: sessionId, aal, role: 'authenticated', is_anonymous: anonymous }
  return { userId, sessionId, claims, signIn: (overrides = {}) => assumeTestRole(db, { ...claims, ...overrides }) }
}
