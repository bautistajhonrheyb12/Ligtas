-- Guest mode: public emergency access without an account (10 Dec 2026).
--
-- 1. public_map_data(): what anyone may see without signing in, in one call:
--    hazard pins, evacuation centres (public columns only), current public
--    alerts and whether SOS without an account is turned on. Nothing else is
--    readable without an account (no households, priority lists, other
--    people's SOS, rescuer positions, reports or internal notes).
-- 2. Guests: a temporary, anonymous sign-in made only to send an SOS and
--    follow the rescue. Their profile has role 'guest', so every existing
--    citizen-only rule (reports, family, household, priority, notifications,
--    appeals) already leaves them out. Guests also cannot read the tables the
--    public map comes from, save check-ins or upload files.
-- 3. trust_settings.guest_sos_enabled: SOS without an account stays OFF until
--    an admin turns it on (after MDRRMO approval and operational testing).
-- 4. guest_checks: the bot-check results (Cloudflare Turnstile), written only
--    by the guest-check function after Cloudflare confirms the token.
-- 5. A guest SOS: one open SOS per guest; name and phone as the guest gave
--    them; the vulnerable people the guest named, labelled unverified (never
--    dropped, never ranked lower). It is never refused for a failed or missing
--    bot check: it goes out marked, and only past the limits below is it held
--    for an admin to check first (status 'Pending'), while the guest is told
--    to call. incident_reports.reporter_kind ('citizen' | 'guest') and
--    guest_check are set by the database for staff screens; they never change
--    the priority.
-- 6. Guests may share their live position, add updates and write to rescuers
--    on their own SOS (as citizens do).
-- 7. end_finished_guest_sessions(), every 10 minutes: a guest's sign-in ends
--    30 minutes after their SOS closed, or 2 hours after it began when no SOS
--    was sent. Live rescuer positions already stop the moment the SOS closes.
--
-- Safe to run more than once; nothing is deleted except guests' sign-in
-- sessions. Requires 20261208110000_household_information.sql.

begin;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- The caller's network as the location check hashes it (never the address itself).
create or replace function public.request_ip_hash()
returns text
language sql
stable
set search_path = ''
as $$
  select case when ip is null then null else encode(sha256(convert_to('ligtas:' || ip, 'UTF8')), 'hex') end
  from (
    select nullif(trim(split_part(coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for', ''), ',', 1)), '') as ip
  ) h
$$;

revoke all on function public.request_ip_hash() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The guest role
-- ---------------------------------------------------------------------------
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('citizen', 'rescuer', 'admin', 'guest'));

-- An anonymous sign-in (a guest) gets a guest profile; everyone else is a
-- citizen until an admin says otherwise, as before.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  name_value text := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(new.raw_user_meta_data ->> 'name'), '')
  );
  barangay_value text := nullif(trim(new.raw_user_meta_data ->> 'barangay'), '');
begin
  if coalesce(new.is_anonymous, false) then
    insert into public.profiles (id, role) values (new.id, 'guest');
    return new;
  end if;
  insert into public.profiles (id, role, display_name, barangay, phone)
  values (
    new.id,
    'citizen',
    case when char_length(name_value) between 1 and 80 then name_value end,
    case when char_length(barangay_value) between 2 and 80 then barangay_value end,
    public.normalize_ph_mobile(new.raw_user_meta_data ->> 'phone')
  );
  return new;
end;
$$;

-- What guests may not do directly. The public map comes from
-- public_map_data(); check-ins and uploads are for accounts.
drop policy if exists "Guests read the public map through public_map_data" on public.evacuation_centers;
create policy "Guests read the public map through public_map_data"
  on public.evacuation_centers as restrictive for select to authenticated
  using ((select public.current_user_role()) is distinct from 'guest');

drop policy if exists "Guests read the public map through public_map_data" on public.map_points;
create policy "Guests read the public map through public_map_data"
  on public.map_points as restrictive for select to authenticated
  using ((select public.current_user_role()) is distinct from 'guest');

drop policy if exists "Guests do not read the trust settings" on public.trust_settings;
create policy "Guests do not read the trust settings"
  on public.trust_settings as restrictive for select to authenticated
  using ((select public.current_user_role()) is distinct from 'guest');

drop policy if exists "Guests do not save check-ins" on public.safety_checkins;
create policy "Guests do not save check-ins"
  on public.safety_checkins as restrictive for insert to authenticated
  with check ((select public.current_user_role()) is distinct from 'guest');

drop policy if exists "Guests do not change check-ins" on public.safety_checkins;
create policy "Guests do not change check-ins"
  on public.safety_checkins as restrictive for update to authenticated
  using ((select public.current_user_role()) is distinct from 'guest');

-- Except a photo a rescuer asks for during the guest's own open SOS.
drop policy if exists "Guests do not upload files" on storage.objects;
create policy "Guests do not upload files"
  on storage.objects as restrictive for insert to authenticated
  with check (
    (select public.current_user_role()) is distinct from 'guest'
    or (
      bucket_id = 'report-photos'
      and exists (
        select 1 from public.incident_reports r
        where r.reporter_id = (select auth.uid()) and r.report_type = 'SOS' and r.status in ('Pending', 'Verified')
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 3. The switch
-- ---------------------------------------------------------------------------
alter table public.trust_settings add column if not exists guest_sos_enabled boolean not null default false;

create or replace function public.guest_sos_enabled()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.guest_sos_enabled from public.trust_settings s where s.id = 1), false)
$$;

revoke all on function public.guest_sos_enabled() from public;
grant execute on function public.guest_sos_enabled() to anon, authenticated;

create or replace function public.set_guest_sos(enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can turn SOS without an account on or off.';
  end if;
  if enabled is null then
    raise exception 'Say whether SOS without an account is on or off.';
  end if;
  update public.trust_settings s
    set guest_sos_enabled = enabled, updated_at = now(), updated_by = (select auth.uid())
    where s.id = 1;
  insert into public.account_audit (user_id, actor_id, action, detail)
    values (null, (select auth.uid()), 'settings_changed',
      case when enabled then 'SOS without an account turned on' else 'SOS without an account turned off' end);
end;
$$;

revoke all on function public.set_guest_sos(boolean) from public, anon;
grant execute on function public.set_guest_sos(boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Bot checks
-- ---------------------------------------------------------------------------
create table if not exists public.guest_checks (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  result text not null check (result in ('passed', 'failed', 'unavailable')),
  ip_hash text check (ip_hash is null or ip_hash ~ '^[0-9a-f]{64}$'),
  checked_at timestamptz not null default now()
);

comment on table public.guest_checks is
  'Bot-check (Cloudflare Turnstile) results for guests, written by the guest-check function only. unavailable = Cloudflare could not be asked.';

create index if not exists guest_checks_user_idx on public.guest_checks (user_id, checked_at desc);

alter table public.guest_checks enable row level security;
revoke all on table public.guest_checks from anon, authenticated;
grant select, insert on table public.guest_checks to service_role;

-- Every guest SOS, with the network it came from (hashed), for the limits.
create table if not exists public.guest_sos_requests (
  report_id uuid primary key references public.incident_reports (id) on delete cascade,
  user_id uuid references auth.users (id) on delete set null,
  ip_hash text,
  check_result text not null,
  held boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists guest_sos_requests_created_idx on public.guest_sos_requests (created_at desc);
create index if not exists guest_sos_requests_ip_idx on public.guest_sos_requests (ip_hash, created_at desc);

alter table public.guest_sos_requests enable row level security;
revoke all on table public.guest_sos_requests from anon, authenticated;
drop policy if exists "Admins read guest SOS requests" on public.guest_sos_requests;
create policy "Admins read guest SOS requests"
  on public.guest_sos_requests for select to authenticated
  using ((select public.current_user_role()) = 'admin');
grant select on table public.guest_sos_requests to authenticated;

-- ---------------------------------------------------------------------------
-- 5. A guest SOS
-- ---------------------------------------------------------------------------
alter table public.incident_reports add column if not exists reporter_kind text not null default 'citizen';
alter table public.incident_reports add column if not exists guest_check text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'incident_reports_reporter_kind_check') then
    alter table public.incident_reports add constraint incident_reports_reporter_kind_check
      check (reporter_kind in ('citizen', 'guest'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'incident_reports_guest_check_check') then
    alter table public.incident_reports add constraint incident_reports_guest_check_check
      check (guest_check is null or guest_check in ('passed', 'failed', 'unavailable', 'none'));
  end if;
end;
$$;

comment on column public.incident_reports.reporter_kind is
  'Set by the database: guest = sent without an account. Shown to staff for information only; never changes the priority.';
comment on column public.incident_reports.guest_check is
  'Set by the database for a guest SOS: the latest bot check (passed, failed, unavailable) or none.';

-- Runs first of the insert checks (by name), so the others know a guest SOS.
create or replace function public.incident_reports_a_reporter_kind()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  reporter_role text;
  check_result text;
  network text;
  from_network integer;
  unverified_recent integer;
  hold boolean := false;
begin
  if tg_op = 'UPDATE' then
    new.reporter_kind := old.reporter_kind;
    new.guest_check := old.guest_check;
    return new;
  end if;

  select p.role into reporter_role from public.profiles p where p.id = new.reporter_id;
  if reporter_role is distinct from 'guest' then
    new.reporter_kind := 'citizen';
    new.guest_check := null;
    return new;
  end if;

  new.reporter_kind := 'guest';
  if new.report_type <> 'SOS' then
    raise exception 'Without an account you can only send an SOS. Sign in or register to report an incident.';
  end if;
  if not public.guest_sos_enabled() then
    raise exception 'SOS without an account is not available yet. Call MDRRMO Rescue at % or 911 now.', public.rescue_hotline();
  end if;
  if exists (
    select 1 from public.incident_reports r
    where r.reporter_id = new.reporter_id and r.report_type = 'SOS' and r.status in ('Pending', 'Verified')
  ) then
    raise exception 'Your SOS is already open and MDRRMO has it. Add an update to it, or call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;

  select c.result into check_result
    from public.guest_checks c
    where c.user_id = new.reporter_id and c.checked_at > now() - interval '30 minutes'
    order by c.checked_at desc
    limit 1;
  new.guest_check := coalesce(check_result, 'none');

  -- Never refused for the bot check: past these limits the SOS is held for an
  -- admin to check first (and the guest is told to call), never dropped.
  -- Passed: 6 or more guest SOS from the same network in an hour (many people
  -- share one mobile network address). Not passed: 2 or more unverified ones
  -- from the same network in an hour, or 5 or more anywhere in 10 minutes.
  network := public.request_ip_hash();
  if network is not null then
    select count(*) into from_network
      from public.guest_sos_requests g
      where g.ip_hash = network and g.created_at > now() - interval '1 hour'
        and (new.guest_check = 'passed' or g.check_result <> 'passed');
  end if;
  if new.guest_check = 'passed' then
    hold := coalesce(from_network, 0) >= 6;
  else
    select count(*) into unverified_recent
      from public.guest_sos_requests g
      where g.check_result <> 'passed' and g.created_at > now() - interval '10 minutes';
    hold := coalesce(from_network, 0) >= 2 or unverified_recent >= 5;
  end if;
  if hold then
    new.status := 'Pending';
  end if;
  return new;
end;
$$;

revoke all on function public.incident_reports_a_reporter_kind() from public;

drop trigger if exists incident_reports_a_reporter_kind on public.incident_reports;
create trigger incident_reports_a_reporter_kind
  before insert or update on public.incident_reports
  for each row execute function public.incident_reports_a_reporter_kind();

create or replace function public.incident_reports_guest_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.reporter_kind = 'guest' then
    insert into public.guest_sos_requests (report_id, user_id, ip_hash, check_result, held)
      values (new.id, new.reporter_id, public.request_ip_hash(), coalesce(new.guest_check, 'none'), new.status = 'Pending')
      on conflict (report_id) do nothing;
  end if;
  return null;
end;
$$;

revoke all on function public.incident_reports_guest_log() from public;

drop trigger if exists incident_reports_guest_log on public.incident_reports;
create trigger incident_reports_guest_log
  after insert on public.incident_reports
  for each row execute function public.incident_reports_guest_log();

-- Guests may send an SOS (only an SOS) while it is turned on.
drop policy if exists "Guests can send an SOS when it is turned on" on public.incident_reports;
create policy "Guests can send an SOS when it is turned on"
  on public.incident_reports for insert to authenticated
  with check (
    reporter_id = (select auth.uid())
    and public.current_user_role() = 'guest'
    and public.guest_sos_enabled()
    and report_type = 'SOS'
    and priority = 'Critical'
    and status in ('Verified', 'Pending')
    and assigned_to is null
    and response_stage is null
    and resolution_note is null
    and photo_path is null
  );

-- Responders call back the number given: from the profile for an account,
-- as typed for a guest (a mobile number tidied, any other number kept as digits).
create or replace function public.incident_reports_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  digits text;
begin
  if new.report_type <> 'SOS' and new.priority = 'Critical' then
    raise exception 'Only SOS reports can be marked Critical.';
  end if;

  new.created_at := now();
  new.assigned_at := null;
  new.resolved_at := null;

  if new.reporter_kind = 'guest' then
    new.contact_name := nullif(left(btrim(regexp_replace(coalesce(public.clean_text(new.contact_name), ''), '\s+', ' ', 'g')), 80), '');
    digits := left(regexp_replace(coalesce(new.contact_phone, ''), '[^0-9+]', '', 'g'), 24);
    new.contact_phone := coalesce(public.normalize_ph_mobile(new.contact_phone), case when char_length(digits) >= 7 then digits end);
    return new;
  end if;

  -- Responders call back the number on the reporter's profile at the time of
  -- the report, so the copy is made here rather than trusted from the browser.
  select display_name, phone
    into new.contact_name, new.contact_phone
    from public.profiles
    where id = new.reporter_id;
  return new;
end;
$$;

-- A guest has no household on file: the kinds of vulnerable people the guest
-- named are kept, all labelled unverified, exactly as an account's unverified
-- household members are.
create or replace function public.incident_reports_priority_needs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.reporter_kind = 'guest' then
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
-- 6. Following the rescue: guests as citizens on their own SOS. A held guest
--    SOS (waiting for an admin) can already share its position and updates.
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

create or replace function public.add_sos_update(sos uuid, note text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  clean text := btrim(regexp_replace(coalesce(public.clean_text(note), ''), '\s+', ' ', 'g'));
  new_id bigint;
begin
  if caller is null or coalesce(public.current_user_role(), '') not in ('citizen', 'guest') then
    raise exception 'Only the person who sent this SOS can add an update.';
  end if;
  if not exists (
    select 1 from public.incident_reports r
    where r.id = sos and r.reporter_id = caller and r.report_type = 'SOS'
      and (r.status = 'Verified' or (r.status = 'Pending' and r.reporter_kind = 'guest'))
  ) then
    raise exception 'This SOS is closed. If you still need help, send a new SOS or call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;
  if char_length(clean) < 2 then
    raise exception 'Write the update first.';
  end if;
  if char_length(clean) > 300 then
    raise exception 'Keep an update to 300 characters.';
  end if;
  if exists (
    select 1 from public.report_events e
    where e.report_id = sos and e.action = 'SOS update' and e.created_at > now() - interval '15 seconds'
  ) then
    raise exception 'Your last update was just sent. Wait a few seconds before sending another.';
  end if;
  if (select count(*) from public.report_events e where e.report_id = sos and e.action = 'SOS update') >= 30 then
    raise exception 'This SOS already has 30 updates. Call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;

  insert into public.sos_messages (report_id, sender_id, sender_role, kind, body)
    values (sos, caller, 'citizen', 'text', clean);
  insert into public.report_events (report_id, actor_id, action, detail)
    values (sos, caller, 'SOS update', clean)
    returning id into new_id;
  return new_id;
end;
$$;

create or replace function public.send_sos_message(sos uuid, kind text, body text, photo text default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  caller_role text := public.current_user_role();
  clean text := btrim(regexp_replace(coalesce(public.clean_text(body), ''), '\s+', ' ', 'g'));
  target public.incident_reports;
  sender text;
  new_id bigint;
begin
  select * into target from public.incident_reports where id = sos;
  if not found or target.report_type <> 'SOS' or target.status <> 'Verified' then
    raise exception 'This SOS is closed. If help is still needed, send a new SOS or call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;

  if caller is not null and target.reporter_id = caller and caller_role in ('citizen', 'guest') then
    sender := 'citizen';
    if kind not in ('text', 'escalation', 'location', 'photo') then
      raise exception 'That kind of message is for responders.';
    end if;
  elsif caller_role = 'admin' then
    sender := 'admin';
  elsif caller_role = 'rescuer' and (
    target.assigned_to is null
    or target.assigned_to = caller
    or exists (select 1 from public.sos_backup_teams b where b.report_id = sos and b.rescuer_id = caller)
  ) then
    sender := 'rescuer';
  else
    raise exception 'Only the person who sent this SOS, the teams on it and admins can write here.';
  end if;
  if sender <> 'citizen' and kind not in ('text', 'quick', 'location_request', 'photo_request') then
    raise exception 'That kind of message is for the person who sent the SOS.';
  end if;

  if char_length(clean) < 1 then
    raise exception 'Write the message first.';
  end if;
  if char_length(clean) > 500 then
    raise exception 'Keep a message to 500 characters.';
  end if;
  if kind = 'photo' and (photo is null or split_part(photo, '/', 1) <> caller::text) then
    raise exception 'That photo cannot be sent here.';
  end if;
  if exists (select 1 from public.sos_messages m where m.report_id = sos and m.sender_id = caller and m.created_at > now() - interval '3 seconds') then
    raise exception 'Your last message was just sent. Wait a moment before sending another.';
  end if;
  if (select count(*) from public.sos_messages m where m.report_id = sos and m.sender_id = caller) >= 100 then
    raise exception 'This conversation is very long. Call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;

  insert into public.sos_messages (report_id, sender_id, sender_role, kind, body, photo_path)
    values (sos, caller, sender, kind, clean, case when kind = 'photo' then photo end)
    returning id into new_id;

  insert into public.report_events (report_id, actor_id, action, detail)
    values (sos, caller,
      case when sender <> 'citizen' then 'Message to reporter' when kind = 'escalation' then 'SOS escalated' else 'SOS update' end,
      clean);
  return new_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. The public map
-- ---------------------------------------------------------------------------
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
        'source', c.source, 'remarks', c.remarks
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

revoke all on function public.public_map_data() from public;
grant execute on function public.public_map_data() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Ending guests' sign-ins
-- ---------------------------------------------------------------------------
create or replace function public.end_finished_guest_sessions()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  ended integer;
begin
  delete from auth.sessions s
  using auth.users u
  where u.id = s.user_id
    and coalesce(u.is_anonymous, false)
    and not exists (
      select 1 from public.incident_reports r
      where r.reporter_id = u.id and r.report_type = 'SOS' and r.status in ('Pending', 'Verified')
    )
    and (
      -- The rescue is over: 30 minutes after the last thing that happened on it.
      (
        exists (select 1 from public.incident_reports r where r.reporter_id = u.id and r.report_type = 'SOS')
        and coalesce((
          select max(e.created_at)
          from public.report_events e
          join public.incident_reports r on r.id = e.report_id
          where r.reporter_id = u.id
        ), 'epoch'::timestamptz) < now() - interval '30 minutes'
      )
      -- No SOS was sent: 2 hours after the guest sign-in began.
      or (
        not exists (select 1 from public.incident_reports r where r.reporter_id = u.id and r.report_type = 'SOS')
        and s.created_at < now() - interval '2 hours'
      )
    );
  get diagnostics ended = row_count;
  return ended;
end;
$$;

revoke all on function public.end_finished_guest_sessions() from public, anon, authenticated;

-- Every 10 minutes, where pg_cron is available (Supabase); elsewhere by hand.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('ligtas-end-guest-sessions', '*/10 * * * *', 'select public.end_finished_guest_sessions()');
  else
    raise notice 'pg_cron is not available: schedule select public.end_finished_guest_sessions() another way.';
  end if;
end;
$$;

commit;
