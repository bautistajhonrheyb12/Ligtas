# Historical Hazard Hotspots: design

Date: 2026-12-10. Source: the owner's request and "Santa Maria, Bulacan Historical Hazard Hotspot Inventory" (14 locations, 29 incidents, 26 references, dated 10 Dec 2026).

## Intent

Show where in Santa Maria floods, river overflow, impassable roads and bridges, landslides and road obstructions have been documented in the past, with what happened, when, how sure the record is, and the source. It is a record of the past. It is not a forecast, not a live condition, and not an alert.

## Goals

- One map switch, "Historical hazard hotspots", on the resident map (guests see the same map) and in the admin map's existing history mode.
- Pins from database records, never hard-coded. Click a pin to see the place, barangay, how exact the pin is, and every documented incident there: date, hazard type, what happened, severity, road impact, verification, and source links.
- The notice, always visible in the panel and the legend: "This location has a documented history of hazardous incidents. This marker does not indicate that the hazard is currently occurring or will occur in the future."
- Filters: hazard type, barangay, year, verification.
- Admins can add and correct records, and place or move a pin after checking the spot.

## Non-goals and anti-goals

- No prediction, no risk score, no shading of whole barangays.
- History never changes evacuation routes, hazard zones, household exposure, household risk or the situation figures. A bridge that flooded in 2020 must never appear closed today.
- No official hazard-susceptibility layer is drawn. LIGTAS has no official data for one. The legend explains the difference and keeps the HazardHunter link.
- No coordinates are guessed. The two "TO BE VERIFIED" places (Macaiban Bridge / Pasong Tumana, and the Bypass Road section) stay off the map until an admin places their pins.
- The inventory's Table 3 (records with no location) is not stored, as the inventory says.

## Approaches (owner chose A)

- **A, chosen:** one "Historical hazard hotspots" switch. Documented records show as pins. LIGTAS's own verified flood-report squares (`public_flood_history`, already built) show in the same layer as dashed squares. One legend explains both.
- B: two separate switches. Rejected: two "history" layers side by side confuse residents.
- C: drop the LIGTAS squares from the resident map. Rejected: it hides real local evidence.

## Data (my call)

- `hazard_history_sites`, one row per map pin:
  - code (`SM-LOC-001`), name, barangay (one of the 24, or empty when the source does not say);
  - latitude and longitude, empty until placed;
  - precision `exact` / `approximate` / `unplaced`, where `unplaced` exactly when there are no coordinates;
  - coordinate note, Google Maps search text, a `hidden` flag, created/updated times and who updated it.
- `hazard_history_incidents`, one row per incident:
  - code (`SM-INC-001`), site, hazard type (the inventory's 7 types), incident date and an optional date note (for example "date of report" or "13–14 Nov");
  - weather event, what happened, severity, road status;
  - verification `verified` / `partial`;
  - sources (a list of outlet, title, date and https link), created/updated times.
- One incident reported by several outlets is one row with several sources, so nothing is counted twice.
- Access:
  - Tables are closed to everyone.
  - Residents and guests read through `public_hazard_history()`, which returns only placed, not hidden sites and their incidents, with no admin fields.
  - Admins read everything through `staff_hazard_history()` and write through `manage_hazard_history_site` / `manage_hazard_history_incident`. Every write is checked: barangay list, coordinates inside Santa Maria, https links, and lengths.
- Seed: one migration inserts the inventory's 14 sites and 29 incidents with their sources, exactly as written (approximate PhilAtlas points; empty coordinates for the two unplaced sites).

## Map display (my call)

- **Colour by hazard group:**
  - water: flood, flash flood, river overflow, river current;
  - road or bridge impassable;
  - landslide / rockslide;
  - fallen tree / road obstruction.
- **Pin style:**
  - A filled pin means an exact spot. A hollow ring means an approximate barangay reference point, and its panel says "approximate: somewhere in this barangay".
  - The pin has a dashed outline and a small clock mark, so it never looks like a live hazard or report.
- **Overlapping pins:** sites at the same point (SM-LOC-003 and 004) share one pin whose panel lists both.
- **Legend:** the four colours, exact vs approximate, the LIGTAS-report squares, the notice, and a short "Map layers mean different things" note:
  - historical hotspots = past records;
  - official hazard susceptibility = HazardHunter (outside LIGTAS);
  - active alerts and danger zones = now.
- **Filters:** shown with the legend when the layer is on. They narrow both the pins and each panel's incident list.
- Off by default; loaded only when switched on.

## Admin (my call)

- In the admin map's history mode, the same pins plus a "Documented hazard history" list.
- Each site shows its incident count and a "No pin yet" mark when unplaced.
- **Edit site:** name, barangay, precision, notes, hide. "Place pin" lets the admin click the map.
- **Add/edit incident:** all fields and sources.
- The existing squares from LIGTAS reports stay as they are.

## Checks

- **Database checks** (PGlite):
  - guests and residents see only placed, not hidden sites and no admin fields, and cannot write;
  - admins can write, and bad input is refused;
  - the seed counts are 14 sites, 29 incidents and 12 placed sites;
  - history never appears in routing or household data.
- **Browser checks:**
  - the switch, pins, panel and filters, in English and Filipino, light and dark, phone and desktop;
  - admin pin placement.

## Left to the builder

Exact colours from the existing palette, marker size, and wording in Filipino.
