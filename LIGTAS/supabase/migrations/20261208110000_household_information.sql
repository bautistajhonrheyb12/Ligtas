-- Household information (8 Dec): the people in a household, the ones who need
-- help first, and how staff use it.
--
-- 1. Household members (public.priority_members, kept so nothing that reads
--    it breaks): any member of the household, with relationship, birth date or
--    year, and what applies to them (several at once): person with disability,
--    pregnant, bedridden, limited mobility, plus assistance needs (details).
--    Infant (under 1), child (1-17) and senior citizen (60+) are worked out
--    from the age, never chosen. A proof is no longer required: residents
--    declare it themselves. Admins may still verify a proof, but that status
--    never takes anyone off a call (help is never withheld for lack of proof).
-- 2. Calls carry every declared category (priority_needs), the ones not
--    verified (priority_pending) and how many people need priority
--    (priority_people). The call order is unchanged in method (priority, then
--    the number of priority people, then other vulnerable people, then the
--    oldest); it now counts declared people, not only verified ones.
-- 3. Household location (public.households): an optional home pin and
--    landmark, so staff can see hazard exposure. Covered by the same consent.
-- 4. Staff: admins get the household list (staff_household_list), can raise or
--    lower a household with a reason that is kept (adjust_household_priority);
--    the team on a call sees that household's members (call_household).
--    Every staff look is logged (household_access_log).
--
-- Non-destructive: columns are added or relaxed, existing entries are carried
-- over (their category becomes a declared need or is worked out from age),
-- nothing is deleted. Disability and health details are sensitive personal
-- information (RA 10173): rescuers see them only for a call they are on.

-- ---------------------------------------------------------------------------
-- 1. Household members
-- ---------------------------------------------------------------------------
alter table public.priority_members
  add column if not exists relationship text,
  add column if not exists birth_date date,
  add column if not exists needs text[] not null default '{}';

alter table public.priority_members drop constraint if exists priority_members_relationship_check;
alter table public.priority_members add constraint priority_members_relationship_check
  check (relationship is null or relationship in ('self', 'spouse', 'child', 'parent', 'grandparent', 'grandchild', 'sibling', 'relative', 'other'));
alter table public.priority_members drop constraint if exists priority_members_needs_check;
alter table public.priority_members add constraint priority_members_needs_check
  check (needs <@ array['pwd', 'pregnant', 'bedridden', 'mobility']::text[]);
alter table public.priority_members drop constraint if exists priority_members_birth_date_check;
alter table public.priority_members add constraint priority_members_birth_date_check
  check (birth_date is null or birth_date >= date '1900-01-01');

-- Any household member may be listed (not only priority ones), and a proof is optional.
alter table public.priority_members alter column category drop not null;
alter table public.priority_members alter column proof_path drop not null;

comment on table public.priority_members is
  'Household members. Categories: declared (needs) and from age (infant, child, senior). Proof optional; status is verification only and never removes anyone from help.';
comment on column public.priority_members.category is
  'Kept for older app versions: one category, set by the database. Use needs and public.member_categories().';
comment on column public.priority_members.details is 'Assistance needs (wheelchair, oxygen, medicine, someone to carry them).';

-- Existing entries: a disability or pregnancy becomes a declared need; child
-- and senior come from the birth year they already have.
update public.priority_members
  set needs = array[category]
  where category in ('pwd', 'pregnant') and not (category = any (needs));

-- The categories that apply to one member now. A pregnancy counts until 60
-- days after the due date, or (with no due date) for 300 days after it was
-- last confirmed.
create or replace function public.member_categories(m public.priority_members)
returns text[]
language sql
stable
set search_path = ''
as $$
  with age as (
    select case
      when m.birth_date is not null then extract(year from age(current_date, m.birth_date))::integer
      when m.birth_year is not null then extract(year from now())::integer - m.birth_year
    end as years
  )
  select coalesce(array_agg(distinct c order by c), '{}')
  from (
    select unnest(coalesce(m.needs, '{}')) as c
    union all select 'infant' from age where years is not null and years < 1
    union all select 'child' from age where years between 1 and 17
    union all select 'senior' from age where years >= 60
  ) found
  where c <> 'pregnant'
    or (m.due_date is not null and m.due_date >= current_date - 60)
    or (m.due_date is null and coalesce(m.updated_at, m.created_at, now()) > now() - interval '300 days')
$$;

revoke all on function public.member_categories(public.priority_members) from public;
grant execute on function public.member_categories(public.priority_members) to authenticated;

grant insert (relationship, birth_date, needs) on table public.priority_members to authenticated;
grant update (relationship, birth_date, needs) on table public.priority_members to authenticated;

-- The checks, now for any household member:
--   * a name; a birth date or year not in the future; a due date (optional)
--     not long past; a proof (optional) in the owner's own folder;
--   * an older app that still sends one category: 'pwd' and 'pregnant' become
--     declared needs, 'child' and 'senior' still need a birth year that fits;
--   * any change by the owner sends a verified entry back to "not verified";
--   * an admin can only verify or decline the proof, and a decline needs a
--     reason (it never removes the person from help);
--   * at most 20 people per household.
create or replace function public.priority_members_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  this_year integer := extract(year from now())::integer;
  content_changed boolean;
  legacy text := null;
  found text[];
begin
  new.full_name := public.clean_text(new.full_name);
  new.details := nullif(public.clean_text(new.details), '');
  new.review_note := nullif(public.clean_text(new.review_note), '');
  new.needs := coalesce(new.needs, '{}');
  new.updated_at := now();

  if tg_op = 'INSERT' then
    content_changed := true;
    new.created_at := now();
    if (select count(*) from public.priority_members where user_id = new.user_id) >= 20 then
      raise exception 'A household can list up to 20 people.';
    end if;
  else
    if new.user_id is distinct from old.user_id then
      raise exception 'Household members cannot be moved to another account.';
    end if;
    content_changed := (new.category, new.full_name, new.birth_year, new.birth_date, new.due_date, new.details, new.proof_path, new.relationship, new.needs)
      is distinct from (old.category, old.full_name, old.birth_year, old.birth_date, old.due_date, old.details, old.proof_path, old.relationship, old.needs);
  end if;

  if caller is null then
    -- The service role or the SQL editor: trusted, used for corrections.
    return new;
  elsif tg_op = 'INSERT' or new.user_id = caller then
    -- The owner (also an admin's own household: nobody verifies themselves).
    if content_changed then
      new.status := 'pending';
      new.review_note := null;
      new.reviewed_by := null;
      new.reviewed_at := null;
    else
      new.status := old.status;
      new.review_note := old.review_note;
    end if;
  elsif public.current_user_role() = 'admin' then
    if content_changed then
      raise exception 'Admins can only verify or decline a proof.';
    end if;
    if new.status = 'rejected' and new.review_note is null then
      raise exception 'Give a reason so the household knows what to fix.';
    end if;
    if new.status is distinct from old.status or new.review_note is distinct from old.review_note then
      new.reviewed_by := caller;
      new.reviewed_at := now();
    end if;
    return new;
  else
    raise exception 'You cannot change this household member.';
  end if;

  if not content_changed then
    return new;
  end if;

  if new.full_name is null or char_length(new.full_name) < 2 then
    raise exception 'Enter the person''s full name.';
  end if;
  if new.birth_date is not null then
    if new.birth_date > current_date then
      raise exception 'The birth date cannot be in the future.';
    end if;
    new.birth_year := extract(year from new.birth_date)::integer;
  end if;
  if new.birth_year is not null and new.birth_year > this_year then
    raise exception 'The birth year cannot be in the future.';
  end if;

  -- An older app sends one category. Only a category it changed counts here:
  -- the one the database set before is left alone.
  if new.category is not null and (tg_op = 'INSERT' or new.category is distinct from old.category) then
    legacy := new.category;
  end if;
  if legacy = 'child' and (new.birth_year is null or this_year - new.birth_year not between 0 and 17) then
    raise exception 'A child must be under 18. Check the birth year.';
  end if;
  if legacy = 'senior' and (new.birth_year is null or this_year - new.birth_year < 60) then
    raise exception 'A senior citizen must be 60 or older. Check the birth year.';
  end if;
  if legacy in ('pwd', 'pregnant') and not (legacy = any (new.needs)) then
    new.needs := new.needs || legacy;
  end if;
  select coalesce(array_agg(distinct n order by n), '{}') into new.needs from unnest(new.needs) n;

  if 'pregnant' = any (new.needs) then
    if new.due_date is not null and new.due_date not between current_date - 30 and current_date + 300 then
      raise exception 'Check the expected due date.';
    end if;
  else
    new.due_date := null;
  end if;
  if new.proof_path is not null and split_part(new.proof_path, '/', 1) <> new.user_id::text then
    raise exception 'Upload the proof again.';
  end if;

  -- For older app versions: one category, the first that applies.
  found := public.member_categories(new);
  new.category := case
    when 'pwd' = any (found) then 'pwd'
    when 'pregnant' = any (found) then 'pregnant'
    when 'senior' = any (found) then 'senior'
    when 'child' = any (found) or 'infant' = any (found) then 'child'
  end;

  return new;
end;
$$;

revoke all on function public.priority_members_check() from public;

-- ---------------------------------------------------------------------------
-- 2. Categories on calls
-- ---------------------------------------------------------------------------
-- Every category that applies, one entry per person and category (a bedridden
-- senior appears as both). wanted_status: 'all', 'unverified' (anything not
-- verified), or a status ('verified', 'pending', 'rejected').
create or replace function public.priority_categories(target uuid, wanted_status text)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(c order by c), '{}')
  from public.priority_members m
  cross join lateral unnest(public.member_categories(m)) c
  where m.user_id = target
    and case wanted_status
      when 'all' then true
      when 'unverified' then m.status <> 'verified'
      else m.status = wanted_status
    end
$$;

revoke all on function public.priority_categories(uuid, text) from public;

-- How many people in the household need priority (at least one category).
create or replace function public.priority_people_count(target uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from public.priority_members m
  where m.user_id = target and cardinality(public.member_categories(m)) > 0
$$;

revoke all on function public.priority_people_count(uuid) from public;

alter table public.incident_reports add column if not exists priority_people integer not null default 0;
comment on column public.incident_reports.priority_people is
  'Set by the database: how many people in the household need priority (declared, verified or not).';

alter table public.incident_reports drop constraint if exists incident_reports_priority_needs_check;
alter table public.incident_reports add constraint incident_reports_priority_needs_check
  check (priority_needs <@ array['pwd', 'pregnant', 'child', 'senior', 'infant', 'bedridden', 'mobility']::text[]);
alter table public.incident_reports drop constraint if exists incident_reports_priority_pending_check;
alter table public.incident_reports add constraint incident_reports_priority_pending_check
  check (priority_pending <@ array['pwd', 'pregnant', 'child', 'senior', 'infant', 'bedridden', 'mobility']::text[]);

-- Set by the server, whatever the browser sent. priority_needs: every declared
-- category (verified or not); priority_pending: the ones not verified.
create or replace function public.incident_reports_priority_needs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.priority_needs := public.priority_categories(new.reporter_id, 'all');
  new.priority_pending := public.priority_categories(new.reporter_id, 'unverified');
  new.priority_people := public.priority_people_count(new.reporter_id);
  new.vulnerable_people := new.vulnerable_people or new.priority_people > 0;
  return new;
end;
$$;

revoke all on function public.incident_reports_priority_needs() from public;

-- Open reports follow the household's list as it changes or is verified.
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
      and status in ('Pending', 'Verified')
      and (priority_needs is distinct from everyone or priority_pending is distinct from unverified or priority_people is distinct from people);
  return null;
end;
$$;

revoke all on function public.priority_members_refresh_reports() from public;

-- Open reports sent before this change get the new counts now.
update public.incident_reports r
  set priority_needs = public.priority_categories(r.reporter_id, 'all'),
      priority_pending = public.priority_categories(r.reporter_id, 'unverified'),
      priority_people = public.priority_people_count(r.reporter_id),
      vulnerable_people = r.vulnerable_people or public.priority_people_count(r.reporter_id) > 0
  where r.status in ('Pending', 'Verified')
    and r.reporter_id is not null
    and exists (select 1 from public.priority_members m where m.user_id = r.reporter_id);

-- ---------------------------------------------------------------------------
-- 3. Household location
-- ---------------------------------------------------------------------------
create table if not exists public.households (
  owner_id uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  home_latitude double precision,
  home_longitude double precision,
  home_landmark text check (home_landmark is null or char_length(home_landmark) <= 160),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint households_pin_check check ((home_latitude is null) = (home_longitude is null))
);

comment on table public.households is
  'Optional home pin and landmark of a household (owner = the account). Owner and admins read it; the team on a call gets it through call_household().';

alter table public.households enable row level security;
revoke all on table public.households from anon, authenticated;
grant select, delete on table public.households to authenticated;
grant insert (home_latitude, home_longitude, home_landmark) on table public.households to authenticated;
grant update (home_latitude, home_longitude, home_landmark) on table public.households to authenticated;

drop policy if exists "Owners read their household" on public.households;
create policy "Owners read their household"
  on public.households for select to authenticated
  using (owner_id = (select auth.uid()));

drop policy if exists "Admins read households" on public.households;
create policy "Admins read households"
  on public.households for select to authenticated
  using (public.current_user_role() = 'admin');

drop policy if exists "Citizens add their household after consenting" on public.households;
create policy "Citizens add their household after consenting"
  on public.households for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and public.current_user_role() = 'citizen'
    and exists (select 1 from public.profiles where id = (select auth.uid()) and priority_consent_at is not null)
  );

drop policy if exists "Owners edit their household" on public.households;
create policy "Owners edit their household"
  on public.households for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

drop policy if exists "Owners remove their household" on public.households;
create policy "Owners remove their household"
  on public.households for delete to authenticated
  using (owner_id = (select auth.uid()));

create or replace function public.households_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.owner_id is distinct from old.owner_id then
    raise exception 'A household cannot be moved to another account.';
  end if;
  new.home_landmark := nullif(public.clean_text(new.home_landmark), '');
  new.updated_at := now();
  if tg_op = 'INSERT' then
    new.created_at := now();
  end if;
  if new.home_latitude is not null and not public.inside_santa_maria(new.home_latitude, new.home_longitude) then
    raise exception 'Put the home pin inside Santa Maria.';
  end if;
  return new;
end;
$$;

revoke all on function public.households_check() from public;

drop trigger if exists households_check on public.households;
create trigger households_check
  before insert or update on public.households
  for each row execute function public.households_check();

-- Withdrawing consent removes the household members and the home pin; the
-- answer becomes "No". Returns the proof files for the app to delete.
create or replace function public.clear_priority_information()
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  proofs text[];
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in first.';
  end if;
  with removed as (
    delete from public.priority_members
    where user_id = (select auth.uid())
    returning proof_path
  )
  select coalesce(array_agg(proof_path) filter (where proof_path is not null), '{}') into proofs from removed;
  delete from public.households where owner_id = (select auth.uid());
  update public.profiles
    set priority_consent_at = null,
        priority_answered_at = now()
    where id = (select auth.uid());
  return proofs;
end;
$$;

revoke all on function public.clear_priority_information() from public;
grant execute on function public.clear_priority_information() to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Staff: adjustments, the access log, the household list, a call's household
-- ---------------------------------------------------------------------------
-- Consent given before this change agreed that rescuers see only categories.
-- Until the household agrees again (give_priority_consent sets a new time),
-- the team on a call gets categories and ages, but no names, assistance
-- needs or landmark.
create or replace function public.household_terms_date()
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select timestamptz '2026-12-09 00:00:00+08'
$$;

revoke all on function public.household_terms_date() from public;
grant execute on function public.household_terms_date() to authenticated;

-- Agreeing (again): consent older than the new wording is renewed.
create or replace function public.give_priority_consent()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'citizen' then
    raise exception 'Only citizen accounts list household members.';
  end if;
  update public.profiles
    set priority_consent_at = case
      when priority_consent_at is null or priority_consent_at < public.household_terms_date() then now()
      else priority_consent_at
    end
    where id = (select auth.uid());
end;
$$;

revoke all on function public.give_priority_consent() from public;
grant execute on function public.give_priority_consent() to authenticated;

-- "Yes" needs at least one person who needs priority; "No" is fine with other
-- household members listed (a spouse, for example), but not with priority ones.
create or replace function public.answer_priority_question(has_priority boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  needing integer;
begin
  if public.current_user_role() is distinct from 'citizen' then
    raise exception 'Only citizen accounts answer the priority question.';
  end if;
  select count(*) into needing
    from public.priority_members m
    where m.user_id = (select auth.uid()) and cardinality(public.member_categories(m)) > 0;
  if has_priority and needing = 0 then
    raise exception 'Add at least one person who needs priority, or answer No.';
  end if;
  if not has_priority and needing > 0 then
    raise exception 'Remove the people who need priority first, or answer Yes.';
  end if;
  update public.profiles
    set priority_answered_at = now()
    where id = (select auth.uid());
end;
$$;

revoke all on function public.answer_priority_question(boolean) from public;
grant execute on function public.answer_priority_question(boolean) to authenticated;

create table if not exists public.household_priority_adjustments (
  id bigint generated always as identity primary key,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  level text not null check (level in ('raised', 'normal', 'lowered')),
  reason text not null check (char_length(reason) between 5 and 300),
  adjusted_by uuid references auth.users (id) on delete set null,
  adjusted_at timestamptz not null default now()
);
create index if not exists household_priority_adjustments_owner_idx on public.household_priority_adjustments (owner_id, adjusted_at desc);

comment on table public.household_priority_adjustments is
  'Every change an admin made to a household''s place on the priority list, with the reason. Kept as a record; the newest counts.';

alter table public.household_priority_adjustments enable row level security;
revoke all on table public.household_priority_adjustments from anon, authenticated;
grant select on table public.household_priority_adjustments to authenticated;
drop policy if exists "Admins read priority adjustments" on public.household_priority_adjustments;
create policy "Admins read priority adjustments"
  on public.household_priority_adjustments for select to authenticated
  using (public.current_user_role() = 'admin');

create table if not exists public.household_access_log (
  id bigint generated always as identity primary key,
  viewer_id uuid references auth.users (id) on delete set null,
  viewer_role text,
  context text not null check (context in ('admin_list', 'rescuer_call')),
  owner_id uuid references public.profiles (id) on delete cascade,
  report_id uuid references public.incident_reports (id) on delete set null,
  households integer,
  viewed_at timestamptz not null default now()
);
create index if not exists household_access_log_viewed_idx on public.household_access_log (viewed_at desc);

comment on table public.household_access_log is
  'Who looked at household information, when, and for which call. Written by staff_household_list() and call_household().';

alter table public.household_access_log enable row level security;
revoke all on table public.household_access_log from anon, authenticated;
grant select on table public.household_access_log to authenticated;
drop policy if exists "Admins read the household access log" on public.household_access_log;
create policy "Admins read the household access log"
  on public.household_access_log for select to authenticated
  using (public.current_user_role() = 'admin');

-- One member as staff see it.
create or replace function public.member_for_staff(m public.priority_members)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', m.id,
    'full_name', m.full_name,
    'relationship', m.relationship,
    'birth_year', m.birth_year,
    'birth_date', m.birth_date,
    'age', case
      when m.birth_date is not null then extract(year from age(current_date, m.birth_date))::integer
      when m.birth_year is not null then extract(year from now())::integer - m.birth_year
    end,
    'categories', to_jsonb(public.member_categories(m)),
    'due_date', m.due_date,
    'details', m.details,
    'status', m.status,
    'review_note', m.review_note,
    'has_proof', m.proof_path is not null,
    'updated_at', m.updated_at
  )
$$;

revoke all on function public.member_for_staff(public.priority_members) from public;

-- An admin raises or lowers a household on the priority list (or puts it
-- back to automatic, 'normal'), always with a reason that is kept.
create or replace function public.adjust_household_priority(household uuid, new_level text, reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  why text := public.clean_text(reason);
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only administrators can change a household''s priority.';
  end if;
  if new_level not in ('raised', 'normal', 'lowered') then
    raise exception 'Choose raise, lower or automatic.';
  end if;
  if why is null or char_length(why) < 5 then
    raise exception 'Give a reason (at least 5 characters). It is kept with the change.';
  end if;
  if not exists (select 1 from public.priority_members where user_id = household) then
    raise exception 'This household has no members listed.';
  end if;
  insert into public.household_priority_adjustments (owner_id, level, reason, adjusted_by)
    values (household, new_level, left(why, 300), (select auth.uid()));
end;
$$;

revoke all on function public.adjust_household_priority(uuid, text, text) from public;
grant execute on function public.adjust_household_priority(uuid, text, text) to authenticated;

-- The household list for admins: one row per household with members, its
-- members, counts, home pin, the newest adjustment and its open call (with who
-- is assigned). Each call is logged.
create or replace function public.staff_household_list()
returns table (
  owner_id uuid,
  display_name text,
  phone text,
  barangay text,
  home_latitude double precision,
  home_longitude double precision,
  home_landmark text,
  members jsonb,
  people integer,
  priority_people integer,
  categories text[],
  unverified integer,
  updated_at timestamptz,
  adjustment_level text,
  adjustment_reason text,
  adjusted_by_name text,
  adjusted_at timestamptz,
  open_call jsonb
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only administrators can see the household list.';
  end if;

  return query
  with owners as (
    select m.user_id, count(*)::integer as people, max(m.updated_at) as updated_at,
           jsonb_agg(public.member_for_staff(m) order by m.created_at) as members,
           count(*) filter (where cardinality(public.member_categories(m)) > 0)::integer as priority_people,
           count(*) filter (where m.status <> 'verified' and cardinality(public.member_categories(m)) > 0)::integer as unverified
    from public.priority_members m
    group by m.user_id
  )
  select o.user_id,
         p.display_name,
         p.phone,
         p.barangay,
         h.home_latitude,
         h.home_longitude,
         h.home_landmark,
         o.members,
         o.people,
         o.priority_people,
         public.priority_categories(o.user_id, 'all'),
         o.unverified,
         greatest(o.updated_at, h.updated_at),
         a.level,
         a.reason,
         ap.display_name,
         a.adjusted_at,
         c.call
  from owners o
  join public.profiles p on p.id = o.user_id
  left join public.households h on h.owner_id = o.user_id
  left join lateral (
    select x.level, x.reason, x.adjusted_by, x.adjusted_at
    from public.household_priority_adjustments x
    where x.owner_id = o.user_id
    order by x.adjusted_at desc, x.id desc
    limit 1
  ) a on true
  left join public.profiles ap on ap.id = a.adjusted_by
  left join lateral (
    select jsonb_build_object(
      'id', r.id, 'report_type', r.report_type, 'status', r.status, 'priority', r.priority,
      'response_stage', r.response_stage, 'assigned_to', r.assigned_to, 'assigned_at', r.assigned_at,
      'assigned_name', rp.display_name, 'created_at', r.created_at
    ) as call
    from public.incident_reports r
    left join public.profiles rp on rp.id = r.assigned_to
    where r.reporter_id = o.user_id and r.status in ('Pending', 'Verified')
    order by (r.report_type = 'SOS') desc, r.created_at desc
    limit 1
  ) c on true;

  insert into public.household_access_log (viewer_id, viewer_role, context, households)
    values ((select auth.uid()), 'admin', 'admin_list', (select count(distinct user_id)::integer from public.priority_members));
end;
$$;

revoke all on function public.staff_household_list() from public;
grant execute on function public.staff_household_list() to authenticated;

-- The household of a call, for the team on it (the lead or a backup team)
-- while it is open, and for admins. Each look is logged.
create or replace function public.call_household(call_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  caller_role text := public.current_user_role();
  target public.incident_reports%rowtype;
  result jsonb;
  full_view boolean;
begin
  select * into target from public.incident_reports where id = call_id;
  if not found then
    raise exception 'This call was not found.';
  end if;
  if caller_role = 'rescuer' then
    if target.status <> 'Verified' then
      raise exception 'This call is closed, so its household is no longer shown.';
    end if;
    if target.assigned_to is distinct from caller
      and not exists (select 1 from public.sos_backup_teams b where b.report_id = target.id and b.rescuer_id = caller) then
      raise exception 'Only the team on this call can see the household.';
    end if;
  elsif caller_role is distinct from 'admin' then
    raise exception 'Only the team on this call can see the household.';
  end if;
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
    'home_latitude', case when full_view then (select h.home_latitude from public.households h where h.owner_id = target.reporter_id) end,
    'home_longitude', case when full_view then (select h.home_longitude from public.households h where h.owner_id = target.reporter_id) end,
    'home_landmark', case when full_view then (select h.home_landmark from public.households h where h.owner_id = target.reporter_id) end
  ) into result
  from public.priority_members m
  where m.user_id = target.reporter_id;

  insert into public.household_access_log (viewer_id, viewer_role, context, owner_id, report_id)
    values (caller, caller_role, 'rescuer_call', target.reporter_id, target.id);
  return result;
end;
$$;

revoke all on function public.call_household(uuid) from public;
grant execute on function public.call_household(uuid) to authenticated;
