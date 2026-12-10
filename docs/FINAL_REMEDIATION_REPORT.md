# LIGTAS audit remediation: final implementation report

Branch `Ligtas2`, starting from `76f4243`. Status as of 10 December 2026. Nothing in this round has been committed, pushed, deployed or applied to the shared Supabase project. See `AUDIT_REMEDIATION_PROGRESS.md` for the running log, `docs/TECHNICAL_IMPLEMENTATION.md` for how each mechanism works, and `docs/DEFENSE_DEMO_CHECKLIST.md` for the defense.

"Implemented locally" means the code and migrations are written and pass the local checks below, but have **not** run against a live database or on real phones.

## Remediation table

| Audit item | Feature | Original status | Current status | Implementation evidence | Test evidence | Remaining dependency |
| --- | --- | --- | --- | --- | --- | --- |
| 11.5–11.7, 12.9, 13.1–13.2 | Backend roles, session revocation, staff creation | Vulnerable / partial | Implemented locally | `20261211120000_verified_staff_authorization.sql`, `create-rescuer` | Database suite: session, grant and audit-fix checks pass | Apply to Supabase; verify on an isolated project |
| 13.3–13.5, 13.8 | Private call data, consent-based household access, audited exports | Partial | Implemented locally | `20261211121000_private_dispatch_data.sql`, `20261211122000_audited_report_exports.sql`, privacy notice | Database suite: teams not on a call see only the dispatch list; export checks (4) | MDRRMO decision on retention |
| 13.11 | Isolated emergency drill | Missing | Implemented locally | `20261211150000_emergency_drill.sql`, `DrillPanel.jsx`, `drill-sms` | Drill checks (9): off by default, no reports, notifications or texts | Isolated project for the defense |
| §8 | SOS submission reliability | Partial | Implemented locally | `20261211130000_sos_submission_reliability.sql` (request keys, repeats linked, not refused) | One-open-SOS checks (20) | Real-phone check |
| §9 | Third-party SOS emergency location | Missing | Implemented locally | `20261211121500_sos_location_corrections.sql`, `SosPlaceCorrection.jsx`, `callLocation.js` | Location-correction checks (24); `tests/callLocation.test.js` (3) | Real-phone check |
| 4.1–4.12 | Hazard-aware routing, suitable centers, occupancy | Partial | Implemented locally | `evacuation.js`, `hazards.js`, `centers.js`, `20261211140000_evacuation_headcounts.sql` | `tests/evacuation*.test.*` (6); headcount checks in the database suite | Verified center data from MDRRMO; route checks on real devices |
| 1.1–1.2, 1.5 | Barangay coverage and filtering | Partial | Partially implemented | 24-barangay inventory used for alerts and center filters (`barangays.js`, `centers.js`); municipal boundary kept | Alert barangay checks (database) | Authoritative barangay boundaries (none drawn) |
| 1.6–1.7, 12.4 | Historical hotspots | Missing | Implemented locally | `20261211152000_historical_incident_hotspots.sql`, `HistoricalHotspots.jsx`, `LinkDuplicate.jsx`; public `20261211161000_public_flood_history.sql` and "Past flood reports" layer | Hotspot checks (16), flood-history checks (5), browser checks | Enough verified history to be meaningful |
| 7.8 | Verified public incident layer | Missing | Implemented locally | `20261211151000_public_incident_hazards.sql`, `PublishHazard.jsx` | Public hazard checks (12): only verified hazards, rounded place, no personal fields, withdrawn on change | MDRRMO publication criteria |
| 2.10, 3.4, 3.6–3.10, 8.5 | Household risk, priority refresh, household evacuation | Partial | Implemented locally | `householdRanking.js`, `HouseholdsPanel.jsx`, `EvacuationTasks.jsx`, `20261211160000_household_evacuation.sql` | Evacuation checks (29); browser checks of the rescuer card (en/tl, light/dark) | Real-phone check with a team |
| 6.8 | SOS cancellation and safety verification | Missing | Implemented locally | `20261211131000_sos_outcome_review.sql`, `SosOutcomeControls.jsx` (resident, lead team, admin) | Cancellation checks (19) | Push delivery check |
| 9.3, 9.9 | Duplicates and anti-prank | Partial | Implemented locally | Existing limits, flags, clustering and trust kept; idempotent SOS; admin duplicate linking | Existing suites (report checks 40, trust 36) plus new duplicate checks | None |
| §22 | Automated SMS | Partial | Implemented locally; live delivery unverified | `send-sms` (PhilSMS, Semaphore, Twilio adapters), `20261211110000_sms_one_part.sql` | Provider tests (35); SMS database checks (69); mock mode only | Credits; approved sender ID; a real delivery test |
| §23 | Emergency contacts | Implemented at baseline | No change needed | `20261211100000_sms_notifications.sql` (already live) | SMS database checks | None |
| 5.5–5.7 | Alert sources, corrections, all-clear | Partial | Implemented locally | `20261211154000_alert_sources_and_revisions.sql`; admin barangay chips, source fields, Correct / All-clear | Alert checks (13); admin browser checks (14) | Authorized official sources |
| 12.1, 12.3 | Operational statistics | Partial | Implemented locally | `SituationSummary.jsx` ("Current situation" at the top of Analytics); no new database function | Browser checks with mocked households (20, en/tl, light/dark) | Check the figures against real records with MDRRMO staff |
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
| Database suite on local PGlite, 61 migrations | Green. Remediation 78, household evacuation 29, location corrections 24, plus all earlier suites. One known stale pin-count check excluded. |
| `node --test` (evacuation, evacuation SQL, call location) | 9 / 9 pass |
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

- None of the `20261211…` migrations or the updated Edge Functions are live.
- There are no barangay boundary polygons or official flood-susceptibility layer.
- Routing relies on a free public server.
- Real SMS delivery is not verified.
- The priority list is recalculated in each admin's browser.

## Readiness

- **Defense demonstration:** ready once a separate demo Supabase project has the migrations and dummy accounts (see the checklist). Without it, steps 9–16 can be shown only with the Drill panel.
- **Real-world operation:** not ready to claim. The new database rules must first be applied and checked on an isolated project, then on the live project with MDRRMO's approval. They also need tests on real phones and verified center data. SMS needs a real delivery test.
