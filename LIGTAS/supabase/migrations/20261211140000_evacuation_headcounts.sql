-- Keep manual headcounts independent of capacity estimates and record their
-- own freshness. Older records are left without a verified headcount time.
alter table public.evacuation_centers
  drop constraint if exists evacuation_centers_occupants_within_capacity,
  add constraint evacuation_centers_occupants_limit check (occupants <= 100000),
  add column occupancy_updated_at timestamptz,
  add column occupancy_version bigint not null default 0,
  add column facilities text check (char_length(facilities) <= 600),
  add column accessibility_status text not null default 'unknown'
    check (accessibility_status in ('unknown', 'wheelchair_accessible', 'limited')),
  add column accessibility_notes text check (char_length(accessibility_notes) <= 600),
  add column available_slots integer generated always as (case
    when not is_open then 0 when capacity is not null then greatest(capacity - occupants, 0)
  end) stored,
  add column available_slots_max integer generated always as (case
    when not is_open then 0 when capacity is not null then greatest(coalesce(capacity_max, capacity) - occupants, 0)
  end) stored;

create function public.record_initial_center_headcount()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.occupancy_updated_at := clock_timestamp();
  new.occupancy_version := 1;
  return new;
end;
$$;
revoke all on function public.record_initial_center_headcount() from public;
create trigger evacuation_centers_initial_headcount
before insert on public.evacuation_centers
for each row execute function public.record_initial_center_headcount();

-- Keep the existing RLS-protected metadata writes. Headcounts must use the RPC.
revoke update on public.evacuation_centers from anon, authenticated;
grant update (name, location, latitude, longitude, capacity, is_open, classification,
  facility_type, barangay, contact_numbers, capacity_status, capacity_max, capacity_source,
  location_status, location_source, source, remarks, verification_notes,
  suggested_latitude, suggested_longitude, facilities, accessibility_status, accessibility_notes)
on public.evacuation_centers to authenticated;

create function public.record_evacuation_center_headcount(
  center_id uuid,
  change_by integer default null,
  counted integer default null,
  expected_version bigint default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Administrator verification required' using errcode = '42501';
  end if;
  if (change_by is null) = (counted is null)
    or (change_by is not null and change_by not in (-10, -1, 1, 10))
    or (counted is not null and (expected_version is null or counted not between 0 and 100000)) then
    raise exception 'Invalid headcount change' using errcode = '22023';
  end if;

  -- Relative changes use the latest row under PostgreSQL's update lock. A
  -- replacement reports a conflict if any other operator recorded a count.
  update public.evacuation_centers c set
    occupants = coalesce(counted, least(greatest(c.occupants + change_by, 0), 100000)),
    occupancy_updated_at = clock_timestamp(),
    occupancy_version = c.occupancy_version + 1
  where c.id = center_id and (counted is null or c.occupancy_version = expected_version);
  if not found then
    raise exception 'Headcount changed or evacuation center was removed' using errcode = '40001';
  end if;
end;
$$;
revoke all on function public.record_evacuation_center_headcount(uuid, integer, integer, bigint) from public;
grant execute on function public.record_evacuation_center_headcount(uuid, integer, integer, bigint) to authenticated;

create or replace function public.public_map_data()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'points', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'point_type', p.point_type, 'severity', p.severity,
        'description', p.description, 'latitude', p.latitude, 'longitude', p.longitude, 'created_at', p.created_at
      ) order by p.created_at desc)
      from public.map_points p
    ), '[]'::jsonb),
    'centers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'name', c.name, 'location', c.location, 'latitude', c.latitude, 'longitude', c.longitude,
        'capacity', c.capacity, 'occupants', c.occupants, 'is_open', c.is_open, 'updated_at', c.updated_at,
        'classification', c.classification, 'facility_type', c.facility_type, 'barangay', c.barangay,
        'contact_numbers', c.contact_numbers, 'capacity_status', c.capacity_status, 'capacity_max', c.capacity_max,
        'capacity_source', c.capacity_source, 'location_status', c.location_status, 'location_source', c.location_source,
        'source', c.source, 'remarks', c.remarks, 'occupancy_updated_at', c.occupancy_updated_at,
        'facilities', c.facilities, 'accessibility_status', c.accessibility_status,
        'accessibility_notes', c.accessibility_notes, 'available_slots', c.available_slots,
        'available_slots_max', c.available_slots_max
      ) order by c.name)
      from public.evacuation_centers c
    ), '[]'::jsonb),
    'alerts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'alert_type', a.alert_type, 'alert_type_other', a.alert_type_other, 'severity', a.severity,
        'title', a.title, 'message', a.message, 'location', a.location, 'target_roles', a.target_roles,
        'barangays', a.barangays, 'expires_at', a.expires_at, 'created_at', a.created_at
      ) order by a.created_at desc)
      from (
        select * from public.alerts a
        where 'citizen' = any (a.target_roles)
          and (a.expires_at is null or a.expires_at > now())
        order by a.created_at desc
        limit 50
      ) a
    ), '[]'::jsonb),
    'guest_sos', public.guest_sos_enabled()
  )
$$;
