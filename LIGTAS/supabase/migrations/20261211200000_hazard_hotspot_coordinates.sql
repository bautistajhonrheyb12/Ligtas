-- Historical hazard hotspots: pins from the LIGTAS team's "Hazard Hotspot
-- Coordinate Verification" (field-check companion to the 10 Dec 2026
-- inventory). These are places of PAST incidents, shown only on the
-- "Historical hazard hotspots" map layer; they are not live hazards and do not
-- change routes or alerts. Incidents, dates and sources are not changed.
--
-- * SM-LOC-003 Macaiban Road: the barangay reference point is replaced by the
--   Macaiban Road / R. Mercado Street junction (still approximate: the exact
--   stretch closed in 2018 is not confirmed).
-- * SM-LOC-004 Sitio Gulod II: the Lupang Pangarap vicinity landmark, instead
--   of sharing the San Jose Patag reference point (approximate: the quarry face
--   still needs a field check).
-- * SM-LOC-010 Bocaue–San Jose Road, Bagbaguin: DPWH kilometre post K0031, the
--   point the 2020 report names (K000031+000), so the pin is exact.
-- * SM-LOC-011 Santa Maria Bypass Road: placed for the first time, at DPWH
--   post K0032 inside the flooded stretch K0031+600 to K0032+200
--   (approximate: the stretch's ends are estimates).
-- * SM-LOC-012 Sitio Partida, Santa Maria–Norzagaray Road: DPWH kilometre post
--   K0042, the point the 2020 report names (K0042+000), so the pin is exact.
-- * SM-LOC-002, 005, 006, 007, 008, 009, 013, 014: the list gives the same
--   barangay reference points already used; only the notes say what still
--   needs a local check.
-- * SM-LOC-001 Macaiban Bridge is placed by 20261211190000 (the team's pin,
--   about 10 m from the list's bridge deck point 14.81767, 120.97524).
--
-- Only rows still as seeded are changed (same coordinates and precision), so
-- a pin an admin placed or moved is kept. Running it again changes nothing.

begin;

update public.hazard_history_sites set
  latitude = 14.81949, longitude = 120.97366, precision = 'approximate',
  coordinate_note = 'Macaiban Road and R. Mercado Street junction (Waze), from the coordinate verification list (Dec 2026). The exact stretch closed on 17 Jul 2018 is not confirmed.',
  updated_at = now()
where code = 'SM-LOC-003' and precision = 'approximate' and latitude::text = '14.8262' and longitude::text = '120.9809';

update public.hazard_history_sites set
  latitude = 14.82993, longitude = 120.98137, precision = 'approximate',
  coordinate_note = 'Lupang Pangarap vicinity landmark, Sitio Gulod II, from the coordinate verification list (Dec 2026). The exact former quarry face needs a field check.',
  updated_at = now()
where code = 'SM-LOC-004' and precision = 'approximate' and latitude::text = '14.8262' and longitude::text = '120.9809';

update public.hazard_history_sites set
  latitude = 14.817438, longitude = 120.957657, precision = 'exact',
  coordinate_note = 'DPWH kilometre post K0031 on Bocaue–San Jose Road (route R00422LZ), the point named in the 12 Nov 2020 report (K000031+000). From the coordinate verification list (Dec 2026).',
  updated_at = now()
where code = 'SM-LOC-010' and precision = 'approximate' and latitude::text = '14.8175' and longitude::text = '120.956';

update public.hazard_history_sites set
  latitude = 14.828897, longitude = 120.959911, precision = 'approximate',
  coordinate_note = 'DPWH kilometre post K0032, inside the flooded stretch K0031+600 to K0032+200 (12 Nov 2020 report). Estimated ends: 14.82668, 120.95684 and 14.82966, 120.96159; check both against the road inventory or in the field. From the coordinate verification list (Dec 2026).',
  updated_at = now()
where code = 'SM-LOC-011' and precision = 'unplaced' and latitude is null;

update public.hazard_history_sites set
  latitude = 14.889747, longitude = 121.019557, precision = 'exact',
  coordinate_note = 'DPWH kilometre post K0042 on the Santa Maria–Norzagaray Road (route R01156LZ), the point named in the 12 Nov 2020 report (K0042+000), at the Santa Maria boundary. From the coordinate verification list (Dec 2026).',
  updated_at = now()
where code = 'SM-LOC-012' and precision = 'approximate' and latitude::text = '14.8705' and longitude::text = '121.0022';

-- Same points as before; the notes now say what the list says is still open.
update public.hazard_history_sites set coordinate_note = v.note, updated_at = now()
from (values
  ('SM-LOC-002', '14.8119', '120.9722', 'PhilAtlas barangay reference point. The reports place the flooding at barangay level (coordinate verification list, Dec 2026).'),
  ('SM-LOC-005', '14.8194', '120.9626', 'PhilAtlas barangay reference point. The local flood extent and depths need verification (coordinate verification list, Dec 2026).'),
  ('SM-LOC-006', '14.8373', '120.9558', 'PhilAtlas barangay reference point. Santa Cruz is confirmed at barangay level; the Sitio Gulod and Sitio Pag-asa flood pins still need local confirmation (coordinate verification list, Dec 2026).'),
  ('SM-LOC-007', '14.8366', '120.9769', 'PhilAtlas barangay reference point. Confirm the affected streets or sitios with the barangay (coordinate verification list, Dec 2026).'),
  ('SM-LOC-008', '14.8227', '120.9506', 'PhilAtlas barangay reference point (coordinate verification list, Dec 2026).'),
  ('SM-LOC-009', '14.8483', '120.9698', 'PhilAtlas barangay reference point (coordinate verification list, Dec 2026).'),
  ('SM-LOC-013', '14.8147', '120.9464', 'PhilAtlas barangay reference point; name match pending. The report says "Talakhan"; confirm it means Lalakhan and that the affected area was there (coordinate verification list, Dec 2026).'),
  ('SM-LOC-014', '14.8107', '120.9856', 'Parada barangay reference point. The recovery was in Sitio Kaybanban; the exact riverbank point needs the responder''s GPS or a field check (coordinate verification list, Dec 2026).')
) as v (code, lat, lng, note)
where hazard_history_sites.code = v.code and hazard_history_sites.precision = 'approximate'
  and hazard_history_sites.latitude::text = v.lat and hazard_history_sites.longitude::text = v.lng
  and hazard_history_sites.coordinate_note is distinct from v.note;

commit;
