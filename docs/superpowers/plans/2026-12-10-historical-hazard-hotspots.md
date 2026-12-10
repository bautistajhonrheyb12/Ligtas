# Historical Hazard Hotspots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Documented past hazard incidents in Santa Maria, stored in the database and shown as one "Historical hazard hotspots" map layer for residents, guests and admins. Admins can manage the records.

**Architecture:**
- Two closed tables: sites, which are pins, and incidents, which belong to a site.
- Read through two SECURITY DEFINER functions, one public (placed, visible sites only) and one for admins. Two admin write functions.
- One front-end module (`src/lib/hazardHistory.js`) filters, groups and draws, and is shared by the citizen map and the admin map.
- The existing `public_flood_history` squares move under the same switch.

**Tech Stack:** Postgres/Supabase migrations, Preact, Leaflet, PGlite check block, puppeteer browser checks.

**Spec:** `docs/superpowers/specs/2026-12-10-historical-hazard-hotspots-design.md`

## Global Constraints

- History never feeds `hazardZones`, routing, `householdExposure`, `householdRisk` or `SituationSummary`.
- No guessed coordinates. Sites without coordinates have `precision = 'unplaced'` and are never returned to the public.
- Notice text (English) is fixed: "This location has a documented history of hazardous incidents. This marker does not indicate that the hazard is currently occurring or will occur in the future."
- All visible UI text is in English and Filipino through `i18n.js` / `i18n-admin.js`. Incident descriptions stay as recorded (English).
- Preact only, no new dependencies. Run `match-eol.cjs` before committing; never `sed -i` CRLF files.
- Barangay names must pass the existing `alert_barangay_key` list (24 names). Coordinates must pass `inside_santa_maria`.

## Review Focus

- Two sites at the same coordinates (SM-LOC-003/004) must show as one pin listing both. Test: grouping in `tests/hazardHistory.test.js`.
- A filter that empties a site removes the pin, and does not leave an empty panel. Test: `filterSites` in `tests/hazardHistory.test.js`.
- An incident with a date note (for example "report") must still sort and filter by year. Test: year filter on SM-INC-002.
- An admin moving a pin to outside Santa Maria must be refused. Test: database block.
- A guest calling the admin read function must be refused. Test: database block.

---

### Task 1: Database tables, functions and seed

**Files:**
- Create: `supabase/migrations/20261211170000_hazard_history.sql`
- Test: scratchpad `pg/hazard-history-block.mjs`, chained into `run-suite.sh`

**Interfaces:**
- Produces:
  - `public_hazard_history() returns jsonb`: an array of sites `{code, name, barangay, latitude, longitude, precision, coordinate_note, incidents:[{code, hazard_type, incident_date, date_note, weather_event, description, severity, road_status, verification, sources:[{outlet,title,published,url}]}]}`.
  - `staff_hazard_history() returns jsonb`: the same, plus `id`, `map_search`, `hidden`, `updated_at`, unplaced sites and incident `id`. Admins only.
  - `manage_hazard_history_site(site jsonb) returns uuid`: insert when there is no `id`, otherwise update.
  - `manage_hazard_history_incident(incident jsonb) returns uuid`: the same, plus `{"id":…, "delete":true}` to delete.
- Hazard types: `Flood`, `Flash flood`, `River overflow`, `River current`, `Impassable road`, `Impassable bridge`, `Landslide`, `Fallen tree / road obstruction`.

- [ ] Step 1: Write the block checks:
  - seed counts are 14 sites, 29 incidents, 12 placed, 2 unplaced;
  - anon `public_hazard_history()` returns 12 sites and no `hidden` or `map_search` keys;
  - anon and citizen get 42501 on `staff_hazard_history` and both manage functions;
  - admin (aal2 session) can insert or update a site and an incident;
  - refused input: a barangay outside the list, coordinates outside Santa Maria, `precision='exact'` without coordinates, an http link, an empty description;
  - a hidden site disappears from the public read;
  - deleting a site with incidents is refused;
  - `hazardZones`-related tables are unchanged, which in practice means no new rows in `map_points` or `incident_reports`.
- [ ] Step 2: Run the suite and check that the block fails (the function does not exist).
- [ ] Step 3: Write the migration:
  - tables with RLS on and all privileges revoked;
  - checks;
  - `updated_at` triggers;
  - the four functions;
  - the seed of the inventory's Tables 1 and 2, with the source lists taken from the references.
- [ ] Step 4: Run `bash run-suite.sh` alone. Expect "hazard history ok".

### Task 2: Shared front-end module

**Files:**
- Create: `src/lib/hazardHistory.js`, `tests/hazardHistory.test.js`
- Modify: `src/lib/supabase.js` (CRLF): `getPublicHazardHistory()`, `getStaffHazardHistory()`, `saveHazardHistorySite(site)`, `saveHazardHistoryIncident(incident)`

**Interfaces:**
- `HAZARD_GROUPS`: a map from hazard type to group `water | road | landslide | obstruction`. Each group has `{stroke, fill}`.
- `filterSites(sites, {type, barangay, year, verification})`: returns sites with only the matching incidents. Sites with none are dropped.
- `filterOptions(sites)`: returns `{types, barangays, years, verifications}`, sorted.
- `groupByPoint(sites)`: returns `[{latitude, longitude, sites}]`. Sites match when their coordinates agree to 6 decimals.
- `drawHazardHistory(layer, sites, {t, lang})`: draws the Leaflet markers and popups.
  - A filled marker for `exact`, a hollow ring for `approximate`, a dashed outline and a clock mark.
  - The popup lists each site: name, barangay, a precision line, the notice, and the incidents (newest first) with source links (`target=_blank rel=noreferrer`).

- [ ] Step 1: Write `tests/hazardHistory.test.js`:
  - filter by type, barangay, year (SM-INC-002 dated 2015-07-10 matches 2015) and verification;
  - empty sites are dropped;
  - `groupByPoint` merges 003/004;
  - `filterOptions` years are descending.
- [ ] Step 2: Run `node --test tests/hazardHistory.test.js` and check that it fails.
- [ ] Step 3: Implement the module and the supabase.js wrappers. The public read returns `[]` when the function is missing (PGRST202), the same as `getPublicFloodHistory`.
- [ ] Step 4: Run the tests and check that they pass.

### Task 3: Resident and guest map

**Files:** `src/screens/citizen/CitizenMap.jsx`, `src/components/MapLegend.jsx` (optional `extra` node rendered after the groups), `src/lib/i18n.js`, CSS in the stylesheet that holds `.map-key` and `.report-marker`

- [ ] Rename `shown.floodHistory` to `shown.history`, with the label `historyTitle` "Historical hazard hotspots".
- [ ] When the switch is on, load both `getPublicHazardHistory()` and `getPublicFloodHistory()` once, then draw the squares first and the pins after.
- [ ] Legend group:
  - the four colour samples, the exact and approximate samples, and the squares sample;
  - the notice;
  - the three-meanings note with the HazardHunter link.
- [ ] Add filters (four `<select>` elements) through the legend's `extra`, only while the layer is on.
- [ ] Translations in English and Filipino.
- [ ] Browser check: switch on, 11 pins (12 sites, 003/004 merged); the Tumana popup lists 3 incidents with the notice; the barangay filter "Caysio" leaves 1 pin; en/tl, light/dark, 390 px and 1280 px; no page errors.

### Task 4: Admin map and record management

**Files:**
- Create: `src/screens/admin/HazardHistoryManager.jsx`
- Modify: `src/screens/admin/AdminMap.jsx`, `src/screens/AdminDashboard.jsx` (CRLF), `src/lib/i18n-admin.js`

- [ ] In history mode, `AdminOperationsMap` also gets `documented` (sites) and draws them with `drawHazardHistory` above the existing grid. Legend group as in Task 3.
- [ ] The manager is shown below `HistoricalHotspots` while history mode is on:
  - a list of sites (code, name, barangay, incident count, "No pin yet");
  - a site form (name, barangay select, precision, coordinate note, map search, hidden) with "Place pin on map", which sets the placing state; the next map click fills the latitude and longitude;
  - an incident list per site, with an add/edit form (fields from Task 1, sources as rows of outlet, title, published, url) and delete.
- [ ] Errors are shown inline in both languages.
- [ ] Browser check: history mode shows the list with 14 sites and 2 "No pin yet"; placing a pin calls `manage_hazard_history_site` with clicked coordinates (mocked); en/tl.

### Task 5: Verify, go live, push

- [ ] Run lint, the i18n check, `vite build`, `node --test`, and the database suite (alone).
- [ ] Apply the migration live with `db query --remote --yes -f`.
- [ ] Read-only check: 14 sites / 29 incidents / 12 public.
- [ ] Anon REST call to `public_hazard_history` returns 12.
- [ ] Commit, push Ligtas2 and main, and wait for www.ligtassmb.com to serve the new build.
- [ ] Update `AUDIT_REMEDIATION_PROGRESS.md`, `docs/TECHNICAL_IMPLEMENTATION.md` (historical hotspot section) and `docs/FINAL_REMEDIATION_REPORT.md` (row 1.6–1.7).
