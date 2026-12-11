begin;

-- Account-level reporting restrictions are separate from holding one report.
alter table public.incident_reports drop constraint incident_reports_status_check;
alter table public.incident_reports add constraint incident_reports_status_check
  check (status in ('Pending', 'Paused', 'Verified', 'Resolved', 'Rejected', 'Cancelled'));
alter table public.incident_reports add constraint incident_reports_paused_unassigned_check
  check (status <> 'Paused' or (assigned_to is null and response_stage is null));

-- These policies see the status after the BEFORE INSERT triggers have run.
alter policy "Citizens can submit incident reports" on public.incident_reports
  with check (
    reporter_id = (select auth.uid())
    and public.current_user_role() = 'citizen'
    and assigned_to is null
    and response_stage is null
    and resolution_note is null
    and (photo_path is null or photo_path like (select auth.uid())::text || '/%')
    and (
      (status in ('Pending', 'Paused') and report_type <> 'SOS')
      or (status in ('Verified', 'Paused') and report_type = 'SOS' and priority = 'Critical')
    )
  );

alter policy "Guests can send an SOS when it is turned on" on public.incident_reports
  with check (
    reporter_id = (select auth.uid())
    and public.current_user_role() = 'guest'
    and public.guest_sos_enabled()
    and report_type = 'SOS'
    and priority = 'Critical'
    and status in ('Verified', 'Pending', 'Paused')
    and assigned_to is null
    and response_stage is null
    and resolution_note is null
    and photo_path is null
  );

-- Recheck old flags only for ordinary reports still waiting for a first review.
-- Previously dispatched SOS and human decisions are left in place.
update public.incident_reports
set status = 'Paused'
where status = 'Pending' and report_type <> 'SOS'
  and 'prank' = any(content_flags)
  and public.is_explicit_prank(notes);

create function public.incident_reports_prank_review()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.status = 'Paused' and old.status <> 'Paused' then
      raise check_violation using message = 'Only submission moderation can pause a report.';
    end if;
    if old.status = 'Paused' and new.status not in ('Paused', 'Verified', 'Rejected') then
      raise check_violation using message = 'Verify or reject this paused report after review.';
    end if;
    return new;
  end if;

  if new.status = 'Paused' then
    raise check_violation using message = 'Only submission moderation can pause a report.';
  end if;

  -- Use only admissible starting statuses. Moderation cannot turn an otherwise
  -- disallowed report into an allowed insert.
  if (
    (new.report_type <> 'SOS' and new.status = 'Pending')
    or (new.report_type = 'SOS' and new.priority = 'Critical' and (
      new.status = 'Verified' or (new.reporter_kind = 'guest' and new.status = 'Pending')
    ))
  ) and public.is_explicit_prank(new.notes) then
    new.status := 'Paused';
  end if;
  return new;
end;
$$;
revoke all on function public.incident_reports_prank_review() from public;

-- Run after text cleanup and the existing content flags.
create trigger incident_reports_prank_review
  before insert or update of status on public.incident_reports
  for each row execute function public.incident_reports_prank_review();

-- The existing Submitted event notifies admins only. Log a paused SOS as a
-- submission so it reaches reviewers without notifying rescuers or family.
-- Verifying it later creates the normal Verified event and rescuer notice.
create or replace function public.log_incident_report_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    insert into public.report_events (report_id, actor_id, action, detail)
    values (new.id, actor,
      case when new.report_type = 'SOS' and new.status <> 'Paused' then 'SOS sent' else 'Submitted' end,
      new.report_type);
    return new;
  end if;

  if new.status is distinct from old.status then
    insert into public.report_events (report_id, actor_id, action, detail)
    values (new.id, actor, new.status, new.resolution_note);
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    insert into public.report_events (report_id, actor_id, action, detail)
    values (new.id, actor, case when new.assigned_to is null then 'Unassigned' else 'Assigned' end, new.assigned_to::text);
  end if;
  if new.response_stage is distinct from old.response_stage and new.response_stage in ('En route', 'On scene', 'In progress') then
    insert into public.report_events (report_id, actor_id, action)
    values (new.id, actor, new.response_stage);
  end if;
  if new.priority is distinct from old.priority then
    insert into public.report_events (report_id, actor_id, action, detail)
    values (new.id, actor, 'Priority changed', old.priority || ' → ' || new.priority);
  end if;
  return new;
end;
$$;

create or replace function public.incident_reports_guest_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.reporter_kind = 'guest' then
    insert into public.guest_sos_requests (report_id, user_id, ip_hash, check_result, held)
      values (new.id, new.reporter_id, public.request_ip_hash(), coalesce(new.guest_check, 'none'), new.status in ('Pending', 'Paused'))
      on conflict (report_id) do nothing;
  end if;
  return null;
end;
$$;

-- Skip SMS on hold and start it once when an approved SOS becomes dispatchable.
drop trigger incident_reports_queue_sms on public.incident_reports;
create trigger incident_reports_queue_sms
  after insert on public.incident_reports
  for each row when (new.status <> 'Paused')
  execute function public.incident_reports_queue_sms();

create trigger incident_reports_release_paused_sms
  after update of status on public.incident_reports
  for each row when (old.status = 'Paused' and new.status = 'Verified' and new.report_type = 'SOS')
  execute function public.incident_reports_queue_sms();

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
