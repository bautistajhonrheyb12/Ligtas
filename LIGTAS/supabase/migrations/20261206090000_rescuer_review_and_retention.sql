-- Rescuer review and location retention.
--
-- 1. Closing an SOS as 'False alarm', 'Could not locate' or 'No action
--    needed' needs a reason (resolution_note, at least 3 characters). Other
--    outcomes, and ordinary reports, are unchanged.
-- 2. Rescuer actions to review (admins): SOS hand-backs and the closures in 1,
--    by rescuers. get_rescuer_actions(days) lists them with the reason and the
--    latest review; review_rescuer_action() records "Looks fine" ('ok') or
--    "Follow up" ('follow_up', needs a note). Every review is kept
--    (rescuer_action_reviews), so earlier decisions stay visible.
-- 3. Location retention: clear_old_positions() clears a rescuer's last
--    position after 12 hours without an update, and the person's moving
--    position (live_*) on an SOS 7 days after it closed (its last activity).
--    The place written on the report (latitude/longitude) is part of the
--    record and stays. Run every hour by pg_cron where it is available.
-- Requires 20261204100000_rescuer_accountability.sql.

begin;

-- 1. A reason to close an SOS without a rescue
create or replace function public.incident_reports_closing_reason()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.report_type = 'SOS'
    and new.status = 'Resolved' and old.status is distinct from 'Resolved'
    and new.resolution_outcome in ('False alarm', 'Could not locate', 'No action needed')
    and char_length(btrim(coalesce(new.resolution_note, ''))) < 3 then
    raise exception 'Say why you are closing this SOS (at least 3 characters).';
  end if;
  return new;
end;
$$;

revoke all on function public.incident_reports_closing_reason() from public;

drop trigger if exists incident_reports_closing_reason on public.incident_reports;
create trigger incident_reports_closing_reason
  before update on public.incident_reports
  for each row execute procedure public.incident_reports_closing_reason();

-- 2. Rescuer actions to review
create table if not exists public.rescuer_action_reviews (
  id bigint generated always as identity primary key,
  event_id bigint not null references public.report_events (id) on delete cascade,
  verdict text not null check (verdict in ('ok', 'follow_up')),
  note text check (note is null or char_length(note) between 1 and 300),
  reviewed_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists rescuer_action_reviews_event_idx on public.rescuer_action_reviews (event_id, id desc);

alter table public.rescuer_action_reviews enable row level security;
revoke all on table public.rescuer_action_reviews from anon, authenticated;
grant select on table public.rescuer_action_reviews to authenticated;

drop policy if exists "Admins read rescuer action reviews" on public.rescuer_action_reviews;
create policy "Admins read rescuer action reviews"
  on public.rescuer_action_reviews for select to authenticated
  using (public.current_user_role() = 'admin');

-- An SOS hand-back by a rescuer, or the latest closure of an SOS by a
-- rescuer with one of the outcomes in 1.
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
        e.action = 'Unassigned'
        or (
          e.action = 'Resolved'
          and r.status = 'Resolved'
          and r.resolution_outcome in ('False alarm', 'Could not locate', 'No action needed')
          and e.id = (select max(e2.id) from public.report_events e2 where e2.report_id = r.id and e2.action = 'Resolved')
        )
      )
  );
$$;

revoke all on function public.is_reviewable_rescuer_action(bigint) from public, anon, authenticated;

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
    case when e.action = 'Unassigned' then 'handed_back' else 'closed' end,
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
  where e.action in ('Unassigned', 'Resolved')
    and e.created_at > now() - make_interval(days => greatest(1, least(coalesce(since_days, 30), 365)))
    and public.is_reviewable_rescuer_action(e.id)
  order by e.created_at desc;
end;
$$;

revoke all on function public.get_rescuer_actions(integer) from public, anon;
grant execute on function public.get_rescuer_actions(integer) to authenticated;

create or replace function public.review_rescuer_action(action_id bigint, decision text, note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := nullif(btrim(regexp_replace(coalesce(public.clean_text(note), ''), '\s+', ' ', 'g')), '');
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can review rescuer actions.';
  end if;
  if decision is null or decision not in ('ok', 'follow_up') then
    raise exception 'Choose Looks fine or Follow up.';
  end if;
  if decision = 'follow_up' and char_length(coalesce(clean, '')) < 3 then
    raise exception 'Say what needs following up (3 to 300 characters).';
  end if;
  if char_length(coalesce(clean, '')) > 300 then
    raise exception 'Keep the note under 300 characters.';
  end if;
  if not public.is_reviewable_rescuer_action(action_id) then
    raise exception 'This action cannot be reviewed.';
  end if;

  insert into public.rescuer_action_reviews (event_id, verdict, note, reviewed_by)
  values (action_id, decision, clean, (select auth.uid()));
end;
$$;

revoke all on function public.review_rescuer_action(bigint, text, text) from public, anon;
grant execute on function public.review_rescuer_action(bigint, text, text) to authenticated;

-- 3. Location retention
create or replace function public.clear_old_positions()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  rescuer_rows integer;
  sos_rows integer;
begin
  delete from public.rescuer_locations
    where updated_at < now() - interval '12 hours';
  get diagnostics rescuer_rows = row_count;

  update public.incident_reports r
    set live_latitude = null, live_longitude = null, live_accuracy = null, live_updated_at = null
    where (r.live_latitude is not null or r.live_updated_at is not null)
      and r.status in ('Resolved', 'Rejected', 'Cancelled')
      and coalesce((select max(e.created_at) from public.report_events e where e.report_id = r.id), r.created_at) < now() - interval '7 days';
  get diagnostics sos_rows = row_count;

  return jsonb_build_object('rescuer_positions', rescuer_rows, 'sos_positions', sos_rows);
end;
$$;

revoke all on function public.clear_old_positions() from public, anon, authenticated;

-- Every hour, where pg_cron is available (Supabase); elsewhere run it by hand.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('ligtas-clear-old-positions', '17 * * * *', 'select public.clear_old_positions()');
  else
    raise notice 'pg_cron is not available: schedule select public.clear_old_positions() another way.';
  end if;
end;
$$;

commit;
