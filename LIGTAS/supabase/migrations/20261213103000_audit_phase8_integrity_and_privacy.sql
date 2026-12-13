-- Phase 8 (AUD-36, AUD-40, AUD-41, AUD-48, AUD-56):
--   1. AUD-36: Align priority_members_evidence() 18th-birthday cutoff to Asia/Manila.
--   2. AUD-40: Change incident_reports.reporter_id and compliance audit log FKs
--      from ON DELETE CASCADE to ON DELETE SET NULL.
--   3. AUD-41: Reset evacuation_centers.location_status from 'confirmed' to
--      'unconfirmed' on pin coordinate moves without a new confirmation change,
--      and enforce inside_santa_maria() on evacuation_centers & map_points.
--   4. AUD-48: Allow versioned 'v2:' prefixes in incident_reports.integrity_sig.
--   5. AUD-56: Log admin evacuation_household() reads ('admin_evacuation') and
--      accept optional priority_list on third-party submit_citizen_sos().
--
-- Rollback instructions:
--   * Restore prior priority_members_evidence(), evacuation_centers_prepare(),
--     evacuation_household(), and 13-arg submit_citizen_sos() definitions.
--   * Drop trigger map_points_location_check on public.map_points and function.
--   * Restore ON DELETE CASCADE FKs & strict 64-hex integrity_sig check if desired.

begin;

-- ---------------------------------------------------------------------------
-- 1. AUD-36: Asia/Manila timezone alignment for child-photo consent rule
-- ---------------------------------------------------------------------------
create or replace function public.priority_members_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  is_child boolean;
  manila_today date := (now() at time zone 'Asia/Manila')::date;
  manila_year integer := extract(year from (now() at time zone 'Asia/Manila'))::integer;
begin
  if tg_op = 'UPDATE' and caller is not null and new.user_id <> caller
     and (new.proof_kind, new.guardian_consent) is distinct from (old.proof_kind, old.guardian_consent) then
    raise exception 'Admins can only verify or decline a proof.';
  end if;

  if new.proof_path is null then
    new.proof_kind := null;
    new.guardian_consent := false;
    return new;
  end if;

  if new.proof_kind = 'photo' then
    if lower(new.proof_path) like '%.pdf' then
      raise exception 'A photo of the person must be a picture, not a PDF.';
    end if;
    is_child := public.member_categories(new) && array['child', 'infant']::text[]
      or (new.birth_date is not null and new.birth_date > manila_today - interval '18 years')
      or (new.birth_year is not null and manila_year - new.birth_year < 18);
    if is_child and not new.guardian_consent then
      raise exception 'A parent or guardian must agree before a child''s photo is sent.';
    end if;
  else
    new.guardian_consent := false;
  end if;

  if tg_op = 'UPDATE' and caller is not null and new.user_id = caller
     and new.proof_kind is distinct from old.proof_kind and new.status = old.status and old.status <> 'pending' then
    new.status := 'pending';
    new.review_note := null;
    new.reviewed_by := null;
    new.reviewed_at := null;
  end if;
  return new;
end;
$$;
revoke all on function public.priority_members_evidence() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. AUD-40: Preserve incident_reports & compliance logs on user deletion
-- ---------------------------------------------------------------------------
alter table public.incident_reports
  alter column reporter_id drop not null;

do $$
declare
  rec record;
begin
  for rec in
    select c.conname, c.conrelid::regclass as tbl
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.contype = 'f'
      and c.connamespace = 'public'::regnamespace
      and (
        (c.conrelid = 'public.incident_reports'::regclass and a.attname = 'reporter_id')
        or (c.conrelid = 'public.account_audit'::regclass and a.attname = 'user_id')
        or (c.conrelid = 'public.household_access_log'::regclass and a.attname = 'owner_id')
        or (c.conrelid = 'public.priority_review_log'::regclass and a.attname = 'owner_id')
      )
  loop
    execute format('alter table %s drop constraint if exists %I', rec.tbl, rec.conname);
  end loop;
end;
$$;

alter table public.incident_reports
  add constraint incident_reports_reporter_id_fkey
  foreign key (reporter_id) references auth.users (id) on delete set null;

alter table public.account_audit
  add constraint account_audit_user_id_fkey
  foreign key (user_id) references auth.users (id) on delete set null;

alter table public.household_access_log
  add constraint household_access_log_owner_id_fkey
  foreign key (owner_id) references public.profiles (id) on delete set null;

alter table public.priority_review_log
  add constraint priority_review_log_owner_id_fkey
  foreign key (owner_id) references public.profiles (id) on delete set null;

-- ---------------------------------------------------------------------------
-- 3. AUD-41: Coordinate bounds + pin-move unconfirmed reset
-- ---------------------------------------------------------------------------
create or replace function public.evacuation_centers_prepare()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  coords_changed boolean;
begin
  new.name := public.clean_text(new.name);
  new.location := public.clean_text(new.location);
  new.contact_numbers := nullif(public.clean_text(new.contact_numbers), '');
  new.capacity_source := nullif(public.clean_text(new.capacity_source), '');
  new.location_source := nullif(public.clean_text(new.location_source), '');
  new.source := nullif(public.clean_text(new.source), '');
  new.remarks := nullif(public.clean_text(new.remarks), '');
  new.verification_notes := nullif(public.clean_text(new.verification_notes), '');

  coords_changed := tg_op = 'INSERT'
    or new.latitude is distinct from old.latitude
    or new.longitude is distinct from old.longitude;

  if new.latitude is not null and coords_changed and not public.inside_santa_maria(new.latitude, new.longitude) then
    raise exception 'Evacuation center location must be inside Santa Maria, Bulacan.';
  end if;

  if tg_op = 'UPDATE' and old.latitude is not null and new.latitude is not null
     and coords_changed and old.location_status = 'confirmed' and new.location_status = 'confirmed' then
    new.location_status := 'unconfirmed';
  end if;

  if new.latitude is null then
    new.location_status := 'unknown';
  elsif new.location_status = 'unknown' then
    new.location_status := 'unconfirmed';
  end if;
  return new;
end;
$$;
revoke all on function public.evacuation_centers_prepare() from public, anon, authenticated, service_role;

create or replace function public.map_points_location_check()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' or (new.latitude, new.longitude) is distinct from (old.latitude, old.longitude) then
    if not public.inside_santa_maria(new.latitude, new.longitude) then
      raise exception 'Map point location must be inside Santa Maria, Bulacan.';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.map_points_location_check() from public, anon, authenticated, service_role;

drop trigger if exists map_points_location_check on public.map_points;
create trigger map_points_location_check
  before insert or update on public.map_points
  for each row execute function public.map_points_location_check();

-- ---------------------------------------------------------------------------
-- 4. AUD-48: Allow versioned v2 signatures in incident_reports.integrity_sig
-- ---------------------------------------------------------------------------
do $$
declare
  rec record;
begin
  for rec in
    select conname
    from pg_constraint
    where conrelid = 'public.incident_reports'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%integrity_sig%'
  loop
    execute format('alter table public.incident_reports drop constraint if exists %I', rec.conname);
  end loop;
end;
$$;

alter table public.incident_reports
  add constraint incident_reports_integrity_sig_check
  check (integrity_sig is null or integrity_sig ~ '^(?:v2:)?[0-9a-f]{64}$');

-- ---------------------------------------------------------------------------
-- 5. AUD-56: Log admin evacuation_household reads & support priority_list on
--    third-party submit_citizen_sos()
-- ---------------------------------------------------------------------------
alter table public.household_access_log drop constraint if exists household_access_log_context_check;
alter table public.household_access_log add constraint household_access_log_context_check
  check (context in ('admin_list', 'rescuer_call', 'rescuer_evacuation', 'admin_evacuation'));

create or replace function public.evacuation_household(case_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  caller_role text := public.current_user_role();
  target public.household_evacuations%rowtype;
  full_view boolean;
  result jsonb;
begin
  select * into target from public.household_evacuations e where e.id = case_id;
  if not found then
    raise exception 'This evacuation help was not found.';
  end if;
  if caller_role = 'rescuer' then
    if target.closed_at is not null or target.assigned_to is distinct from caller then
      raise exception 'Only the team assigned to this household can see it.' using errcode = '42501';
    end if;
  elsif caller_role is distinct from 'admin' then
    raise exception 'Only the team assigned to this household can see it.' using errcode = '42501';
  end if;
  full_view := caller_role = 'admin' or exists (
    select 1 from public.profiles p
    where p.id = target.owner_id and p.priority_consent_at >= public.household_terms_date()
  );

  select jsonb_build_object(
    'people', count(m.*)::integer,
    'priority_people', count(m.*) filter (where cardinality(public.member_categories(m)) > 0)::integer,
    'members', coalesce(jsonb_agg(
      case when full_view
        then public.member_for_staff(m) - 'review_note' - 'has_proof'
        else public.member_for_staff(m) - 'review_note' - 'has_proof' - 'full_name' - 'details' - 'birth_date' - 'due_date'
      end
      order by cardinality(public.member_categories(m)) desc, m.created_at) filter (where m.id is not null), '[]'::jsonb),
    'limited', not full_view,
    'barangay', (select p.barangay from public.profiles p where p.id = target.owner_id),
    'contact_name', case when caller_role = 'admin' or target.share_home then (select p.display_name from public.profiles p where p.id = target.owner_id) end,
    'phone', case when caller_role = 'admin' or target.share_home then (select p.phone from public.profiles p where p.id = target.owner_id) end,
    'home_latitude', case when caller_role = 'admin' or target.share_home then (select h.home_latitude from public.households h where h.owner_id = target.owner_id) end,
    'home_longitude', case when caller_role = 'admin' or target.share_home then (select h.home_longitude from public.households h where h.owner_id = target.owner_id) end,
    'home_landmark', case when caller_role = 'admin' or target.share_home then (select h.home_landmark from public.households h where h.owner_id = target.owner_id) end
  ) into result
  from public.priority_members m
  where m.user_id = target.owner_id;

  if caller_role in ('rescuer', 'admin') then
    insert into public.household_access_log (viewer_id, viewer_role, context, owner_id)
    values (caller, caller_role, case when caller_role = 'admin' then 'admin_evacuation' else 'rescuer_evacuation' end, target.owner_id);
  end if;
  return result;
end;
$$;
revoke all on function public.evacuation_household(uuid) from public, anon;
grant execute on function public.evacuation_household(uuid) to authenticated;

drop function if exists public.submit_citizen_sos(uuid, uuid, text, text, text, double precision, double precision, text, integer, text, text, integer, uuid);

create function public.submit_citizen_sos(
  request_key uuid,
  expected_reporter uuid,
  request_kind text,
  place_text text,
  report_note text,
  lat double precision default null,
  lng double precision default null,
  position_source text default null,
  accuracy_m integer default null,
  person_name text default null,
  person_phone text default null,
  people_count integer default null,
  install_code uuid default null,
  priority_list text[] default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  report public.incident_reports;
  inserted boolean := false;
  checkin_saved boolean := false;
  clean_needs text[] := '{}';
begin
  if caller is null or caller is distinct from expected_reporter or public.current_user_role() is distinct from 'citizen' then
    raise insufficient_privilege using message = 'Only signed-in residents can use this SOS form.';
  end if;
  if public.is_account_suspended(caller) then
    raise insufficient_privilege using message = format(
      'Your account is suspended and cannot submit SOS requests. To appeal, open Profile, then Account standing. In an emergency, call MDRRMO Rescue at %s or 911.',
      public.rescue_hotline()
    );
  end if;
  if request_key is null or request_kind is null or request_kind not in ('self', 'other') then
    raise invalid_parameter_value using message = 'Invalid SOS submission.';
  end if;

  if request_kind = 'other' and priority_list is not null then
    clean_needs := array(
      select distinct x
      from unnest(priority_list) x
      where x = any (array['pwd', 'pregnant', 'senior', 'child', 'infant', 'bedridden', 'mobility'])
      order by x
    );
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sos-submit:' || caller::text, 0));
  select r.* into report from public.sos_submission_keys k
    join public.incident_reports r on r.id = k.report_id
    where k.reporter_id = caller and k.request_key = submit_citizen_sos.request_key;

  if report.id is null and request_kind = 'self' then
    select r.* into report from public.incident_reports r
      where r.reporter_id = caller and r.report_type = 'SOS' and r.request_mode = 'self'
        and r.status in ('Pending', 'Verified')
      order by r.created_at desc limit 1;
  end if;

  if report.id is null then
    if (lat is null) <> (lng is null) or (lat is not null and (lat not between -90 and 90 or lng not between -180 and 180)) then
      raise invalid_parameter_value using message = 'Enter a valid emergency location.';
    end if;
    if request_kind = 'other' and lat is null and char_length(trim(coalesce(place_text, ''))) < 3 then
      raise invalid_parameter_value using message = 'For someone else, mark where they are on the map or describe the place.';
    end if;

    insert into public.incident_reports (
      reporter_id, report_type, status, location, notes, latitude, longitude, location_source,
      location_accuracy, priority, request_mode, victim_name, victim_phone, people_affected, device_id, priority_needs
    ) values (
      caller, 'SOS', 'Verified', place_text, report_note, lat, lng, case when lat is not null then position_source end,
      case when position_source = 'gps' then accuracy_m end, 'Critical', request_kind,
      person_name, person_phone, people_count, install_code, clean_needs
    ) returning * into report;

    if report.id is null then
      raise check_violation using message = 'The server could not confirm that the SOS was saved.';
    end if;
    inserted := true;

    if request_kind = 'self' and report.status <> 'Paused' then
      -- Safety check-in is a secondary write. Its failure must leave the SOS intact.
      begin
        perform pg_advisory_xact_lock(hashtext('mark_safe:' || caller::text));
        insert into public.safety_checkins (user_id, status, latitude, longitude, report_id)
          values (caller, 'Need help', lat, lng, report.id)
          on conflict (user_id) do update set status = excluded.status, note = null,
            latitude = excluded.latitude, longitude = excluded.longitude, report_id = excluded.report_id;
        checkin_saved := true;
      exception when data_exception or integrity_constraint_violation or insufficient_privilege then
        raise warning 'SOS check-in could not be saved for the confirmed report.';
      end;
    end if;
  end if;

  insert into public.sos_submission_keys (reporter_id, request_key, report_id)
    values (caller, submit_citizen_sos.request_key, report.id) on conflict do nothing;

  return jsonb_build_object('id', report.id, 'status', report.status, 'created', inserted,
    'has_position', report.latitude is not null, 'mode', report.request_mode, 'checkin_saved', checkin_saved);
end;
$$;
revoke all on function public.submit_citizen_sos(uuid, uuid, text, text, text, double precision, double precision, text, integer, text, text, integer, uuid, text[]) from public, anon;
grant execute on function public.submit_citizen_sos(uuid, uuid, text, text, text, double precision, double precision, text, integer, text, text, integer, uuid, text[]) to authenticated;

commit;
