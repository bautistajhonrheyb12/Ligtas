-- Several teams on one SOS: the lead team (incident_reports.assigned_to, as
-- before) plus up to 3 backup teams an admin sends on purpose.
--
-- 1. sos_backup_teams: one row per backup team on an SOS, with its own stage
--    ('Assigned', 'En route', 'On scene') for the person's map. Written only
--    through the functions below; every change is a line in the activity log.
-- 2. add_backup_team() / remove_backup_team(): admins, on an open SOS that
--    has a lead team. leave_backup_team(): the backup team itself, with a
--    reason (3–300 characters), listed for admins with the hand-backs.
--    set_backup_stage(): the backup team marks itself on the way / arrived.
--    Only the lead team moves the SOS itself on, or closes it.
-- 3. A backup team that takes the SOS as lead stops being a backup.
-- 4. The person who sent the SOS sees every team: my_sos_responder() now
--    returns the lead first, then the backups (older apps read the first
--    row, the lead, as before); sos_responder_for() also covers backups, so
--    the person sees their recent positions and photos.
-- 5. Backup teams may write in the SOS conversation and add field notes.
-- 6. 'Backup team added' is sent as a notification (send-push), and the
--    send-push function may read sos_backup_teams.
-- Requires 20261206090000_rescuer_review_and_retention.sql.

begin;

-- 1. Backup teams
create table if not exists public.sos_backup_teams (
  report_id uuid not null references public.incident_reports (id) on delete cascade,
  rescuer_id uuid not null references auth.users (id) on delete cascade,
  stage text not null default 'Assigned' check (stage in ('Assigned', 'En route', 'On scene')),
  added_by uuid references auth.users (id) on delete set null,
  added_at timestamptz not null default now(),
  primary key (report_id, rescuer_id)
);
create index if not exists sos_backup_teams_rescuer_idx on public.sos_backup_teams (rescuer_id);

alter table public.sos_backup_teams enable row level security;
revoke all on table public.sos_backup_teams from anon, authenticated;
grant select on table public.sos_backup_teams to authenticated;
grant select on table public.sos_backup_teams to service_role;

drop policy if exists "Staff see the teams on an SOS" on public.sos_backup_teams;
create policy "Staff see the teams on an SOS"
  on public.sos_backup_teams for select to authenticated
  using (
    public.current_user_role() = 'admin'
    or (
      public.current_user_role() = 'rescuer'
      and exists (select 1 from public.incident_reports r where r.id = sos_backup_teams.report_id and r.status in ('Verified', 'Resolved'))
    )
  );

-- 2. Adding, removing, leaving, stages
create or replace function public.add_backup_team(sos uuid, rescuer uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.incident_reports;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can send backup teams.';
  end if;
  select * into target from public.incident_reports where id = sos for update;
  if not found or target.report_type <> 'SOS' then
    raise exception 'Backup teams are for an SOS.';
  end if;
  if target.status <> 'Verified' then
    raise exception 'This SOS is closed.';
  end if;
  if target.assigned_to is null then
    raise exception 'Assign a lead team first, then add backup teams.';
  end if;
  if target.assigned_to = rescuer then
    raise exception 'This team already leads the SOS.';
  end if;
  if not exists (select 1 from public.profiles p where p.id = rescuer and p.role = 'rescuer') then
    raise exception 'Only rescue teams can be sent as backup.';
  end if;
  if exists (select 1 from public.sos_backup_teams b where b.report_id = sos and b.rescuer_id = rescuer) then
    raise exception 'This team is already a backup on this SOS.';
  end if;
  if (select count(*) from public.sos_backup_teams b where b.report_id = sos) >= 3 then
    raise exception 'An SOS can have up to 3 backup teams.';
  end if;

  insert into public.sos_backup_teams (report_id, rescuer_id, added_by)
    values (sos, rescuer, (select auth.uid()));
  insert into public.report_events (report_id, actor_id, action, detail)
    values (sos, (select auth.uid()), 'Backup team added', rescuer::text);
end;
$$;

revoke all on function public.add_backup_team(uuid, uuid) from public, anon;
grant execute on function public.add_backup_team(uuid, uuid) to authenticated;

create or replace function public.remove_backup_team(sos uuid, rescuer uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can remove backup teams.';
  end if;
  delete from public.sos_backup_teams where report_id = sos and rescuer_id = rescuer;
  if not found then
    raise exception 'This team is not a backup on this SOS.';
  end if;
  insert into public.report_events (report_id, actor_id, action, detail)
    values (sos, (select auth.uid()), 'Backup team removed', rescuer::text);
end;
$$;

revoke all on function public.remove_backup_team(uuid, uuid) from public, anon;
grant execute on function public.remove_backup_team(uuid, uuid) to authenticated;

create or replace function public.leave_backup_team(sos uuid, reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := btrim(regexp_replace(coalesce(public.clean_text(reason), ''), '\s+', ' ', 'g'));
begin
  if public.current_user_role() is distinct from 'rescuer' then
    raise exception 'Only rescue teams can leave an SOS.';
  end if;
  if char_length(clean) < 3 or char_length(clean) > 300 then
    raise exception 'Say why you are leaving this SOS (3 to 300 characters).';
  end if;
  delete from public.sos_backup_teams b
    using public.incident_reports r
    where b.report_id = sos and b.rescuer_id = (select auth.uid())
      and r.id = b.report_id and r.status = 'Verified';
  if not found then
    raise exception 'Your team is not a backup on this open SOS.';
  end if;
  insert into public.report_events (report_id, actor_id, action, detail)
    values (sos, (select auth.uid()), 'Backup team left', clean);
end;
$$;

revoke all on function public.leave_backup_team(uuid, text) from public, anon;
grant execute on function public.leave_backup_team(uuid, text) to authenticated;

create or replace function public.set_backup_stage(sos uuid, new_stage text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'rescuer' then
    raise exception 'Only rescue teams can update their stage.';
  end if;
  if new_stage is null or new_stage not in ('En route', 'On scene') then
    raise exception 'A backup team can mark itself on the way or arrived.';
  end if;
  update public.sos_backup_teams b
    set stage = new_stage
    from public.incident_reports r
    where b.report_id = sos and b.rescuer_id = (select auth.uid())
      and r.id = b.report_id and r.status = 'Verified'
      and b.stage is distinct from new_stage;
  if found then
    insert into public.report_events (report_id, actor_id, action)
      values (sos, (select auth.uid()), case new_stage when 'En route' then 'Backup en route' else 'Backup on scene' end);
    return;
  end if;
  if not exists (
    select 1 from public.sos_backup_teams b join public.incident_reports r on r.id = b.report_id
    where b.report_id = sos and b.rescuer_id = (select auth.uid()) and r.status = 'Verified'
  ) then
    raise exception 'Your team is not a backup on this open SOS.';
  end if;
end;
$$;

revoke all on function public.set_backup_stage(uuid, text) from public, anon;
grant execute on function public.set_backup_stage(uuid, text) to authenticated;

-- 3. A backup team that becomes the lead is no longer a backup.
create or replace function public.incident_reports_lead_not_backup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.assigned_to is not null and new.assigned_to is distinct from old.assigned_to then
    delete from public.sos_backup_teams where report_id = new.id and rescuer_id = new.assigned_to;
  end if;
  return new;
end;
$$;

revoke all on function public.incident_reports_lead_not_backup() from public;

drop trigger if exists incident_reports_lead_not_backup on public.incident_reports;
create trigger incident_reports_lead_not_backup
  after update of assigned_to on public.incident_reports
  for each row execute procedure public.incident_reports_lead_not_backup();

-- 4. What the person sees: every team on their open SOS.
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
        and r.report_type = 'SOS'
        and r.status = 'Verified'
        and (
          (r.assigned_to = rescuer and r.response_stage in ('Assigned', 'En route', 'On scene', 'In progress'))
          or exists (select 1 from public.sos_backup_teams b where b.report_id = r.id and b.rescuer_id = rescuer)
        )
    )
$$;

drop function if exists public.my_sos_responder(uuid);
create function public.my_sos_responder(report uuid)
returns table (rescuer_id uuid, display_name text, avatar_path text, team_role text, stage text)
language sql
stable
security definer
set search_path = ''
as $$
  select t.rescuer_id, t.display_name, t.avatar_path, t.team_role, t.stage
  from (
    select p.id as rescuer_id, p.display_name, p.avatar_path, 'lead'::text as team_role,
      coalesce(r.response_stage, 'Assigned') as stage, 0 as ord, r.assigned_at as since
    from public.incident_reports r
    join public.profiles p on p.id = r.assigned_to
    where r.id = report
      and r.reporter_id = (select auth.uid())
      and public.sos_responder_for(r.assigned_to)
    union all
    select p.id, p.display_name, p.avatar_path, 'backup', b.stage, 1, b.added_at
    from public.incident_reports r
    join public.sos_backup_teams b on b.report_id = r.id
    join public.profiles p on p.id = b.rescuer_id
    where r.id = report
      and r.reporter_id = (select auth.uid())
      and public.current_user_role() is not null
      and r.report_type = 'SOS'
      and r.status = 'Verified'
  ) t
  order by t.ord, t.since
$$;

revoke all on function public.my_sos_responder(uuid) from public;
grant execute on function public.my_sos_responder(uuid) to authenticated;

-- 5. The SOS conversation: backup teams may write too (otherwise as in
--    20261204090000_sos_messages.sql).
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
    raise exception 'This SOS is closed. If help is still needed, send a new SOS or call MDRRMO Rescue at 0923 022 6973.';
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
    raise exception 'This conversation is very long. Call MDRRMO Rescue at 0923 022 6973.';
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

-- Field notes: backup teams may add them too (otherwise as in
-- 20261128090000_rescuer_operations.sql).
create or replace function public.add_field_note(call_id uuid, note text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  caller_role text := public.current_user_role();
  clean text := public.clean_text(note);
  call_status text;
  call_team uuid;
  new_id bigint;
begin
  if caller_role is null or caller_role not in ('rescuer', 'admin') then
    raise exception 'Only response staff can add field notes.';
  end if;
  if clean is null or char_length(clean) < 2 then
    raise exception 'Write the field note first.';
  end if;
  if char_length(clean) > 500 then
    raise exception 'Keep a field note to 500 characters.';
  end if;

  select r.status, r.assigned_to into call_status, call_team
    from public.incident_reports r
    where r.id = call_id;
  if call_status is null or call_status not in ('Verified', 'Resolved') then
    raise exception 'This call is not open to field notes.';
  end if;
  if caller_role = 'rescuer' and call_team is distinct from caller
     and not exists (select 1 from public.sos_backup_teams b where b.report_id = call_id and b.rescuer_id = caller) then
    raise exception 'Only the team on this call can add field notes.';
  end if;
  if (select count(*) from public.report_events e where e.report_id = call_id and e.action = 'Field note') >= 50 then
    raise exception 'This call already has 50 field notes.';
  end if;

  insert into public.report_events (report_id, actor_id, action, detail)
    values (call_id, caller, 'Field note', clean)
    returning id into new_id;
  return new_id;
end;
$$;

revoke all on function public.add_field_note(uuid, text) from public;
grant execute on function public.add_field_note(uuid, text) to authenticated;

-- 6. Notifications: 'Backup team added' too.
create or replace function public.report_events_request_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.action in ('SOS sent', 'Submitted', 'Verified', 'Rejected', 'Resolved', 'Assigned', 'Unassigned', 'En route', 'On scene', 'Acknowledged', 'In progress', 'SOS update', 'SOS escalated', 'Message to reporter', 'Backup team added') then
    perform public.request_push('report_event', new.id::text);
  end if;
  return new;
end;
$$;

-- Rescuer actions to review: a backup team leaving counts like a hand-back
-- (otherwise as in 20261206090000_rescuer_review_and_retention.sql).
create or replace function public.is_reviewable_rescuer_action(action_id bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.report_events e
    join public.incident_reports r on r.id = e.report_id
    join public.profiles p on p.id = e.actor_id
    where e.id = action_id
      and r.report_type = 'SOS'
      and p.role = 'rescuer'
      and (
        e.action in ('Unassigned', 'Backup team left')
        or (
          e.action = 'Resolved'
          and r.status = 'Resolved'
          and r.resolution_outcome in ('False alarm', 'Could not locate', 'No action needed')
          and e.id = (select max(e2.id) from public.report_events e2 where e2.report_id = r.id and e2.action = 'Resolved')
        )
      )
  );
$$;

create or replace function public.get_rescuer_actions(since_days integer default 30)
returns table (
  event_id bigint,
  report_id uuid,
  kind text,
  outcome text,
  reason text,
  rescuer_id uuid,
  rescuer_name text,
  happened_at timestamptz,
  report_location text,
  report_status text,
  verdict text,
  verdict_note text,
  reviewer_name text,
  reviewed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can review rescuer actions.';
  end if;

  return query
  select
    e.id,
    e.report_id,
    case e.action when 'Unassigned' then 'handed_back' when 'Backup team left' then 'left_backup' else 'closed' end,
    case when e.action = 'Resolved' then r.resolution_outcome end,
    e.detail,
    e.actor_id,
    p.display_name,
    e.created_at,
    r.location,
    r.status,
    rv.verdict,
    rv.note,
    rp.display_name,
    rv.created_at
  from public.report_events e
  join public.incident_reports r on r.id = e.report_id
  join public.profiles p on p.id = e.actor_id
  left join lateral (
    select v.verdict, v.note, v.reviewed_by, v.created_at
    from public.rescuer_action_reviews v
    where v.event_id = e.id
    order by v.id desc
    limit 1
  ) rv on true
  left join public.profiles rp on rp.id = rv.reviewed_by
  where e.action in ('Unassigned', 'Resolved', 'Backup team left')
    and e.created_at > now() - make_interval(days => greatest(1, least(coalesce(since_days, 30), 365)))
    and public.is_reviewable_rescuer_action(e.id)
  order by e.created_at desc;
end;
$$;

-- Live updates for the apps.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'sos_backup_teams') then
    alter publication supabase_realtime add table public.sos_backup_teams;
  end if;
end;
$$;

commit;
