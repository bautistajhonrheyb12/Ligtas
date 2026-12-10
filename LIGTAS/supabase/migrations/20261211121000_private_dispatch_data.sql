begin;

-- Operational details are for active lead and backup teams. The shared
-- dispatch list below gives other rescuers the context needed to claim a call.
create function public.rescuer_assigned_to(call_id uuid, lead uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select public.current_user_role()) = 'rescuer' and (
    lead is not distinct from (select auth.uid())
    or exists (
      select 1 from public.sos_backup_teams b
      where b.report_id = call_id and b.rescuer_id = (select auth.uid())
    )
  )
$$;

revoke all on function public.rescuer_assigned_to(uuid, uuid) from public, anon;
grant execute on function public.rescuer_assigned_to(uuid, uuid) to authenticated;

drop policy "Rescuers can read verified and resolved incident reports" on public.incident_reports;
create policy "Assigned rescuers can read open incident details"
  on public.incident_reports for select to authenticated
  using (status = 'Verified' and public.rescuer_assigned_to(id, assigned_to));

create function public.resolve_rescuer_incident(call_id uuid, note text, outcome text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'rescuer' then
    raise exception 'Only rescuers can close their assigned calls.' using errcode = '42501';
  end if;
  update public.incident_reports
  set status = 'Resolved', resolution_note = nullif(btrim(note), ''), resolution_outcome = outcome
  where id = call_id and status = 'Verified' and assigned_to = (select auth.uid());
  if not found then
    raise exception 'This call is no longer assigned to you.';
  end if;
end;
$$;

revoke all on function public.resolve_rescuer_incident(uuid, text, text) from public, anon;
grant execute on function public.resolve_rescuer_incident(uuid, text, text) to authenticated;

-- The event log can contain conversation text, contacts or addresses.
drop policy "Rescuers can read the activity of calls they can see" on public.report_events;
create policy "Assigned rescuers can read open call activity"
  on public.report_events for select to authenticated
  using (
    (select public.current_user_role()) = 'rescuer' and exists (
      select 1 from public.incident_reports r
      where r.id = report_id and r.status = 'Verified' and public.rescuer_assigned_to(r.id, r.assigned_to)
    )
  );

drop policy "The person, rescuers and admins read an SOS conversation" on public.sos_messages;
create policy "Reporter and assigned staff can read SOS messages"
  on public.sos_messages for select to authenticated
  using (
    (select public.current_user_role()) = 'admin'
    or (
      (select public.current_user_role()) in ('citizen', 'guest', 'rescuer') and exists (
        select 1 from public.incident_reports r where r.id = report_id
        and (r.reporter_id = (select auth.uid())
          or (r.status = 'Verified' and public.rescuer_assigned_to(r.id, r.assigned_to)))
      )
    )
  );

drop policy "Staff can read all check-ins" on public.safety_checkins;
create policy "Admins and assigned teams can read relevant check-ins"
  on public.safety_checkins for select to authenticated
  using (
    (select public.current_user_role()) = 'admin'
    or (
      (select public.current_user_role()) = 'rescuer' and exists (
        select 1 from public.incident_reports r
        where r.reporter_id = safety_checkins.user_id and r.status = 'Verified'
          and r.report_type = 'SOS' and r.request_mode = 'self'
          and public.rescuer_assigned_to(r.id, r.assigned_to)
      )
    )
  );

-- Use a positive access test and require a linked attachment for staff.
-- Object ownership still lets a person open their own photo.
update storage.buckets set public = false where id in ('report-photos', 'priority-proofs');
drop policy "Reporters and staff can view report photos" on storage.objects;
create policy "Reporter and authorized staff can view linked photos"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'report-photos' and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (
        (select public.current_user_role()) in ('rescuer', 'admin')
        and (
          exists (select 1 from public.incident_reports r where r.photo_path = objects.name)
          or exists (select 1 from public.sos_messages m where m.photo_path = objects.name)
        )
      )
    )
  );

-- The general municipal dispatch list contains a coarse, approximately 1 km
-- location grid, with no address, arbitrary text, photo, live location or
-- reporter/victim identifiers. Browser Realtime can subscribe to this same
-- reduced projection. Exact response navigation uses the assigned call.
create table public.rescuer_dispatch_queue (
  id uuid primary key references public.incident_reports (id) on delete cascade,
  report_type text not null,
  priority text not null,
  status text not null,
  created_at timestamptz not null,
  assigned_to uuid,
  assigned_at timestamptz,
  response_stage text,
  request_mode text,
  latitude double precision,
  longitude double precision,
  resolved_at timestamptz,
  resolution_outcome text
);

create index rescuer_dispatch_queue_recent_idx on public.rescuer_dispatch_queue (created_at desc);
alter table public.rescuer_dispatch_queue enable row level security;
revoke all on table public.rescuer_dispatch_queue from public, anon, authenticated;
grant select on table public.rescuer_dispatch_queue to authenticated;
create policy "Rescuers can read the dispatch queue"
  on public.rescuer_dispatch_queue for select to authenticated
  using ((select public.current_user_role()) = 'rescuer');

create function public.dispatch_queue_summary(r public.incident_reports)
returns public.rescuer_dispatch_queue
language sql
stable
set search_path = ''
as $$
  select r.id, r.report_type, r.priority, r.status, r.created_at, r.assigned_to,
    r.assigned_at, r.response_stage, r.request_mode,
    case when r.status = 'Verified' then round(r.latitude::numeric, 2)::double precision end,
    case when r.status = 'Verified' then round(r.longitude::numeric, 2)::double precision end,
    r.resolved_at, r.resolution_outcome
$$;

revoke all on function public.dispatch_queue_summary(public.incident_reports) from public, anon, authenticated;
insert into public.rescuer_dispatch_queue
select (public.dispatch_queue_summary(r)).*
from public.incident_reports r
where r.status in ('Verified', 'Resolved');

create function public.sync_rescuer_dispatch_queue()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  queue_row public.rescuer_dispatch_queue;
begin
  if new.status in ('Verified', 'Resolved') then
    queue_row := public.dispatch_queue_summary(new);
    if tg_op = 'UPDATE' and public.dispatch_queue_summary(old) is not distinct from queue_row then
      return null;
    end if;
    insert into public.rescuer_dispatch_queue
    select (queue_row).*
    on conflict (id) do update set
      report_type = excluded.report_type,
      priority = excluded.priority,
      status = excluded.status,
      assigned_to = excluded.assigned_to,
      assigned_at = excluded.assigned_at,
      response_stage = excluded.response_stage,
      request_mode = excluded.request_mode,
      latitude = excluded.latitude,
      longitude = excluded.longitude,
      resolved_at = excluded.resolved_at,
      resolution_outcome = excluded.resolution_outcome;
  elsif tg_op = 'UPDATE' and old.status in ('Verified', 'Resolved') then
    delete from public.rescuer_dispatch_queue where id = new.id;
  end if;
  return null;
end;
$$;

revoke all on function public.sync_rescuer_dispatch_queue() from public, anon, authenticated;
create trigger sync_rescuer_dispatch_queue
  after insert or update on public.incident_reports
  for each row execute function public.sync_rescuer_dispatch_queue();

alter publication supabase_realtime add table public.rescuer_dispatch_queue;

-- This invoker function uses the regular RLS rules for both halves of the
-- view, so an assignment change takes effect in the same read.
create function public.get_rescuer_dispatch_queue()
returns setof jsonb
language sql
stable
set search_path = ''
as $$
  select to_jsonb(q)
    || coalesce(to_jsonb(r) - array['device_id', 'integrity_sig', 'integrity_signed_at'], '{}'::jsonb)
    || jsonb_build_object('dispatch_summary', r.id is null)
  from public.rescuer_dispatch_queue q
  left join public.incident_reports r on r.id = q.id
  order by q.created_at desc, q.id
$$;

revoke all on function public.get_rescuer_dispatch_queue() from public, anon;
grant execute on function public.get_rescuer_dispatch_queue() to authenticated;

-- Which teams are on an SOS is not private and lets other teams decide whether
-- to join as backup. The old policy checked incident_reports, which rescuers
-- not on the call can no longer read, so it now checks the dispatch queue.
drop policy if exists "Staff see the teams on an SOS" on public.sos_backup_teams;
create policy "Staff see the teams on an SOS"
  on public.sos_backup_teams for select to authenticated
  using (
    (select public.current_user_role()) = 'admin'
    or (
      (select public.current_user_role()) = 'rescuer'
      and exists (select 1 from public.rescuer_dispatch_queue q where q.id = sos_backup_teams.report_id)
    )
  );

create or replace function public.call_household(call_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_role text := public.current_user_role();
  target public.incident_reports%rowtype;
  result jsonb;
  full_view boolean;
begin
  if caller_role is null or caller_role not in ('admin', 'rescuer') then
    raise exception 'Only authorized staff can see the household.' using errcode = '42501';
  end if;
  select * into target from public.incident_reports where id = call_id;
  if not found or target.report_type <> 'SOS' or target.request_mode <> 'self' then
    raise exception 'There is no linked household for this call.';
  end if;
  if caller_role = 'rescuer' and (
    target.status <> 'Verified' or not public.rescuer_assigned_to(target.id, target.assigned_to)
  ) then
    raise exception 'Only the team on this open call can see the household.' using errcode = '42501';
  end if;
  -- The team on the call sees what the household agreed to share ("the names,
  -- ages, needs and the help they need while the call is open"), and only when
  -- it agreed under the current wording; otherwise categories and ages
  -- (20261208110000_household_information.sql). The saved home pin and
  -- landmark are not part of that agreement and stay with admins.
  full_view := caller_role = 'admin' or exists (
    select 1 from public.profiles p
    where p.id = target.reporter_id and p.priority_consent_at >= public.household_terms_date()
  );

  select jsonb_build_object(
    'people', count(m.*)::integer,
    'priority_people', count(m.*) filter (where cardinality(public.member_categories(m)) > 0)::integer,
    'members', coalesce(jsonb_agg(
      case when full_view
        then public.member_for_staff(m) - 'review_note' - 'has_proof'
        else public.member_for_staff(m) - 'review_note' - 'has_proof' - 'full_name' - 'details' - 'birth_date' - 'due_date'
      end
      order by cardinality(public.member_categories(m)) desc, m.created_at) filter (where m.id is not null), '[]'::jsonb),
    'limited', not full_view,
    'home_latitude', case when caller_role = 'admin' then (select h.home_latitude from public.households h where h.owner_id = target.reporter_id) end,
    'home_longitude', case when caller_role = 'admin' then (select h.home_longitude from public.households h where h.owner_id = target.reporter_id) end,
    'home_landmark', case when caller_role = 'admin' then (select h.home_landmark from public.households h where h.owner_id = target.reporter_id) end
  ) into result
  from public.priority_members m
  where m.user_id = target.reporter_id;

  insert into public.household_access_log (viewer_id, viewer_role, context, owner_id, report_id)
  values ((select auth.uid()), caller_role, 'rescuer_call', target.reporter_id, target.id);
  return result;
end;
$$;

-- Writing to the SOS conversation follows the same assignment rule as reading.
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

commit;
