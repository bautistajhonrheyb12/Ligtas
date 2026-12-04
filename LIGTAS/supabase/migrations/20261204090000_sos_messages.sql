-- SOS messaging: a short two-way conversation on each open SOS, so responders
-- can confirm details and the person can answer or say it is getting worse.
-- Nothing here is ever required before help comes.
--
-- 1. sos_messages: the conversation (person, rescuers, admins). Written only
--    through send_sos_message(); never edited or deleted by the app.
-- 2. send_sos_message(sos, kind, body, photo):
--      the person who sent the open SOS: text, escalation ("getting worse"),
--        location (they shared it), photo (from their own photo folder);
--      a rescuer, while nobody has taken the SOS or when it is theirs, and
--        admins: text, quick (ready-made line), location_request,
--        photo_request.
--    One message per sender every 3 seconds, 100 per sender per SOS, 1–500
--    characters. Each is also a line in the activity log (report_events):
--    the person's as 'SOS update' (or 'SOS escalated'), staff's as 'Message
--    to reporter', which is what sends the notifications.
-- 3. add_sos_update() (one open SOS) now also lands in the conversation.
-- Requires 20261203130000_trust_and_clustering.sql.

begin;

create table if not exists public.sos_messages (
  id bigint generated always as identity primary key,
  report_id uuid not null references public.incident_reports (id) on delete cascade,
  sender_id uuid references auth.users (id) on delete set null,
  sender_role text not null check (sender_role in ('citizen', 'rescuer', 'admin')),
  kind text not null default 'text' check (kind in ('text', 'quick', 'location_request', 'photo_request', 'escalation', 'location', 'photo')),
  body text not null check (char_length(body) between 1 and 500),
  photo_path text check (photo_path is null or char_length(photo_path) <= 300),
  created_at timestamptz not null default now()
);
create index if not exists sos_messages_report_idx on public.sos_messages (report_id, created_at);

alter table public.sos_messages enable row level security;
revoke all on table public.sos_messages from anon, authenticated;
grant select on table public.sos_messages to authenticated;

drop policy if exists "The person, rescuers and admins read an SOS conversation" on public.sos_messages;
create policy "The person, rescuers and admins read an SOS conversation"
  on public.sos_messages for select to authenticated
  using (
    public.current_user_role() = 'admin'
    or (
      public.current_user_role() = 'rescuer'
      and exists (select 1 from public.incident_reports r where r.id = sos_messages.report_id and r.status in ('Verified', 'Resolved'))
    )
    or (
      public.current_user_role() is not null
      and exists (select 1 from public.incident_reports r where r.id = sos_messages.report_id and r.reporter_id = (select auth.uid()))
    )
  );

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
  elsif caller_role = 'rescuer' and (target.assigned_to is null or target.assigned_to = caller) then
    sender := 'rescuer';
  else
    raise exception 'Only the person who sent this SOS, the team on it and admins can write here.';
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

-- The update from 20261203110000_one_open_sos.sql, now also in the conversation.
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
    raise exception 'This SOS is closed. If you still need help, send a new SOS or call MDRRMO Rescue at 0923 022 6973.';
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
    raise exception 'This SOS already has 30 updates. Call MDRRMO Rescue at 0923 022 6973.';
  end if;

  insert into public.sos_messages (report_id, sender_id, sender_role, kind, body)
    values (sos, caller, 'citizen', 'text', clean);
  insert into public.report_events (report_id, actor_id, action, detail)
    values (sos, caller, 'SOS update', clean)
    returning id into new_id;
  return new_id;
end;
$$;

create or replace function public.report_events_request_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.action in ('SOS sent', 'Submitted', 'Verified', 'Rejected', 'Resolved', 'Assigned', 'Unassigned', 'En route', 'On scene', 'Acknowledged', 'In progress', 'SOS update', 'SOS escalated', 'Message to reporter') then
    perform public.request_push('report_event', new.id::text);
  end if;
  return new;
end;
$$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'sos_messages') then
    alter publication supabase_realtime add table public.sos_messages;
  end if;
end;
$$;

commit;
