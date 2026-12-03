-- One open SOS per person: a repeat is saved and marked, never refused, and the
-- person adds updates to the SOS they already sent instead of sending another.
--
-- 1. incident_reports.repeat_of: set by the database on a new SOS from someone
--    who already has an open SOS, or who sent one in the last 10 minutes. It
--    points to that earlier SOS so rescuers and admins can see it is the same
--    person. The app cannot set or change it.
-- 2. add_sos_update(sos, note): the person who sent an open SOS adds a short
--    update for rescuers ("water is rising, we are on the roof"). It is a line
--    in the activity log (report_events, action 'SOS update'), so rescuers get
--    it live and the existing rules decide who reads it: the person, rescuers
--    (open and resolved calls) and admins.
-- 3. A notification is requested for each update (send-push decides who hears).
--
-- The existing limit of 3 SOS in 10 minutes stays as the backstop against
-- scripted floods; the app opens the open SOS instead of sending another.
-- Requires 20261203090000_sos_tracking.sql.

begin;

-- ---------------------------------------------------------------------------
-- 1. Repeats
-- ---------------------------------------------------------------------------
alter table public.incident_reports add column if not exists repeat_of uuid;

comment on column public.incident_reports.repeat_of is
  'Set by the database: the same person''s earlier SOS that was still open, or sent in the 10 minutes before this one.';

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
        and (r.status in ('Pending', 'Verified') or r.created_at > now() - interval '10 minutes')
      order by r.created_at desc
      limit 1;
  end if;
  return new;
end;
$$;

revoke all on function public.incident_reports_repeat_of() from public;

drop trigger if exists incident_reports_repeat_of on public.incident_reports;
create trigger incident_reports_repeat_of
  before insert or update on public.incident_reports
  for each row execute function public.incident_reports_repeat_of();

-- ---------------------------------------------------------------------------
-- 2. Updates from the person
-- ---------------------------------------------------------------------------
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
  if caller is null or public.current_user_role() is distinct from 'citizen' then
    raise exception 'Only the person who sent this SOS can add an update.';
  end if;
  if not exists (
    select 1
    from public.incident_reports r
    where r.id = sos
      and r.reporter_id = caller
      and r.report_type = 'SOS'
      and r.status = 'Verified'
  ) then
    raise exception 'This SOS is closed. If you still need help, send a new SOS or call MDRRMO Rescue at 0923 022 6973.';
  end if;
  if char_length(clean) < 2 then
    raise exception 'Write the update first.';
  end if;
  if char_length(clean) > 300 then
    raise exception 'Keep an update to 300 characters.';
  end if;
  if exists (
    select 1
    from public.report_events e
    where e.report_id = sos
      and e.action = 'SOS update'
      and e.created_at > now() - interval '15 seconds'
  ) then
    raise exception 'Your last update was just sent. Wait a few seconds before sending another.';
  end if;
  if (select count(*) from public.report_events e where e.report_id = sos and e.action = 'SOS update') >= 30 then
    raise exception 'This SOS already has 30 updates. Call MDRRMO Rescue at 0923 022 6973.';
  end if;

  insert into public.report_events (report_id, actor_id, action, detail)
    values (sos, caller, 'SOS update', clean)
    returning id into new_id;
  return new_id;
end;
$$;

revoke all on function public.add_sos_update(uuid, text) from public, anon;
grant execute on function public.add_sos_update(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Notifications
-- ---------------------------------------------------------------------------
create or replace function public.report_events_request_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.action in ('SOS sent', 'Submitted', 'Verified', 'Rejected', 'Resolved', 'Assigned', 'Unassigned', 'En route', 'On scene', 'Acknowledged', 'In progress', 'SOS update') then
    perform public.request_push('report_event', new.id::text);
  end if;
  return new;
end;
$$;

commit;
