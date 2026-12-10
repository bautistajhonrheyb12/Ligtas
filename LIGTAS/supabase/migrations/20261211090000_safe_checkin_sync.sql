-- "I'm safe" reaches the responders (fixes brief, 10 Dec 2026, item 02).
--
-- Before: the citizen's check-in was saved (safety_checkins), but it had no
-- link to their SOS, logged nothing on the SOS and the rescuer app never read
-- it, so the team on the SOS never learned of it.
--
-- Now mark_safe() saves the check-in and, when the person has an open SOS:
--   * links the check-in to it (safety_checkins.report_id);
--   * adds a 'safe' line to the SOS conversation (sos_messages), which the
--     team, admins and the person already see, with live updates;
--   * logs 'Marked safe' in report_events (activity log, notifications).
-- The SOS stays open: only a responder or admin closes it. Only the caller is
-- marked safe, never their household.
--
-- Repeated taps within 10 minutes do not add another line or notification.
-- Non-destructive: one nullable column, one wider check, new function.

begin;

alter table public.safety_checkins
  add column if not exists report_id uuid references public.incident_reports (id) on delete set null;
create index if not exists safety_checkins_report_idx
  on public.safety_checkins (report_id) where report_id is not null;

alter table public.sos_messages drop constraint if exists sos_messages_kind_check;
alter table public.sos_messages add constraint sos_messages_kind_check
  check (kind in ('text', 'quick', 'location_request', 'photo_request', 'escalation', 'location', 'photo', 'safe'));

create or replace function public.mark_safe(lat double precision default null, lng double precision default null)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  open_sos uuid;
  saved public.safety_checkins;
  is_new boolean := false;
begin
  if caller is null or coalesce(public.current_user_role(), '') <> 'citizen' then
    raise exception 'Only a signed-in resident can check in.';
  end if;
  -- One check-in at a time per person (two quick taps make one line).
  perform pg_advisory_xact_lock(hashtext('mark_safe:' || caller::text));

  select r.id into open_sos
  from public.incident_reports r
  where r.reporter_id = caller and r.report_type = 'SOS' and r.status in ('Pending', 'Verified')
    -- Their own SOS only: "I'm safe" says nothing about someone they sent
    -- an SOS for (third-party SOS migration, run just before this one).
    and r.request_mode = 'self'
  order by r.created_at desc
  limit 1;

  insert into public.safety_checkins (user_id, status, note, latitude, longitude, report_id)
  values (
    caller, 'Safe', null,
    case when lat between -90 and 90 and lng between -180 and 180 then lat end,
    case when lat between -90 and 90 and lng between -180 and 180 then lng end,
    open_sos
  )
  on conflict (user_id) do update
    set status = 'Safe', note = null,
        latitude = excluded.latitude, longitude = excluded.longitude,
        report_id = excluded.report_id
  returning * into saved;

  if open_sos is not null and not exists (
    select 1 from public.report_events e
    where e.report_id = open_sos and e.action = 'Marked safe' and e.created_at > now() - interval '10 minutes'
  ) then
    insert into public.sos_messages (report_id, sender_id, sender_role, kind, body)
      values (open_sos, caller, 'citizen', 'safe', 'I am safe.');
    insert into public.report_events (report_id, actor_id, action)
      values (open_sos, caller, 'Marked safe');
    is_new := true;
  end if;

  return json_build_object(
    'status', saved.status,
    'updated_at', saved.updated_at,
    'report_id', open_sos,
    'told_responders', open_sos is not null,
    'new_notice', is_new
  );
end;
$$;

revoke all on function public.mark_safe(double precision, double precision) from public, anon;
grant execute on function public.mark_safe(double precision, double precision) to authenticated;

-- Notifications: 'Marked safe' too (otherwise as in 20261206100000_sos_backup_teams.sql).
create or replace function public.report_events_request_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.action in ('SOS sent', 'Submitted', 'Verified', 'Rejected', 'Resolved', 'Assigned', 'Unassigned', 'En route', 'On scene', 'Acknowledged', 'In progress', 'SOS update', 'SOS escalated', 'Message to reporter', 'Backup team added', 'Marked safe') then
    perform public.request_push('report_event', new.id::text);
  end if;
  return new;
end;
$$;

revoke all on function public.report_events_request_push() from public;

commit;
