# Live Rescuer Tracking and SOS Timeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the person who sent an SOS watch their assigned rescuer approach (map, route, distance, arrival estimate, freshness, seven-step timeline), with the rescuer side feeding it.

**Architecture:** One migration adds a narrow row-level read rule on `rescuer_locations` (and the rescuer's photo) for the reporter of an open, assigned SOS, an `In progress` stage and an `Acknowledged` event; the existing realtime channel (`subscribeToTable`) delivers positions under that rule. Pure tracking logic lives in `lib/sosTracking.js`, the data flow in a `useSosTracking` hook, the UI in a citizen panel plus map layers. The rescuer app auto-shares on "I'm on the way", sends a 30 s heartbeat, gets "Rescue started", and records acknowledgements.

**Tech Stack:** Preact 10, Vite, Supabase (Postgres RLS, realtime, storage, Edge Function `send-push`), Leaflet, Valhalla routing (`lib/routing.js`).

**Spec:** `docs/superpowers/specs/2026-12-02-live-rescuer-tracking-design.md`

## Global Constraints

- No changes to rate limits (`src/lib/limits.js` must equal the database), location checks, report integrity signatures, session revocation, two-step admin sign-in or terms acceptance.
- Sending an SOS is never slowed, blocked or given an extra step.
- Every visible string in English and Filipino: citizen `src/lib/i18n.js`, rescuer `src/lib/i18n-rescuer.js`, admin `src/lib/i18n-admin.js`. `src/lib/tours.js` stays in step with the screens.
- Thresholds (verbatim from the spec): position "Live" up to 60 s old; "Last seen N min ago" 1–10 min; "Location not updating" over 10 min; citizen point = live position if updated within the last 2 min, else the SOS position; new route when the rescuer moved more than 150 m or 2 min passed, never more often than every 30 s; heartbeat at least every 30 s; acknowledged after 2 s on screen; "Resolved" card at most 10 min.
- Preact only; no new dependencies. Colours only through `tokens.css` use variants (`-bg`, `-text`, `-line`) so the dark look works.
- No simulated GPS or made-up arrival times in app code.
- The live database and `send-push` change only with the owner's OK. Commit and push only when the owner says "push" (to Ligtas2, then Ligtas2:main); "Checkpoint" steps below mean lint + build, not a commit.
- Test tools live in the session scratchpad (`scratchpad/pg` PGlite harness, `scratchpad/perf` puppeteer checks with the mock files), as in earlier work.

## Review Focus

1. A rescuer refuses or lacks location permission when "I'm on the way" turns sharing on: the stage change must still be saved and the citizen sees "Location not shared". (Task 5)
2. The routing service fails or times out: straight-line distance labelled "straight-line", no time shown, the next attempt no sooner than 30 s. (Task 3)
3. The SOS is resolved, withdrawn or unassigned while the panel is open: rescuer marker and route vanish at once. (Task 3)
4. A leftover position row from a rescuer whose app closed long ago: "Location not updating", no route or time. (Task 3)
5. The citizen's own phone has no live fix (permission refused) or goes offline: the SOS position is used; offline shows the last known rescuer position with its age and an offline note. (Task 3)

---

### Task 1: Database rules, stage and events

**Files:**
- Create: `LIGTAS/supabase/migrations/20261203090000_sos_tracking.sql`
- Test: `scratchpad/pg/tracking-block.mjs`, assembled into `scratchpad/pg/test11.mjs` by `scratchpad/pg/build11.mjs` (same pattern as `build10.mjs`)

**Interfaces:**
- Produces:
  - `response_stage` check allows `'In progress'`; `log_incident_report_event` (replace, based on the 20261102090000 body) also logs `In progress`; `report_events_request_push` (replace, based on 20261119090000) also forwards `Acknowledged` and `In progress`.
  - `public.sos_responder_for(rescuer uuid) returns boolean` — security definer; true when the caller is the `reporter_id` of a report with `report_type = 'SOS'`, `status = 'Verified'`, `assigned_to = rescuer`, `response_stage in ('Assigned','En route','On scene','In progress')`.
  - Policy `"Reporters see the rescuer on their open SOS"` on `rescuer_locations` for select: `public.sos_responder_for(rescuer_id)`.
  - `public.my_sos_responder(report uuid) returns table (rescuer_id uuid, display_name text, avatar_path text)` — rows only for the caller's own open assigned SOS.
  - Storage policy on `storage.objects` for select, bucket `avatars`: `public.sos_responder_for(((storage.foldername(name))[1])::uuid)`.
  - `public.acknowledge_report(report uuid) returns void` — callable by a rescuer who can see the report, or a verified admin; inserts one `report_events (action 'Acknowledged')` if none exists; no-op otherwise; refuses citizens.
  - Grants: execute on the three functions to `authenticated`.

- [ ] **Step 1: Write the failing test block** `tracking-block.mjs` (setup: c1 sends an SOS, admin assigns r1, r1 and r2 share positions, r1 has `avatars/<r1>/a.jpg`):
  - `reporter sees the assigned rescuer's position` — c1 `select rescuer_id from rescuer_locations` → exactly `[r1]`
  - `another citizen sees no rescuer position` — c2 → 0 rows
  - `my_sos_responder gives name and photo path to the reporter only` — c1 → 1 row (`display_name` 'Team Alpha', `avatar_path` set); c2 → 0
  - `the rescuer photo is readable by the reporter only` — c1 select on `storage.objects` for r1's photo → 1; c2 → 0
  - `access ends when the SOS is resolved / unassigned / withdrawn` — after each change (reset between), c1 → 0 rows from both `rescuer_locations` and `my_sos_responder`
  - `an assigned non-SOS report gives no access` → 0 rows
  - `acknowledge_report writes once` — r1 twice → one `Acknowledged` event; verified admin → still one
  - `acknowledge_report refuses citizens and unverified admins` — c1 and `admin:password-only` → error or no new event
  - `rescuer can set In progress, citizen cannot` — r1 update `response_stage = 'In progress'` ok and an `In progress` event exists; c1 → error
  - `push trigger forwards Acknowledged and In progress` — `net.calls` gains rows whose body action is each of the two
- [ ] **Step 2: Run** `node build11.mjs && node test11.mjs mig-now` with the current migrations → the block's checks FAIL (functions missing, 0 rows).
- [ ] **Step 3: Write the migration** with the interfaces above, wrapped in `begin; … commit;`, header comment in plain words like the other migrations.
- [ ] **Step 4: Run** with the migration copied into `mig-now` → block passes; the rest of the suite unchanged (only the known stale pin-count check fails).

### Task 2: Notifications for the new events

**Files:**
- Modify: `LIGTAS/supabase/functions/send-push/messages.ts` (`reportNotices`), `LIGTAS/supabase/functions/send-push/index.ts:28` (`NOTIFY_ACTIONS`)
- Test: `scratchpad/perf/push-messages-test.mts` (run with `node`, which strips types)

**Interfaces:**
- Consumes: event actions `Acknowledged`, `In progress` from Task 1.
- Produces: reporter notices, SOS only for `Acknowledged`.

- [ ] **Step 1: Write the failing test** importing `reportNotices` from `messages.ts`:
  - `Acknowledged on an SOS tells the reporter` — notices has one entry with `users: [reporter]`; `message('en').title` = `'A responder has seen your SOS'`; `message('tl').title` = `'Nakita na ng isang responder ang iyong SOS'`
  - `Acknowledged on a non-SOS report tells nobody` → `[]`
  - `In progress tells the reporter` — `message('en').title` = `'Your rescue has started'`; `message('tl').title` = `'Nagsimula na ang pagsagip sa iyo'`
- [ ] **Step 2: Run** `node scratchpad/perf/push-messages-test.mts` → FAIL.
- [ ] **Step 3: Add the two cases** in `reportNotices` using the existing `citizen(report, {...})` helper and the actor skip; add both actions to `NOTIFY_ACTIONS`.
- [ ] **Step 4: Run** the test → PASS.

### Task 3: Citizen tracking logic, data and panel

**Files:**
- Create: `LIGTAS/src/lib/sosTracking.js`, `LIGTAS/src/lib/useSosTracking.js`, `LIGTAS/src/screens/citizen/SosTracking.jsx`
- Modify: `LIGTAS/src/lib/supabase.js` (three functions), `LIGTAS/src/screens/CitizenDashboard.jsx` (render the panel where the `.sos-live-banner` is, ~line 513), `LIGTAS/src/lib/i18n.js`, `LIGTAS/src/citizen.css`
- Test: `scratchpad/perf/sos-tracking-logic.mjs` (node assertions), `scratchpad/perf/sos-tracking-ui.mjs` + mock layer `scratchpad/perf/mock-tracking.js`

**Interfaces:**
- Consumes: Task 1 rules and functions.
- Produces:
  - `sosTracking.js`: `SOS_STEPS` = `['submitted','acknowledged','assigned','enRoute','arrived','inProgress','resolved']`; `sosTimeline(report, { acknowledged }) → [{ key, done, current }]`; `positionFreshness(updatedAt, now) → { state: 'live'|'stale'|'lost'|'none', minutes }`; `citizenPoint(report, now) → { latitude, longitude, accuracy, isLive } | null`; `routeDue(last, rescuer, now) → boolean` where `last = { at, latitude, longitude } | null`; `trackedSos(reports) → report | null` (most recent open SOS with a rescuer, else most recent open SOS).
  - `supabase.js`: `getMySosResponder(reportId) → { rescuerId, name, photoUrl | null } | null` (rpc + 600 s signed link); `getTrackedRescuerPosition(rescuerId) → { latitude, longitude, accuracy_m, updated_at } | null`; `acknowledgeReport(reportId) → Promise<void>`; `isSosAcknowledged(reportId) → boolean` (reads own report's `report_events`).
  - `useSosTracking({ reports, lang }) → { report, timeline, responder, position, freshness, citizen, route, offline }` with `route = { distanceM, durationS | null, coords | null, straight }`.
  - `<SosTracking tracking t lang onClose />`.

- [ ] **Step 1: Write the failing logic test** `sos-tracking-logic.mjs`:
  - `freshness: 30 s live, 5 min stale (minutes 5), 11 min lost, null none`
  - `citizenPoint: live position 90 s old used (isLive true); 3 min old → SOS position (isLive false); neither → null`
  - `routeDue: no last route → true; 20 s and 400 m → false; 40 s and 160 m → true; 40 s and 100 m → false; 125 s and 0 m → true`
  - `timeline: verified SOS no rescuer → submitted done, current acknowledged; acknowledged → acknowledged done; assigned implies acknowledged; En route → enRoute current; On scene → arrived current; In progress → inProgress current; Resolved → all done`
  - `trackedSos: picks newest open SOS with a rescuer over a newer one without; ignores Resolved and non-SOS`
- [ ] **Step 2: Run** → FAIL (module missing). **Step 3:** implement `sosTracking.js`. **Step 4:** run → PASS.
- [ ] **Step 5: Write the failing UI test** `sos-tracking-ui.mjs` with `mock-tracking.js` (answers `rpc/my_sos_responder`, `rescuer_locations`, `report_events`, valhalla `route` with a fixed 2-point route, and lets the test change the report and position via `window.__setTracking`), at 412 px and 1280 px:
  - `waiting: open SOS without rescuer shows the timeline with "Waiting for a rescuer"`
  - `tracking: shows name, "Live", distance and "about N min" from the route`
  - `stale/lost/none: 5 min → "Last seen 5 min ago"; 20 min → "Location not updating" and no time; no row → "Location not shared"` (Review Focus 4)
  - `routing fails: distance labelled "straight-line", no time; no new route request within 30 s` (Review Focus 2)
  - `realtime move: a new position arrives → distance updates without reload`
  - `resolved while open: rescuer marker and route gone at once; "Resolved" card; closes on button` (Review Focus 3)
  - `resolved more than 10 min ago: no card` (mock `resolved_at` 11 min in the past)
  - `a stage change is announced in a polite live region` (its text changes from "Rescuer assigned" to "En route")
  - `citizen without fix / offline: SOS position used; offline note with last-seen age` (Review Focus 5)
  - `SOS still sends in under 1500 ms` (rerun `flows-test.mjs` SOS checks)
- [ ] **Step 6: Run** → FAIL. **Step 7:** implement the three supabase functions, the hook (subscribe only while a tracked SOS has a rescuer; refetch on open and `onRealtimeRecovered`; 15 s tick for freshness; abortable `requestRoutes` gated by `routeDue`), the panel, the dashboard wiring and strings (en + tl). **Step 8:** run → PASS. **Step 9: Checkpoint.**

### Task 4: Map layers and the report timeline

**Files:**
- Modify: `LIGTAS/src/lib/map.js` (add `drawRescuer(layer, { position, name, photoUrl, freshness })` and `drawRoute(layer, coords)`), `LIGTAS/src/screens/citizen/CitizenMap.jsx` (new prop `tracking`; fit rescuer, citizen and route once when tracking starts), `LIGTAS/src/screens/citizen/MyReports.jsx` (SOS reports use `sosTimeline`), `LIGTAS/src/citizen.css`, `LIGTAS/src/dark.css` only if a Leaflet element needs it
- Test: extend `sos-tracking-ui.mjs`

**Interfaces:**
- Consumes: `useSosTracking` output (Task 3), `sosTimeline`.

- [ ] **Step 1: Add failing checks:** `map shows a rescuer marker with initials or photo and a route line`; `map fits rescuer and citizen on first tracking`; `stale marker is dimmed and labelled`; `My reports shows the same seven steps for an SOS`; `dark look: no contrast failures on the panel and marker` (run `uiaudit/run.mjs` citizen 360 with `AUDIT_SCHEME=dark` and the tracking mock).
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement. **Step 4:** run → PASS. **Step 5: Checkpoint.**

### Task 5: Rescuer and admin side

**Files:**
- Create: `LIGTAS/src/lib/useAcknowledgeOnView.js` — `useAcknowledgeOnView(ref, report, { enabled })`: IntersectionObserver, ≥ 2 s visible while `document.visibilityState === 'visible'`, SOS only, calls `acknowledgeReport` once per report per session.
- Modify: `LIGTAS/src/screens/RescuerDashboard.jsx` (`nextStage` gains `'On scene': 'In progress'`; the stage button shows "Rescue started" after "I'm on scene" while "Mark resolved" stays; `advance()` to `En route` on an SOS starts sharing if off; heartbeat: while sharing and assigned to an open SOS, re-send the last fix if 30 s passed without one), `LIGTAS/src/screens/rescuer/CallCard.jsx` and the map call sheet (use the hook / call on open), `LIGTAS/src/screens/admin/ReportsPanel.jsx` (hook on SOS cards), `LIGTAS/src/lib/i18n-rescuer.js`
- Test: `scratchpad/perf/rescuer-tracking.mjs` (mock-push-rescuer + recorder + geolocation layer)

**Interfaces:**
- Consumes: `acknowledgeReport` (Task 3), Task 1 stage and function.

- [ ] **Step 1: Write the failing test:**
  - `"I'm on the way" on an SOS saves En route and starts sharing` — PATCH with `response_stage: 'En route'` and an upsert to `rescuer_locations`
  - `permission refused: En route still saved, sharing stays off, a toast explains` (Review Focus 1)
  - `heartbeat: no movement for 32 s → a second upsert`
  - `"Rescue started" after "I'm on scene" saves In progress; "Mark resolved" still offered at every stage`
  - `SOS card on screen 2 s → one acknowledge_report call; scrolled away within 1 s → none`
  - `admin Reports: SOS card on screen 2 s → one acknowledge_report call`
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement. **Step 4:** run → PASS. **Step 5: Checkpoint.**

### Task 6: Tours, SETUP.md, full regression and hand-off

**Files:**
- Modify: `LIGTAS/src/lib/tours.js` (citizen SOS step body, en + tl: they will see the rescuer coming), `LIGTAS/SETUP.md` (new section: SOS tracking — who sees what, the migration, redeploy `send-push`, freshness rules, real-phone test)

- [ ] **Step 1:** Run all checks: `flows-test.mjs` (10/10), `tour-spots.mjs` + `tour-timing.mjs` for the three roles, `brief-checks.mjs`, `gobag-test.mjs`, `uiaudit` dark + light for citizen 360, rescuer 412, admin 1280 (0 contrast failures), lint (0 errors), `vite build`, `match-eol.mjs`.
- [ ] **Step 2:** Report to the owner with numbered live steps: (1) apply `20261203090000_sos_tracking.sql` with `db query --remote` inside a transaction — only on their OK; (2) `npx supabase functions deploy send-push --use-api --no-verify-jwt` — only on their OK; (3) "push"; (4) the two-phone test.
