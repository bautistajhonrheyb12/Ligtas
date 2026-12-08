-- Audit fixes, low priority (8 Dec 2026): LIG-08, LIG-10 and LIG-15.
-- Requires 20261208090000_alert_limits_and_kept_alerts.sql.

-- ---------------------------------------------------------------------------
-- LIG-15: the MDRRMO Rescue number in one place
-- ---------------------------------------------------------------------------
-- Database messages that tell people to call MDRRMO Rescue read the number
-- from here. If the number changes, change it here and in src/lib/hotlines.js.
create or replace function public.rescue_hotline()
returns text
language sql
immutable
set search_path = ''
as $$
  select '0923 022 6973'::text
$$;

-- Only the database's own functions use it.
revoke all on function public.rescue_hotline() from public, anon, authenticated;

-- The functions below are the latest versions from earlier migrations, with
-- only the number replaced by rescue_hotline(). Every message reads the same.

-- From 20261119110000_report_limits.sql
create or replace function public.limit_incident_report_rate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.report_type = 'SOS' then
    if (
      select count(*)
      from public.incident_reports
      where reporter_id = new.reporter_id
        and report_type = 'SOS'
        and created_at > now() - interval '10 minutes'
    ) >= 3 then
      raise exception 'Your SOS has already been sent and rescuers have it. If you can, call MDRRMO Rescue at % now.', public.rescue_hotline();
    end if;
    return new;
  end if;

  if (
    select count(*)
    from public.incident_reports
    where reporter_id = new.reporter_id
      and report_type <> 'SOS'
      and status = 'Pending'
  ) >= 3 then
    raise exception 'You already have 3 reports waiting for review. You can send another once an administrator checks one of them. In an emergency, use SOS or call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;

  if (
    select count(*)
    from public.incident_reports
    where reporter_id = new.reporter_id
      and report_type <> 'SOS'
      and created_at > now() - interval '10 minutes'
  ) >= 3 then
    raise exception 'You have sent 3 reports in the last 10 minutes. Please wait a few minutes before sending another. In an emergency, use SOS or call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;

  if (
    select count(*)
    from public.incident_reports
    where reporter_id = new.reporter_id
      and report_type <> 'SOS'
      and created_at > now() - interval '24 hours'
  ) >= 10 then
    raise exception 'You have sent 10 reports in the last 24 hours, the most allowed in one day. In an emergency, use SOS or call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;

  return new;
end;
$$;

-- From 20261113090000_local_emergency_messages.sql
create or replace function public.incident_reports_account_pause()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.report_type <> 'SOS' and (
    select count(*)
    from public.security_flags
    where user_id = new.reporter_id
      and cleared_at is null
      and created_at > now() - interval '24 hours'
  ) >= 3 then
    raise exception 'Reporting from this account is paused after repeated location problems. An administrator will review it. In an emergency, use SOS or call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;
  return new;
end;
$$;

-- From 20261204090000_sos_messages.sql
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
    select 1 from public.incident_reports r
    where r.id = sos and r.reporter_id = caller and r.report_type = 'SOS' and r.status = 'Verified'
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

-- From 20261203130000_trust_and_clustering.sql
create or replace function public.incident_reports_account_standing()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  standing public.account_restrictions;
begin
  if new.report_type = 'SOS' or (select auth.uid()) is null then
    return new;
  end if;
  select * into standing from public.account_restrictions where user_id = new.reporter_id;
  if standing.level = 'reports_paused' and standing.until > now() then
    raise exception 'Your ordinary reports are paused until % after confirmed false reports. You can still send an SOS. To appeal, open Profile, then Account standing. In an emergency, call MDRRMO Rescue at %.',
      to_char(standing.until at time zone 'Asia/Manila', 'Mon DD'), public.rescue_hotline();
  end if;
  if standing.level in ('review', 'suspended') then
    raise exception 'Your ordinary reports are paused until an administrator reviews your account, after confirmed false reports. You can still send an SOS. To appeal, open Profile, then Account standing. In an emergency, call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;
  return new;
end;
$$;

-- From 20261206100000_sos_backup_teams.sql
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

  if caller is not null and target.reporter_id = caller and caller_role = 'citizen' then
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
-- LIG-10: rescuer alerts end on their own
-- ---------------------------------------------------------------------------
-- A rescuer's alert without an end time used to stay on every screen until
-- someone ended it. The rescuer form now always sends an end time; an alert
-- that arrives without one (an older app) ends after 24 hours. Admins can
-- still publish an alert that stays until they end it.
-- The rest is the same as in 20261208090000_alert_limits_and_kept_alerts.sql.
create or replace function public.alerts_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.created_at := now();

  if (
    select count(*)
    from public.alerts
    where created_by = new.created_by
      and created_at > now() - interval '10 minutes'
  ) >= 10 then
    raise exception 'You have sent many alerts in the last few minutes. Please wait before sending another.';
  end if;

  if public.current_user_role() = 'rescuer' then
    if (
      select count(*)
      from public.alerts
      where created_by = new.created_by
        and created_at > now() - interval '1 hour'
    ) >= 5 then
      raise exception 'Rescuers can send at most 5 alerts an hour. Ask an administrator to send this one, or wait a little.';
    end if;
    if (
      select count(*)
      from public.alerts
      where created_by = new.created_by
        and created_at > now() - interval '24 hours'
    ) >= 20 then
      raise exception 'Rescuers can send at most 20 alerts a day. Ask an administrator to send this one.';
    end if;
    if new.expires_at is null then
      new.expires_at := now() + interval '24 hours';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.alerts_before_insert() from public;

-- ---------------------------------------------------------------------------
-- LIG-08: handing back a call always needs a reason
-- ---------------------------------------------------------------------------
-- The one-argument version (from before 20261204100000) let a rescuer hand
-- back an ordinary call without saying why. The app has used the version with
-- a reason since 4 December.
drop function if exists public.release_incident_report(uuid);
