begin;

-- Review and enforcement are separate decisions. Keep the moderation record
-- if the source report is deleted, without copying the original message into
-- permanent audit history. Deleted accounts are unlinked from their decision.
create table public.account_standing_reviews (
  report_id uuid primary key,
  reporter_id uuid references auth.users (id) on delete set null,
  reporter_kind text not null check (reporter_kind in ('citizen', 'guest')),
  reviewer_id uuid references auth.users (id) on delete set null,
  report_type text not null,
  report_status text not null,
  match_reasons text[] not null,
  report_created_at timestamptz not null,
  decision text not null check (decision in ('dismissed', 'confirmed')),
  reason text not null check (char_length(reason) between 3 and 300),
  reviewed_at timestamptz not null default now()
);
alter table public.account_standing_reviews enable row level security;
revoke all on public.account_standing_reviews from public, anon, authenticated;
create index account_standing_reviews_recent_idx
  on public.account_standing_reviews (reviewed_at desc, report_id desc);

create function public.account_standing_match_reasons(status text, outcome text, flags text[])
returns text[]
language sql immutable
set search_path = ''
as $$
  select array_remove(array[
    case when 'prank' = any(flags) then 'prank'::text end,
    case when status = 'Resolved' and outcome = 'False alarm' then 'false_alarm'::text end
  ], null)
$$;
revoke all on function public.account_standing_match_reasons(text, text, text[]) from public, anon, authenticated;

-- Earlier reviewer confirmations are already decisions. Bring in the latest
-- recorded confirmation for each surviving report, including revoked ones.
insert into public.account_standing_reviews (
  report_id, reporter_id, reporter_kind, reviewer_id, report_type, report_status, match_reasons,
  report_created_at, decision, reason, reviewed_at
)
select distinct on (r.id)
  r.id, r.reporter_id, r.reporter_kind, v.created_by, r.report_type, r.status,
  public.account_standing_match_reasons(r.status, r.resolution_outcome, r.content_flags),
  r.created_at, 'confirmed', v.reason, v.created_at
from public.incident_reports r
join public.account_violations v on v.report_id = r.id
order by r.id, v.created_at desc, v.id desc;

-- The older classifier treated laughter and other weak terms as pranks.
-- Correct unreviewed advisory flags without changing any report's status.
-- Existing Paused reports still need a human decision before dispatch.
alter table public.incident_reports disable trigger incident_reports_content_check;
update public.incident_reports r
set content_flags = array_remove(r.content_flags, 'prank')
where r.status <> 'Paused' and r.content_flags @> array['prank']
  and not exists (select from public.account_standing_reviews d where d.report_id = r.id)
  and not public.is_explicit_prank(r.notes);
alter table public.incident_reports enable trigger incident_reports_content_check;

create index incident_reports_account_standing_review_idx
  on public.incident_reports (created_at desc, id desc)
  where content_flags @> array['prank'] or (status = 'Resolved' and resolution_outcome = 'False alarm');

alter table public.account_audit drop constraint account_audit_action_check;
alter table public.account_audit add constraint account_audit_action_check check (
  action in ('violation_confirmed', 'violation_revoked', 'restriction_set',
    'restriction_lifted', 'appeal_submitted', 'appeal_accepted', 'appeal_declined',
    'settings_changed', 'sessions_ended', 'rescuer_created', 'rescuer_deactivated',
    'security_flags_cleared', 'reports_exported', 'review_dismissed')
);

-- Prior auto-generated sanctions cannot continue to restrict an account under
-- the new explicit policy. Manual restrictions and the decision log stay.
with lifted as (
  delete from public.account_restrictions where not manual
  returning user_id, level
)
insert into public.account_audit (user_id, action, detail)
select user_id, 'restriction_lifted',
  format('Prior automatic %s restriction lifted. Applying a restriction now requires an explicit admin decision.', level)
from lifted;

-- The location guard still validates each submission. Repeated flags no
-- longer impose an account-wide block of their own.
drop trigger incident_reports_account_pause on public.incident_reports;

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
  select * into standing from public.account_restrictions where user_id = new.reporter_id and manual;
  if standing.level = 'reports_paused' and standing.until > now() then
    raise exception 'Your ordinary reports are paused until %. You can still send an SOS. To appeal, open Profile, then Account standing. In an emergency, call MDRRMO Rescue at %.',
      to_char(standing.until at time zone 'Asia/Manila', 'Mon DD'), public.rescue_hotline();
  end if;
  if standing.level in ('review', 'suspended') then
    raise exception 'Your ordinary reports are paused until an administrator reviews your account. You can still send an SOS. To appeal, open Profile, then Account standing. In an emergency, call MDRRMO Rescue at %.',
      public.rescue_hotline();
  end if;
  return new;
end;
$$;

create or replace function public.incident_reports_standing_marks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (
    select from public.account_restrictions s
    where s.user_id = new.reporter_id and s.manual
      and (s.level in ('review', 'suspended') or (s.level = 'reports_paused' and s.until > now()))
  ) then
    new.content_flags := new.content_flags || 'restricted_account'::text;
  end if;
  if new.device_id is not null and exists (
    select
    from public.incident_reports r
    join public.account_violations v on v.user_id = r.reporter_id and v.revoked_at is null
    where r.device_id = new.device_id and r.reporter_id is distinct from new.reporter_id
  ) then
    new.content_flags := new.content_flags || 'shared_device'::text;
  end if;
  return new;
end;
$$;

-- Keep the active queue complete. History is bounded separately so old audit
-- records do not make loading the current queue slower as history grows.
create function public.admin_account_standing_reviews(
  before_reviewed_at timestamptz default null,
  before_report uuid default null
)
returns jsonb
language plpgsql stable
security definer
set search_path = ''
as $$
declare
  pending jsonb;
  history jsonb;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise insufficient_privilege using message = 'Only verified admins can read account standing reviews.';
  end if;
  if (before_reviewed_at is null) <> (before_report is null) then
    raise invalid_parameter_value using message = 'Provide both parts of the history checkpoint.';
  end if;

  select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc, q.report_id desc), '[]'::jsonb)
  into pending
  from (
    select r.id as report_id, r.reporter_id, r.reporter_kind, p.display_name as reporter_name, p.barangay,
      r.report_type, r.status, r.notes, r.resolution_note, r.created_at,
      public.account_standing_match_reasons(r.status, r.resolution_outcome, r.content_flags) as match_reasons
    from public.incident_reports r
    left join public.profiles p on p.id = r.reporter_id
    where (r.content_flags @> array['prank'] or (r.status = 'Resolved' and r.resolution_outcome = 'False alarm'))
      and not exists (select from public.account_standing_reviews d where d.report_id = r.id)
  ) q;

  select coalesce(jsonb_agg(to_jsonb(q) order by q.reviewed_at desc, q.report_id desc), '[]'::jsonb)
  into history
  from (
    select d.report_id, d.reporter_id, d.reporter_kind, p.display_name as reporter_name, p.barangay,
      d.report_type, d.report_status as status, r.notes, r.resolution_note,
      d.report_created_at as created_at, d.match_reasons,
      d.decision, d.reason, d.reviewed_at, d.reviewer_id, a.display_name as reviewer_name
    from public.account_standing_reviews d
    left join public.incident_reports r on r.id = d.report_id
    left join public.profiles p on p.id = d.reporter_id
    left join public.profiles a on a.id = d.reviewer_id
    where before_reviewed_at is null or (d.reviewed_at, d.report_id) < (before_reviewed_at, before_report)
    order by d.reviewed_at desc, d.report_id desc
    limit 100
  ) q;

  return jsonb_build_object('pending', pending, 'history', history,
    'history_has_more', exists (
      select from public.account_standing_reviews d
      where before_reviewed_at is null or (d.reviewed_at, d.report_id) < (before_reviewed_at, before_report)
      offset 100 limit 1
    ));
end;
$$;
revoke all on function public.admin_account_standing_reviews(timestamptz, uuid) from public, anon;
grant execute on function public.admin_account_standing_reviews(timestamptz, uuid) to authenticated;

-- One lock and one decision row cover the Security queue and the original
-- report-card action. A confirmed violation keeps its existing appeal path.
create function public.record_account_standing_review(report uuid, decision text, reason text, legacy_report_card boolean)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  clean text := btrim(regexp_replace(coalesce(public.clean_text(reason), ''), '\s+', ' ', 'g'));
  target public.incident_reports;
  reasons text[];
  violation_id bigint;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise insufficient_privilege using message = 'Only verified admins can decide account standing reviews.';
  end if;
  if decision is null or decision not in ('dismissed', 'confirmed') then
    raise invalid_parameter_value using message = 'Choose a valid review decision.';
  end if;
  if char_length(clean) not between 3 and 300 then
    raise invalid_parameter_value using message = 'Write a reason (3 to 300 characters).';
  end if;

  select * into target from public.incident_reports where id = report for update;
  if not found then
    raise exception 'Report not found.';
  end if;
  if exists (select from public.account_standing_reviews d where d.report_id = report) then
    raise exception 'This report has already been reviewed.';
  end if;

  reasons := public.account_standing_match_reasons(target.status, target.resolution_outcome, target.content_flags);
  if legacy_report_card then
    if target.reporter_id is null then
      raise exception 'The report has no associated account.';
    end if;
    if target.status <> 'Rejected' and not ('false_alarm' = any(reasons)) then
      raise exception 'Only a rejected report, or one resolved as a false alarm, can be confirmed as false.';
    end if;
  elsif cardinality(reasons) = 0 then
    raise exception 'This report is no longer eligible for account standing review.';
  end if;

  insert into public.account_standing_reviews (
    report_id, reporter_id, reporter_kind, reviewer_id, report_type, report_status, match_reasons,
    report_created_at, decision, reason
  ) values (
    target.id, target.reporter_id, target.reporter_kind, actor, target.report_type, target.status, reasons,
    target.created_at, decision, clean
  );

  if decision = 'confirmed' and target.reporter_id is not null then
    insert into public.account_violations (user_id, report_id, reason, created_by)
      values (target.reporter_id, target.id, clean, actor)
      returning id into violation_id;
  end if;

  insert into public.account_audit (user_id, actor_id, action, detail)
    values (target.reporter_id, actor,
      case when decision = 'confirmed' then 'violation_confirmed' else 'review_dismissed' end,
      format('%s report %s: %s', target.report_type, target.id, clean));
  return violation_id;
end;
$$;
revoke all on function public.record_account_standing_review(uuid, text, text, boolean) from public, anon, authenticated;

create function public.review_account_standing_case(report uuid, decision text, reason text)
returns void
language sql
security definer
set search_path = ''
as $$
  select public.record_account_standing_review(report, decision, reason, false)
$$;
revoke all on function public.review_account_standing_case(uuid, text, text) from public, anon;
grant execute on function public.review_account_standing_case(uuid, text, text) to authenticated;

create or replace function public.confirm_false_report(report uuid, reason text)
returns bigint
language sql
security definer
set search_path = ''
as $$
  select public.record_account_standing_review(report, 'confirmed', reason, true)
$$;

create or replace function public.revoke_violation(violation bigint, reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := btrim(regexp_replace(coalesce(public.clean_text(reason), ''), '\s+', ' ', 'g'));
  target uuid;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can revoke a violation.';
  end if;
  if char_length(clean) not between 3 and 300 then
    raise exception 'Say why the violation is revoked (3 to 300 characters).';
  end if;
  update public.account_violations
    set revoked_at = now(), revoked_by = (select auth.uid()), revoke_reason = clean
    where id = violation and revoked_at is null
    returning user_id into target;
  if target is null then
    raise exception 'Violation not found or already revoked.';
  end if;
  insert into public.account_audit (user_id, actor_id, action, detail)
    values (target, (select auth.uid()), 'violation_revoked', clean);
end;
$$;

create or replace function public.decide_appeal(appeal bigint, accept boolean, reply text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := btrim(regexp_replace(coalesce(public.clean_text(reply), ''), '\s+', ' ', 'g'));
  target public.account_appeals;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can decide an appeal.';
  end if;
  if char_length(clean) not between 3 and 500 then
    raise exception 'Write a reply to the person (3 to 500 characters).';
  end if;
  update public.account_appeals
    set status = case when accept then 'accepted' else 'declined' end,
        reply = clean, decided_by = (select auth.uid()), decided_at = now()
    where id = appeal and status = 'open'
    returning * into target;
  if target.id is null then
    raise exception 'Appeal not found or already decided.';
  end if;
  insert into public.account_audit (user_id, actor_id, action, detail)
    values (target.user_id, (select auth.uid()), case when accept then 'appeal_accepted' else 'appeal_declined' end, clean);

  if accept then
    if target.violation_id is not null then
      update public.account_violations
        set revoked_at = now(), revoked_by = (select auth.uid()), revoke_reason = left('Appeal accepted: ' || clean, 300)
        where id = target.violation_id and revoked_at is null;
      if found then
        insert into public.account_audit (user_id, actor_id, action, detail)
          values (target.user_id, (select auth.uid()), 'violation_revoked', 'Appeal accepted');
      end if;
    else
      delete from public.account_restrictions where user_id = target.user_id;
      if found then
        insert into public.account_audit (user_id, actor_id, action, detail)
          values (target.user_id, (select auth.uid()), 'restriction_lifted', 'Appeal accepted');
      end if;
    end if;
  end if;
end;
$$;

drop function public.recompute_account_restriction(uuid);

commit;
