-- Phase 3 Security & Reliability Remediation (AUD-09, AUD-11, AUD-12, AUD-16):
--   1. AUD-09: Allow held guest SOS calls (status = 'Pending' AND reporter_kind = 'guest')
--              in send_sos_message(), matching share_sos_location() and add_sos_update().
--   2. AUD-11: Scope priority_members_refresh_reports() to request_mode = 'self' so
--              household changes never overwrite open third-party SOS calls.
--   3. AUD-12 & AUD-16: Scope my_family() SOS subquery to request_mode = 'self' and
--              include resolved_at as 'sos_resolved_at' so resolved SOS calls clear
--              stale 'Need help' check-ins accurately.
--
-- Reversible rollback:
--   Restore send_sos_message() from 20261211121000_private_dispatch_data.sql,
--   priority_members_refresh_reports() from 20261208110000_household_information.sql,
--   and my_family() from 20261119120000_family_safety.sql.

begin;

-- ---------------------------------------------------------------------------
-- 1. AUD-09: Allow held guest SOS messaging matching location/update RPCs.
-- ---------------------------------------------------------------------------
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
  if not found or target.report_type <> 'SOS'
     or not (target.status = 'Verified' or (target.status = 'Pending' and target.reporter_kind = 'guest')) then
    raise exception 'This SOS is closed. If help is still needed, send a new SOS or call MDRRMO Rescue at %.', public.rescue_hotline();
  end if;

  if caller is not null and target.reporter_id = caller and caller_role in ('citizen', 'guest') then
    sender := 'citizen';
    if kind not in ('text', 'escalation', 'location', 'photo') then
      raise exception 'That kind of message is for responders.';
    end if;
  elsif caller_role = 'admin' then
    sender := 'admin';
  elsif public.rescuer_assigned_to(target.id, target.assigned_to) then
    sender := 'rescuer';
  else
    raise exception 'Only the person who sent this SOS, the teams on it and admins can write here.';
  end if;
  if kind is null then
    raise exception 'Choose a message type.';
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

revoke all on function public.send_sos_message(uuid, text, text, text) from public, anon;
grant execute on function public.send_sos_message(uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. AUD-11: Household changes only refresh personal ('self') open reports.
-- ---------------------------------------------------------------------------
create or replace function public.priority_members_refresh_reports()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  household uuid := coalesce(new.user_id, old.user_id);
  everyone text[] := public.priority_categories(household, 'all');
  unverified text[] := public.priority_categories(household, 'unverified');
  people integer := public.priority_people_count(household);
begin
  update public.incident_reports
    set priority_needs = everyone,
        priority_pending = unverified,
        priority_people = people,
        vulnerable_people = vulnerable_people or people > 0
    where reporter_id = household
      and request_mode = 'self'
      and status in ('Pending', 'Verified')
      and (priority_needs is distinct from everyone or priority_pending is distinct from unverified or priority_people is distinct from people);
  return null;
end;
$$;

revoke all on function public.priority_members_refresh_reports() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. AUD-12 & AUD-16: my_family() ignores third-party SOS calls and exposes
--    sos_resolved_at so UI can supersede an SOS-created 'Need help' status.
-- ---------------------------------------------------------------------------
create or replace function public.my_family()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := public.family_caller();
  fam public.families;
begin
  select f.* into fam
  from public.families f
  join public.family_members m on m.family_id = f.id
  where m.user_id = me;
  if fam.id is null then
    return null;
  end if;

  return jsonb_build_object(
    'code', fam.code,
    'is_owner', fam.owner_id = me,
    'members', (
      select jsonb_agg(jsonb_build_object(
        'user_id', m.user_id,
        'name', nullif(trim(p.display_name), ''),
        'barangay', nullif(trim(p.barangay), ''),
        'is_me', m.user_id = me,
        'is_owner', m.user_id = fam.owner_id,
        'status', c.status,
        'status_at', c.updated_at,
        'sos_at', s.created_at,
        'sos_status', s.status,
        'sos_stage', s.response_stage,
        'sos_resolved_at', s.resolved_at
      ) order by m.joined_at)
      from public.family_members m
      join public.profiles p on p.id = m.user_id
      left join public.safety_checkins c on c.user_id = m.user_id
      left join lateral (
        select r.created_at, r.status, r.response_stage, r.resolved_at
        from public.incident_reports r
        where r.reporter_id = m.user_id
          and r.report_type = 'SOS'
          and r.request_mode = 'self'
          and r.status in ('Verified', 'Resolved')
          and r.created_at > now() - interval '24 hours'
        order by r.created_at desc
        limit 1
      ) s on true
      where m.family_id = fam.id
    )
  );
end;
$$;

revoke all on function public.my_family() from public, anon;
grant execute on function public.my_family() to authenticated;

commit;
