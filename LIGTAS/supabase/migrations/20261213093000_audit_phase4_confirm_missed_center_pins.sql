-- Phase 4 (AUD-05): Confirm the 7 seeded evacuation center pins that
-- 20261211190000_confirmed_center_pins.sql missed because double precision::text
-- compared exact string literals against 17-digit values from 20261127091000.
-- Uses tolerance (< 1e-9 deg, ~0.1 mm) plus location_status <> 'confirmed' so
-- any center later modified or confirmed by an admin is preserved untouched.

-- San Gabriel: Municipal Evacuation Center (inventory row 1)
update public.evacuation_centers set
  latitude = 14.809870433497787,
  longitude = 120.95979315506416,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "LGU": New Bypass Road, San Gabriel.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 1)'
  and latitude is not null and longitude is not null
  and abs(latitude - 14.809876361232376) < 1e-9
  and abs(longitude - 120.95979420026985) < 1e-9
  and location_status <> 'confirmed';

-- Buenavista: Buenavista Covered Court (inventory row 4)
update public.evacuation_centers set
  latitude = 14.799298197605133,
  longitude = 120.99123135200041,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "BUENAVISTA": Sitio Libis, Buenavista.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 4)'
  and latitude is not null and longitude is not null
  and abs(latitude - 14.799302795036036) < 1e-9
  and abs(longitude - 120.99122565609292) < 1e-9
  and location_status <> 'confirmed';

-- Bulac: Bulac Covered Court (inventory row 5)
update public.evacuation_centers set
  latitude = 14.838419939878184,
  longitude = 121.01890757094337,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "BULAC": Splashville Subd., Sitio Centro.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 5)'
  and latitude is not null and longitude is not null
  and abs(latitude - 14.824599618272234) < 1e-9
  and abs(longitude - 121.00984195215827) < 1e-9
  and location_status <> 'confirmed';

-- Caypombo: Caypombo Covered Court (inventory row 8)
update public.evacuation_centers set
  latitude = 14.851430594268372,
  longitude = 120.97817046947252,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "CAYPOMBO": Las Palmas Subd., Caypombo.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 8)'
  and latitude is not null and longitude is not null
  and abs(latitude - 14.851294817192262) < 1e-9
  and abs(longitude - 120.97817807851168) < 1e-9
  and location_status <> 'confirmed';

-- Guyong: Barangay Guyong Multi-Purpose Covered Court (inventory row 11)
update public.evacuation_centers set
  latitude = 14.839983296475227,
  longitude = 120.97710288615441,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "GUYONG": Guyong (the list''s place column reads "Northville 5A").',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 11)'
  and latitude is not null and longitude is not null
  and abs(latitude - 14.83577375337853) < 1e-9
  and abs(longitude - 120.97636155315305) < 1e-9
  and location_status <> 'confirmed';

-- Lalakhan: Covered Court (inventory row 12)
update public.evacuation_centers set
  latitude = 14.817045371593364,
  longitude = 120.94665261672117,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "LALAKHAN": Lalakhan (the list''s place column reads "Centro, Guyong Complex").',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 12)'
  and latitude is not null and longitude is not null
  and abs(latitude - 14.816303173104533) < 1e-9
  and abs(longitude - 120.94665343743848) < 1e-9
  and location_status <> 'confirmed';

-- Poblacion: Multi-Purpose Covered Court (inventory row 19)
update public.evacuation_centers set
  latitude = 14.819465640852815,
  longitude = 120.96302709091692,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "POBLACION": 236 21st Century Ville, Poblacion.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 19)'
  and latitude is not null and longitude is not null
  and abs(latitude - 14.819462392781727) < 1e-9
  and abs(longitude - 120.96027807942941) < 1e-9
  and location_status <> 'confirmed';
