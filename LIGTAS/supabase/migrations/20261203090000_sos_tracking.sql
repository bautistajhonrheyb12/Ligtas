-- SOS tracking: the person who sent an SOS can follow the rescuer coming to them.
--
-- 1. While an SOS is open (Verified) and a rescuer is assigned to it, the
--    person who sent it can read that rescuer's latest position, their name
--    and their profile photo. Nobody else gains anything: not other citizens,
--    not for ordinary reports, and not once the SOS is resolved, withdrawn,
--    sent back or the rescuer is unassigned. A signed-out token sees nothing
--    (the check goes through current_user_role, like every other rule).
-- 2. A new stage, 'In progress', after 'On scene' (the rescuer's optional
--    "Rescue started"). It is logged in the activity log like the others.
-- 3. acknowledge_report(): the first time a rescuer or a verified admin has an
--    SOS on screen, one 'Acknowledged' line is written to the activity log, so
--    the person knows a responder has seen it. Citizens cannot write it, and
--    it is never written twice.
-- 4. 'Acknowledged' and 'In progress' are sent on as push notifications.
--
-- Nothing existing is removed. Who can change reports, stages and locations
-- is unchanged.

begin;

-- ---------------------------------------------------------------------------
-- 1. Who may follow which rescuer
-- ---------------------------------------------------------------------------
create or replace function public.sos_responder_for(rescuer uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.current_user_role() is not null
    and exists (
      select 1
      from public.incident_reports r
      where r.reporter_id = (select auth.uid())
        and r.assigned_to = rescuer
        and r.report_type = 'SOS'
        and r.status = 'Verified'
        and r.response_stage in ('Assigned', 'En route', 'On scene', 'In progress')
    )
$$;

revoke all on function public.sos_responder_for(uuid) from public;
grant execute on function public.sos_responder_for(uuid) to authenticated;

drop policy if exists "Reporters see the rescuer on their open SOS" on public.rescuer_locations;
create policy "Reporters see the rescuer on their open SOS"
  on public.rescuer_locations
  for select
  to authenticated
  using (public.sos_responder_for(rescuer_id));

-- The name and photo of the rescuer on the caller's own open SOS (no rows
-- otherwise, so it never tells whether a report exists).
create or replace function public.my_sos_responder(report uuid)
returns table (rescuer_id uuid, display_name text, avatar_path text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.display_name, p.avatar_path
  from public.incident_reports r
  join public.profiles p on p.id = r.assigned_to
  where r.id = report
    and public.sos_responder_for(r.assigned_to)
    and r.reporter_id = (select auth.uid())
$$;

revoke all on function public.my_sos_responder(uuid) from public;
grant execute on function public.my_sos_responder(uuid) to authenticated;

-- The rescuer's photo (avatars/<rescuer id>/...), for the same person only.
-- The CASE keeps a folder that is not an id from ever being cast.
drop policy if exists "Reporters see the photo of the rescuer on their open SOS" on storage.objects;
create policy "Reporters see the photo of the rescuer on their open SOS"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'avatars'
    and case
      when (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
        then public.sos_responder_for(((storage.foldername(name))[1])::uuid)
      else false
    end
  );

-- ---------------------------------------------------------------------------
-- 2. 'In progress' stage
-- ---------------------------------------------------------------------------
alter table public.incident_reports
  drop constraint if exists incident_reports_response_stage_check;
alter table public.incident_reports
  add constraint incident_reports_response_stage_check
  check (response_stage in ('Assigned', 'En route', 'On scene', 'In progress'));

-- Same as in 20261102090000_field_operations.sql, with 'In progress' logged too.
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
    values (new.id, actor, case when new.report_type = 'SOS' then 'SOS sent' else 'Submitted' end, new.report_type);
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

revoke all on function public.log_incident_report_event() from public;

-- ---------------------------------------------------------------------------
-- 3. Acknowledged
-- ---------------------------------------------------------------------------
create unique index if not exists report_events_one_acknowledgement
  on public.report_events (report_id)
  where action = 'Acknowledged';

create or replace function public.acknowledge_report(report uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_role text := public.current_user_role();
  report_status text;
begin
  if caller_role is null or caller_role not in ('rescuer', 'admin') then
    raise exception 'Only rescuers and admins can acknowledge a report.';
  end if;
  select r.status into report_status from public.incident_reports r where r.id = report;
  if not found then
    return;
  end if;
  -- Rescuers only see verified and resolved calls.
  if caller_role = 'rescuer' and report_status not in ('Verified', 'Resolved') then
    return;
  end if;
  insert into public.report_events (report_id, actor_id, action)
  values (report, (select auth.uid()), 'Acknowledged')
  on conflict (report_id) where action = 'Acknowledged' do nothing;
end;
$$;

revoke all on function public.acknowledge_report(uuid) from public;
grant execute on function public.acknowledge_report(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Notifications: as in 20261119090000_push_notifications.sql, plus the two new events
-- ---------------------------------------------------------------------------
create or replace function public.report_events_request_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.action in ('SOS sent', 'Submitted', 'Verified', 'Rejected', 'Resolved', 'Assigned', 'Unassigned', 'En route', 'On scene', 'Acknowledged', 'In progress') then
    perform public.request_push('report_event', new.id::text);
  end if;
  return new;
end;
$$;

revoke all on function public.report_events_request_push() from public;

commit;
