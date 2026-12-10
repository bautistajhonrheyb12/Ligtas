-- Text messages (SMS) about an SOS (fixes brief, 10 Dec 2026, items 08-09).
--
-- * Citizens keep a short list of emergency contacts (name, relationship,
--   Philippine mobile number) and say, per contact, whether that person
--   agreed to get text messages from LIGTAS. Only the citizen can see or
--   change their contacts; staff cannot.
-- * When a citizen's own SOS is saved, each agreeing contact gets one text.
--   An SOS sent for someone else texts nobody on the reporter's list (the
--   reporter is not the one in danger) and never the person in danger.
-- * Optionally, an authorised and monitored dispatch number gets a text for
--   every SOS (off until an admin sets it up; never 911 or a hotline from the
--   poster unless MDRRMO says it is monitored for this).
-- * Optionally (off at first), contacts get a text when rescuers are
--   assigned, on the way, or the SOS is resolved: one per step, never twice.
--
-- Messages go through a durable outbox (sms_outbox), written in the same
-- transaction as the SOS, so a text is only ever queued for an SOS that was
-- really saved; the send-sms function sends them afterwards. A problem with
-- texts never stops or slows an SOS. Each message has a unique key, so the
-- same text is never queued twice; failed sends are retried a few times with
-- growing waits; a send whose result is unknown (a timeout) is not resent by
-- itself, because it may have arrived.
--
-- SMS starts OFF. An admin chooses 'mock' (test mode: everything is queued
-- and recorded, no text is sent, and people are told so) or 'live' (real
-- texts through the provider set up in the send-sms function's secrets).
--
-- Non-destructive: new tables, functions and triggers only.

begin;

-- ---------------------------------------------------------------------------
-- 1. Emergency contacts (private to the citizen)
-- ---------------------------------------------------------------------------
create table if not exists public.emergency_contacts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  relationship text check (relationship is null or char_length(relationship) <= 40),
  phone text not null check (phone ~ '^\+639[0-9]{9}$'),
  sms_opt_in boolean not null default false,
  opted_in_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, phone)
);

create index if not exists emergency_contacts_owner_idx on public.emergency_contacts (owner_id);

create or replace function public.emergency_contacts_clean()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    new.owner_id := old.owner_id;
    new.created_at := old.created_at;
  end if;
  new.name := left(btrim(regexp_replace(coalesce(new.name, ''), '\s+', ' ', 'g')), 80);
  if new.name = '' then
    raise exception 'Enter the contact''s name.';
  end if;
  new.relationship := nullif(left(btrim(regexp_replace(coalesce(new.relationship, ''), '\s+', ' ', 'g')), 40), '');
  new.phone := public.normalize_ph_mobile(new.phone);
  if new.phone is null then
    raise exception 'Enter a Philippine mobile number (09XX XXX XXXX).';
  end if;
  if tg_op = 'INSERT' and (
    select count(*) from public.emergency_contacts c where c.owner_id = new.owner_id
  ) >= 5 then
    raise exception 'You can keep up to 5 emergency contacts. Remove one first.';
  end if;
  if new.sms_opt_in and (tg_op = 'INSERT' or not old.sms_opt_in or old.phone <> new.phone) then
    new.opted_in_at := now();
  elsif not new.sms_opt_in then
    new.opted_in_at := null;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.emergency_contacts_clean() from public;

drop trigger if exists emergency_contacts_clean on public.emergency_contacts;
create trigger emergency_contacts_clean
  before insert or update on public.emergency_contacts
  for each row execute procedure public.emergency_contacts_clean();

alter table public.emergency_contacts enable row level security;

drop policy if exists "Citizens read their own emergency contacts" on public.emergency_contacts;
create policy "Citizens read their own emergency contacts" on public.emergency_contacts
  for select to authenticated using (owner_id = (select auth.uid()));
drop policy if exists "Citizens add their own emergency contacts" on public.emergency_contacts;
create policy "Citizens add their own emergency contacts" on public.emergency_contacts
  for insert to authenticated with check (owner_id = (select auth.uid()) and public.current_user_role() = 'citizen');
drop policy if exists "Citizens change their own emergency contacts" on public.emergency_contacts;
create policy "Citizens change their own emergency contacts" on public.emergency_contacts
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
drop policy if exists "Citizens remove their own emergency contacts" on public.emergency_contacts;
create policy "Citizens remove their own emergency contacts" on public.emergency_contacts
  for delete to authenticated using (owner_id = (select auth.uid()));

revoke all on public.emergency_contacts from anon, authenticated;
grant select, insert, update, delete on public.emergency_contacts to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Settings (one row; admins only)
-- ---------------------------------------------------------------------------
create table if not exists public.sms_settings (
  id smallint primary key default 1 check (id = 1),
  -- 'off': nothing is queued. 'mock': queued and recorded, nothing sent.
  -- 'live': sent through the provider set up for the send-sms function.
  mode text not null default 'off' check (mode in ('off', 'mock', 'live')),
  sos_contacts boolean not null default true,
  status_updates boolean not null default false,
  dispatch_enabled boolean not null default false,
  dispatch_number text check (dispatch_number is null or dispatch_number ~ '^\+639[0-9]{9}$'),
  -- Who keeps watch on the dispatch number (required to turn it on).
  dispatch_monitored_by text check (dispatch_monitored_by is null or char_length(dispatch_monitored_by) <= 120),
  per_report_cap integer not null default 6 check (per_report_cap between 1 and 20),
  per_owner_daily_cap integer not null default 10 check (per_owner_daily_cap between 1 and 50),
  daily_cap integer not null default 100 check (daily_cap between 1 and 5000),
  monthly_cap integer not null default 1500 check (monthly_cap between 1 and 100000),
  live_approved_by uuid references auth.users (id) on delete set null,
  live_approved_at timestamptz,
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  check (not dispatch_enabled or (dispatch_number is not null and dispatch_monitored_by is not null))
);

insert into public.sms_settings (id) values (1) on conflict (id) do nothing;

create or replace function public.sms_settings_stamp()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.id := 1;
  new.dispatch_number := case when new.dispatch_number is null or btrim(new.dispatch_number) = '' then null else public.normalize_ph_mobile(new.dispatch_number) end;
  if new.dispatch_enabled and new.dispatch_number is null then
    raise exception 'Enter the dispatch mobile number (09XX XXX XXXX) before turning it on.';
  end if;
  new.dispatch_monitored_by := nullif(btrim(coalesce(new.dispatch_monitored_by, '')), '');
  if new.dispatch_enabled and new.dispatch_monitored_by is null then
    raise exception 'Say who monitors the dispatch number before turning it on.';
  end if;
  if new.mode = 'live' and old.mode is distinct from 'live' then
    new.live_approved_by := (select auth.uid());
    new.live_approved_at := now();
  elsif new.mode <> 'live' then
    new.live_approved_by := null;
    new.live_approved_at := null;
  else
    new.live_approved_by := old.live_approved_by;
    new.live_approved_at := old.live_approved_at;
  end if;
  new.updated_by := (select auth.uid());
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.sms_settings_stamp() from public;

drop trigger if exists sms_settings_stamp on public.sms_settings;
create trigger sms_settings_stamp
  before update on public.sms_settings
  for each row execute procedure public.sms_settings_stamp();

alter table public.sms_settings enable row level security;

drop policy if exists "Admins read SMS settings" on public.sms_settings;
create policy "Admins read SMS settings" on public.sms_settings
  for select to authenticated using (public.current_user_role() = 'admin');
drop policy if exists "Admins change SMS settings" on public.sms_settings;
create policy "Admins change SMS settings" on public.sms_settings
  for update to authenticated using (public.current_user_role() = 'admin') with check (public.current_user_role() = 'admin');

revoke all on public.sms_settings from anon, authenticated;
grant select on public.sms_settings to authenticated;
grant update (mode, sos_contacts, status_updates, dispatch_enabled, dispatch_number, dispatch_monitored_by, per_report_cap, per_owner_daily_cap, daily_cap, monthly_cap)
  on public.sms_settings to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The outbox
-- ---------------------------------------------------------------------------
create table if not exists public.sms_outbox (
  id bigint generated always as identity primary key,
  -- One message per key: 'sos:<report>:<contact>', 'sos:<report>:dispatch',
  -- 'status:<report>:<step>:<contact>'.
  idempotency_key text not null unique,
  report_id uuid references public.incident_reports (id) on delete set null,
  owner_id uuid references auth.users (id) on delete set null,
  contact_id uuid references public.emergency_contacts (id) on delete set null,
  recipient text not null check (recipient ~ '^\+639[0-9]{9}$'),
  recipient_kind text not null check (recipient_kind in ('contact', 'dispatch')),
  kind text not null check (kind in ('sos_created', 'status_update')),
  body text not null check (char_length(body) between 1 and 320),
  mode text not null check (mode in ('mock', 'live')),
  provider text,
  -- queued -> sending (claimed by the function) -> submitted (the provider
  -- took it) -> delivered; or failed; or unknown (no answer: may have gone).
  status text not null default 'queued' check (status in ('queued', 'sending', 'submitted', 'delivered', 'failed', 'unknown')),
  attempts integer not null default 0,
  max_attempts integer not null default 4,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  provider_message_id text,
  last_error text check (last_error is null or char_length(last_error) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  submitted_at timestamptz,
  delivered_at timestamptz
);

create index if not exists sms_outbox_due_idx on public.sms_outbox (next_attempt_at) where status in ('queued', 'sending');
create index if not exists sms_outbox_report_idx on public.sms_outbox (report_id);
create index if not exists sms_outbox_owner_idx on public.sms_outbox (owner_id, created_at);
create index if not exists sms_outbox_created_idx on public.sms_outbox (created_at);
create index if not exists sms_outbox_provider_idx on public.sms_outbox (provider, provider_message_id) where provider_message_id is not null;

alter table public.sms_outbox enable row level security;

-- Citizens see the texts sent to their own contacts (for the SOS screen).
-- Admins read through sms_admin_outbox(), which hides most of each number.
drop policy if exists "Citizens read texts to their contacts" on public.sms_outbox;
create policy "Citizens read texts to their contacts" on public.sms_outbox
  for select to authenticated using (owner_id = (select auth.uid()));

revoke all on public.sms_outbox from anon, authenticated;
grant select (id, report_id, contact_id, kind, mode, status, created_at, updated_at, submitted_at, delivered_at) on public.sms_outbox to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Queueing
-- ---------------------------------------------------------------------------
-- The reference people can quote: the first 8 characters of the SOS id.
create or replace function public.sms_ref(report uuid)
returns text
language sql
immutable
set search_path = ''
as $$
  select upper(left(replace(report::text, '-', ''), 8))
$$;

-- Where the send-sms function lives. Replace this function if the project moves.
create or replace function public.sms_function_url()
returns text
language sql
immutable
set search_path = ''
as $$
  select 'https://bjpkhgfdymancqzsytlf.supabase.co/functions/v1/send-sms'
$$;

-- Wakes the send-sms function after the transaction is saved (pg_net sends
-- its requests after commit). Never raises.
create or replace function public.request_sms_send()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform net.http_post(
    url := public.sms_function_url(),
    body := jsonb_build_object('type', 'process'),
    headers := jsonb_build_object('Content-Type', 'application/json'),
    timeout_milliseconds := 10000
  );
exception when others then
  raise warning 'LIGTAS could not wake the SMS sender: %', sqlerrm;
end;
$$;

revoke all on function public.request_sms_send() from public;

-- Queues one message, within the limits. Over a limit, it is still recorded
-- (as failed, with the reason) so admins can see what was held back.
-- Returns true when a new row was added.
create or replace function public.sms_queue(
  key text, report uuid, owner uuid, contact uuid, recipient text,
  recipient_kind text, kind text, body text, settings public.sms_settings
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  limit_reason text;
  added integer;
begin
  if settings.mode not in ('mock', 'live') then
    return false;
  end if;
  if (select count(*) from public.sms_outbox o where o.report_id = report) >= settings.per_report_cap then
    limit_reason := 'Not sent: the limit of texts for one SOS was reached.';
  elsif owner is not null and (select count(*) from public.sms_outbox o where o.owner_id = owner and o.created_at > now() - interval '1 day') >= settings.per_owner_daily_cap then
    limit_reason := 'Not sent: the daily limit of texts for this person was reached.';
  elsif (select count(*) from public.sms_outbox o where o.created_at > now() - interval '1 day' and o.status <> 'failed') >= settings.daily_cap then
    limit_reason := 'Not sent: the daily SMS limit was reached.';
  elsif (select count(*) from public.sms_outbox o where o.created_at > now() - interval '30 days' and o.status <> 'failed') >= settings.monthly_cap then
    limit_reason := 'Not sent: the monthly SMS limit was reached.';
  end if;

  insert into public.sms_outbox (idempotency_key, report_id, owner_id, contact_id, recipient, recipient_kind, kind, body, mode, status, last_error)
  values (key, report, owner, contact, recipient, recipient_kind, kind, left(body, 320), settings.mode,
    case when limit_reason is null then 'queued' else 'failed' end, limit_reason)
  on conflict (idempotency_key) do nothing;
  get diagnostics added = row_count;
  return added > 0 and limit_reason is null;
end;
$$;

revoke all on function public.sms_queue(text, uuid, uuid, uuid, text, text, text, text, public.sms_settings) from public;

-- A new SOS: its texts are queued in the same transaction as the SOS.
create or replace function public.incident_reports_queue_sms()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  settings public.sms_settings;
  ref text := public.sms_ref(new.id);
  queued boolean := false;
  contact record;
begin
  if new.report_type <> 'SOS' then
    return new;
  end if;
  select * into settings from public.sms_settings where id = 1;
  if settings.mode is null or settings.mode = 'off' then
    return new;
  end if;

  -- The citizen's own SOS: the contacts who agreed to texts.
  if settings.sos_contacts and coalesce(new.request_mode, 'self') = 'self' and coalesce(new.reporter_kind, 'citizen') <> 'guest' then
    for contact in
      select c.id, c.phone from public.emergency_contacts c
      where c.owner_id = new.reporter_id and c.sms_opt_in
      order by c.created_at
    loop
      queued := public.sms_queue(
        'sos:' || new.id || ':' || contact.id, new.id, new.reporter_id, contact.id, contact.phone, 'contact', 'sos_created',
        'LIGTAS: An emergency assistance request was submitted in Santa Maria, Bulacan. Ref: ' || ref
          || '. Open LIGTAS for authorized updates. This message is not confirmation of dispatch.',
        settings) or queued;
    end loop;
  end if;

  -- The monitored dispatch number (an SOS that reached rescuers).
  if settings.dispatch_enabled and settings.dispatch_number is not null and new.status = 'Verified' then
    queued := public.sms_queue(
      'sos:' || new.id || ':dispatch', new.id, null, null, settings.dispatch_number, 'dispatch', 'sos_created',
      'LIGTAS SOS Ref ' || ref || case when new.request_mode = 'other' then ' (for someone else)' else '' end
        -- '·' (in "Pin lat, lng · landmark") is not in the basic SMS alphabet
        -- and would make the whole text cost more parts: a plain dash instead.
        || ': ' || left(translate(regexp_replace(coalesce(new.location, ''), '\s+', ' ', 'g'), '·•', '--'), 80)
        || '. Open LIGTAS (staff) for details.',
      settings) or queued;
  end if;

  if queued then
    perform public.request_sms_send();
  end if;
  return new;
exception when others then
  -- Texts never stop an SOS.
  raise warning 'LIGTAS could not queue SMS for SOS %: %', new.id, sqlerrm;
  return new;
end;
$$;

revoke all on function public.incident_reports_queue_sms() from public;

drop trigger if exists incident_reports_queue_sms on public.incident_reports;
create trigger incident_reports_queue_sms
  after insert on public.incident_reports
  for each row execute procedure public.incident_reports_queue_sms();

-- Optional updates to the contacts: one text per step, never twice.
create or replace function public.report_events_queue_sms()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  settings public.sms_settings;
  report public.incident_reports;
  step text;
  queued boolean := false;
  contact record;
begin
  step := case new.action
    when 'Assigned' then 'a rescue team was assigned'
    when 'En route' then 'rescuers are on the way'
    when 'Resolved' then 'it was marked resolved'
  end;
  if step is null then
    return new;
  end if;
  select * into settings from public.sms_settings where id = 1;
  if settings.mode is null or settings.mode = 'off' or not settings.status_updates or not settings.sos_contacts then
    return new;
  end if;
  select * into report from public.incident_reports r where r.id = new.report_id;
  if report.id is null or report.report_type <> 'SOS' or coalesce(report.request_mode, 'self') <> 'self'
    or coalesce(report.reporter_kind, 'citizen') = 'guest' then
    return new;
  end if;
  -- Only contacts who already got the first text about this SOS.
  for contact in
    select c.id, c.phone from public.emergency_contacts c
    where c.owner_id = report.reporter_id and c.sms_opt_in
      and exists (select 1 from public.sms_outbox o where o.idempotency_key = 'sos:' || report.id || ':' || c.id)
  loop
    queued := public.sms_queue(
      'status:' || report.id || ':' || new.action || ':' || contact.id, report.id, report.reporter_id, contact.id, contact.phone, 'contact', 'status_update',
      'LIGTAS: Update on emergency request Ref: ' || public.sms_ref(report.id) || ' in Santa Maria: ' || step
        || '. Open LIGTAS for authorized updates.',
      settings) or queued;
  end loop;
  if queued then
    perform public.request_sms_send();
  end if;
  return new;
exception when others then
  raise warning 'LIGTAS could not queue SMS for report event %: %', new.id, sqlerrm;
  return new;
end;
$$;

revoke all on function public.report_events_queue_sms() from public;

drop trigger if exists report_events_queue_sms on public.report_events;
create trigger report_events_queue_sms
  after insert on public.report_events
  for each row execute procedure public.report_events_queue_sms();

-- ---------------------------------------------------------------------------
-- 5. For the send-sms function (service role only)
-- ---------------------------------------------------------------------------
create or replace function public.sms_worker_settings()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object('mode', s.mode) from public.sms_settings s where s.id = 1
$$;

-- Hands out messages to send. Before that: a message claimed but never
-- answered (the function stopped mid-send) becomes 'unknown', since it may
-- have gone; a message still queued an hour after its SOS is dropped
-- (a late text about an emergency would mislead).
create or replace function public.sms_claim(batch integer default 20)
returns setof public.sms_outbox
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.sms_outbox
  set status = 'unknown', locked_until = null, updated_at = now(),
      last_error = 'No answer while sending: it may have arrived. Check before sending again.'
  where status = 'sending' and locked_until < now();

  update public.sms_outbox
  set status = 'failed', updated_at = now(), last_error = 'Not sent: more than an hour late.'
  where status = 'queued' and created_at < now() - interval '1 hour';

  if (select mode from public.sms_settings where id = 1) = 'off' then
    return;
  end if;

  return query
  update public.sms_outbox o
  set status = 'sending', locked_until = now() + interval '2 minutes', attempts = o.attempts + 1, updated_at = now()
  where o.id in (
    select q.id from public.sms_outbox q
    where q.status = 'queued' and q.next_attempt_at <= now()
    order by q.id
    limit greatest(1, least(batch, 50))
    for update skip locked
  )
  returning o.*;
end;
$$;

-- The result of one try. outcome: 'submitted', 'delivered', 'failed',
-- 'unknown', or 'retry' (a definite refusal worth another try later).
create or replace function public.sms_mark(
  message_id bigint, outcome text, provider_name text default null,
  provider_id text default null, error text default null, retry_seconds integer default 60
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if outcome not in ('submitted', 'delivered', 'failed', 'unknown', 'retry') then
    raise exception 'Unknown SMS outcome %', outcome;
  end if;
  update public.sms_outbox o
  set status = case
        when outcome = 'retry' and o.attempts >= o.max_attempts then 'failed'
        when outcome = 'retry' then 'queued'
        else outcome end,
      next_attempt_at = case when outcome = 'retry' then now() + make_interval(secs => greatest(5, least(retry_seconds, 3600))) else o.next_attempt_at end,
      locked_until = null,
      provider = coalesce(provider_name, o.provider),
      provider_message_id = coalesce(provider_id, o.provider_message_id),
      last_error = case when outcome in ('submitted', 'delivered') then null else left(error, 300) end,
      submitted_at = case when outcome in ('submitted', 'delivered') then coalesce(o.submitted_at, now()) else o.submitted_at end,
      delivered_at = case when outcome = 'delivered' then now() else o.delivered_at end,
      updated_at = now()
  where o.id = message_id;
end;
$$;

-- A later status from the provider (polling, or an authenticated callback).
-- Never moves a message backwards.
create or replace function public.sms_mark_by_provider(provider_name text, provider_id text, outcome text, error text default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed integer;
begin
  if outcome not in ('submitted', 'delivered', 'failed') then
    raise exception 'Unknown SMS outcome %', outcome;
  end if;
  update public.sms_outbox o
  set status = outcome,
      last_error = case when outcome = 'failed' then left(error, 300) else null end,
      submitted_at = coalesce(o.submitted_at, now()),
      delivered_at = case when outcome = 'delivered' then coalesce(o.delivered_at, now()) else o.delivered_at end,
      updated_at = now()
  where o.provider = provider_name and o.provider_message_id = provider_id
    and o.status in ('submitted', 'unknown')
    and not (o.status = 'submitted' and outcome = 'submitted');
  get diagnostics changed = row_count;
  return changed;
end;
$$;

-- Live messages to look at again: submitted ones whose delivery is not
-- known yet, and unknown ones (to find out whether they went).
create or replace function public.sms_to_check(batch integer default 20)
returns setof public.sms_outbox
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.sms_outbox o
  where o.mode = 'live' and o.status in ('submitted', 'unknown')
    and o.updated_at < now() - interval '1 minute'
    and o.created_at > now() - interval '1 day'
  order by o.updated_at
  limit greatest(1, least(batch, 50))
$$;

revoke all on function public.sms_worker_settings() from public, anon, authenticated;
revoke all on function public.sms_claim(integer) from public, anon, authenticated;
revoke all on function public.sms_mark(bigint, text, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.sms_mark_by_provider(text, text, text, text) from public, anon, authenticated;
revoke all on function public.sms_to_check(integer) from public, anon, authenticated;
grant execute on function public.sms_worker_settings() to service_role;
grant execute on function public.sms_claim(integer) to service_role;
grant execute on function public.sms_mark(bigint, text, text, text, text, integer) to service_role;
grant execute on function public.sms_mark_by_provider(text, text, text, text) to service_role;
grant execute on function public.sms_to_check(integer) to service_role;

-- Whether texts are on, so the contacts screen never promises texts that are
-- not sent: 'off', 'mock' (test mode) or 'live'. Nothing else is shown.
create or replace function public.sms_available()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when s.sos_contacts then s.mode else 'off' end from public.sms_settings s where s.id = 1
$$;

revoke all on function public.sms_available() from public, anon;
grant execute on function public.sms_available() to authenticated;

-- ---------------------------------------------------------------------------
-- 6. For admins
-- ---------------------------------------------------------------------------
-- Recent texts, with most of each number hidden.
create or replace function public.sms_admin_outbox(max_rows integer default 50)
returns table (
  id bigint, report_ref text, recipient_kind text, recipient_masked text, kind text, mode text,
  provider text, status text, attempts integer, last_error text, created_at timestamptz, updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can see SMS records.';
  end if;
  return query
  select o.id, case when o.report_id is null then null else public.sms_ref(o.report_id) end, o.recipient_kind,
    left(o.recipient, 6) || '•••' || right(o.recipient, 3), o.kind, o.mode, o.provider, o.status, o.attempts,
    o.last_error, o.created_at, o.updated_at
  from public.sms_outbox o
  order by o.id desc
  limit greatest(1, least(max_rows, 200));
end;
$$;

-- Sends a failed (or unknown) text again. An unknown one may already have
-- arrived; the admin is warned of that in the app before this is called.
create or replace function public.sms_admin_retry(message_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can send a text again.';
  end if;
  update public.sms_outbox o
  set status = 'queued', next_attempt_at = now(), locked_until = null,
      attempts = 0, last_error = null, updated_at = now()
  where o.id = message_id and o.status in ('failed', 'unknown') and o.created_at > now() - interval '1 hour';
  if not found then
    raise exception 'Only a failed or unknown text from the last hour can be sent again.';
  end if;
  perform public.request_sms_send();
end;
$$;

revoke all on function public.sms_admin_outbox(integer) from public, anon;
revoke all on function public.sms_admin_retry(bigint) from public, anon;
grant execute on function public.sms_admin_outbox(integer) to authenticated;
grant execute on function public.sms_admin_retry(bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Every minute: wake the sender when there is work; after 90 days, texts
--    (with their numbers) are deleted.
-- ---------------------------------------------------------------------------
create or replace function public.sms_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.sms_outbox where created_at < now() - interval '90 days';
  if exists (
    select 1 from public.sms_outbox o
    where (o.status = 'queued' and o.next_attempt_at <= now())
       or (o.status = 'sending' and o.locked_until < now())
       or (o.mode = 'live' and o.status in ('submitted', 'unknown') and o.created_at > now() - interval '1 day' and o.updated_at < now() - interval '1 minute')
  ) then
    perform public.request_sms_send();
  end if;
end;
$$;

revoke all on function public.sms_tick() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('ligtas-sms-tick', '* * * * *', 'select public.sms_tick()');
  else
    raise notice 'pg_cron is not available: schedule select public.sms_tick() another way.';
  end if;
end;
$$;

commit;
