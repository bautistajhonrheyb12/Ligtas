begin;

-- Each project supplies its own notification worker origin.
create table public.notification_workers (
  worker text primary key check (worker in ('send-push', 'send-sms')),
  project_url text check (project_url ~ '^https://[a-zA-Z0-9.-]+(:[0-9]{1,5})?$')
);
alter table public.notification_workers enable row level security;
revoke all on table public.notification_workers from public, anon, authenticated, service_role;
insert into public.notification_workers (worker) values ('send-push'), ('send-sms');

-- pg_net persists headers in its queue until delivery. Give it a single-use
-- ticket tied to this worker and body, and retain only a digest in our table.
create table public.notification_worker_tickets (
  ticket_digest bytea primary key,
  worker text not null references public.notification_workers (worker),
  payload jsonb not null,
  expires_at timestamptz not null
);
create index notification_worker_tickets_expiry_idx on public.notification_worker_tickets (expires_at);
alter table public.notification_worker_tickets enable row level security;
revoke all on table public.notification_worker_tickets from public, anon, authenticated, service_role;

create function public.notification_worker_authorized(worker_name text, supplied_ticket text, request_body jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if supplied_ticket is null or supplied_ticket !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  delete from public.notification_worker_tickets t
  where t.ticket_digest = sha256(convert_to(supplied_ticket, 'UTF8'))
    and t.worker = worker_name and t.payload = request_body and t.expires_at > now()
    and exists (select 1 from public.notification_workers w where w.worker = worker_name and w.project_url is not null);
  return found;
end;
$$;
revoke all on function public.notification_worker_authorized(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.notification_worker_authorized(text, text, jsonb) to service_role;

create function public.request_notification_worker(worker_name text, payload jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.notification_workers%rowtype;
  ticket text;
begin
  select * into target from public.notification_workers w where w.worker = worker_name;
  if target.project_url is null then
    return;
  end if;
  delete from public.notification_worker_tickets t where t.expires_at <= now();
  ticket := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into public.notification_worker_tickets (ticket_digest, worker, payload, expires_at)
  values (sha256(convert_to(ticket, 'UTF8')), target.worker, payload, clock_timestamp() + interval '5 minutes');
  perform net.http_post(
    url := target.project_url || '/functions/v1/' || target.worker,
    body := payload,
    headers := jsonb_build_object('Content-Type', 'application/json', 'X-Ligtas-Worker-Ticket', ticket),
    timeout_milliseconds := 10000
  );
exception when others then
  raise warning 'LIGTAS could not queue an HTTP request for % (SQLSTATE %)', worker_name, sqlstate;
end;
$$;
revoke all on function public.request_notification_worker(text, jsonb) from public, anon, authenticated, service_role;

create or replace function public.request_push(kind text, ref text)
returns void
language sql
security definer
set search_path = ''
as $$
  select public.request_notification_worker('send-push', jsonb_build_object('type', kind, 'id', ref));
$$;
revoke all on function public.request_push(text, text) from public, anon, authenticated, service_role;

create or replace function public.request_sms_send()
returns void
language sql
security definer
set search_path = ''
as $$
  select public.request_notification_worker('send-sms', jsonb_build_object('type', 'process'));
$$;
revoke all on function public.request_sms_send() from public, anon, authenticated, service_role;

-- Keep administrative URL helpers in sync with the actual workers.
create or replace function public.push_function_url()
returns text
language sql
stable
set search_path = ''
as $$
  select project_url || '/functions/v1/send-push' from public.notification_workers where worker = 'send-push';
$$;
create or replace function public.sms_function_url()
returns text
language sql
stable
set search_path = ''
as $$
  select project_url || '/functions/v1/send-sms' from public.notification_workers where worker = 'send-sms';
$$;
revoke all on function public.push_function_url(), public.sms_function_url() from public, anon, authenticated, service_role;

-- For a browser fallback, use the caller's row policies. Only the author or an
-- admin can retry an alert, and a check-in can only be retried by its owner.
create function public.can_retry_push(event_type text, event_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select case event_type
    when 'report' then exists (select 1 from public.incident_reports r where r.id = event_id)
    when 'alert' then exists (
      select 1 from public.alerts a where a.id = event_id
        and (a.created_by = (select auth.uid()) or (select public.current_user_role()) = 'admin')
    )
    when 'checkin' then event_id = (select auth.uid())
      and exists (select 1 from public.safety_checkins s where s.user_id = event_id)
    else false
  end;
$$;
revoke all on function public.can_retry_push(text, uuid) from public, anon, service_role;
grant execute on function public.can_retry_push(text, uuid) to authenticated;

-- The outbox remembers the mode a text was queued in. Test mode must never
-- claim a real text left in the queue by an earlier live session.
create or replace function public.sms_claim(batch integer default 20)
returns setof public.sms_outbox
language plpgsql
security definer
set search_path = ''
as $$
declare
  active_mode text;
begin
  update public.sms_outbox
  set status = 'unknown', locked_until = null, updated_at = now(),
      last_error = 'No answer while sending: it may have arrived. Check before sending again.'
  where status = 'sending' and locked_until < now();

  update public.sms_outbox
  set status = 'failed', updated_at = now(), last_error = 'Not sent: more than an hour late.'
  where status = 'queued' and created_at < now() - interval '1 hour';

  select mode into active_mode from public.sms_settings where id = 1 for share;
  if active_mode is null or active_mode = 'off' then
    return;
  end if;

  return query
  update public.sms_outbox o
  set status = 'sending', locked_until = now() + interval '2 minutes', attempts = o.attempts + 1, updated_at = now()
  where o.id in (
    select q.id from public.sms_outbox q
    where q.status = 'queued' and q.mode = active_mode and q.next_attempt_at <= now()
    order by q.id
    limit greatest(1, least(batch, 50))
    for update skip locked
  )
  returning o.*;
end;
$$;
revoke all on function public.sms_claim(integer) from public, anon, authenticated;
grant execute on function public.sms_claim(integer) to service_role;

commit;
