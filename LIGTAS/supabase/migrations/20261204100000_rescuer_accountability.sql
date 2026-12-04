-- Rescuer accountability and availability.
--
-- 1. Returning an SOS needs a reason (3–300 characters), kept on the
--    'Unassigned' line of the activity log so admins see why. The one-argument
--    release_incident_report() of older apps still returns ordinary calls,
--    but refuses an SOS (asks to update the app and give a reason).
-- 2. Presence: touch_rescuer_presence() marks a rescuer's app as open
--    (rescuer_status.seen_at), every few minutes while it is on screen, so
--    admins can tell Offline from Available. updated_at now changes only when
--    the availability itself changes.
-- 3. Emergency records: no one signed in may delete reports, their activity
--    log or SOS conversations (already true; stated again here on purpose).
-- Requires 20261204090000_sos_messages.sql.

begin;

-- 1. Returning a call
create or replace function public.release_incident_report(report_id uuid, reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := btrim(regexp_replace(coalesce(public.clean_text(reason), ''), '\s+', ' ', 'g'));
begin
  if public.current_user_role() is distinct from 'rescuer' then
    raise exception 'Only rescuers can hand back calls.';
  end if;
  if char_length(clean) < 3 or char_length(clean) > 300 then
    raise exception 'Say why you are handing back this call (3 to 300 characters).';
  end if;

  update public.incident_reports
    set assigned_to = null
    where id = report_id
      and assigned_to = (select auth.uid())
      and status = 'Verified';
  if not found then
    raise exception 'This call is not assigned to you.';
  end if;

  -- The log line the update just wrote gets the reason.
  update public.report_events
    set detail = clean
    where id = (
      select e.id from public.report_events e
      where e.report_id = release_incident_report.report_id and e.action = 'Unassigned'
      order by e.id desc
      limit 1
    );
end;
$$;

revoke all on function public.release_incident_report(uuid, text) from public, anon;
grant execute on function public.release_incident_report(uuid, text) to authenticated;

create or replace function public.release_incident_report(report_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'rescuer' then
    raise exception 'Only rescuers can hand back calls.';
  end if;
  if exists (select 1 from public.incident_reports r where r.id = report_id and r.report_type = 'SOS') then
    raise exception 'Say why you are handing back this SOS. Update LIGTAS and try again.';
  end if;

  update public.incident_reports
    set assigned_to = null
    where id = report_id
      and assigned_to = (select auth.uid())
      and status = 'Verified';
  if not found then
    raise exception 'This call is not assigned to you.';
  end if;
end;
$$;

-- 2. Presence
alter table public.rescuer_status add column if not exists seen_at timestamptz;

create or replace function public.rescuer_status_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- When the availability was set, not when the app last said "still here".
  if tg_op = 'INSERT' or new.availability is distinct from old.availability then
    new.updated_at := now();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$$;

create or replace function public.touch_rescuer_presence()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'rescuer' then
    raise exception 'Only rescuers report presence.';
  end if;
  insert into public.rescuer_status (rescuer_id, seen_at)
    values ((select auth.uid()), now())
    on conflict (rescuer_id) do update set seen_at = now();
end;
$$;

revoke all on function public.touch_rescuer_presence() from public, anon;
grant execute on function public.touch_rescuer_presence() to authenticated;

-- 3. Emergency records are never deleted by the app.
revoke delete on table public.incident_reports, public.report_events, public.sos_messages from anon, authenticated;

commit;
