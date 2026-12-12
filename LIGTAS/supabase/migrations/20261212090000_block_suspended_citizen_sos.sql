-- Enforce account suspension for citizen SOS submissions as well as ordinary
-- reports. Suspension takes effect immediately on live sessions through the
-- database trigger, RLS insert policy, and submit_citizen_sos RPC without
-- cancelling any existing open SOS requests or affecting guest/public access.
--
-- Reversible rollback:
--   1. Restore submit_citizen_sos() without the is_account_suspended check.
--   2. Restore incident_reports_account_standing() with the SOS early return.
--   3. Alter policy "Citizens can submit incident reports" to remove
--      `and not public.current_user_suspended()`.
--   4. Drop functions public.current_user_suspended() and
--      public.is_account_suspended(uuid).

begin;

create or replace function public.is_account_suspended(account_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select account_id is not null and exists (
    select 1
    from public.account_restrictions a
    where a.user_id = account_id
      and a.level = 'suspended'
  )
$$;

revoke all on function public.is_account_suspended(uuid) from public, anon, authenticated;

create or replace function public.current_user_suspended()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_account_suspended((select auth.uid()))
$$;

revoke all on function public.current_user_suspended() from public, anon;
grant execute on function public.current_user_suspended() to authenticated;

-- Check suspension before exempting SOS requests so direct API inserts and
-- RPC inserts are both rejected immediately during an active session.
create or replace function public.incident_reports_account_standing()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  standing public.account_restrictions;
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  if public.is_account_suspended(new.reporter_id) then
    raise insufficient_privilege using message = format(
      'Your account is suspended and cannot submit SOS requests or reports. To appeal, open Profile, then Account standing. In an emergency, call MDRRMO Rescue at %s or 911.',
      public.rescue_hotline()
    );
  end if;

  if new.report_type = 'SOS' then
    return new;
  end if;

  select * into standing from public.account_restrictions where user_id = new.reporter_id and manual;
  if standing.level = 'reports_paused' and standing.until > now() then
    raise exception 'Your ordinary reports are paused until %. You can still send an SOS. To appeal, open Profile, then Account standing. In an emergency, call MDRRMO Rescue at %.',
      to_char(standing.until at time zone 'Asia/Manila', 'Mon DD'), public.rescue_hotline();
  end if;
  if standing.level = 'review' then
    raise exception 'Your ordinary reports are paused until an administrator reviews your account. You can still send an SOS. To appeal, open Profile, then Account standing. In an emergency, call MDRRMO Rescue at %.',
      public.rescue_hotline();
  end if;
  return new;
end;
$$;

-- Defense in depth on direct PostgREST inserts to incident_reports.
alter policy "Citizens can submit incident reports" on public.incident_reports
  with check (
    reporter_id = (select auth.uid())
    and public.current_user_role() = 'citizen'
    and not public.current_user_suspended()
    and assigned_to is null
    and response_stage is null
    and resolution_note is null
    and (photo_path is null or photo_path like (select auth.uid())::text || '/%')
    and (
      (status in ('Pending', 'Paused') and report_type <> 'SOS')
      or (status in ('Verified', 'Paused') and report_type = 'SOS' and priority = 'Critical')
    )
  );

-- Enforce suspension directly in the citizen SOS RPC before any lookup or
-- write so suspended accounts cannot create or re-trigger SOS submissions
-- even during an already-authenticated session.
create or replace function public.submit_citizen_sos(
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
  install_code uuid default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  report public.incident_reports;
  inserted boolean := false;
  checkin_saved boolean := false;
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
      location_accuracy, priority, request_mode, victim_name, victim_phone, people_affected, device_id
    ) values (
      caller, 'SOS', 'Verified', place_text, report_note, lat, lng, case when lat is not null then position_source end,
      case when position_source = 'gps' then accuracy_m end, 'Critical', request_kind,
      person_name, person_phone, people_count, install_code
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

commit;
