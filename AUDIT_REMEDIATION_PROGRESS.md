# LIGTAS audit remediation

## Baseline and working tree

- Branch `Ligtas2`. Starting revision and verified audit baseline `76f42431eb4cf7fb4ed0deacad02636b7e8656e9`. No commits between the audit baseline and the starting revision.
- The three pre-existing unstaged edits were `LIGTAS/SETUP.md`, `LIGTAS/supabase/functions/send-sms/index.ts`, and `LIGTAS/supabase/functions/send-sms/providers.ts`. The pre-existing untracked file was `LIGTAS/supabase/migrations/20261211110000_sms_one_part.sql`. The index had no staged changes.
- The remediation brief is available. The separate audit PDF and readiness prompt were unavailable in the supplied attachment and checked project locations. Prior statuses below reflect the brief when it identifies one.
- Current phase: P0–P2 implemented locally, documentation written, P3 admin statistics done locally; accessibility and responsive checks next. Since 10 December, on the owner's instruction, the work is live on the Supabase project and on `main` (see the milestone below).

## Existing implementation at baseline

- The baseline already includes household information and priority ranking, a guest public-map RPC, self and third-party SOS, responder tracking, citizen safety check-ins, emergency contacts, a PWA shortcut, and an SMS outbox. These are existing foundations and still require the specific workflow checks in the brief.

## Remediation checklist

The current status of every audit item, with evidence and remaining dependencies, is the table in `docs/FINAL_REMEDIATION_REPORT.md`. Update that table, not a copy here.

## Geographic references

- The Provincial Government inventory lists 24 barangays. [Santa Maria on the provincial website](https://bulacan.gov.ph/cities-and-municipalities/santa-maria/)
- The existing map boundary is attributed in source to OpenStreetMap relation 17642564. Official flood-susceptibility information is available from DENR-MGB through GeoRiskPH. [HazardHunterPH](https://hazardhunter.georisk.gov.ph/about-hazardhunterph)

## P0 drill and public hazards

- `20261211150000_emergency_drill.sql` adds an isolated schema with its own run state and server-side default-off switch. `drill-sms` can call only the existing mock provider. Admin → Security contains the bilingual exercise panel. Once applied to an isolated database, provision a dummy administrator with MFA and enable the drill using `update ligtas_drill.configuration set enabled = true where id = 1;`. The mock endpoint needs the isolated `SUPABASE_URL` and `SUPABASE_ANON_KEY`. No provider credentials are needed.
- `20261211151000_public_incident_hazards.sql` adds audited, explicit approval for verified public road hazards. Publications expire after six hours. Changes to incident status, type or coordinates withdraw the publication. The public RPC returns an opaque publication ID, category, generalized coordinates, verification state, and timestamps.
- Neither migration has been applied. The local Vite test server overrides the application backend URL to loopback. Database behavior still needs an isolated Supabase run.

## Milestone: local database verification (10 Dec, second session)

- All 63 migrations, including the eleven new `20261211110000`–`20261211154000` files, apply in order on a local PGlite database. None has been applied to the shared Supabase project. Nothing has been committed or pushed.
- The earlier session's 900-check database suite now passes (920 ok, 1 known stale check about center pin counts, failing since before this work). Old checks were rewritten where the new rules deliberately changed behaviour: rescuers claim and close calls only through `claim_incident_report` / `resolve_rescuer_incident`. Teams not on a call see only the dispatch list (no names, notes, live position, messages or household). Headcounts change only through `record_evacuation_center_headcount`. Alerts cannot set `created_at`. Service-role role changes go through `finish_rescuer_creation`.
- Fixes made during verification:
  - `20261211130000_sos_submission_reliability.sql`: removed the database refusal of a second self SOS while one is open. `submit_citizen_sos` already returns the open SOS for app retries. A hard refusal would block a new emergency whenever an old SOS was left open by mistake, and the existing `repeat_of` link already flags repeats.
  - `20261211121000_private_dispatch_data.sql`: the backup-team list policy read `incident_reports`, which other teams can no longer see, so "join as backup" lost its information. It now checks `rescuer_dispatch_queue`.
  - `20261211121000_private_dispatch_data.sql`: `call_household` again gives the team on the call names, assistance needs and the home landmark when the household's consent is current (the brief: "relevant household information required for assigned responsibilities"). Without current consent the team sees categories and ages only, as before. The new checks are kept: open, assigned call only, self SOS only.
- Checks run: lint (0 problems), `vite build` (ok), `node --test tests/evacuation.test.js tests/evacuation-sql.test.mjs` (6/6), SMS provider tests (35/35), database suite (920 ok).

## Milestone: SOS emergency-location corrections (brief §9)

- New migration `20261211121500_sos_location_corrections.sql` (not applied). `correct_sos_location(sos_id, lat, lng, place, reason)` lets three people change where an open SOS is: the reporter of an SOS for someone else, the team on the call, and admins. A self SOS still follows the phone through `share_sos_location`.
  - The signed original (`latitude`, `longitude`, `location`) is never changed, so the tamper check stays valid. The current place is stored in `corrected_latitude`, `corrected_longitude`, `corrected_location` and `location_corrected_at`. These are cleared on insert, so a correction cannot be planted.
  - Every change is kept in `sos_location_changes`. The reporter, the team on the call and admins can read it.
  - Each change is logged as "SOS location changed", which notifies the teams on the call and admins, plus the reporter when staff made the change (send-push `index.ts` and `messages.ts`).
  - Residents must pin inside Santa Maria. Staff may record a place across the boundary, which is flagged `outside_area`.
  - The dispatch list shows the coarse corrected place.
- App changes:
  - `callLocation`, `placeReport` and `citizenPoint` prefer the corrected place. A fresh live position still wins for a self SOS.
  - New `SosPlaceCorrection` component, shown in three places: the reporter's open third-party SOS, the admin report card, and the team's call card.
  - Admin cards show the current place.
  - Rescuer notifications include the change.
- Also fixed: the earlier session's `SosOutcomeControls` (cancel / report the person safe) used 17 text keys that did not exist, so it showed raw key names. English and Filipino text is now added. A key check script (scratchpad `i18n-check.mjs`) reports 0 missing.
- Tests:
  - Database suite: 24 new location-correction checks, all ok. Total 944 ok, plus the 1 known stale pin-count check.
  - `tests/callLocation.test.js`: 3/3.
  - Lint 0, build ok.

## Milestone: household evacuation help (brief §19–21)

- §19 and §20 were already in the working tree from the earlier session: risk level with reasons and a filter, and a refresh through realtime, a 60-second poll and a "list may be out of date" notice. Added: households that have already been evacuated or reported safe now sort after the others (`householdRanking.js`, rule 2). The admin list also refreshes when a household or a manual priority change is saved.
- §21: new migration `20261211160000_household_evacuation.sql` (not applied).
  - `household_evacuations` holds one open case per household. The stages are not evacuated, needs assistance, team assigned, moving, evacuated, safe and unknown. `household_evacuation_events` keeps the history.
  - `start_household_evacuation` is admin only. It checks that the team is a rescuer and that the center is open.
  - `update_household_evacuation`: admins can change everything. The assigned team can record only moving, evacuated, safe, not evacuated and unknown, and only on its own open case. A team is required for "assigned" and "moving", and a destination for "evacuated".
  - `evacuation_household` gives the team the members (names and needs only with current household consent, otherwise categories and ages), the barangay, and the contact, phone and home pin only when MDRRMO ticked "share the home with the team". Every look is recorded in the household access log.
  - Each step notifies the newly assigned team, and admins when a team records a step (send-push type `evacuation`).
- App:
  - Admin → Households: an evacuation section on each household card, a status filter and an open-cases count.
  - Rescuer → Active: an "Evacuation help" card for each assigned household, with the household on tap and the step buttons.
  - The privacy notice now says what the team sees and that the home pin is shared only for evacuation help.
- Checks: database suite green (29 new evacuation checks), `node --test` 9/9, lint 0, translation check 0 missing, `vite build` ok, esbuild syntax check of send-push and send-sms ok. Not yet seen on a real phone.

## Milestone: checks for the other session's migrations, and missing screens

- New database checks (scratchpad `pg/remediation-block.mjs`, 78 checks, all ok) for migrations that had none: SOS cancellation review (§10), historical hotspots and duplicate links (§17), the public hazard layer (§18), alert sources, barangay targets and corrections (§24), the drill (§7), audited exports (§26), and the new public flood history.
- Fixes found while checking:
  - My Reports showed "Withdraw" on a pending SOS. The new database rule refuses that, so the resident saw an error. Withdraw is now hidden for an SOS; the SOS sheet's reviewed cancel request is the way to cancel.
  - The lead team could review a cancel or "person is safe" request in the database but had no button. The call card now shows the review controls to the lead team, and the team's notifications list the request.
- New: `20261211161000_public_flood_history.sql` (not applied). `public_flood_history()` is open to guests and residents. It returns only squares of about 1 km with at least 3 verified flood reports in the last 3 years. Confirmed duplicates and SOS calls are excluded. The citizen map has a "Past flood reports" layer, off by default, that explains it is not a forecast and not the official flood map.
- New admin screens for database features that had none:
  - Alerts: the barangay box is now 24 tap-to-choose barangays from the inventory (the database refuses other names). Optional "Issued by", "Source" and an https link. "Correct" and "All-clear" on each sent alert, which need who issued it and the source; nothing is pre-filled.
  - Reports: "Same incident as another report" links a verified report to an earlier verified report of the same type within 1 km, so hotspots count it once. Nothing is deleted or merged, and the link can be removed.
- Browser checks with mocked data (scratchpad `perf/evac-ui.mjs`, `perf/admin-alerts-ui.mjs`; 30 + 14 checks, all ok; screenshots in scratchpad `shots-evac/`): rescuer evacuation card, citizen flood layer, admin alert correction and barangay chips, in English and Filipino, light and dark.
- Checks: database suite green (61 migrations; remediation 78, evacuation 29, location corrections 24), `node --test` 9/9, lint 0, translation check 0 missing, `vite build` ok.

## Milestone: admin statistics (§25)

- New "Current situation" section at the top of Admin → Analytics (`src/screens/admin/SituationSummary.jsx`). No database change; it counts from records the dashboard already loads. Households now also load when the Analytics tab is open.
- Shows: registered households (with people and barangays covered of 24), households with declared needs (and unverified needs), possibly exposed households, households with a verified open call, open SOS calls (and those without a team), open evacuation help, people in open centers, rescue teams available, bar lists by barangay, risk level, need and center status, and historical areas from the last 12 months.
- Rules from the brief: one row per household, so nothing is counted twice; exposure is labelled "not confirmed impact" and leaves out unverified reports; center space keeps documented and estimated capacity apart; enrolled households are labelled as not the whole population; drills are never counted. A "How these are counted" list explains each figure on screen.
- Checks: browser checks with mocked households (scratchpad `perf/situation-ui.mjs`, 20 checks, all ok, en light and tl dark; screenshots in scratchpad `shots-evac/`), database suite green (61 migrations), `node --test` 9/9, lint 0, translation check 0 missing, `vite build` ok. Not yet checked against real records or on a phone-sized screen.

## Milestone: live, and documented hazard history (10–11 Dec 2026)

- On the owner's instruction ("go live then push to main"):
  - all `20261211…` migrations applied to the live project;
  - send-push, send-sms, create-rescuer, report-integrity and drill-sms deployed;
  - `main` fast-forwarded to `Ligtas2` (317a620).
- Checked live without side effects:
  - all 19 new functions exist and record counts are unchanged;
  - SMS is still in test mode;
  - both admins have two-step sign-in;
  - a resident SOS and the rescuer call list were run inside a transaction that was undone.
- New: Historical hazard hotspots from the owner's Santa Maria inventory (spec and plan in `docs/superpowers/`).
  - `20261211170000_hazard_history.sql` (applied live: 14 places, 29 incidents, 12 shown to guests).
  - One resident map switch that also holds the LIGTAS flood squares, filters, and an admin manager with pin placing.
- Checks: hazard history database checks 31/31; `tests/hazardHistory.test.js` 5/5 (`node --test` 14/14); browser checks 56/56 (390 and 1280 px, en/tl, light/dark, admin pin placing); lint 0; translation check 0 missing; build ok.
- Waiting on someone outside: pins for Macaiban Bridge and the Bypass Road after an on-site check.

## Milestone: tests in the repository (§32), 11 Dec 2026

- The database checks moved from the session scratchpad into `LIGTAS/tests/database/run-checks.mjs`. Before, they were 17 build scripts that pasted blocks together. Now there is one file with the checks in 23 marked topics and a count per topic at the end. The checks themselves are unchanged, except:
  - the stale pin-count check now expects the pins update's numbers (30 pinned, 1 without a pin) and passes;
  - three unused variables were removed.
- New npm scripts: `npm test` (both parts), `npm run test:unit`, `npm run test:database` and `npm run test:setup` (installs PGlite with `--no-save`, so `package.json` and the lock file stay unchanged). No testing framework added.
- Results: `npm test` gives 14/14 unit tests and 1,083/1,083 database checks. The new test file passes lint with Node globals. Scanned for private data: only made-up phone numbers and the public Municipal Evacuation Center number from the inventory migration.
- Not moved yet: the browser checks with mocked data (`perf/*.mjs`, which need Edge and puppeteer-core). They are part of the §33 task.

## Milestone: docs brought up to the live state, 11 Dec 2026

- `LIGTAS/SETUP.md`:
  - new section 24 lists the 14 remediation migrations and 5 function deploys in order (for a new or separate project only; the live project already has them);
  - it also says what changes for staff: admin two-step, the short rescuer list, SOS cancel review, location corrections, headcounts, household evacuation help, alert corrections and all-clear, logged exports, duplicate links, documented hazard history and the drill switch;
  - section 5 now says how to add and remove admins;
  - section 23 said "three migrations" where it lists four; fixed.
- `docs/TECHNICAL_IMPLEMENTATION.md`: the header now says the `20261211…` work is live, and the flood squares are described under the "Historical hazard hotspots" switch.
- Left as they are: earlier entries in this log, which were true on their dates, and `docs/DEFENSE_DEMO_CHECKLIST.md`, which waits for the owner's go-ahead on defense preparation.
- Waiting on the owner's team: a list of evacuation center coordinates, still being confirmed. Do not change center pins until it arrives.

## Milestone: marked safe list, 11 Dec 2026

- The owner asked that rescuers also see who is safe, and chose option B (design and plan in `docs/superpowers/`):
  - admins get the full list;
  - rescuers see the safe status on their own evacuation cases and counts per barangay, without names.
- `20261211180000_marked_safe_lists.sql`:
  - `admin_safe_checkins()` (two-step admins): residents marked safe in the last 3 days, plus people from an SOS for someone else whose "person is safe" was accepted;
  - `safe_checkin_counts()` (rescuers and admins): counts per barangay, no names;
  - a read rule so the team on an open evacuation case sees the household holder's check-in, only if made after the case started.
- App:
  - the Dashboard's "Marked safe (3 days)" card opens the list (search, counts per barangay, "SOS still open" and "Confirmed safe by the team" tags);
  - the rescuer evacuation task shows the household's "I'm safe" with a reminder to confirm;
  - the rescuer Alerts tab shows the counts.
- Checks:
  - database: 22 new checks, `npm test` 1,105 + 18;
  - browser checks with mocked data: 57/57 (`perf/safe-ui.mjs`; 390 and 1280 px, English and Filipino, light and dark);
  - the earlier evacuation, situation and history browser checks still pass;
  - lint 0, translation check 0 missing, build ok.

## Fix: nearest evacuation center routing, 11 Dec 2026 (built and checked locally, not yet live)

- The owner's brief "Fix Nearest Evacuation Center Routing and Remove Unnecessary Location Messages", with the team's EVACUATION-CENTERS_RE-CHECKED.pdf and a pin for the Macaiban Bridge. Done before the rest of §30/§31.
- Cause: "Find an evacuation center" only considered centers with a recorded headcount. When the brief came in, no center had one, so every search ended with "No suitable center…". After headcounts were recorded, the choice was still the fastest by road among those few centers, not the nearest open one.
- App:
  - `evacuation.js`: nearest open center by the person's coordinates (haversine), then the first with a road route avoiding verified closures and high-risk zones (up to 8). A capacity nobody has recorded no longer rules a center out; full, closed, too-small and limited-access (when needed) centers still do.
  - Citizen dashboard: one tap opens the route screen with "Nearest open center: {name}, {distance} and about {time} by road". Without a location it asks for one and carries on by itself. A refused location or a route planner that cannot be reached shows a message and no route.
  - The pin-status lines ("Pin not yet checked on site", "Location not yet verified…") are removed from the citizen directory, center panels and route notice. Admins still see the status in *Centers*.
  - Admin and Rescuer maps: *Historical hazard hotspots* switch in the map key (same public places and flood squares as the citizen map).
- `20261211190000_confirmed_center_pins.sql` (not applied yet):
  - 25 pins moved to the PDF's coordinates and marked checked;
  - 6 centers get a note for an admin (Caysio, San Jose Patag ×2, Manggahan ×2);
  - the Macaiban Bridge is placed at 14.817760993, 120.975217094;
  - guarded on the live coordinates (read-only check: each of the 32 updates matches exactly one live row).
- Hazard hotspot coordinates (the team's "Hazard Hotspot Coordinate Verification" list, past incidents only), `20261211200000_hazard_hotspot_coordinates.sql` (not applied yet):
  - Bypass Road placed at DPWH post K0032 (approximate, estimated stretch ends in the note);
  - Macaiban Road and Sitio Gulod II moved to named landmarks (approximate);
  - Bagbaguin road section and Sitio Partida moved to the DPWH posts the 2020 reports name (exact);
  - 8 barangay reference points kept, with the list's notes;
  - guarded on the live values (read-only check: each update matches one row; all points inside Santa Maria). Incidents and sources unchanged.
- Checks:
  - database 1,125/1,125, including 9 center-pin and 11 hotspot-coordinate checks;
  - unit 24/24;
  - browser checks with test data, 390 px and 1280 px: nearest chosen, route from the person to the pin, rerouting after leaving the route, no removed messages, refused location, planner down, Macaiban on the admin and rescuer maps;
  - lint 0, translation check 0 missing, build ok.

## Verification and next task

- Application directory is `LIGTAS/`. Start with `npm run build` there. Keep development, testing, notification sinks, and restores isolated from live operations.
- Checks: `npm run test:setup` once, then `npm test` in `LIGTAS/` (see `LIGTAS/SETUP.md`, "Running the checks").
- Written: `docs/TECHNICAL_IMPLEMENTATION.md` (§38), `docs/DEFENSE_DEMO_CHECKLIST.md` (§39), `docs/FINAL_REMEDIATION_REPORT.md` (§42, with the remediation table).
- Next tasks, in the agreed order:
  1. ~~bring the docs up to date with the live state~~ (done 11 Dec);
  2. accessibility and responsive checks (§30) and offline behaviour (§31);
  3. the remaining browser tests (§33);
  4. self-review (§34);
  5. the backup write-up (§35);
  6. extra audit logging.
- Real-phone checks are still up to the owner.
