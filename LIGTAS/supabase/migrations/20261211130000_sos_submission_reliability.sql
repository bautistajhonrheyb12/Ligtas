begin;

-- Request keys identify a submission attempt, even after its report is closed.
create table public.sos_submission_keys (
  reporter_id uuid not null references auth.users(id) on delete cascade,
  request_key uuid not null,
  report_id uuid not null references public.incident_reports(id) on delete cascade,
  primary key (reporter_id, request_key)
);
alter table public.sos_submission_keys enable row level security;
revoke all on public.sos_submission_keys from public, anon, authenticated;

-- Serialize direct inserts with the RPC and with other SOS reports from the
-- same reporter. Keep historical duplicates intact.
create function public.guard_sos_insert()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.report_type is distinct from 'SOS' or new.reporter_id is null then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sos-submit:' || new.reporter_id::text, 0));
  -- A repeat SOS from someone with an open SOS is not refused here: it is saved
  -- and linked to the earlier one (repeat_of, 20261203110000_one_open_sos.sql).
  -- Refusing it would also refuse a new emergency whenever an old SOS was left
  -- open by mistake. submit_citizen_sos returns the open SOS instead of making
  -- a second one, which is what stops accidental duplicates from the app.

  if (
    select count(*) from public.incident_reports r
    where r.reporter_id = new.reporter_id and r.report_type = 'SOS'
      and r.created_at > now() - interval '10 minutes'
  ) >= 3 then
    raise sqlstate 'PT429' using message = format(
      'The SOS limit is three new requests in ten minutes. This request has not been submitted. Call MDRRMO Rescue at %s now.',
      public.rescue_hotline()
    );
  end if;
  return new;
end;
$$;

revoke all on function public.guard_sos_insert() from public, anon, authenticated;
create trigger a_emergency_submission_guard
  before insert on public.incident_reports
  for each row execute function public.guard_sos_insert();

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

    if request_kind = 'self' then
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

revoke all on function public.submit_citizen_sos(uuid, uuid, text, text, text, double precision, double precision, text, integer, text, text, integer, uuid) from public, anon;
grant execute on function public.submit_citizen_sos(uuid, uuid, text, text, text, double precision, double precision, text, integer, text, text, integer, uuid) to authenticated;

create or replace function public.claim_incident_report(report_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  current_team uuid;
  current_status text;
begin
  if caller is null or public.current_user_role() is distinct from 'rescuer' then
    raise insufficient_privilege using message = 'Only rescuers can take calls.';
  end if;

  update public.incident_reports set assigned_to = caller
    where id = report_id and status = 'Verified' and assigned_to is null;
  if found then return; end if;

  select r.assigned_to, r.status into current_team, current_status
    from public.incident_reports r where r.id = report_id;
  if current_team = caller and current_status = 'Verified' then return; end if;
  if current_status is distinct from 'Verified' then
    raise exception 'This call is no longer open.';
  end if;
  raise exception 'Another team already took this call.';
end;
$$;

revoke all on function public.claim_incident_report(uuid) from public, anon;
grant execute on function public.claim_incident_report(uuid) to authenticated;

commit;
