-- Corrections to where an SOS emergency is (remediation brief, section 9).
--
-- An SOS sent for someone else is placed where the reporter marked it, and
-- that place can be wrong or vague at first. This lets the people who know
-- better change it while the SOS is open:
--   * the reporter of an SOS for someone else (never their own phone's GPS:
--     a self SOS keeps using share_sos_location);
--   * the team on the call, on scene;
--   * an admin.
-- The signed original (latitude, longitude, location) is never changed, so
-- the tamper check stays valid. The current place is kept next to it in
-- corrected_latitude / corrected_longitude / corrected_location, every change
-- is kept in sos_location_changes, and the change is logged as
-- "SOS location changed", which notifies the teams on the call and admins.
-- Residents must mark a place inside Santa Maria. Staff may record a place
-- just across the boundary; it is flagged as outside the area.
--
-- Non-destructive: four new nullable columns and one new table.

begin;

alter table public.incident_reports
  add column if not exists corrected_latitude double precision,
  add column if not exists corrected_longitude double precision,
  add column if not exists corrected_location text,
  add column if not exists location_corrected_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'incident_reports_corrected_position_check') then
    alter table public.incident_reports add constraint incident_reports_corrected_position_check check (
      (corrected_latitude is null) = (corrected_longitude is null)
      and (corrected_latitude is null or (corrected_latitude between -90 and 90 and corrected_longitude between -180 and 180))
      and (corrected_location is null or char_length(corrected_location) <= 200)
    );
  end if;
end;
$$;

-- Reports are inserted by the app with any columns; a correction is only ever
-- made by correct_sos_location below.
create or replace function public.incident_reports_clear_correction()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.corrected_latitude := null;
  new.corrected_longitude := null;
  new.corrected_location := null;
  new.location_corrected_at := null;
  return new;
end;
$$;
revoke all on function public.incident_reports_clear_correction() from public, anon, authenticated;
drop trigger if exists incident_reports_clear_correction on public.incident_reports;
create trigger incident_reports_clear_correction
  before insert on public.incident_reports
  for each row execute function public.incident_reports_clear_correction();

create table if not exists public.sos_location_changes (
  id bigint generated always as identity primary key,
  report_id uuid not null references public.incident_reports (id) on delete cascade,
  changed_by uuid references auth.users (id) on delete set null,
  changed_role text not null check (changed_role in ('citizen', 'rescuer', 'admin')),
  old_latitude double precision,
  old_longitude double precision,
  old_location text,
  new_latitude double precision,
  new_longitude double precision,
  new_location text,
  outside_area boolean not null default false,
  reason text check (reason is null or char_length(reason) <= 300),
  created_at timestamptz not null default now()
);
create index if not exists sos_location_changes_report_idx on public.sos_location_changes (report_id, created_at desc);

alter table public.sos_location_changes enable row level security;
revoke all on table public.sos_location_changes from public, anon, authenticated;
grant select on table public.sos_location_changes to authenticated;
grant select on table public.sos_location_changes to service_role;

drop policy if exists "Reporter, team on the call and admins read location changes" on public.sos_location_changes;
create policy "Reporter, team on the call and admins read location changes"
  on public.sos_location_changes for select to authenticated
  using (
    (select public.current_user_role()) = 'admin'
    or exists (
      select 1 from public.incident_reports r
      where r.id = report_id
        and (
          r.reporter_id = (select auth.uid())
          or ((select public.current_user_role()) = 'rescuer' and r.status = 'Verified'
            and public.rescuer_assigned_to(r.id, r.assigned_to))
        )
    )
  );

create or replace function public.correct_sos_location(
  sos_id uuid,
  lat double precision default null,
  lng double precision default null,
  place text default null,
  reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  caller_role text := public.current_user_role();
  target public.incident_reports%rowtype;
  clean_place text := nullif(btrim(regexp_replace(coalesce(place, ''), '\s+', ' ', 'g')), '');
  clean_reason text := nullif(btrim(regexp_replace(coalesce(reason, ''), '\s+', ' ', 'g')), '');
  outside boolean := false;
  old_lat double precision;
  old_lng double precision;
  old_place text;
  new_lat double precision;
  new_lng double precision;
  new_place text;
begin
  if caller_role is null or caller_role not in ('citizen', 'rescuer', 'admin') then
    raise exception 'Sign in to change where this SOS is.' using errcode = '42501';
  end if;

  select * into target from public.incident_reports where id = sos_id for update;
  if not found or target.report_type <> 'SOS' then
    raise exception 'This SOS was not found.';
  end if;
  if target.status not in ('Pending', 'Verified') then
    raise exception 'This SOS is closed, so its location can no longer be changed.';
  end if;

  if caller_role = 'citizen' then
    if target.reporter_id is distinct from caller then
      raise exception 'Only the person who sent this SOS, the team on it and admins can change where it is.' using errcode = '42501';
    end if;
    if target.request_mode is distinct from 'other' then
      raise exception 'Your own SOS follows your phone. Use "Share my location" instead.';
    end if;
  elsif caller_role = 'rescuer' then
    if target.status <> 'Verified' or not public.rescuer_assigned_to(target.id, target.assigned_to) then
      raise exception 'Only the person who sent this SOS, the team on it and admins can change where it is.' using errcode = '42501';
    end if;
  end if;

  if (lat is null) <> (lng is null) then
    raise exception 'Mark the place on the map, or describe it without a pin.';
  end if;
  if lat is null and clean_place is null then
    raise exception 'Mark the place on the map or describe it.';
  end if;
  if lat is not null and (lat not between -90 and 90 or lng not between -180 and 180) then
    raise exception 'That position is not valid.';
  end if;
  if char_length(clean_place) > 200 then
    raise exception 'Keep the place description under 200 characters.';
  end if;
  if char_length(clean_reason) > 300 then
    raise exception 'Keep the reason under 300 characters.';
  end if;

  if lat is not null and not coalesce(public.inside_santa_maria(lat, lng), false) then
    if caller_role = 'citizen' then
      raise exception 'That place is outside Santa Maria, which LIGTAS serves. Call 911 or the local emergency number there now.';
    end if;
    outside := true;
  end if;

  if caller_role = 'citizen' then
    if exists (
      select 1 from public.sos_location_changes c
      where c.report_id = sos_id and c.changed_by = caller and c.created_at > now() - interval '20 seconds'
    ) then
      raise exception 'Wait a few seconds before changing the place again.';
    end if;
    if (select count(*) from public.sos_location_changes c where c.report_id = sos_id and c.changed_by = caller) >= 10 then
      raise exception 'This SOS place has been changed many times. Call MDRRMO Rescue at % to describe it.', public.rescue_hotline();
    end if;
  end if;

  old_lat := coalesce(target.corrected_latitude, target.latitude);
  old_lng := coalesce(target.corrected_longitude, target.longitude);
  old_place := coalesce(target.corrected_location, target.location);
  new_lat := coalesce(lat, old_lat);
  new_lng := coalesce(lng, old_lng);
  new_place := coalesce(clean_place, old_place);

  if new_lat is not distinct from old_lat and new_lng is not distinct from old_lng
    and new_place is not distinct from old_place then
    return jsonb_build_object('changed', false, 'latitude', new_lat, 'longitude', new_lng, 'location', new_place);
  end if;

  update public.incident_reports
  set corrected_latitude = new_lat,
      corrected_longitude = new_lng,
      corrected_location = new_place,
      location_corrected_at = now()
  where id = sos_id;

  insert into public.sos_location_changes (
    report_id, changed_by, changed_role, old_latitude, old_longitude, old_location,
    new_latitude, new_longitude, new_location, outside_area, reason
  ) values (
    sos_id, caller, caller_role, old_lat, old_lng, old_place,
    new_lat, new_lng, new_place, outside, clean_reason
  );

  insert into public.report_events (report_id, actor_id, action, detail)
  values (sos_id, caller, 'SOS location changed', clean_reason);

  return jsonb_build_object('changed', true, 'latitude', new_lat, 'longitude', new_lng,
    'location', new_place, 'outside_area', outside);
end;
$$;
revoke all on function public.correct_sos_location(uuid, double precision, double precision, text, text) from public, anon;
grant execute on function public.correct_sos_location(uuid, double precision, double precision, text, text) to authenticated;

-- The teams on the call and admins hear about the new place right away.
create or replace function public.notify_sos_location_event()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.request_push('report_event', new.id::text);
  return new;
end;
$$;
revoke all on function public.notify_sos_location_event() from public, anon, authenticated;
drop trigger if exists notify_sos_location_event on public.report_events;
create trigger notify_sos_location_event after insert on public.report_events
  for each row when (new.action = 'SOS location changed')
  execute function public.notify_sos_location_event();

-- The dispatch list shows the coarse current place, not the first pin.
create or replace function public.dispatch_queue_summary(r public.incident_reports)
returns public.rescuer_dispatch_queue
language sql
stable
set search_path = ''
as $$
  select r.id, r.report_type, r.priority, r.status, r.created_at, r.assigned_to,
    r.assigned_at, r.response_stage, r.request_mode,
    case when r.status = 'Verified' then round(coalesce(r.corrected_latitude, r.latitude)::numeric, 2)::double precision end,
    case when r.status = 'Verified' then round(coalesce(r.corrected_longitude, r.longitude)::numeric, 2)::double precision end,
    r.resolved_at, r.resolution_outcome
$$;
revoke all on function public.dispatch_queue_summary(public.incident_reports) from public, anon, authenticated;

commit;
