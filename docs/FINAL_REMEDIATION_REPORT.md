# LIGTAS audit remediation: final implementation report

Branch `Ligtas2`, starting from `76f4243`. Status as of 11 December 2026. On the owner's instruction, every item below is live: the `20261211…` migrations are applied to the live Supabase project, the changed Edge Functions are deployed, and the code is on `Ligtas2` and `main` (served at www.ligtassmb.com). See `AUDIT_REMEDIATION_PROGRESS.md` for the running log, `docs/TECHNICAL_IMPLEMENTATION.md` for how each mechanism works, and `docs/DEFENSE_DEMO_CHECKLIST.md` for the defense.

"Live" means applied to the live project and checked there without side effects (read-only queries, guest API calls, and a resident SOS and rescuer call list run inside a transaction that was undone). It does **not** mean tested on real phones; those checks are listed under remaining dependencies.

## Remediation table

| Audit item | Feature | Original status | Current status | Implementation evidence | Test evidence | Remaining dependency |
| --- | --- | --- | --- | --- | --- | --- |
| 11.5–11.7, 12.9, 13.1–13.2 | Backend roles, session revocation, staff creation | Vulnerable / partial | Live (10–11 Dec 2026) | `20261211120000_verified_staff_authorization.sql`, `create-rescuer` | Database suite: session, grant and audit-fix checks pass | Apply to Supabase; verify on an isolated project |
| 13.3–13.5, 13.8 | Private call data, consent-based household access, audited exports | Partial | Live (10–11 Dec 2026) | `20261211121000_private_dispatch_data.sql`, `20261211122000_audited_report_exports.sql`, privacy notice | Database suite: teams not on a call see only the dispatch list; export checks (4) | MDRRMO decision on retention |
| 13.11 | Isolated emergency drill | Missing | Live (10–11 Dec 2026) | `20261211150000_emergency_drill.sql`, `DrillPanel.jsx`, `drill-sms` | Drill checks (9): off by default, no reports, notifications or texts | Isolated project for the defense |
| §8 | SOS submission reliability | Partial | Live (10–11 Dec 2026) | `20261211130000_sos_submission_reliability.sql` (request keys, repeats linked, not refused) | One-open-SOS checks (20) | Real-phone check |
| §9 | Third-party SOS emergency location | Missing | Live (10–11 Dec 2026) | `20261211121500_sos_location_corrections.sql`, `SosPlaceCorrection.jsx`, `callLocation.js` | Location-correction checks (24); `tests/callLocation.test.js` (3) | Real-phone check |
| 4.1–4.12 | Hazard-aware routing, suitable centers, occupancy | Partial | Live (10–11 Dec 2026) | `evacuation.js`, `hazards.js`, `centers.js`, `20261211140000_evacuation_headcounts.sql`; nearest-center fix (11 Dec, built and checked locally, not yet live): nearest open center by the person's coordinates, then the first with a safe road route; `20261211190000_confirmed_center_pins.sql` (25 pins from the team's re-checked list, 6 notes) | `tests/evacuation*.test.*` (8); headcount and center-pin checks in the database suite; browser checks (phone and desktop) | Apply the center-pin migration; admin check of the 6 noted centers; route checks on real devices |
| 1.1–1.2, 1.5 | Barangay coverage and filtering | Partial | Partially implemented | 24-barangay inventory used for alerts and center filters (`barangays.js`, `centers.js`); municipal boundary kept | Alert barangay checks (database) | Authoritative barangay boundaries (none drawn) |
| 1.6–1.7, 12.4 | Historical hotspots | Missing | Live (10–11 Dec 2026) | `20261211152000_historical_incident_hotspots.sql`, `HistoricalHotspots.jsx`, `LinkDuplicate.jsx`; `20261211161000_public_flood_history.sql`; documented hazard history `20261211170000_hazard_history.sql` (14 places, 29 incidents from the Santa Maria inventory), `hazardHistory.js`, `HazardHistoryManager.jsx`, one "Historical hazard hotspots" map layer | Hotspot checks (16), flood-history checks (5), hazard history checks (31), `tests/hazardHistory.test.js` (5), browser checks (56) | Macaiban Bridge pin (`20261211190000_confirmed_center_pins.sql`) and the coordinate verification list (`20261211200000_hazard_hotspot_coordinates.sql`: Bypass Road placed, 4 pins refined), both not yet live; field checks of the points the list marks as estimates; refine barangay reference points |
| 7.8 | Verified public incident layer | Missing | Live (10–11 Dec 2026) | `20261211151000_public_incident_hazards.sql`, `PublishHazard.jsx` | Public hazard checks (12): only verified hazards, rounded place, no personal fields, withdrawn on change | MDRRMO publication criteria |
| 2.10, 3.4, 3.6–3.10, 8.5 | Household risk, priority refresh, household evacuation | Partial | Live (10–11 Dec 2026) | `householdRanking.js`, `HouseholdsPanel.jsx`, `EvacuationTasks.jsx`, `20261211160000_household_evacuation.sql` | Evacuation checks (29); browser checks of the rescuer card (en/tl, light/dark) | Real-phone check with a team |
| 6.8 | SOS cancellation and safety verification | Missing | Live (10–11 Dec 2026) | `20261211131000_sos_outcome_review.sql`, `SosOutcomeControls.jsx` (resident, lead team, admin) | Cancellation checks (19) | Push delivery check |
| 9.3, 9.9 | Duplicates and anti-prank | Partial | Live (10–11 Dec 2026) | Existing limits, flags, clustering and trust kept; idempotent SOS; admin duplicate linking | Existing suites (report checks 40, trust 36) plus new duplicate checks | None |
| §22 | Automated SMS | Partial | Live in test mode; real delivery unverified | `send-sms` (PhilSMS, Semaphore, Twilio adapters), `20261211110000_sms_one_part.sql` | Provider tests (35); SMS database checks (69); mock mode only | Credits; approved sender ID; a real delivery test |
| §23 | Emergency contacts | Implemented at baseline | No change needed | `20261211100000_sms_notifications.sql` (already live) | SMS database checks | None |
| 5.5–5.7 | Alert sources, corrections, all-clear | Partial | Live (10–11 Dec 2026) | `20261211154000_alert_sources_and_revisions.sql`; admin barangay chips, source fields, Correct / All-clear | Alert checks (13); admin browser checks (14) | Authorized official sources |
| 12.1, 12.3 | Operational statistics | Partial | Live (10–11 Dec 2026) | `SituationSummary.jsx` ("Current situation" at the top of Analytics); no new database function | Browser checks with mocked households (20, en/tl, light/dark) | Check the figures against real records with MDRRMO staff |
| 14.6, 14.8–14.10 | Responsive layout, accessibility, translations | Verification requested | Partially verified | All new text in English and Filipino | Translation check: 0 missing; screenshots at 390 px and 1280 px | Real devices and a screen reader |
| 13.9 | Backup, restore, deployment | Verification requested | Not started | None | None | An authorized isolated restore target |

## Fixed in this round (found while checking)

- A pending SOS showed "Withdraw" in My Reports. The new rule refuses that, so residents would have seen an error. It is now hidden for an SOS; the SOS sheet's reviewed request is the way to cancel.
- The lead team could review a cancel request only in the database. The call card now has the controls, and the team's notifications show the request.
- The admin alert form took barangays as free text, which the new database rule refuses unless the name is in the inventory. It is now 24 tap-to-choose barangays.
- Corrections and duplicate links existed only in the database. Both now have admin screens.
- An earlier session's location rule left the backup-team list empty, and `call_household` hid more than intended. Both were fixed before this round (see the progress log).

## Test and build results (local)

| Check | Result |
| --- | --- |
| Database checks on local PGlite (`npm run test:database`, `LIGTAS/tests/database/run-checks.mjs`), 63 migrations | 1,105 / 1,105 pass in 24 topics: remediation 78, hazard history 31, marked safe list 22, household evacuation 29, location corrections 24, plus all earlier topics. The old pin-count check was brought up to date with the pins update (30 pinned, 1 without a pin). |
| Unit tests (`npm run test:unit`: evacuation, evacuation SQL, call location, hazard history, marked safe list) | 18 / 18 pass |
| SMS provider tests | 35 / 35 pass |
| ESLint | 0 problems |
| Translation check | 0 missing keys |
| `vite build` | OK |
| Edge Function syntax (esbuild) | send-push, send-sms OK |
| Browser checks with mocked data | 44 / 44 pass (rescuer evacuation card, citizen flood layer, admin alerts) |

## Required configuration (names only)

- App: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, optional `VITE_ROUTING_URL`.
- `send-sms`: `SMS_PROVIDER` and the provider's secrets (`PHILSMS_API_TOKEN`, `PHILSMS_SENDER_ID`, or the Semaphore / Twilio equivalents). Already set on the project.
- `send-push`: VAPID keys (already set).
- Drill: enabled only by a database statement, on an isolated project.

## Known limitations

- Nothing has been checked on real phones yet.
- Historical records are not shown for the two places without a checked pin.
- There are no barangay boundary polygons or official flood-susceptibility layer.
- Routing relies on a free public server.
- Real SMS delivery is not verified.
- The priority list is recalculated in each admin's browser.

## Readiness

- **Defense demonstration:** the owner chose to use the live project. The checklist still has to be updated for that (dummy accounts, no real SOS, the Drill panel for emergency steps).
- **Real-world operation:** live, but not ready to claim as operational. It still needs MDRRMO's approval, tests on real phones, verified center data, and a real SMS delivery test.
