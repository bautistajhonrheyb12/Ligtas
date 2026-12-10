begin;

-- Historical hazard hotspots: documented past incidents (news, agency advisories,
-- official records), one row per map pin (site) and one per incident. This is a
-- record of the past only. Nothing here feeds routing, hazard zones, household
-- exposure or risk. Sites without a checked position stay 'unplaced' and are
-- never shown to the public; no coordinate is guessed.

create function public.is_santa_maria_barangay(name text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select public.alert_barangay_key(name) in (
    'bagbaguin','balasing','buenavista','bulac','camangyanan','catmon','caypombo','caysio',
    'guyong','lalakhan','magasawangsapa','mahabangparang','manggahan','parada','poblacion',
    'pulongbuhangin','sangabriel','sanjosepatag','sanvicente','santaclara','santacruz',
    'silangan','tabingbakod','tumana')
$$;
revoke all on function public.is_santa_maria_barangay(text) from public, anon;

-- Sources: a list of { outlet, title, published, url }. Outlet or title is
-- required; the link, when given, must be https.
create function public.hazard_history_sources_ok(sources jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(sources) = 'array'
    and jsonb_array_length(sources) <= 12
    and not exists (
      select 1 from jsonb_array_elements(sources) s(item)
      where jsonb_typeof(item) <> 'object'
        or char_length(trim(coalesce(item ->> 'outlet', '') || coalesce(item ->> 'title', ''))) < 2
        or char_length(coalesce(item ->> 'outlet', '')) > 120
        or char_length(coalesce(item ->> 'title', '')) > 240
        or char_length(coalesce(item ->> 'published', '')) > 60
        or (coalesce(item ->> 'url', '') <> '' and (item ->> 'url' !~ '^https://[^[:space:]]+$' or char_length(item ->> 'url') > 400))
    )
$$;
revoke all on function public.hazard_history_sources_ok(jsonb) from public, anon;

create table public.hazard_history_sites (
  id uuid primary key default gen_random_uuid(),
  code text unique check (code is null or code ~ '^[A-Z0-9-]{3,20}$'),
  name text not null check (char_length(trim(name)) between 2 and 160),
  barangay text check (barangay is null or public.is_santa_maria_barangay(barangay)),
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  precision text not null check (precision in ('exact', 'approximate', 'unplaced')),
  coordinate_note text check (coordinate_note is null or char_length(coordinate_note) <= 400),
  map_search text check (map_search is null or char_length(map_search) <= 200),
  sources jsonb not null default '[]'::jsonb check (public.hazard_history_sources_ok(sources)),
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  check ((latitude is null) = (longitude is null)),
  check ((precision = 'unplaced') = (latitude is null))
);

create table public.hazard_history_incidents (
  id uuid primary key default gen_random_uuid(),
  code text unique check (code is null or code ~ '^[A-Z0-9-]{3,20}$'),
  site_id uuid not null references public.hazard_history_sites (id) on delete restrict,
  hazard_types text[] not null check (
    cardinality(hazard_types) between 1 and 4
    and hazard_types <@ array['Flood', 'Flash flood', 'River overflow', 'River current',
      'Impassable road / bridge', 'Landslide / rockslide', 'Fallen tree / road obstruction']::text[]
  ),
  incident_date date not null check (incident_date >= date '1900-01-01'),
  incident_end date check (incident_end is null or incident_end > incident_date),
  date_is_report boolean not null default false,
  weather_event text check (weather_event is null or char_length(weather_event) <= 160),
  description text not null check (char_length(trim(description)) between 3 and 600),
  severity text check (severity is null or char_length(severity) <= 160),
  road_status text check (road_status is null or char_length(road_status) <= 160),
  verification text not null check (verification in ('verified', 'partial')),
  verification_note text check (verification_note is null or char_length(verification_note) <= 200),
  sources jsonb not null check (public.hazard_history_sources_ok(sources) and jsonb_array_length(sources) >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
-- The same incident reported by several outlets is one row with several
-- sources; the same description on the same day at the same place is refused.
create unique index hazard_history_incidents_once
  on public.hazard_history_incidents (site_id, incident_date, lower(trim(description)));
create index hazard_history_incidents_site on public.hazard_history_incidents (site_id);

alter table public.hazard_history_sites enable row level security;
alter table public.hazard_history_incidents enable row level security;
revoke all on public.hazard_history_sites from public, anon, authenticated;
revoke all on public.hazard_history_incidents from public, anon, authenticated;

-- One site as JSON, with its incidents (newest first). Staff get the
-- management fields too.
create function public.hazard_history_site_json(site public.hazard_history_sites, staff boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'code', site.code, 'name', site.name, 'barangay', site.barangay,
    'latitude', site.latitude, 'longitude', site.longitude, 'precision', site.precision,
    'coordinate_note', site.coordinate_note, 'sources', site.sources,
    'incidents', coalesce((
      select jsonb_agg(jsonb_build_object(
          'code', i.code, 'hazard_types', to_jsonb(i.hazard_types),
          'incident_date', i.incident_date, 'incident_end', i.incident_end, 'date_is_report', i.date_is_report,
          'weather_event', i.weather_event, 'description', i.description, 'severity', i.severity,
          'road_status', i.road_status, 'verification', i.verification, 'verification_note', i.verification_note,
          'sources', i.sources
        ) || case when staff then jsonb_build_object('id', i.id, 'updated_at', i.updated_at) else '{}'::jsonb end
        order by i.incident_date desc, i.code desc)
      from public.hazard_history_incidents i where i.site_id = site.id
    ), '[]'::jsonb)
  ) || case when staff then jsonb_build_object('id', site.id, 'map_search', site.map_search, 'hidden', site.hidden, 'updated_at', site.updated_at) else '{}'::jsonb end
$$;
revoke all on function public.hazard_history_site_json(public.hazard_history_sites, boolean) from public, anon, authenticated;

-- Residents and guests: placed, visible sites that have at least one incident.
create function public.public_hazard_history()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(public.hazard_history_site_json(s, false) order by s.code, s.name), '[]'::jsonb)
  from public.hazard_history_sites s
  where not s.hidden and s.precision <> 'unplaced'
    and exists (select 1 from public.hazard_history_incidents i where i.site_id = s.id)
$$;
revoke all on function public.public_hazard_history() from public;
grant execute on function public.public_hazard_history() to anon, authenticated;

create function public.staff_hazard_history()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Verified administrator required' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(public.hazard_history_site_json(s, true) order by s.code nulls last, s.name), '[]'::jsonb)
    from public.hazard_history_sites s);
end;
$$;
revoke all on function public.staff_hazard_history() from public, anon;
grant execute on function public.staff_hazard_history() to authenticated;

-- Add (no id), change (id) or remove ({"id", "delete": true}) a site. A pin
-- must be inside Santa Maria; a site with incidents cannot be removed.
create function public.manage_hazard_history_site(site jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  target uuid := nullif(site ->> 'id', '')::uuid;
  lat double precision := nullif(site ->> 'latitude', '')::double precision;
  lng double precision := nullif(site ->> 'longitude', '')::double precision;
  place text := coalesce(nullif(site ->> 'precision', ''), case when lat is null then 'unplaced' else 'approximate' end);
  result uuid;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Verified administrator required' using errcode = '42501';
  end if;
  if jsonb_typeof(site) is distinct from 'object' then
    raise exception 'Invalid site' using errcode = '22023';
  end if;
  if coalesce((site ->> 'delete')::boolean, false) then
    if exists (select 1 from public.hazard_history_incidents where site_id = target) then
      raise exception 'Remove the incidents at this place first' using errcode = '23503';
    end if;
    delete from public.hazard_history_sites where id = target returning id into result;
    if result is null then raise exception 'Place not found' using errcode = 'P0002'; end if;
    return result;
  end if;
  if (lat is null) <> (lng is null) or (lat is not null and not coalesce(public.inside_santa_maria(lat, lng), false)) then
    raise exception 'Place the pin inside Santa Maria' using errcode = '22023';
  end if;
  if target is null then
    insert into public.hazard_history_sites (name, barangay, latitude, longitude, precision, coordinate_note, map_search, sources, hidden, updated_by)
    values (trim(site ->> 'name'), nullif(trim(site ->> 'barangay'), ''), lat, lng, place,
      nullif(trim(site ->> 'coordinate_note'), ''), nullif(trim(site ->> 'map_search'), ''),
      coalesce(site -> 'sources', '[]'::jsonb), coalesce((site ->> 'hidden')::boolean, false), (select auth.uid()))
    returning id into result;
  else
    update public.hazard_history_sites set
      name = trim(site ->> 'name'), barangay = nullif(trim(site ->> 'barangay'), ''),
      latitude = lat, longitude = lng, precision = place,
      coordinate_note = nullif(trim(site ->> 'coordinate_note'), ''), map_search = nullif(trim(site ->> 'map_search'), ''),
      sources = coalesce(site -> 'sources', sources), hidden = coalesce((site ->> 'hidden')::boolean, hidden),
      updated_at = now(), updated_by = (select auth.uid())
    where id = target returning id into result;
    if result is null then raise exception 'Place not found' using errcode = 'P0002'; end if;
  end if;
  return result;
end;
$$;
revoke all on function public.manage_hazard_history_site(jsonb) from public, anon;
grant execute on function public.manage_hazard_history_site(jsonb) to authenticated;

-- Add, change or remove ({"id", "delete": true}) an incident. Dates cannot be
-- in the future (Philippine time).
create function public.manage_hazard_history_incident(incident jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  target uuid := nullif(incident ->> 'id', '')::uuid;
  starts date := nullif(incident ->> 'incident_date', '')::date;
  ends date := nullif(incident ->> 'incident_end', '')::date;
  kinds text[];
  result uuid;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Verified administrator required' using errcode = '42501';
  end if;
  if jsonb_typeof(incident) is distinct from 'object' then
    raise exception 'Invalid incident' using errcode = '22023';
  end if;
  if coalesce((incident ->> 'delete')::boolean, false) then
    delete from public.hazard_history_incidents where id = target returning id into result;
    if result is null then raise exception 'Incident not found' using errcode = 'P0002'; end if;
    return result;
  end if;
  if starts is null or starts > (now() at time zone 'Asia/Manila')::date or (ends is not null and ends > (now() at time zone 'Asia/Manila')::date) then
    raise exception 'Enter a past date' using errcode = '22023';
  end if;
  select coalesce(array_agg(value), '{}') into kinds from jsonb_array_elements_text(coalesce(incident -> 'hazard_types', '[]'::jsonb));
  if target is null then
    insert into public.hazard_history_incidents (site_id, hazard_types, incident_date, incident_end, date_is_report, weather_event,
      description, severity, road_status, verification, verification_note, sources, updated_by)
    values ((incident ->> 'site_id')::uuid, kinds, starts, ends, coalesce((incident ->> 'date_is_report')::boolean, false),
      nullif(trim(incident ->> 'weather_event'), ''), trim(incident ->> 'description'), nullif(trim(incident ->> 'severity'), ''),
      nullif(trim(incident ->> 'road_status'), ''), incident ->> 'verification', nullif(trim(incident ->> 'verification_note'), ''),
      coalesce(incident -> 'sources', '[]'::jsonb), (select auth.uid()))
    returning id into result;
  else
    update public.hazard_history_incidents set
      site_id = coalesce(nullif(incident ->> 'site_id', '')::uuid, site_id), hazard_types = kinds,
      incident_date = starts, incident_end = ends, date_is_report = coalesce((incident ->> 'date_is_report')::boolean, false),
      weather_event = nullif(trim(incident ->> 'weather_event'), ''), description = trim(incident ->> 'description'),
      severity = nullif(trim(incident ->> 'severity'), ''), road_status = nullif(trim(incident ->> 'road_status'), ''),
      verification = incident ->> 'verification', verification_note = nullif(trim(incident ->> 'verification_note'), ''),
      sources = coalesce(incident -> 'sources', '[]'::jsonb), updated_at = now(), updated_by = (select auth.uid())
    where id = target returning id into result;
    if result is null then raise exception 'Incident not found' using errcode = 'P0002'; end if;
  end if;
  return result;
end;
$$;
revoke all on function public.manage_hazard_history_incident(jsonb) from public, anon;
grant execute on function public.manage_hazard_history_incident(jsonb) to authenticated;

-- Seed: "Santa Maria, Bulacan Historical Hazard Hotspot Inventory" (10 Dec 2026),
-- Tables 1 and 2, as written. Coordinates are PhilAtlas barangay reference
-- points ('approximate'); the two places without a reliable coordinate stay
-- 'unplaced'. Table 3 (no specific location) is not stored.
create temporary table hazard_history_refs (n int primary key, outlet text, title text, published text, url text) on commit drop;
insert into hazard_history_refs values
  (1, 'GMA News', 'NDRRMC: 908 evacuated from Bulacan due to ''Kabayan''', 'Jul 30, 2011', 'https://www.gmanetwork.com/news/topstories/regions/227898/ndrrmc-908-evacuated-from-bulacan-due-to-kabayan/story/'),
  (2, 'GMA News', 'More than 900 families forcibly evacuated in Bulacan amid heavy rain, floods', 'Jul 10, 2015', 'https://www.gmanetwork.com/news/topstories/regions/519678/more-than-900-families-forcibly-evacuated-in-bulacan-amid-heavy-rain-floods-report/story'),
  (3, 'Philippine News Agency', 'Bulacan flooding report (Macaiban Road, Tumana) - TD Henry / habagat', 'Jul 17, 2018', 'https://www.pna.gov.ph/articles/1041730'),
  (6, 'Inquirer', 'Boy, 3, killed, 2 hurt in Bulacan rockslide', 'Dec 1, 2018', 'https://newsinfo.inquirer.net/1058990/boy-3-killed-2-hurt-in-bulacan-rockslide'),
  (7, 'GMA News', '3-year-old child dies in rockslide in Bulacan', 'Dec 1, 2018', 'https://www.gmanetwork.com/news/topstories/regions/676693/3-year-old-child-dies-in-rock-slide-in-bulacan/story'),
  (8, 'Philstar', '1 dead, 2 hurt in Bulacan landslide', 'Dec 2, 2018', 'https://www.philstar.com/nation/2018/12/02/1873355/1-dead-2-hurt-bulacan-landslide'),
  (9, 'GMA News', 'Downpour leaves five barangays of town in Bulacan flooded', 'Jul 26, 2019', 'https://www.gmanetwork.com/news/topstories/regions/702441/downpour-leaves-five-barangays-of-town-in-bulacan-flooded/story'),
  (10, 'Radyo Inquirer', 'Ilang barangay sa Santa Maria, Bulacan nakaranas ng flash flood', 'Jul 26, 2019', 'https://radyo.inquirer.net/194385/ilang-barangay-sa-santa-maria-bulacan-nakaranas-ng-flash-flood'),
  (11, 'Philippine News Agency', 'Quinta floods 21 barangays in Hagonoy, Calumpit (Macaiban Bridge impassable)', 'Oct 26, 2020', 'https://www.pna.gov.ph/articles/1119685'),
  (12, 'Manila Bulletin', 'Typhoon renders 14 road sections in Bulacan impassable', 'Nov 12, 2020', 'https://mb.com.ph/2020/11/12/typhoon-renders-14-road-sections-in-bulacan-impassable-1'),
  (13, 'Manila Bulletin', 'Floods submerge 132 villages in Bulacan; 1,697 families now in 83 evacuation centers', 'Nov 14, 2020', 'https://mb.com.ph/2020/11/14/floods-submerge-132-villages-in-bulacan-1697-families-now-in-83-evacuation-centers'),
  (14, 'Manila Bulletin', '''Bayanihan'' shines through in gloomy Bulacan reeling from severe flooding', 'Jul 29, 2023', 'https://mb.com.ph/2023/7/29/bayanihan-prevails-as-bulacan-submerges-in-flood'),
  (15, 'Manila Bulletin', 'Bulacan provincial government distributes relief goods to flood-affected residents', 'Sep 6, 2024', 'https://mb.com.ph/2024/9/6/bulacan-provincial-government-distributes-relief-goods-to-flood-affected-residents-1'),
  (16, 'GMA News', 'Habagat, high tide cause water levels to rise in Bulacan coastal areas', 'Aug 9, 2026', 'https://www.gmanetwork.com/news/topstories/regions/997873/habagat-high-tide-cause-water-levels-to-rise-in-bulacan-coastal-areas/story/'),
  (17, 'GMA News', 'Thousands evacuate as Habagat rains cause flooding in NCR, other regions', 'Aug 2026', 'https://www.gmanetwork.com/news/topstories/nation/997943/thousands-evacuate-as-habagat-rains-cause-flooding-in-ncr-other-regions/story/'),
  (18, 'Daily Tribune', 'Bodies of 2 teens swept away by Bulacan floods recovered', 'Aug 13, 2026', 'https://tribune.net.ph/2026/08/13/bodies-of-2-teens-swept-away-by-bulacan-floods-recovered'),
  (19, 'GMA News', '88 areas under state of calamity due to Habagat, Luis, Maymay', 'Aug 21, 2026', 'https://www.gmanetwork.com/news/topstories/nation/999337/88-areas-under-state-of-calamity-due-to-habagat-luis-maymay/story/'),
  (20, 'ABS-CBN News (YouTube)', '7 barangay sa Santa Maria, Bulacan binaha', 'Aug 29, 2026', 'https://www.youtube.com/watch?v=kPk6H07ibL8'),
  (21, 'Inquirer', 'Parts of NLEX, MacArthur Highway, Bulacan roads impassable due to floods', 'Aug 30, 2026', 'https://newsinfo.inquirer.net/2295374/parts-of-nlex-macarthur-highway-bulacan-roads-impassable-due-to-floods'),
  (22, 'Manila Bulletin (X post)', 'LOOK: Macaiban Bridge submerged, impassable to vehicles', 'Aug 30, 2026', 'https://x.com/manilabulletin/status/2093911348120051780'),
  (23, 'PhilAtlas', 'Barangay pages, Santa Maria, Bulacan (coordinates and elevation)', 'n.d.', 'https://www.philatlas.com/luzon/r03/bulacan/santa-maria.html'),
  (25, 'House of Representatives', 'House Bill No. 5658 (Pulong Buhangin division; lists Sitio Partida)', 'n.d.', 'https://docs.congress.hrep.online/legisdocs/basic_20/HB05658.pdf'),
  (26, 'Scribd / PUP Sta. Maria (BSCE thesis abstract)', 'Proposed Santa Maria River Development: Flood Water Analysis along Macaiban Stretch, Brgy. Tumana', '2018', 'https://www.scribd.com/document/455379404/ABSTRACT');

create function pg_temp.refs(numbers int[])
returns jsonb
language sql
as $$
  select coalesce(jsonb_agg(jsonb_build_object('outlet', outlet, 'title', title, 'published', published, 'url', url) order by n), '[]'::jsonb)
  from hazard_history_refs where n = any(numbers)
$$;

insert into public.hazard_history_sites (code, name, barangay, latitude, longitude, precision, coordinate_note, map_search, sources) values
  ('SM-LOC-001', 'Macaiban (Makaiban) Bridge / Pasong Tumana spillway, Santa Maria River', 'Tumana', null, null, 'unplaced',
    'Exact bridge point not confirmed. Sources disagree on which barangays it links (Tumana–San Jose Patag or Poblacion–Tumana); one places it in Tumana. Place the pin on the bridge deck after checking.',
    'Macaiban Bridge, Santa Maria, Bulacan', pg_temp.refs(array[26])),
  ('SM-LOC-002', 'Barangay Tumana (low-lying residential areas)', 'Tumana', 14.8119, 120.9722, 'approximate', 'PhilAtlas barangay reference point', null, pg_temp.refs(array[23])),
  ('SM-LOC-003', 'Macaiban Road, Barangay San Jose Patag', 'San Jose Patag', 14.8262, 120.9809, 'approximate', 'PhilAtlas barangay reference point (road segment not pinpointed)', null, pg_temp.refs(array[23])),
  ('SM-LOC-004', 'Sitio Gulod, San Jose Patag (former quarry site)', 'San Jose Patag', 14.8262, 120.9809, 'approximate', 'PhilAtlas barangay reference point; shares the point with SM-LOC-003 until refined to Sitio Gulod', null, pg_temp.refs(array[23])),
  ('SM-LOC-005', 'Barangay Poblacion (town proper)', 'Poblacion', 14.8194, 120.9626, 'approximate', 'PhilAtlas barangay reference point', null, pg_temp.refs(array[23])),
  ('SM-LOC-006', 'Barangay Santa Cruz (Sitio Gulod, Sitio Pag-asa)', 'Santa Cruz', 14.8373, 120.9558, 'approximate', 'PhilAtlas barangay reference point (sitios not pinpointed)', null, pg_temp.refs(array[23])),
  ('SM-LOC-007', 'Barangay Guyong', 'Guyong', 14.8366, 120.9769, 'approximate', 'PhilAtlas barangay reference point', null, pg_temp.refs(array[23])),
  ('SM-LOC-008', 'Barangay Santa Clara', 'Santa Clara', 14.8227, 120.9506, 'approximate', 'PhilAtlas barangay reference point', null, pg_temp.refs(array[23])),
  ('SM-LOC-009', 'Barangay Caysio', 'Caysio', 14.8483, 120.9698, 'approximate', 'PhilAtlas barangay reference point', null, pg_temp.refs(array[23])),
  ('SM-LOC-010', 'Barangay Bagbaguin, including the Bagbaguin section of Bocaue–San Jose Road', 'Bagbaguin', 14.8175, 120.9560, 'approximate', 'PhilAtlas barangay reference point (road section not pinpointed)', null, pg_temp.refs(array[23])),
  ('SM-LOC-011', 'Santa Maria Bypass Road (flooded section)', null, null, null, 'unplaced',
    'The source does not say which part of the Bypass Road flooded. Place the pin only after MDRRMO or DPWH confirms the segment.',
    'Santa Maria Bypass Road, Santa Maria, Bulacan', '[]'::jsonb),
  ('SM-LOC-012', 'Sitio Partida, Santa Maria–Norzagaray Road (Norzagaray boundary)', 'Pulong Buhangin', 14.8705, 121.0022, 'approximate', 'PhilAtlas barangay reference point; Partida is a sitio of Pulong Buhangin. Refine to the road at the boundary.', null, pg_temp.refs(array[23, 25])),
  ('SM-LOC-013', 'Barangay Lalakhan (reported as "Talakhan")', 'Lalakhan', 14.8147, 120.9464, 'approximate', 'PhilAtlas barangay reference point; the barangay name needs confirmation (the report says "Talakhan", which is not a Santa Maria barangay)', null, pg_temp.refs(array[23])),
  ('SM-LOC-014', 'Santa Maria River, Barangay Parada (recovery site)', 'Parada', 14.8107, 120.9856, 'approximate', 'PhilAtlas barangay reference point (riverbank point not pinpointed)', null, pg_temp.refs(array[23]));

insert into public.hazard_history_incidents (code, site_id, hazard_types, incident_date, incident_end, date_is_report, weather_event, description, severity, road_status, verification, verification_note, sources)
select v.code, s.id, v.kinds, v.starts, v.ends, v.report, v.weather, v.what, v.severity, v.road, v.verification, v.note, pg_temp.refs(v.refs)
from (values
  ('SM-INC-001', 'SM-LOC-002', array['Flood'], date '2011-07-30', null::date, false, 'TS Kabayan (Muifa)', 'Tumana flooded; 45 families (224 persons) in Santa Maria evacuated.', 'Up to 3 ft (~0.9 m)', null, 'verified', 'News (NDRRMC data)', array[1]),
  ('SM-INC-002', 'SM-LOC-001', array['Flood'], date '2015-07-10', null, true, 'Typhoon Falcon (Chan-hom)', 'PIA/PDRRMO: Santa Maria flooded, floods in ''Barangay Makaiban'' (Macaiban area).', '1.5-2 ft', null, 'verified', 'News', array[2]),
  ('SM-INC-003', 'SM-LOC-010', array['Flood'], date '2015-07-10', null, true, 'Typhoon Falcon (Chan-hom)', '5 families from Bagbaguin forcibly evacuated.', null, null, 'verified', 'News', array[2]),
  ('SM-INC-004', 'SM-LOC-003', array['Impassable road / bridge'], date '2018-07-17', null, false, 'Habagat + TD Henry', 'Macaiban Road in San Jose Patag not accessible to light vehicles (Bulacan PNP).', null, 'Impassable - light vehicles', 'verified', 'News (PNP)', array[3]),
  ('SM-INC-005', 'SM-LOC-002', array['Flood'], date '2018-07-17', null, false, 'Habagat + TD Henry', 'Barangay Tumana under floodwater (PDRRMO).', '~2 ft (~0.6 m)', null, 'verified', 'News (PDRRMO)', array[3]),
  ('SM-INC-006', 'SM-LOC-004', array['Landslide / rockslide'], date '2018-11-30', null, false, 'None (no heavy rain reported)', 'Boulders from a slope at an abandoned quarry site fell on a house in Sitio Gulod. A 3-year-old boy died; grandmother and cousin injured. 20-30 families still living in the area were being monitored.', '1 dead, 2 injured', null, 'verified', 'News (3 outlets)', array[6, 7, 8]),
  ('SM-INC-007', 'SM-LOC-006', array['Flash flood'], date '2019-07-25', null, false, 'Localized heavy rain (~2 hrs), at night', 'Worst-hit barangay. CCTV showed knee-deep water in Sitio Gulod; waist-deep in Sitio Pag-asa (drained quickly). Santa Maria Rescue gauge logged ~380 mm.', 'Knee- to waist-deep; some reports shoulder/neck-high', 'Tricycles stalled', 'verified', 'News (PDRRMO)', array[9, 10]),
  ('SM-INC-008', 'SM-LOC-005', array['Flood'], date '2019-07-25', null, false, 'Localized heavy rain, at night', 'Poblacion among 5 flooded barangays; 20 families evacuated town-wide, returned after hours.', null, null, 'verified', 'News (PDRRMO)', array[9, 10]),
  ('SM-INC-009', 'SM-LOC-007', array['Flood'], date '2019-07-25', null, false, 'Localized heavy rain, at night', 'Guyong among 5 flooded barangays.', null, null, 'verified', 'News (PDRRMO)', array[9, 10]),
  ('SM-INC-010', 'SM-LOC-008', array['Flood'], date '2019-07-25', null, false, 'Localized heavy rain, at night', 'Santa Clara among 5 flooded barangays.', null, null, 'verified', 'News (PDRRMO)', array[9, 10]),
  ('SM-INC-011', 'SM-LOC-009', array['Flood'], date '2019-07-25', null, false, 'Localized heavy rain, at night', 'Caysio among 5 flooded barangays.', null, null, 'verified', 'News (PDRRMO)', array[9, 10]),
  ('SM-INC-012', 'SM-LOC-001', array['Flood', 'Impassable road / bridge'], date '2020-10-26', null, false, 'Typhoon Quinta (Molave) + high tide', 'Macaiban Bridge flooded and impassable.', null, 'Impassable - all vehicles', 'verified', 'News (PDRRMO)', array[11]),
  ('SM-INC-013', 'SM-LOC-011', array['Flood', 'Impassable road / bridge'], date '2020-11-12', null, false, 'Typhoon Ulysses (Vamco)', 'Section of Santa Maria Bypass Road flooded (DPWH list).', '0.30 m', 'Impassable - light vehicles', 'verified', 'News (DPWH)', array[12]),
  ('SM-INC-014', 'SM-LOC-010', array['Flood', 'Impassable road / bridge'], date '2020-11-12', null, false, 'Typhoon Ulysses (Vamco)', 'Bagbaguin section of Bocaue-San Jose Road flooded.', '0.30 m', 'Impassable - light vehicles', 'verified', 'News (DPWH)', array[12]),
  ('SM-INC-015', 'SM-LOC-012', array['Fallen tree / road obstruction'], date '2020-11-12', null, false, 'Typhoon Ulysses (Vamco)', 'Fallen camachile tree blocked Partida section of Santa Maria-Norzagaray Road until cleared.', null, 'Blocked until tree cleared', 'verified', 'News (DPWH)', array[12]),
  ('SM-INC-016', 'SM-LOC-001', array['Impassable road / bridge'], date '2020-11-13', date '2020-11-14', false, 'Typhoon Ulysses aftermath', '''Sta. Maria-Macaiban Bridge and Pasong Tumana'' listed not passable.', null, 'Impassable - all vehicles', 'verified', 'News (PDRRMO)', array[13]),
  ('SM-INC-017', 'SM-LOC-001', array['River overflow', 'Impassable road / bridge'], date '2023-07-28', date '2023-07-29', false, 'Habagat + Typhoon Egay (Doksuri); dam releases', 'Santa Maria River burst its banks; Macaiban Bridge fully submerged and no longer visible.', 'Bridge fully submerged', 'Impassable (implied)', 'verified', 'News (LGU photo)', array[14]),
  ('SM-INC-018', 'SM-LOC-001', array['Impassable road / bridge'], date '2024-09-05', date '2024-09-06', false, 'Habagat + STY Enteng (Yagi)', 'Macaiban Bridge (described as linking San Jose Patag and Tumana) still not passable due to high water.', null, 'Impassable', 'verified', 'News (PDRRMO)', array[15]),
  ('SM-INC-019', 'SM-LOC-001', array['River overflow'], date '2026-08-08', null, false, 'Habagat (with TCs Luis, Maymay)', 'Macaiban Bridge flooded as the river overflowed.', null, null, 'verified', 'News', array[16, 17]),
  ('SM-INC-020', 'SM-LOC-014', array['River current'], date '2026-08-12', null, false, 'Habagat', 'Body of a teenager swept away by river current in San Jose del Monte on Aug 10 was recovered in Parada.', '1 dead', null, 'verified', 'News (CSJDM LDRRMO)', array[18]),
  ('SM-INC-021', 'SM-LOC-001', array['Impassable road / bridge'], date '2026-08-21', null, true, 'Habagat (with TCs Luis, Maymay)', 'Makaiban Bridge remained closed due to thick mud and partial damage from flooding.', 'Partial structural damage', 'Closed', 'verified', 'News', array[19]),
  ('SM-INC-022', 'SM-LOC-005', array['Flood'], date '2026-08-29', null, false, 'Habagat', 'One of 7 barangays reported flooded; evacuation centers opened.', null, null, 'partial', 'Headline confirmed; the barangay list was not re-checked against the video', array[20]),
  ('SM-INC-023', 'SM-LOC-010', array['Flood'], date '2026-08-29', null, false, 'Habagat', 'One of 7 barangays reported flooded.', null, null, 'partial', 'Headline confirmed; the barangay list was not re-checked against the video', array[20]),
  ('SM-INC-024', 'SM-LOC-003', array['Flood'], date '2026-08-29', null, false, 'Habagat', 'One of 7 barangays reported flooded.', null, null, 'partial', 'Headline confirmed; the barangay list was not re-checked against the video', array[20]),
  ('SM-INC-025', 'SM-LOC-013', array['Flood'], date '2026-08-29', null, false, 'Habagat', 'One of 7 barangays reported flooded (listed as ''Talakhan'').', null, null, 'partial', 'Headline confirmed; the barangay list was not re-checked against the video', array[20]),
  ('SM-INC-026', 'SM-LOC-008', array['Flood'], date '2026-08-29', null, false, 'Habagat', 'One of 7 barangays reported flooded.', null, null, 'partial', 'Headline confirmed; the barangay list was not re-checked against the video', array[20]),
  ('SM-INC-027', 'SM-LOC-009', array['Flood'], date '2026-08-29', null, false, 'Habagat', 'One of 7 barangays reported flooded.', null, null, 'partial', 'Headline confirmed; the barangay list was not re-checked against the video', array[20]),
  ('SM-INC-028', 'SM-LOC-002', array['Flood'], date '2026-08-29', null, false, 'Habagat', 'One of 7 barangays reported flooded.', null, null, 'partial', 'Headline confirmed; the barangay list was not re-checked against the video', array[20]),
  ('SM-INC-029', 'SM-LOC-001', array['Flood', 'Impassable road / bridge'], date '2026-08-30', null, false, 'Habagat', 'Bridge submerged; only pillars of the road-elevation/flood-mitigation project visible. Closed to all vehicles (PDRRMO).', 'Bridge submerged', 'Impassable - all vehicles', 'verified', 'News (PDRRMO)', array[21, 22])
) as v(code, site, kinds, starts, ends, report, weather, what, severity, road, verification, note, refs)
join public.hazard_history_sites s on s.code = v.site;

commit;
