begin;

create table public.sos_outcome_requests (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.incident_reports(id) on delete cascade,
  requested_by uuid references auth.users(id) on delete set null,
  kind text not null check (kind in ('cancel', 'person_safe')),
  reason text not null check (char_length(reason) between 3 and 300),
  requested_at timestamptz not null default now(),
  decision text not null default 'pending' check (decision in ('pending', 'accepted', 'declined')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  review_note text check (char_length(review_note) between 3 and 300)
);
create unique index sos_outcome_one_pending on public.sos_outcome_requests (report_id) where decision = 'pending';
create index sos_outcome_report_history on public.sos_outcome_requests (report_id, requested_at desc);
alter table public.sos_outcome_requests enable row level security;
revoke all on public.sos_outcome_requests from public, anon, authenticated;

create function public.get_sos_outcome_request(sos_id uuid)
returns setof public.sos_outcome_requests
language sql stable security definer set search_path = ''
as $$
  select q.* from public.sos_outcome_requests q
  join public.incident_reports r on r.id = q.report_id
  where q.report_id = sos_id and (
    (public.current_user_role() in ('citizen', 'guest') and r.reporter_id = (select auth.uid()))
    or public.current_user_role() = 'admin'
    or (public.current_user_role() = 'rescuer' and r.assigned_to = (select auth.uid()) and r.status = 'Verified')
  )
  order by q.requested_at desc limit 1;
$$;

create function public.request_sos_outcome(sos_id uuid, request_kind text, reason_text text)
returns public.sos_outcome_requests
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  role_name text := public.current_user_role();
  report public.incident_reports;
  saved public.sos_outcome_requests;
  reason text := btrim(regexp_replace(coalesce(public.clean_text(reason_text), ''), '\s+', ' ', 'g'));
begin
  if caller is null or coalesce(role_name, '') not in ('citizen', 'guest') then
    raise insufficient_privilege using message = 'Only the reporter can submit an SOS review request.';
  end if;
  select r.* into report from public.incident_reports r where r.id = sos_id and r.reporter_id = caller for update;
  if report.id is null or report.report_type <> 'SOS' or report.status not in ('Verified', 'Pending') then
    raise exception 'This SOS is no longer open to your review request.';
  end if;
  if request_kind is distinct from 'cancel' and (request_kind is distinct from 'person_safe' or report.request_mode <> 'other') then
    raise invalid_parameter_value using message = 'This action is available for an SOS sent for someone else.';
  end if;
  if char_length(reason) not between 3 and 300 then
    raise invalid_parameter_value using message = 'Give a reason between 3 and 300 characters.';
  end if;
  select q.* into saved from public.sos_outcome_requests q where q.report_id = sos_id and q.decision = 'pending';
  if saved.id is not null then return saved; end if;

  insert into public.sos_outcome_requests (report_id, requested_by, kind, reason)
    values (sos_id, caller, request_kind, reason) returning * into saved;
  insert into public.report_events (report_id, actor_id, action)
    values (sos_id, caller, case request_kind when 'cancel' then 'SOS cancellation requested' else 'Third-party safety reported' end);
  return saved;
end;
$$;

create function public.review_sos_outcome(request_id uuid, accept_request boolean, review_text text)
returns public.sos_outcome_requests
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  role_name text := public.current_user_role();
  report public.incident_reports;
  target public.sos_outcome_requests;
  verification text := btrim(regexp_replace(coalesce(public.clean_text(review_text), ''), '\s+', ' ', 'g'));
begin
  if caller is null or coalesce(role_name, '') not in ('admin', 'rescuer') then
    raise insufficient_privilege using message = 'Authorized response staff must review this SOS request.';
  end if;
  select r.* into report from public.incident_reports r
    join public.sos_outcome_requests q on q.report_id = r.id where q.id = request_id for update of r;
  select q.* into target from public.sos_outcome_requests q where q.id = request_id;
  if target.decision <> 'pending' and target.reviewed_by = caller then return target; end if;
  if report.id is null or (role_name = 'rescuer' and report.assigned_to is distinct from caller) then
    raise insufficient_privilege using message = 'Only the assigned lead or an administrator can review this request.';
  end if;
  if target.decision <> 'pending' then return target; end if;
  if report.status not in ('Verified', 'Pending') then
    raise exception 'The case closed before this request was reviewed.';
  end if;
  if accept_request is null or char_length(verification) not between 3 and 300 then
    raise invalid_parameter_value using message = 'Record how you verified the outcome or why you are keeping the case open.';
  end if;

  update public.sos_outcome_requests q set
    decision = case when accept_request then 'accepted' else 'declined' end,
    reviewed_by = caller, reviewed_at = now(), review_note = verification
    where q.id = request_id returning q.* into target;

  if accept_request and target.kind = 'cancel' then
    update public.incident_reports set status = 'Cancelled', resolution_note = verification where id = report.id;
  elsif accept_request then
    update public.incident_reports set status = 'Resolved', resolution_outcome = 'No action needed', resolution_note = verification where id = report.id;
  end if;
  insert into public.report_events (report_id, actor_id, action, detail)
    values (report.id, caller, 'SOS request reviewed', target.decision);
  return target;
end;
$$;

-- Public and reporter write paths cannot sidestep review of an active SOS.
create function public.guard_reporter_sos_cancellation()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.report_type = 'SOS' and old.status in ('Verified', 'Pending') and new.status = 'Cancelled'
    and public.current_user_role() in ('citizen', 'guest') then
    raise insufficient_privilege using message = 'Request cancellation so response staff can review this SOS.';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_reporter_sos_cancellation() from public, anon, authenticated;
create trigger guard_reporter_sos_cancellation before update of status on public.incident_reports
  for each row execute function public.guard_reporter_sos_cancellation();

create function public.notify_sos_outcome_event()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.request_push('report_event', new.id::text);
  return new;
end;
$$;
revoke all on function public.notify_sos_outcome_event() from public, anon, authenticated;
create trigger notify_sos_outcome_event after insert on public.report_events
  for each row when (new.action in ('SOS cancellation requested', 'Third-party safety reported', 'SOS request reviewed'))
  execute function public.notify_sos_outcome_event();

revoke all on function public.get_sos_outcome_request(uuid), public.request_sos_outcome(uuid, text, text), public.review_sos_outcome(uuid, boolean, text) from public, anon;
grant execute on function public.get_sos_outcome_request(uuid), public.request_sos_outcome(uuid, text, text), public.review_sos_outcome(uuid, boolean, text) to authenticated;

commit;
