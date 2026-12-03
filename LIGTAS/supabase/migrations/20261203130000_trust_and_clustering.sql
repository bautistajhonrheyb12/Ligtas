-- Trust, device marks and clustering (round 2, part B).
--
-- An SOS is never blocked or hidden here, whatever the account's standing.
-- Only a violation an admin confirms counts: nothing is counted on its own
-- (not a cancelled SOS, an accident, an unverified report or a resolved
-- emergency). Every admin action is in the audit log and can be appealed.
--
-- 1. trust_settings: the thresholds, editable by admins
--    (default: 1 warning, 2 ordinary reports paused 7 days, 3 paused until an
--    admin reviews the account; suspension only by an admin).
-- 2. account_violations: confirmed false reports (confirm_false_report on a
--    rejected report, or one resolved as a false alarm), revocable.
-- 3. account_restrictions: the level each account is at; recomputed from the
--    active violations unless an admin set it by hand.
-- 4. account_appeals: one open appeal per person; accepting one revokes the
--    violation (or lifts the restriction).
-- 5. account_audit: every confirmation, revocation, restriction change,
--    appeal and settings change, with who and why (admins read it).
-- 6. Reports: device_id (a random code each install of the app makes; not a
--    fingerprint) and cluster_id (reports of the same incident: same kind,
--    within 300 m, last 2 hours, different people; SOS only with SOS).
--    Ordinary reports from a paused account are refused with the reason; an
--    SOS from it goes through marked 'restricted_account'; a report from a
--    phone also used by an account with confirmed violations is marked
--    'shared_device' (never refused: families share phones).
-- Requires 20261203120000_report_checks.sql.

begin;

-- ---------------------------------------------------------------------------
-- 1. Settings
-- ---------------------------------------------------------------------------
create table if not exists public.trust_settings (
  id smallint primary key default 1 check (id = 1),
  warning_at int not null default 1 check (warning_at >= 1),
  pause_at int not null default 2,
  pause_days int not null default 7 check (pause_days between 1 and 90),
  review_at int not null default 3,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  check (warning_at <= pause_at and pause_at <= review_at)
);
insert into public.trust_settings (id) values (1) on conflict do nothing;

alter table public.trust_settings enable row level security;
revoke all on table public.trust_settings from anon, authenticated;
grant select on table public.trust_settings to authenticated;
drop policy if exists "Signed-in people read the trust thresholds" on public.trust_settings;
create policy "Signed-in people read the trust thresholds"
  on public.trust_settings for select to authenticated
  using (public.current_user_role() is not null);

-- ---------------------------------------------------------------------------
-- 2–5. Violations, restrictions, appeals, audit
-- ---------------------------------------------------------------------------
create table if not exists public.account_violations (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  report_id uuid references public.incident_reports (id) on delete set null,
  reason text not null check (char_length(reason) between 3 and 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  revoke_reason text check (revoke_reason is null or char_length(revoke_reason) <= 300)
);
create unique index if not exists account_violations_one_per_report
  on public.account_violations (report_id) where report_id is not null and revoked_at is null;
create index if not exists account_violations_active_user_idx
  on public.account_violations (user_id) where revoked_at is null;

create table if not exists public.account_restrictions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  level text not null check (level in ('warning', 'reports_paused', 'review', 'suspended')),
  until timestamptz,
  reason text check (reason is null or char_length(reason) <= 300),
  -- Set by an admin by hand: not recomputed from the violations.
  manual boolean not null default false,
  set_by uuid references auth.users (id) on delete set null,
  set_at timestamptz not null default now()
);

create table if not exists public.account_appeals (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  violation_id bigint references public.account_violations (id) on delete set null,
  message text not null check (char_length(message) between 10 and 1000),
  status text not null default 'open' check (status in ('open', 'accepted', 'declined')),
  reply text check (reply is null or char_length(reply) <= 500),
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists account_appeals_one_open on public.account_appeals (user_id) where status = 'open';

create table if not exists public.account_audit (
  id bigint generated always as identity primary key,
  -- The account concerned (null for a settings change).
  user_id uuid references auth.users (id) on delete cascade,
  actor_id uuid references auth.users (id) on delete set null,
  action text not null check (action in ('violation_confirmed', 'violation_revoked', 'restriction_set', 'restriction_lifted', 'appeal_submitted', 'appeal_accepted', 'appeal_declined', 'settings_changed')),
  detail text check (detail is null or char_length(detail) <= 500),
  created_at timestamptz not null default now()
);
create index if not exists account_audit_user_idx on public.account_audit (user_id, created_at desc);

alter table public.account_violations enable row level security;
alter table public.account_restrictions enable row level security;
alter table public.account_appeals enable row level security;
alter table public.account_audit enable row level security;
revoke all on table public.account_violations, public.account_restrictions, public.account_appeals, public.account_audit from anon, authenticated;
grant select on table public.account_violations, public.account_restrictions, public.account_appeals, public.account_audit to authenticated;

drop policy if exists "People read their own violations; admins read all" on public.account_violations;
create policy "People read their own violations; admins read all"
  on public.account_violations for select to authenticated
  using ((user_id = (select auth.uid()) and public.current_user_role() is not null) or public.current_user_role() = 'admin');
drop policy if exists "People read their own restriction; admins read all" on public.account_restrictions;
create policy "People read their own restriction; admins read all"
  on public.account_restrictions for select to authenticated
  using ((user_id = (select auth.uid()) and public.current_user_role() is not null) or public.current_user_role() = 'admin');
drop policy if exists "People read their own appeals; admins read all" on public.account_appeals;
create policy "People read their own appeals; admins read all"
  on public.account_appeals for select to authenticated
  using ((user_id = (select auth.uid()) and public.current_user_role() is not null) or public.current_user_role() = 'admin');
drop policy if exists "Admins read the account audit log" on public.account_audit;
create policy "Admins read the account audit log"
  on public.account_audit for select to authenticated
  using (public.current_user_role() = 'admin');

-- ---------------------------------------------------------------------------
-- The level an account is at, from its active violations
-- ---------------------------------------------------------------------------
create or replace function public.recompute_account_restriction(target uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  settings public.trust_settings;
  current_row public.account_restrictions;
  active int;
  last_at timestamptz;
  new_level text;
  new_until timestamptz;
begin
  select * into current_row from public.account_restrictions where user_id = target;
  if found and current_row.manual then
    return;
  end if;
  select * into settings from public.trust_settings where id = 1;
  select count(*), max(created_at) into active, last_at
    from public.account_violations where user_id = target and revoked_at is null;

  if active >= settings.review_at then
    new_level := 'review';
  elsif active >= settings.pause_at then
    new_level := 'reports_paused';
    new_until := last_at + make_interval(days => settings.pause_days);
  elsif active >= settings.warning_at then
    new_level := 'warning';
  end if;

  if new_level is null then
    if current_row.user_id is not null then
      delete from public.account_restrictions where user_id = target;
      insert into public.account_audit (user_id, actor_id, action, detail)
        values (target, (select auth.uid()), 'restriction_lifted', 'No confirmed violations left');
    end if;
    return;
  end if;
  if current_row.user_id is not null and current_row.level = new_level and current_row.until is not distinct from new_until then
    return;
  end if;

  insert into public.account_restrictions (user_id, level, until, reason, manual, set_by, set_at)
    values (target, new_level, new_until, format('%s confirmed false report(s)', active), false, (select auth.uid()), now())
    on conflict (user_id) do update
      set level = excluded.level, until = excluded.until, reason = excluded.reason,
          manual = false, set_by = excluded.set_by, set_at = now();
  insert into public.account_audit (user_id, actor_id, action, detail)
    values (target, (select auth.uid()), 'restriction_set', format('%s (%s confirmed)', new_level, active));
end;
$$;
revoke all on function public.recompute_account_restriction(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Admin actions
-- ---------------------------------------------------------------------------
create or replace function public.confirm_false_report(report uuid, reason text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := btrim(regexp_replace(coalesce(public.clean_text(reason), ''), '\s+', ' ', 'g'));
  target public.incident_reports;
  new_id bigint;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can confirm a false report.';
  end if;
  if char_length(clean) < 3 or char_length(clean) > 300 then
    raise exception 'Say why this report was false (3 to 300 characters).';
  end if;
  select * into target from public.incident_reports where id = report;
  if not found or target.reporter_id is null then
    raise exception 'Report not found.';
  end if;
  if not (target.status = 'Rejected' or (target.status = 'Resolved' and target.resolution_outcome = 'False alarm')) then
    raise exception 'Only a rejected report, or one resolved as a false alarm, can be confirmed as false.';
  end if;
  if exists (select 1 from public.account_violations v where v.report_id = report and v.revoked_at is null) then
    raise exception 'This report is already confirmed as false.';
  end if;

  insert into public.account_violations (user_id, report_id, reason, created_by)
    values (target.reporter_id, report, clean, (select auth.uid()))
    returning id into new_id;
  insert into public.account_audit (user_id, actor_id, action, detail)
    values (target.reporter_id, (select auth.uid()), 'violation_confirmed', format('%s report: %s', target.report_type, clean));
  perform public.recompute_account_restriction(target.reporter_id);
  return new_id;
end;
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
  if char_length(clean) < 3 or char_length(clean) > 300 then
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
  perform public.recompute_account_restriction(target);
end;
$$;

create or replace function public.set_account_restriction(target uuid, new_level text, new_until timestamptz, reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := btrim(regexp_replace(coalesce(public.clean_text(reason), ''), '\s+', ' ', 'g'));
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can change an account''s restriction.';
  end if;
  if new_level not in ('none', 'warning', 'reports_paused', 'review', 'suspended') then
    raise exception 'Unknown restriction level.';
  end if;
  if char_length(clean) < 3 or char_length(clean) > 300 then
    raise exception 'Say why (3 to 300 characters).';
  end if;
  if new_level = 'reports_paused' and (new_until is null or new_until <= now()) then
    raise exception 'A pause needs an end date in the future.';
  end if;

  if new_level = 'none' then
    delete from public.account_restrictions where user_id = target;
    insert into public.account_audit (user_id, actor_id, action, detail)
      values (target, (select auth.uid()), 'restriction_lifted', clean);
    return;
  end if;
  insert into public.account_restrictions (user_id, level, until, reason, manual, set_by, set_at)
    values (target, new_level, case when new_level = 'reports_paused' then new_until end, clean, true, (select auth.uid()), now())
    on conflict (user_id) do update
      set level = excluded.level, until = excluded.until, reason = excluded.reason,
          manual = true, set_by = excluded.set_by, set_at = now();
  insert into public.account_audit (user_id, actor_id, action, detail)
    values (target, (select auth.uid()), 'restriction_set', format('%s by hand: %s', new_level, clean));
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
  if char_length(clean) < 3 or char_length(clean) > 500 then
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
      insert into public.account_audit (user_id, actor_id, action, detail)
        values (target.user_id, (select auth.uid()), 'violation_revoked', 'Appeal accepted');
      perform public.recompute_account_restriction(target.user_id);
    else
      delete from public.account_restrictions where user_id = target.user_id;
      insert into public.account_audit (user_id, actor_id, action, detail)
        values (target.user_id, (select auth.uid()), 'restriction_lifted', 'Appeal accepted');
    end if;
  end if;
end;
$$;

create or replace function public.update_trust_settings(warning_at int, pause_at int, pause_days int, review_at int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can change the thresholds.';
  end if;
  update public.trust_settings s
    set warning_at = update_trust_settings.warning_at, pause_at = update_trust_settings.pause_at,
        pause_days = update_trust_settings.pause_days, review_at = update_trust_settings.review_at,
        updated_at = now(), updated_by = (select auth.uid())
    where s.id = 1;
  insert into public.account_audit (user_id, actor_id, action, detail)
    values (null, (select auth.uid()), 'settings_changed',
      format('warning at %s, pause at %s for %s days, review at %s', warning_at, pause_at, pause_days, review_at));
end;
$$;

-- ---------------------------------------------------------------------------
-- The person's appeal
-- ---------------------------------------------------------------------------
create or replace function public.submit_appeal(message text, violation bigint default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  clean text := btrim(regexp_replace(coalesce(public.clean_text(message), ''), '\s+', ' ', 'g'));
  new_id bigint;
begin
  if caller is null or public.current_user_role() is null then
    raise exception 'Sign in to appeal.';
  end if;
  if char_length(clean) < 10 or char_length(clean) > 1000 then
    raise exception 'Explain your appeal in 10 to 1000 characters.';
  end if;
  if violation is not null then
    if not exists (select 1 from public.account_violations v where v.id = violation and v.user_id = caller and v.revoked_at is null) then
      raise exception 'There is no such violation on your account.';
    end if;
  elsif not exists (select 1 from public.account_restrictions r where r.user_id = caller) then
    raise exception 'Your account has nothing to appeal.';
  end if;
  if exists (select 1 from public.account_appeals a where a.user_id = caller and a.status = 'open') then
    raise exception 'You already have an appeal waiting for an administrator.';
  end if;

  insert into public.account_appeals (user_id, violation_id, message)
    values (caller, violation, clean)
    returning id into new_id;
  insert into public.account_audit (user_id, actor_id, action, detail)
    values (caller, caller, 'appeal_submitted', left(clean, 500));
  return new_id;
end;
$$;

revoke all on function public.confirm_false_report(uuid, text), public.revoke_violation(bigint, text),
  public.set_account_restriction(uuid, text, timestamptz, text), public.decide_appeal(bigint, boolean, text),
  public.update_trust_settings(int, int, int, int), public.submit_appeal(text, bigint) from public, anon;
grant execute on function public.confirm_false_report(uuid, text), public.revoke_violation(bigint, text),
  public.set_account_restriction(uuid, text, timestamptz, text), public.decide_appeal(bigint, boolean, text),
  public.update_trust_settings(int, int, int, int), public.submit_appeal(text, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Reports: device code, clustering, standing
-- ---------------------------------------------------------------------------
alter table public.incident_reports
  add column if not exists device_id uuid,
  add column if not exists cluster_id uuid;
create index if not exists incident_reports_device_idx on public.incident_reports (device_id) where device_id is not null;
create index if not exists incident_reports_created_idx on public.incident_reports (created_at desc);

comment on column public.incident_reports.device_id is
  'A random code the app makes once per install and keeps on the phone (not a fingerprint).';
comment on column public.incident_reports.cluster_id is
  'Set by the database: the first report of the same incident (same kind, within 300 m, last 2 hours, another person).';

-- Ordinary reports from a paused account are refused with the reason. An SOS
-- is never refused. Inserts made by the server itself (no signed-in person)
-- are not checked.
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
    raise exception 'Your ordinary reports are paused until % after confirmed false reports. You can still send an SOS. To appeal, open Profile, then Account standing. In an emergency, call MDRRMO Rescue at 0923 022 6973.',
      to_char(standing.until at time zone 'Asia/Manila', 'Mon DD');
  end if;
  if standing.level in ('review', 'suspended') then
    raise exception 'Your ordinary reports are paused until an administrator reviews your account, after confirmed false reports. You can still send an SOS. To appeal, open Profile, then Account standing. In an emergency, call MDRRMO Rescue at 0923 022 6973.';
  end if;
  return new;
end;
$$;
revoke all on function public.incident_reports_account_standing() from public;
drop trigger if exists incident_reports_account_standing on public.incident_reports;
create trigger incident_reports_account_standing
  before insert on public.incident_reports
  for each row execute function public.incident_reports_account_standing();

-- The same incident: on insert, the nearest open report of the same kind
-- (SOS only with SOS) within 300 m from the last 2 hours by someone else.
-- device_id and cluster_id never change afterwards.
create or replace function public.incident_reports_cluster()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    new.device_id := old.device_id;
    new.cluster_id := old.cluster_id;
    return new;
  end if;
  new.cluster_id := null;
  if new.latitude is null or new.longitude is null then
    return new;
  end if;
  select coalesce(r.cluster_id, r.id)
    into new.cluster_id
    from public.incident_reports r
    where r.latitude is not null
      and r.status in ('Pending', 'Verified')
      and r.created_at > now() - interval '2 hours'
      and r.reporter_id is distinct from new.reporter_id
      and ((new.report_type = 'SOS' and r.report_type = 'SOS') or (new.report_type <> 'SOS' and r.report_type = new.report_type))
      and public.distance_km(r.latitude, r.longitude, new.latitude, new.longitude) <= 0.3
    order by public.distance_km(r.latitude, r.longitude, new.latitude, new.longitude)
    limit 1;
  return new;
end;
$$;
revoke all on function public.incident_reports_cluster() from public;
drop trigger if exists incident_reports_cluster on public.incident_reports;
create trigger incident_reports_cluster
  before insert or update on public.incident_reports
  for each row execute function public.incident_reports_cluster();

-- Marks for staff, after the message checks (triggers of a kind run in name
-- order, and incident_reports_content_check sets content_flags afresh).
create or replace function public.incident_reports_standing_marks()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.account_violations v where v.user_id = new.reporter_id and v.revoked_at is null) then
    new.content_flags := new.content_flags || 'restricted_account'::text;
  end if;
  if new.device_id is not null and exists (
    select 1
    from public.incident_reports r
    join public.account_violations v on v.user_id = r.reporter_id and v.revoked_at is null
    where r.device_id = new.device_id
      and r.reporter_id is distinct from new.reporter_id
  ) then
    new.content_flags := new.content_flags || 'shared_device'::text;
  end if;
  return new;
end;
$$;
revoke all on function public.incident_reports_standing_marks() from public;
drop trigger if exists incident_reports_standing_marks on public.incident_reports;
create trigger incident_reports_standing_marks
  before insert on public.incident_reports
  for each row execute function public.incident_reports_standing_marks();

-- Admins see appeals and restrictions change live.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'account_appeals') then
      alter publication supabase_realtime add table public.account_appeals;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'account_restrictions') then
      alter publication supabase_realtime add table public.account_restrictions;
    end if;
  end if;
end;
$$;

commit;
