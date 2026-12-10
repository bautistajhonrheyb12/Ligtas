-- Third-party SOS (fixes brief, 10 Dec 2026, item 06).
--
-- A signed-in resident can send an SOS for someone else (a relative who
-- called them, a neighbour). The reporter is not the person in danger, so:
--   * request_mode says which it is: 'self' (as before) or 'other';
--   * the person in danger is kept apart from the reporter: victim_name and
--     victim_phone (both optional); the reporter's contact stays in
--     contact_name / contact_phone, from their profile as before;
--   * the place is the one the reporter marked (a pin, or a landmark only),
--     never the reporter's phone: live location cannot be shared to it, and
--     the "impossible travel" check (made for the reporter's own GPS) skips it;
--   * the reporter's household needs are not attached (they are not there);
--   * the service area is checked on the incident's pin: a pin outside Santa
--     Maria is refused with a pointer to 911 (the reporter may be anywhere);
--   * a resident can have at most 3 open SOS for other people, on top of
--     their own (the existing SOS rate limit, 3 in 10 minutes, still applies).
-- Guests (no account) can only send an SOS for themselves, as before.
--
-- Non-destructive: three new nullable/defaulted columns; existing rows read
-- as 'self'. Function bodies are the live ones with only the marked changes.

begin;

alter table public.incident_reports
  add column if not exists request_mode text not null default 'self',
  add column if not exists victim_name text,
  add column if not exists victim_phone text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'incident_reports_request_mode_check') then
    alter table public.incident_reports add constraint incident_reports_request_mode_check
      check (request_mode in ('self', 'other'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'incident_reports_victim_check') then
    alter table public.incident_reports add constraint incident_reports_victim_check
      check (
        (victim_name is null or char_length(victim_name) <= 80)
        and (victim_phone is null or char_length(victim_phone) <= 24)
        and (request_mode = 'other' or (victim_name is null and victim_phone is null))
      );
  end if;
end;
$$;

create index if not exists incident_reports_open_other_sos_idx
  on public.incident_reports (reporter_id)
  where report_type = 'SOS' and request_mode = 'other' and status in ('Pending', 'Verified');

-- ---------------------------------------------------------------------------
-- 1. Checks for the request mode. Runs right after the reporter kind is
--    known (triggers run in name order: a_reporter_kind, then this one).
-- ---------------------------------------------------------------------------
create or replace function public.incident_reports_b_request_mode()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  digits text;
begin
  if tg_op = 'UPDATE' then
    new.request_mode := old.request_mode;
    new.victim_name := old.victim_name;
    new.victim_phone := old.victim_phone;
    return new;
  end if;

  new.request_mode := coalesce(new.request_mode, 'self');
  if new.request_mode = 'self' then
    new.victim_name := null;
    new.victim_phone := null;
    return new;
  end if;

  if new.report_type <> 'SOS' then
    raise exception 'Only an SOS can be sent for someone else.';
  end if;
  if new.reporter_kind = 'guest' then
    raise exception 'Sign in to send an SOS for someone else, or call MDRRMO Rescue at % now.', public.rescue_hotline();
  end if;
  -- The place must be one the reporter chose, never their phone's GPS.
  if new.location_source = 'gps' then
    raise exception 'For someone else, mark where they are on the map or describe the place.';
  end if;
  if new.latitude is not null and not public.inside_santa_maria(new.latitude, new.longitude) then
    raise exception 'That place is outside Santa Maria, which LIGTAS serves. Call 911 or the local emergency number there now.';
  end if;
  if (
    select count(*) from public.incident_reports r
    where r.reporter_id = new.reporter_id and r.report_type = 'SOS' and r.request_mode = 'other'
      and r.status in ('Pending', 'Verified')
  ) >= 3 then
    raise exception 'You already have 3 open SOS for other people. Add an update to one of them, or call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;

  new.victim_name := nullif(left(btrim(regexp_replace(coalesce(public.clean_text(new.victim_name), ''), '\s+', ' ', 'g')), 80), '');
  digits := left(regexp_replace(coalesce(new.victim_phone, ''), '[^0-9+]', '', 'g'), 24);
  new.victim_phone := coalesce(public.normalize_ph_mobile(new.victim_phone), case when char_length(digits) >= 7 then digits end);
  return new;
end;
$$;

revoke all on function public.incident_reports_b_request_mode() from public;

drop trigger if exists incident_reports_b_request_mode on public.incident_reports;
create trigger incident_reports_b_request_mode
  before insert or update on public.incident_reports
  for each row execute procedure public.incident_reports_b_request_mode();

-- ---------------------------------------------------------------------------
-- 2. Household needs: only for the reporter's own SOS.
--    (Live definition, plus the request_mode branch.)
-- ---------------------------------------------------------------------------
create or replace function public.incident_reports_priority_needs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.reporter_kind = 'guest' or new.request_mode = 'other' then
    -- A guest's own list, or (for someone else) what the reporter ticked;
    -- never the reporter's household.
    new.priority_needs := array(
      select distinct x from unnest(coalesce(new.priority_needs, '{}'::text[])) x
      where x = any (array['pwd', 'pregnant', 'child', 'senior', 'infant', 'bedridden', 'mobility'])
      order by x
    );
    new.priority_pending := new.priority_needs;
    new.priority_people := 0;
    new.vulnerable_people := coalesce(new.vulnerable_people, false) or cardinality(new.priority_needs) > 0;
    return new;
  end if;
  new.priority_needs := public.priority_categories(new.reporter_id, 'all');
  new.priority_pending := public.priority_categories(new.reporter_id, 'unverified');
  new.priority_people := public.priority_people_count(new.reporter_id);
  new.vulnerable_people := new.vulnerable_people or new.priority_people > 0;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Location check: the travel check compares the reporter's own GPS only.
--    (Live definition; changed lines marked.)
-- ---------------------------------------------------------------------------
create or replace function public.incident_reports_location_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  headers json := nullif(current_setting('request.headers', true), '')::json;
  country text := public.request_country();
  client_ip text := nullif(trim(split_part(coalesce(headers ->> 'x-forwarded-for', ''), ',', 1)), '');
  ip_hash text := case
    when client_ip is null then null
    else encode(sha256(convert_to('ligtas:' || client_ip, 'UTF8')), 'hex')
  end;
  is_sos boolean := new.report_type = 'SOS';
  previous record;
  moved_km double precision;
  minutes double precision;
  problem_kind text;
  problem text;
begin
  -- Only the database writes this.
  new.location_flag := null;

  if new.latitude is not null then
    if not public.inside_santa_maria(new.latitude, new.longitude) then
      problem_kind := 'outside_area';
      problem := format('Location %s, %s is outside Santa Maria',
        round(new.latitude::numeric, 4), round(new.longitude::numeric, 4));
    -- changed: not for an SOS for someone else (the pin is not where the reporter is)
    elsif new.request_mode = 'self' and (is_sos or new.location_source = 'gps') then
      select r.latitude, r.longitude, r.created_at
        into previous
        from public.incident_reports r
        where r.reporter_id = new.reporter_id
          and r.latitude is not null
          and r.request_mode = 'self'  -- changed
          and (r.report_type = 'SOS' or r.location_source = 'gps')
          and r.created_at > now() - interval '2 hours'
        order by r.created_at desc
        limit 1;

      if found then
        moved_km := public.distance_km(previous.latitude, previous.longitude, new.latitude, new.longitude);
        minutes := greatest(extract(epoch from now() - previous.created_at) / 60, 0.5);
        -- GPS can be off by a few hundred metres, so short hops never count.
        -- Faster than 150 km/h is not possible on Santa Maria's roads.
        if moved_km > 3 and moved_km / (minutes / 60) > 150 then
          problem_kind := 'impossible_travel';
          problem := format('Moved %s km in %s min since the last GPS report',
            round(moved_km::numeric, 1), round(minutes::numeric));
        end if;
      end if;
    end if;
  end if;

  if problem_kind is null and country is not null and country not in ('PH', 'XX', 'T1') then
    problem_kind := 'foreign_network';
    problem := format('Sent from a network outside the Philippines (%s)', country);
  end if;

  if problem_kind is null then
    return new;
  end if;

  -- An SOS is never dropped: a missed emergency costs more than a false alarm,
  -- so it goes through marked and rescuers can call the reporter first. A
  -- foreign network alone is only a warning (Filipinos abroad, VPNs).
  if is_sos or problem_kind = 'foreign_network' then
    new.location_flag := problem;
    insert into public.security_flags (user_id, report_id, kind, detail, ip_hash)
      values (new.reporter_id, new.id, problem_kind, problem, ip_hash);
    return new;
  end if;

  -- Any other report with an impossible location is dropped. Returning null
  -- skips the insert without an error, so the flag above is still saved.
  insert into public.security_flags (user_id, kind, detail, ip_hash)
    values (new.reporter_id, problem_kind, problem, ip_hash);
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. "Repeats an earlier SOS": only an SOS of the same kind.
--    (Live definition, plus the request_mode line.)
-- ---------------------------------------------------------------------------
create or replace function public.incident_reports_repeat_of()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    new.repeat_of := old.repeat_of;
    return new;
  end if;

  new.repeat_of := null;
  if new.report_type = 'SOS' and new.reporter_id is not null then
    select r.id
      into new.repeat_of
      from public.incident_reports r
      where r.reporter_id = new.reporter_id
        and r.report_type = 'SOS'
        and r.request_mode = new.request_mode
        and (r.status in ('Pending', 'Verified') or r.created_at > now() - interval '10 minutes')
      order by r.created_at desc
      limit 1;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Live location: only to the reporter's own SOS, never to one for
--    someone else (that would move the rescue to the reporter).
--    (Live definition, plus the request_mode check.)
-- ---------------------------------------------------------------------------
create or replace function public.share_sos_location(sos_id uuid, lat double precision, lng double precision, accuracy_m double precision default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  sos public.incident_reports;
  from_lat double precision;
  from_lng double precision;
  from_at timestamptz;
  hours double precision;
begin
  select * into sos from public.incident_reports where id = sos_id;
  if sos.id is null or sos.reporter_id is distinct from (select auth.uid()) then
    raise exception 'This is not your SOS.';
  end if;
  if coalesce(public.current_user_role(), '') not in ('citizen', 'guest') then
    raise exception 'Sign in again to share your location.';
  end if;
  if sos.request_mode = 'other' then
    raise exception 'Your location is not shared to an SOS for someone else.';
  end if;
  if sos.report_type <> 'SOS' or not (sos.status = 'Verified' or (sos.status = 'Pending' and sos.reporter_kind = 'guest')) then
    raise exception 'This SOS is no longer open.';
  end if;
  if sos.created_at < now() - interval '6 hours' then
    raise exception 'Live location stops 6 hours after an SOS.';
  end if;
  if lat is null or lng is null or not public.inside_santa_maria(lat, lng) then
    raise exception 'This position is outside Santa Maria.';
  end if;
  if sos.live_updated_at is not null and sos.live_updated_at > now() - interval '10 seconds' then
    return false;
  end if;

  -- No faster than 150 km/h from the last known position (ignoring hops under
  -- 3 km, as the report location check does).
  from_lat := coalesce(sos.live_latitude, sos.latitude);
  from_lng := coalesce(sos.live_longitude, sos.longitude);
  from_at := coalesce(sos.live_updated_at, sos.created_at);
  if from_lat is not null then
    hours := greatest(extract(epoch from now() - from_at) / 3600, 0);
    if public.distance_km(from_lat, from_lng, lat, lng) > greatest(3, 150 * hours) then
      raise exception 'This position is too far from your last one.';
    end if;
  end if;

  update public.incident_reports
    set live_latitude = lat,
        live_longitude = lng,
        live_accuracy = case when accuracy_m between 0 and 5000 then round(accuracy_m)::integer end,
        live_updated_at = now()
    where id = sos_id;
  return true;
end;
$$;

revoke all on function public.share_sos_location(uuid, double precision, double precision, double precision) from public, anon;
grant execute on function public.share_sos_location(uuid, double precision, double precision, double precision) to authenticated;

commit;
