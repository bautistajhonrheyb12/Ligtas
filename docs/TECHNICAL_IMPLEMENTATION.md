# LIGTAS technical implementation

This describes the code on `Ligtas2` as of 13 December 2026. File paths are relative to `LIGTAS/`. Figures describe application settings and local test results. See [LIGTAS setup](../LIGTAS/SETUP.md) for migration and Edge Function order.

## Stack

- Preact single-page app built with Vite, served by Vercel at www.ligtassmb.com. Works as an installable PWA.
- Supabase: Postgres with row-level security, Auth (email, Google, anonymous guests), Realtime, Storage, and Deno Edge Functions (`send-push`, `send-sms`, `drill-sms`, `report-integrity`, `create-rescuer`).
- Maps: Leaflet with OpenStreetMap tiles. Road routing: Valhalla (public FOSSGIS server by default, or `VITE_ROUTING_URL`).

## Geographic tagging

- Reports and SOS can carry a latitude and longitude (GPS or a pin the person places) and a text place. A self SOS can be saved while the phone is still finding its location.
- The database checks the position with `inside_santa_maria()`. This is a polygon of the municipal boundary from OpenStreetMap relation 17642564, with about 500 m of slack (`20261107090000_location_checks.sql`). Out-of-area positions and impossible travel can block ordinary reports. For self SOS, these location checks flag the request for staff. A third-party SOS pin must be inside the service area.
- There are no barangay boundary polygons in the system. Authoritative boundaries were not available, and none were drawn. Barangays are stored as names. Alerts accept only the 24 names in the Santa Maria inventory (`validate_alert_barangays`, `src/lib/centers.js` `BARANGAYS`). "Sto. Tomas" and "Tabing Bakod" are treated as the same barangay.

## Household hazard exposure detection

`src/lib/householdRanking.js` `householdExposure`, with areas from `src/lib/hazards.js` `hazardZones`.

- A household is exposed when its saved home pin falls inside a hazard area on the map, or its barangay is named in a current alert. Town-wide alerts apply to everyone and do not change the order.
- Hazard areas are circles around map points, with fixed radii in metres:
  - official high-risk danger zone: 150
  - verified flood: 120
  - other verified hazard (fire, landslide): 100
  - caution zone: 100
  - low caution: 70
  - unverified report: 80
  - verified road closure: 35
- These circles are operational markers placed by staff and verified reports. They are **not** scientific flood-susceptibility boundaries. Official susceptibility data (DENR-MGB / GeoRiskPH) is not loaded into the system.

## Household vulnerability identification

- With consent (`give_priority_consent`), a resident lists household members in `priority_members`. For each member they record a relationship, birth year and needs (for example bedridden, wheelchair, pregnant, infant).
- `member_categories()` derives the priority categories from what is declared. Age-based categories come from the birth year. Staff can mark a member as verified, but an unverified person is never left out or ranked lower.
- Teams see names, ages, needs and assistance notes only when the household consented to the current wording. Otherwise they see categories and ages. The home pin is admin-only unless an admin shares it for evacuation help. Each look is written to `household_access_log`.

## Household risk classification

`householdRisk` in `src/lib/householdRanking.js` gives a level and a stated reason. It is a rule list, not a score:

| Level | Rule |
| --- | --- |
| High | Home inside a verified hazard area, and at least one priority person |
| Moderate | Any recorded exposure (area or barangay alert), or priority people with no exposure |
| Unknown | No home pin or no household size recorded |
| Low | None of the above recorded |

Unverified reports never raise the level. An open emergency call keeps its own priority and is not turned into a risk level.

## Priority rescue ranking

`rankHouseholds` sorts households. Each rule only decides between households that are equal on every rule before it. There are no points or weights.

1. An open call first, by its urgency (Critical, Urgent, Normal).
2. Households already reached (latest evacuation help closed as evacuated or safe) go after the others.
3. An administrator's adjustment (raised, automatic, lowered), always recorded with a reason.
4. Hazard exposure (home in a hazard area, then barangay named in an alert).
5. More priority people first.
6. Name, so the order is stable.

## Automatic priority recalculation

The admin list is recalculated in the browser whenever its inputs change. Inputs reach it through:

- Realtime subscriptions to households, priority members, adjustments, evacuation cases, reports, map points and alerts.
- A 60-second refresh.
- A reload when the connection recovers.

If data could not be refreshed, a "list may be out of date" notice is shown. Nothing is recalculated on the server, so two admins see the same order only when they have the same data loaded.

## Household evacuation tracking

`20261211160000_household_evacuation.sql`:

- `household_evacuations` holds one open case per household, with the stages not evacuated, needs assistance, assigned, moving, evacuated, safe and unknown. `household_evacuation_events` keeps the history.
- Only admins start a case or assign a team. The assigned team can record moving, evacuated, safe, not evacuated and unknown on its own open case. "Evacuated" needs a destination.
- Assigning a team notifies that team. A step the team records notifies admins (send-push type `evacuation`).
- One person tapping "I'm safe" does not close a household case.

## Evacuation center capacity calculation

`src/lib/centers.js` `centerCapacity`, `centerLoad`.

- Capacity is `documented` (one number), `estimated` (a low–high range) or `unverified`. With a range, fullness is measured against the low end, so a center shows "near capacity" early.
- Available space is capacity minus current headcount, never below zero. A real over-capacity headcount is kept and shown as full.
- "Near full" is at 85 % of capacity. "Full" means no space even at the high end.
- Headcounts change only through `record_evacuation_center_headcount` (admins). It accepts ±1 or ±10 steps, or a full recount. A recount must name the version it replaces, so two admins cannot silently overwrite each other. Each change stamps `occupancy_updated_at`.
- Centers without a verified capacity are shown as "capacity unknown", never as a number.

## Suitable center recommendation

`src/lib/evacuation.js`.

- `centerSuitability` leaves out a center that is:
  - closed or has no pin;
  - full;
  - left with too little room for the household by its recorded headcount;
  - marked as limited access, when the household needs wheelchair access (accessible centers then come first).
- A capacity or headcount nobody has recorded does not rule a center out. The route screen says the capacity is not confirmed.
- `nearestCenters` sorts the rest by straight-line (haversine) distance from the person's coordinates and drops any inside a verified closure or high-risk zone.
- `findReachableCenter` asks the route planner for a road route to each, nearest first (up to 8), with the hazard areas to avoid. The first route that passes `assessRoute` is used.
  - "No route" and "no road nearby" move on to the next center.
  - Any other error (offline, planner down) stops the search and the citizen gets a message, never a guessed route.
- The dashboard opens the route screen for that center with "Nearest open center: {name}, {distance} and about {time} by road" (the route's own figures). Without a location it asks for one and carries on once the first fix arrives. A refused location ends the wait.
- In navigation the route is worked out again when the person leaves it (3 fixes over 10 s, at most every 20 s) or a new hazard blocks it.
- Up to 12 of the nearest centers are timed by road in the background for the directory list only ("6 min by road").
- Closed, full and unreachable centers stay in the directory, with the reason, but are never recommended.

## Hazard-aware routing

`src/lib/hazards.js`, `src/lib/routing.js`, `src/lib/navigation.js`.

- Verified closures are sent to Valhalla as areas to avoid. Verified hazards are also avoided. Each area is an octagon, kept under the router's limit of 10 km of outline and 100 points.
- Caution zones and unverified reports do not change the route but are listed as warnings.
- The areas around the person's own position are left out, so they can always leave.
- After routing, `assessRoute` checks the returned line again. A route that still crosses a hazard is never labelled safe.
- Public road hazards (`public_incident_hazards`, published by an admin for 6 hours) are rounded to a 0.002° cell. Their radius is widened by 160 m to cover that rounding.
- Limitations:
  - The public Valhalla server has no service guarantee. The app sends at most one request every 1.5 s and gives up after 15 s.
  - Routing quality depends on OpenStreetMap road data.

## Historical hotspot generation

`20261211152000_historical_incident_hotspots.sql`, admin screen `src/screens/admin/HistoricalHotspots.jsx`.

- `historical_incident_hotspots(start, end, type)` (admins only) counts incidents on a grid of 0.005° squares (about 550 m). Only these count:
  - verified incidents;
  - resolved incidents that were verified first.
- Excluded:
  - rejected, cancelled and pending reports;
  - SOS calls;
  - reports an admin confirmed as a duplicate of an earlier verified report of the same type (`manage_incident_duplicate`; the link can be removed).
- Squares with at least 2 incidents are drawn. Drill runs live in a separate schema and never appear.
- For residents and guests, `public_flood_history()` (`20261211161000`) returns only squares of about 1 km (0.01°) with at least 3 verified flood reports in the last 3 years. It includes the count and the latest year, and nothing about any single report. The citizen map shows these squares under the "Historical hazard hotspots" switch (see below), off by default, with the note that they are not a forecast and not the official flood map.
- Hotspots describe past reports. They do not predict.

### Documented hazard history

`20261211170000_hazard_history.sql`, `src/lib/hazardHistory.js`, `src/components/HazardHistoryKey.jsx`, admin `src/screens/admin/HazardHistoryManager.jsx`.

- **Data:** past incidents documented in news reports and agency advisories, in two closed tables.
  - `hazard_history_sites` has one row per map pin: barangay, coordinates, and how exact the pin is (`exact`, `approximate` or `unplaced`).
  - `hazard_history_incidents` has one row per incident: hazard types, date (or date of the report), what happened, severity, road status, verification and sources.
  - One incident reported by several outlets is one row with several sources. The same description on the same day at the same place is refused.
- **Seed:** the "Santa Maria, Bulacan Historical Hazard Hotspot Inventory" (10 Dec 2026), Tables 1 and 2, as written.
  - 14 places and 29 incidents.
  - Macaiban Bridge / Pasong Tumana gets the LIGTAS team's pin (14.817760993, 120.975217094, `exact`) from `20261211190000_confirmed_center_pins.sql`, about 10 m from the bridge deck point in the team's coordinate verification list.
  - `20261211200000_hazard_hotspot_coordinates.sql` applies that list:
    - Macaiban Road: the R. Mercado Street junction (`approximate`);
    - Sitio Gulod II: the Lupang Pangarap landmark (`approximate`);
    - Bagbaguin road section and Sitio Partida: the DPWH kilometre posts the 2020 reports name, K0031 and K0042 (`exact`);
    - Bypass Road: placed at DPWH post K0032 inside the flooded stretch (`approximate`), with the stretch's estimated ends in its note;
    - the other 8 keep their PhilAtlas barangay reference points (`approximate`), with notes on what still needs a local check.
  - Every pin is inside the town outline; the update skips any pin an admin has moved.
  - These are past incidents: nothing in routing, alerts or household risk reads them.
  - The live Admin and Rescuer maps have a *Historical hazard hotspots* switch (off by default) that draws the same public places and flood squares (`usePublicHazardHistory` in `HazardHistoryKey.jsx`).
  - Table 3 (no location) is not stored.
- **Reading:**
  - `public_hazard_history()` (guests and residents) returns placed, visible places with their incidents and no admin fields.
  - `staff_hazard_history()` (verified admins) returns everything.
- **Writing:** `manage_hazard_history_site` / `manage_hazard_history_incident` (verified admins only) check:
  - barangay names against the 24-barangay list;
  - pins inside the town outline;
  - https source links;
  - dates in the past.
- **Map:** the resident map (guests too) has one "Historical hazard hotspots" switch, off by default.
  - Pins are coloured by the kind of hazard most recorded there: water, road or bridge, landslide, fallen tree. A filled pin is an exact spot, a hollow ring a barangay reference point, and every pin has a clock mark.
  - Places at the same point share a pin.
  - The panel always shows the notice that the record does not mean the hazard is happening now or will happen.
  - Filters: hazard type, barangay, year, verification.
  - LIGTAS's own verified flood squares (`public_flood_history`) are under the same switch and hide while a filter is on.
  - The key separates past records, official hazard maps (HazardHunterPH link) and live alerts.
- **Admin:** in the admin map's history mode, admins see the same pins and a list of every place. They can edit places, place or move a pin by tapping the map, and add, correct or remove incidents and sources.
- **Isolation:** history is never read by `hazardZones`, routing, household exposure or risk, or the situation figures.

## Situation summary for administrators

`src/screens/admin/SituationSummary.jsx`, shown at the top of Admin → Analytics as "Current situation". It adds no database function. Everything is counted in the browser from records the dashboard already loads, with the same helpers the other admin pages use.

- Households (from `staff_household_list`, one row per household account, so no one is counted twice):
  - registered households, the people in them, and how many of the 24 barangays have at least one. The screen says these are households enrolled in LIGTAS, not the population of Santa Maria;
  - households with a declared need, and how many declared needs staff have not verified yet;
  - possibly exposed households: a home pin inside a hazard area (`hazardZones`, unverified reports left out) or a barangay under an active alert (`householdExposure`). Labelled "exposure only, not confirmed impact";
  - households with a verified open call, and how many more are still waiting for review.
- Operations:
  - open SOS calls, how many have no team, and other open reports;
  - open household evacuation help, how many are moving now, and how many reached a center or safety in the last 7 days (latest case per household);
  - people in open centers, counted only where a headcount was recorded. Space left keeps documented capacity apart from estimated capacity (`centerLoad`);
  - rescue teams available out of all teams, with the same rules as the Teams page (`teamStatus`).
- Bar lists: households by barangay, household risk level (`householdRisk`), people by declared need, and center status.
- Historical areas: the number of verified incidents and areas of repeated incidents in the last 12 months, from `historical_incident_hotspots`. If that function is unavailable, the card says so.
- Drill runs are stored in a separate schema and never appear. A "How these are counted" list on the screen repeats these rules.

## Localized alert targeting

- An alert names target roles and, optionally, barangays. Residents read an alert only if it is town-wide or names their barangay (`is_alert_recipient`). Push notifications use the same rule (`push_subscribers`). Guests see town-wide alerts only.
- Alerts can carry who issued them, the source and an https link (`20261211154000`).
- A correction or all-clear (`revise_local_alert`, admins only) needs an authority and a source. It is a new alert to the same people, and the original ends. Both are kept in `alert_revisions`.

## Self SOS and third-party SOS

- **Self SOS:** the phone's position is sent with the SOS and, while it is open, refreshed through `share_sos_location`. `submit_citizen_sos` uses a request key so a retry after a dropped connection returns the same SOS. A new self request also reuses an existing open self SOS.
- **Third-party SOS** (`request_mode = 'other'`): the reporter places a pin for the person in danger and names them. The reporter's own phone position is not used. The emergency location can be corrected later by:
  - the reporter;
  - the team on the call;
  - an admin.

  `correct_sos_location` stores the change next to the signed original (which is never changed) and keeps every change in `sos_location_changes`. Residents must pin inside Santa Maria.
- Cancelling or "the person is safe" is a request (`request_sos_outcome`). It closes the SOS only after the lead team or an admin reviews it with a note. The reporter cannot cancel an open SOS directly.

## Safety check-ins ("I'm safe")

`20261211090000_safe_checkin_sync.sql`, `20261211180000_marked_safe_lists.sql`, `src/lib/safeList.js`, `src/screens/admin/SafeList.jsx`, `src/screens/rescuer/SafeCounts.jsx`.

- `mark_safe()` saves the resident's latest check-in. With an open SOS of their own, it also adds "I am safe." to the SOS conversation and logs *Marked safe*; the team and admins are notified. The SOS stays open until a responder or admin closes it.
- Family members see "Safe" on their Home tab for 24 hours.
- **Admins:** `admin_safe_checkins()` (two-step sign-in required) lists, for the last 3 days:
  - residents whose latest check-in is Safe, with name, barangay, time and whether their own SOS is still open;
  - people in an SOS for someone else whose "the person is safe" request was accepted, with the name typed in the SOS and no barangay.

  The Dashboard's "Marked safe (3 days)" card opens it, with a search and a count per barangay. There are no locations or phone numbers.
- **Rescuers:**
  - `safe_checkin_counts()` gives counts per barangay, no names (Alerts tab).
  - On an open household evacuation case, the assigned team can read the household account holder's check-in, but only one made after the case started (`evacuation_team_sees_checkin`). A check-in from before the emergency never shows.
  - Outside their own calls and cases, rescuers still see no names.
- One person's check-in never marks their household safe.

## Rescue assignment

- An admin assigns a team, or a rescuer takes an open call with `claim_incident_report`. The first team wins, and a second gets "Another team already took this call".
- Backup teams can be added, and they see the call.
- Teams not on a call see only a coarse dispatch list (`rescuer_dispatch_queue`), not names, notes or live positions.
- There is no automatic dispatch: a person always assigns or takes a call.

## Rescuer tracking and ETA

`src/lib/sosTracking.js`.

- The team's position comes from `rescuer_locations`. It is "live" up to 1 minute old, "last seen" up to 10 minutes, and "lost" after that.
- The route is requested again after the team moves 150 m or 2 minutes pass, never more often than every 30 s. While an SOS is open, data is also re-read every 20 s in case the live connection dropped.
- The ETA is Valhalla's travel time for the route, scaled by the share of the route still left. It is an estimate from road data, not a promise.

## Anti-prank mechanisms

Ordinary-report restrictions leave SOS available. A clear admission of fabrication places a submission in **Paused**. An admin uses **Verify** to release a paused SOS for dispatch or **Reject** to record the review reason. A full citizen account suspension blocks new ordinary reports and SOS. Open SOS requests, emergency calling and account appeals remain available.

| Mechanism | What it does | Where |
| --- | --- | --- |
| Report limits | 3 ordinary reports in 10 minutes, 10 a day, at most 3 waiting for review. SOS: 3 new requests in 10 minutes. | `20261119110000_report_limits.sql` |
| Content flags | Test words, prank phrases, keyboard gibberish, repeated and copied messages are flagged for staff in English, Filipino and Taglish. Explicit fabrication goes to the Paused queue. | `20261203120000_report_checks.sql`, `20261211212000_pause_explicit_prank_reports.sql` |
| Clustering | Same kind within 300 m and 2 hours from different people is grouped as corroboration. | `20261203130000_trust_and_clustering.sql` |
| Trust and strikes | Only admin-confirmed false reports count. By default the first triggers a warning, the second pauses ordinary reports for 7 days, and the third pauses them until review. Admins can also suspend an account manually. | `20261203130000_trust_and_clustering.sql`, `20261212090000_block_suspended_citizen_sos.sql` |
| Device code | A random code per app install, not a fingerprint. A shared phone is marked, never refused. | `20261203130000_trust_and_clustering.sql` |
| Location checks | Out-of-area locations and impossible GPS jumps are flagged. A flagged self SOS can still be saved. | `20261107090000_location_checks.sql`, `20261211080000_third_party_sos.sql` |
| Integrity | Server signatures detect changes to submitted report fields. v3 excludes mutable priority needs and the reporter account link. Verification also reads legacy signatures. | `report-integrity` function |

## Automated SMS triggers

`20261211100000_sms_notifications.sql`, `20261211110000_sms_one_part.sql`, `supabase/functions/send-sms`.

- When a resident's own SOS is saved, each emergency contact who agreed gets one text. The text is queued in `sms_outbox` in the same transaction as the SOS.
- A third-party SOS texts nobody.
- Optional, off by default:
  - a monitored dispatch number;
  - status texts (assigned, on the way, resolved), one per step.
- SMS starts **off**. `mock` mode queues and records everything but sends nothing. `live` needs an admin to choose it and the provider secrets (PhilSMS, Semaphore or Twilio).
- Each message has a unique key, so it is never queued twice. Failed sends are retried with growing waits. A send that timed out is not resent, because it may have arrived.
- A problem with texts never stops or slows an SOS.

## Authorization and privacy safeguards

- `current_user_role()` trusts the role only with a live, non-banned Auth session (`20261211120000`). Admin actions need the second sign-in factor (aal2). Staff accounts are created only through the `create-rescuer` function.
- Row-level security on every table. New tables grant nothing to the API by default. Sensitive work goes through `SECURITY DEFINER` functions with `search_path = ''`.
- Full call details (name, phone, notes, live position, messages, household) are visible only to:
  - the assigned team;
  - backup teams;
  - admins.
- Household information is shared by consent, and every staff look is logged.
- Exports (`export_incident_report_summary`) leave out names, notes and places, and are recorded in `account_audit`.
- Deleting an account clears the account links from retained incident reports and specified compliance logs. Retained reports can still contain details supplied at submission.
- Public map data (guest map, public hazards, flood history) is generalized on the server, not just hidden in the app.

## Simulation isolation

`20261211150000_emergency_drill.sql`, `src/screens/admin/DrillPanel.jsx`.

- The drill state lives in a separate `ligtas_drill` schema that the API cannot read. It has no links to reports, notifications or texts.
- It is off on every installation until enabled directly in the database (`update ligtas_drill.configuration set enabled = true`). No signed-in user can switch it on.
- `drill-sms` can call only the mock SMS provider.
- The local database checks confirm a drill run creates no reports, notifications or texts.

## Automated checks

`LIGTAS/tests/`, run with `npm test` (setup steps in `LIGTAS/SETUP.md`, "Running the checks"). No testing framework is added: the checks use Node's built-in test runner and PGlite, an in-memory PostgreSQL that is installed locally and not listed in `package.json`.

- The 75 unit tests cover client logic, evacuation headcount queries in PGlite, and mocked requests to `report-integrity` and `send-push`.
- `tests/database/run-checks.mjs` applies all 83 migrations in order and runs 1,440 checks across 38 topics. It exercises row-level security, database functions and triggers as admins with and without two-step sign-in, rescuers, residents, guests, signed-out users and the service role.
- Automated checks use local stand-ins for Auth, Storage and pg_net. Hosted Edge Functions and real-device delivery require separate verification.

## Known limitations

- The 10–11 December 2026 rollout is documented in the [final remediation report](FINAL_REMEDIATION_REPORT.md). The 13 December QA changes were verified locally. Hosted deployment and real-phone verification are pending for this QA batch.
- No barangay boundary polygons or official flood-susceptibility layer. Exposure uses staff map points and verified reports.
- Routing depends on a free public Valhalla server and OpenStreetMap road data.
- Real SMS needs provider credits and an approved sender ID. Delivery has not been verified.
- Push notifications depend on each browser's push service. iPhones need the app installed to the home screen.
- The priority list is recalculated in each admin's browser, not on the server.
