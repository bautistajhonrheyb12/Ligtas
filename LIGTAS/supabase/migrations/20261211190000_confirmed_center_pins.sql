-- Evacuation center pins from the LIGTAS team's re-checked list
-- (EVACUATION-CENTERS_RE-CHECKED.pdf, Dec 2026), and the Macaiban Bridge pin
-- for the historical hazard hotspots.
--
-- The list gives one spot per center, by barangay. Each was matched to the
-- center of that barangay in the inventory (by the place named, where a
-- barangay has more than one), and every spot is inside Santa Maria.
--
-- * 25 pins move to the list's coordinates, from under 2 m (Municipal
--   Evacuation Center, Bagbaguin, Buenavista, Pulong Buhangin) to 1.8 km
--   (Bulac). They are marked checked, with the list as their source. Names,
--   addresses, capacities and headcounts are not changed. (In the list, the
--   place written for Guyong and Lalakhan belongs to the line above; their
--   coordinates are used as given for their barangay.)
-- * 6 centers keep their pins, with a note for an admin to check:
--   - Caysio: the list's one Caysio spot is 9 m from St. Mary Village
--     Elementary School but names Plana Subd., the Caysio Covered Gym's
--     address. Which facility it means is not clear.
--   - San Jose Patag: the list has two spots but does not say which facility
--     each is (the covered court still has no pin).
--   - Manggahan (barangay hall and elementary school): not in the list.
-- * Macaiban (Makaiban) Bridge (SM-LOC-001), on the map until now only as
--   "unplaced", gets the pin the LIGTAS team gave: 14.817760993, 120.975217094.
--
-- Only rows still as they were when the list was checked are changed (same
-- coordinates), so nothing an admin changed in the app since is overwritten.
-- Running it again changes nothing.

begin;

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
  and latitude::text = '14.8098763612324' and longitude::text = '120.95979420027';

-- Bagbaguin: Sta. Maria National High School (inventory row 2)
update public.evacuation_centers set
  latitude = 14.81390726843492,
  longitude = 120.95149793957218,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "BAGBAGUIN": Sitio Bunducan, Bagbaguin.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 2)'
  and latitude::text = '14.8139109' and longitude::text = '120.9514925';

-- Balasing: Barangay Covered Court (inventory row 3)
update public.evacuation_centers set
  latitude = 14.849548678839703,
  longitude = 120.99949422559176,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "BALASING": Luwasan, Balasing.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 3)'
  and latitude::text = '14.8497033' and longitude::text = '120.9994532';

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
  and latitude::text = '14.799302795036' and longitude::text = '120.991225656093';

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
  and latitude::text = '14.8245996182722' and longitude::text = '121.009841952158';

-- Camangyanan: Covered Court (inventory row 6)
update public.evacuation_centers set
  latitude = 14.79679742960718,
  longitude = 120.97043708951442,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "CAMANGYANAN": Purok Centro, Camangyanan.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 6)'
  and latitude::text = '14.79711' and longitude::text = '120.97107';

-- Catmon: Catmon Multi-Purpose Covered Court (Central) (inventory row 7)
update public.evacuation_centers set
  latitude = 14.833954613544995,
  longitude = 121.00775072106067,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "CATMON": Sitio Central, Catmon.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 7)'
  and latitude::text = '14.829111' and longitude::text = '121.002042';

-- Caypombo: Multi-Purpose Covered Court (inventory row 8)
update public.evacuation_centers set
  latitude = 14.851430594268372,
  longitude = 120.97817046947252,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "CAYPOMBO": Las Palmas Subd., Caypombo.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 8)'
  and latitude::text = '14.8512948171923' and longitude::text = '120.978178078512';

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
  and latitude::text = '14.8357737533785' and longitude::text = '120.976361553153';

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
  and latitude::text = '14.8163031731045' and longitude::text = '120.946653437438';

-- Mag-asawang Sapa: Covered Court (inventory row 13)
update public.evacuation_centers set
  latitude = 14.880350147447526,
  longitude = 120.98315693846486,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "MAG-ASAWANG SAPA": Sitio Gitna, Mag-asawang Sapa.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 13)'
  and latitude::text = '14.8743581' and longitude::text = '120.9796079';

-- Mahabang Parang: Covered Court (inventory row 14)
update public.evacuation_centers set
  latitude = 14.797629864589501,
  longitude = 120.96055723354968,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "MAHABANG PARANG": beside the new barangay hall, Mahabang Parang.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 14)'
  and latitude::text = '14.7967125' and longitude::text = '120.9621719';

-- Parada: Ibayong Tabon Covered Court (inventory row 17)
update public.evacuation_centers set
  latitude = 14.807262,
  longitude = 120.986524,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "PARADA": Ibayong Tabon, Parada.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 17)'
  and latitude::text = '14.8071223' and longitude::text = '120.9865295';

-- Parada: Caybanban Covered Court (inventory row 18)
update public.evacuation_centers set
  latitude = 14.817121016481606,
  longitude = 120.99223190570103,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "PARADA": Caybanban Covered Court, Parada.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 18)'
  and latitude::text = '14.8168375' and longitude::text = '120.9912656';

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
  and latitude::text = '14.8194623927817' and longitude::text = '120.960278079429';

-- Pulong Buhangin: Covered Court (inventory row 20)
update public.evacuation_centers set
  latitude = 14.87142270217344,
  longitude = 121.00148857880497,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "PULONG BUHANGIN": beside the Pulong Buhangin barangay hall.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 20)'
  and latitude::text = '14.871427' and longitude::text = '121.0014805';

-- San Gabriel: Multi-Purpose Covered Court (inventory row 21)
update public.evacuation_centers set
  latitude = 14.802149177605731,
  longitude = 120.96261875872156,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "SAN GABRIEL": New Site St., San Gabriel.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 21)'
  and latitude::text = '14.8020875' and longitude::text = '120.9626094';

-- San Vicente: Hulo Covered Court (inventory row 24)
update public.evacuation_centers set
  latitude = 14.809660353542085,
  longitude = 121.01014474206954,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "SAN VICENTE": Pasong Kasay St., San Vicente.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 24)'
  and latitude::text = '14.8101875' and longitude::text = '121.0100625';

-- Silangan: Covered Court (inventory row 25)
update public.evacuation_centers set
  latitude = 14.886888688748748,
  longitude = 120.9877756207449,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "SILANGAN": Ramost St. (as written), Silangan.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 25)'
  and latitude::text = '14.88831' and longitude::text = '120.98781';

-- Santa Clara: Sta. Clara Covered Court (inventory row 26)
update public.evacuation_centers set
  latitude = 14.829068900746492,
  longitude = 120.95494201974962,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "SANTA CLARA": Tindalo St., Santa Clara.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 26)'
  and latitude::text = '14.8292357' and longitude::text = '120.9548957';

-- Santa Cruz: Sta. Cruz Elementary School (inventory row 27)
update public.evacuation_centers set
  latitude = 14.842067733536961,
  longitude = 120.95634493108567,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "SANTA CRUZ": Santa Maria–Pandi Road, Santa Cruz.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 27)'
  and latitude::text = '14.8422021' and longitude::text = '120.9563336';

-- Santa Cruz: Sta. Cruz Proper Chapel (inventory row 28)
update public.evacuation_centers set
  latitude = 14.835923277609453,
  longitude = 120.95532568055734,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "SANTA CRUZ": in front of Gumatay Law Office, Santa Cruz.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 28)'
  and latitude::text = '14.8361769' and longitude::text = '120.9552898';

-- Santa Cruz: Sta. Cruz High School (inventory row 29)
update public.evacuation_centers set
  latitude = 14.838425639869179,
  longitude = 120.95967673417972,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "SANTA CRUZ": Bukid St., Santa Cruz.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 29)'
  and latitude::text = '14.8385776' and longitude::text = '120.9596441';

-- Santo Tomas: Tabing Bakod Elementary School Covered Court (inventory row 30)
update public.evacuation_centers set
  latitude = 14.801697417356953,
  longitude = 120.95419055401103,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "SANTO TOMAS": beside the Sto. Tomas barangay hall.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 30)'
  and latitude::text = '14.8018995' and longitude::text = '120.9541555';

-- Tumana: Covered Court (inventory row 31)
update public.evacuation_centers set
  latitude = 14.814808503195554,
  longitude = 120.97641608000458,
  location_status = 'confirmed',
  location_source = 'LIGTAS team: re-checked list of evacuation centers (Dec 2026)',
  verification_notes = 'Pin from the re-checked list (Dec 2026), line "TUMANA": Mustasa St., Tumana.',
  suggested_latitude = null,
  suggested_longitude = null
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 31)'
  and latitude::text = '14.815005' and longitude::text = '120.9764331';

-- Left as they are, with a note.
update public.evacuation_centers set verification_notes = 'Not in the re-checked list (Dec 2026). That list has one Caysio spot, 14.850574208, 120.965225053, naming Plana Subd. (this center''s address), but the spot is 9 m from the St. Mary Village Elementary School pin and 606 m from this one. Pin left as it was; check which facility the list means.'
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 9)' and latitude::text = '14.8461414' and longitude::text = '120.9685019';
update public.evacuation_centers set verification_notes = 'The re-checked list (Dec 2026) has one Caysio spot, 14.850574208, 120.965225053, 9 m from this pin, but it names Plana Subd. (the Caysio Covered Gym''s address). Pin left as it was; check which facility the list means.'
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 10)' and latitude::text = '14.8504967' and longitude::text = '120.965232';
update public.evacuation_centers set verification_notes = 'Not in the re-checked list (Dec 2026). Pin left as it was; check whether this is still an evacuation center.'
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 15)' and latitude::text = '14.8529998' and longitude::text = '120.9575847';
update public.evacuation_centers set verification_notes = 'Not in the re-checked list (Dec 2026). Pin left as it was; check whether this is still an evacuation center.'
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 16)' and latitude::text = '14.85278' and longitude::text = '120.95757';
update public.evacuation_centers set verification_notes = 'The re-checked list (Dec 2026) has two San Jose Patag spots: 14.823789287, 120.980098493 (beside the barangay hall) and 14.824673199, 120.980040717 (.Rita 135, Barangay Kabayanan). It does not say which is this facility, so it still has no pin.'
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 22)' and latitude is null;
update public.evacuation_centers set verification_notes = 'The re-checked list (Dec 2026) has two San Jose Patag spots: 14.823789287, 120.980098493 (beside the barangay hall) and 14.824673199, 120.980040717 (.Rita 135, Barangay Kabayanan), 191 and 276 m from this pin. It does not say which is this facility, so the pin is unchanged.'
where source = 'Inventory of Evacuation Centers, Santa Maria, Bulacan (row 23)' and latitude::text = '14.82612' and longitude::text = '120.98099';

-- Macaiban Bridge on the historical hazard hotspots.
update public.hazard_history_sites set
  latitude = 14.817760993429795,
  longitude = 120.97521709448786,
  precision = 'exact',
  coordinate_note = 'Pin from the LIGTAS team (Dec 2026); the coordinate verification list maps the bridge deck at 14.81767, 120.97524, about 10 m away.',
  updated_at = now()
where code = 'SM-LOC-001' and precision = 'unplaced';

commit;
