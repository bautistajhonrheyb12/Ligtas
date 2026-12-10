# Marked Safe List Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admins see who marked themselves safe (and confirmed-safe people from SOS for someone else); rescuers see safe status on their own evacuation cases and per-barangay counts without names.

**Architecture:** One migration adds two SECURITY DEFINER functions and one helper used by a new read policy on `safety_checkins`. A pure helper in `src/lib/safeList.js` filters and counts. An admin modal opens from the existing "Marked safe (3 days)" card; the rescuer evacuation task shows a safe line; a counts card sits in the rescuer Alerts tab.

**Tech Stack:** Preact, Supabase (Postgres RLS, plpgsql), Node test runner, PGlite checks.

**Spec:** `docs/superpowers/specs/2026-12-11-marked-safe-list-design.md`

## Global Constraints

- Window: the last 3 days (`interval '3 days'`), the same as the admin card.
- No locations or phone numbers in any new output. Rescuers never get names outside their own cases.
- Functions: `security definer`, `set search_path = ''`, revoke from public/anon, grant to authenticated.
- All visible text in English and Filipino through `i18n.js` / `i18n-admin.js`.
- No new dependencies; no redesign; nothing may slow or block an SOS.
- Migration is non-destructive.

## Review Focus

- A check-in made before an evacuation case started must not show on that case. Test: a database check updates `updated_at` to before `started_at` and expects 0 rows.
- An admin without two-step sign-in (`admin:password-only`) must get an error from `admin_safe_checkins()`. Test: a database check.
- A declined "the person is safe" request must not be listed. Test: a database check.
- A third-party SOS without a name must show "Name not given", not an empty line. Test: the unit test for `safeListRows`.
- A resident with no barangay is counted under "Barangay not known", not dropped. Test: the unit test for `countByBarangay`.

---

### Task 1: Migration and database checks

**Files:**
- Create: `LIGTAS/supabase/migrations/20261211180000_marked_safe_lists.sql`
- Modify: `LIGTAS/tests/database/run-checks.mjs` (new `startSection('Marked safe list')` before the summary)

**Interfaces:**
- Produces: `public.admin_safe_checkins() returns jsonb`, an array of `{kind: 'resident'|'third_party', id uuid, name text|null, barangay text|null, at timestamptz, open_sos boolean}`, newest first, admins only (errcode 42501 otherwise).
- Produces: `public.safe_checkin_counts() returns table (barangay text, people integer)`, for rescuers and admins; `barangay` is null for not known.
- Produces: `public.evacuation_team_sees_checkin(person uuid, checked_at timestamptz) returns boolean`, and a new permissive select policy on `safety_checkins` that uses it.

- [ ] Write checks: admin gets their entries; `admin:password-only`, rescuer and citizen are refused; counts have no `name` key and include a null-barangay row; the rescuer reads the household holder's check-in on their own open case only after `started_at`; it can't be read by another rescuer or after the case is closed; an accepted third-party safe report is listed with `kind = 'third_party'`; a declined one is not.
- [ ] Run `npm run test:database`; expect the new checks to FAIL (functions missing).
- [ ] Write the migration.
- [ ] Run `npm run test:database`; expect ALL PASSED.

### Task 2: Pure helpers

**Files:** Create `LIGTAS/src/lib/safeList.js`, `LIGTAS/tests/safeList.test.js`

**Interfaces:**
- `safeListRows(entries, { query = '', t })`: filters by name (case- and accent-insensitive), and fills `name` with `t('adSafeNoName')` when it is empty.
- `countByBarangay(entries)`: returns `[{ barangay: string|null, people: number }]`, sorted by people (most first), then name.

- [ ] Test, fail, implement, pass (`npm run test:unit`).

### Task 3: Admin list

**Files:** Create `LIGTAS/src/screens/admin/SafeList.jsx`; modify `LIGTAS/src/screens/admin/AdminForms.jsx` (export `Modal`), `LIGTAS/src/screens/AdminDashboard.jsx` (the card becomes a button that opens the list), `LIGTAS/src/lib/supabase.js` (`getAdminSafeCheckins()`), `LIGTAS/src/lib/i18n-admin.js` (`adSafe*` keys), CSS in `LIGTAS/src/admin.css`.

- [ ] Build it and check it in the mocked browser harness.

### Task 4: Rescuer views

**Files:** Modify `LIGTAS/src/screens/rescuer/EvacuationTasks.jsx` (safe line); create `LIGTAS/src/screens/rescuer/SafeCounts.jsx` (Alerts tab); modify `LIGTAS/src/screens/RescuerDashboard.jsx`, `LIGTAS/src/lib/supabase.js` (`getSafeCheckinCounts()`, `getCheckinsFor(userIds)`), `LIGTAS/src/lib/i18n.js` (`rxSafe*` keys).

- [ ] Build it and check it in the mocked browser harness.

### Task 5: Verify, docs, go live, push

- [ ] Lint, translation check, `npm test`, build, browser checks.
- [ ] `SETUP.md` (section 15 or 24), `docs/TECHNICAL_IMPLEMENTATION.md`, progress log.
- [ ] Apply the migration live with `db query --remote -f`. Check with read-only queries that the functions exist and the counts are unchanged.
- [ ] Commit, then push `Ligtas2` and `main`.
