-- Proactive evacuation help for priority households (remediation brief
-- section 21, audit 3.8–3.10, 8.5).
--
-- An administrator can start evacuation help for a household that has not
-- sent an SOS, assign a rescue team, and record the destination, arrival,
-- help given, outcome and remarks. Nothing is dispatched automatically: every
-- case is started and assigned by a person.
--   * household_evacuations: one open case per household; closed when the
--     household is recorded as Evacuated (with a destination) or Safe.
--   * household_evacuation_events: every change, kept as history.
--   * The assigned team reads its open cases and the household's needs and
--     ages; names and needs follow the household's agreement, as on a call.
--     The home pin, landmark and phone go to the team only when the admin
--     chose to share them for this case; each look is logged.
--   * One person tapping "I'm safe" does not change a household case.
-- Live updates: households, adjustments and cases are published so the
-- priority list refreshes when they change.
--
-- Non-destructive: two new tables, new functions, a widened log check.

begin;

create table if not exists public.household_evacuations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  stage text not null default 'needs_assistance' check (stage in (
    'not_evacuated', 'needs_assistance', 'assigned', 'in_progress', 'evacuated', 'safe', 'unknown'
  )),
  assigned_to uuid references auth.users (id) on delete set null,
  destination_center_id uuid references public.evacuation_centers (id) on delete set null,
  destination_note text check (destination_note is null or char_length(destination_note) <= 200),
  share_home boolean not null default false,
  assistance text check (assistance is null or char_length(assistance) <= 300),
  outcome text check (outcome is null or char_length(outcome) <= 300),
  remarks text check (remarks is null or char_length(remarks) <= 500),
  started_by uuid references auth.users (id) on delete set null,
  started_at timestamptz not null default now(),
  assigned_at timestamptz,
  moving_at timestamptz,
  arrived_at timestamptz,
  closed_at timestamptz,
  updated_at timestamptz not null default now()
);
create unique index if not exists household_evacuations_one_open on public.household_evacuations (owner_id) where closed_at is null;
create index if not exists household_evacuations_team_idx on public.household_evacuations (assigned_to) where closed_at is null;

create table if not exists public.household_evacuation_events (
  id bigint generated always as identity primary key,
  evacuation_id uuid not null references public.household_evacuations (id) on delete cascade,
  actor_id uuid references auth.users (id) on delete set null,
  actor_role text,
  stage text not null,
  assigned_to uuid,
  destination_center_id uuid,
  destination_note text,
  assistance text,
  outcome text,
  remarks text,
  created_at timestamptz not null default now()
);
create index if not exists household_evacuation_events_case_idx on public.household_evacuation_events (evacuation_id, id desc);

alter table public.household_evacuations enable row level security;
alter table public.household_evacuation_events enable row level security;
revoke all on table public.household_evacuations, public.household_evacuation_events from public, anon, authenticated;
grant select on table public.household_evacuations, public.household_evacuation_events to authenticated;
grant select on table public.household_evacuations, public.household_evacuation_events to service_role;

drop policy if exists "Admins, the assigned team and the household read evacuation cases" on public.household_evacuations;
create policy "Admins, the assigned team and the household read evacuation cases"
  on public.household_evacuations for select to authenticated
  using (
    (select public.current_user_role()) = 'admin'
    or ((select public.current_user_role()) = 'rescuer' and assigned_to = (select auth.uid()) and closed_at is null)
    or ((select public.current_user_role()) in ('citizen', 'admin-unverified') and owner_id = (select auth.uid()))
  );

drop policy if exists "Admins and the assigned team read evacuation history" on public.household_evacuation_events;
create policy "Admins and the assigned team read evacuation history"
  on public.household_evacuation_events for select to authenticated
  using (
    (select public.current_user_role()) = 'admin'
    or exists (
      select 1 from public.household_evacuations e
      where e.id = evacuation_id and e.closed_at is null
        and (select public.current_user_role()) = 'rescuer' and e.assigned_to = (select auth.uid())
    )
  );

-- Looks at a household from an evacuation case are logged like calls.
alter table public.household_access_log drop constraint if exists household_access_log_context_check;
alter table public.household_access_log add constraint household_access_log_context_check
  check (context in ('admin_list', 'rescuer_call', 'rescuer_evacuation'));

create or replace function public.clean_evacuation_text(value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(regexp_replace(coalesce(value, ''), '\s+', ' ', 'g')), '')
$$;
revoke all on function public.clean_evacuation_text(text) from public, anon, authenticated;

create or replace function public.request_evacuation_push(event_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.request_push('evacuation', event_id::text);
end;
$$;
revoke all on function public.request_evacuation_push(bigint) from public, anon, authenticated;

create or replace function public.start_household_evacuation(
  household_owner uuid,
  assign uuid default null,
  destination uuid default null,
  destination_text text default null,
  share_home_with_team boolean default false,
  note text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  case_id uuid;
  event_id bigint;
  clean_note text := public.clean_evacuation_text(note);
  clean_destination text := public.clean_evacuation_text(destination_text);
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only verified administrators can start evacuation help.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.priority_members m where m.user_id = household_owner)
    and not exists (select 1 from public.households h where h.owner_id = household_owner) then
    raise exception 'This household has no saved details.';
  end if;
  if exists (select 1 from public.household_evacuations e where e.owner_id = household_owner and e.closed_at is null) then
    raise exception 'This household already has open evacuation help. Update that one instead.';
  end if;
  if assign is not null and not exists (select 1 from public.profiles p where p.id = assign and p.role = 'rescuer') then
    raise exception 'Choose an active rescue team.';
  end if;
  if destination is not null and not exists (select 1 from public.evacuation_centers c where c.id = destination and c.is_open) then
    raise exception 'That evacuation center is closed or was removed. Choose another.';
  end if;
  if char_length(clean_note) > 500 or char_length(clean_destination) > 200 then
    raise exception 'Keep the notes shorter.';
  end if;

  insert into public.household_evacuations (
    owner_id, stage, assigned_to, destination_center_id, destination_note, share_home, remarks, started_by, assigned_at
  ) values (
    household_owner, case when assign is null then 'needs_assistance' else 'assigned' end, assign, destination,
    clean_destination, coalesce(share_home_with_team, false), clean_note, caller, case when assign is not null then now() end
  ) returning id into case_id;

  insert into public.household_evacuation_events (evacuation_id, actor_id, actor_role, stage, assigned_to, destination_center_id, destination_note, remarks)
  select e.id, caller, 'admin', e.stage, e.assigned_to, e.destination_center_id, e.destination_note, e.remarks
  from public.household_evacuations e where e.id = case_id
  returning id into event_id;
  perform public.request_evacuation_push(event_id);
  return case_id;
end;
$$;
revoke all on function public.start_household_evacuation(uuid, uuid, uuid, text, boolean, text) from public, anon;
grant execute on function public.start_household_evacuation(uuid, uuid, uuid, text, boolean, text) to authenticated;

-- Null leaves a value as it is. Rescuers may move their own open case
-- forward and record what happened; only admins assign, reassign or share
-- the home pin.
create or replace function public.update_household_evacuation(
  case_id uuid,
  new_stage text default null,
  assign uuid default null,
  unassign boolean default false,
  destination uuid default null,
  destination_text text default null,
  share_home_with_team boolean default null,
  assistance_text text default null,
  outcome_text text default null,
  remarks_text text default null
)
returns public.household_evacuations
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  caller_role text := public.current_user_role();
  current_case public.household_evacuations%rowtype;
  next_case public.household_evacuations%rowtype;
  event_id bigint;
begin
  if caller_role is null or caller_role not in ('admin', 'rescuer') then
    raise exception 'Only administrators and the assigned team can update evacuation help.' using errcode = '42501';
  end if;
  select * into current_case from public.household_evacuations e where e.id = case_id for update;
  if not found then
    raise exception 'This evacuation help was not found.';
  end if;
  if current_case.closed_at is not null then
    raise exception 'This evacuation help is already closed. Start a new one if the household needs help again.';
  end if;
  if caller_role = 'rescuer' then
    if current_case.assigned_to is distinct from caller then
      raise exception 'Only the team assigned to this household can update it.' using errcode = '42501';
    end if;
    if assign is not null or unassign or share_home_with_team is not null then
      raise exception 'Only an administrator can change the team or what is shared.' using errcode = '42501';
    end if;
    if new_stage is not null and new_stage not in ('in_progress', 'evacuated', 'safe', 'not_evacuated', 'unknown') then
      raise exception 'That step is set by an administrator.';
    end if;
  end if;
  if new_stage is not null and new_stage not in ('not_evacuated', 'needs_assistance', 'assigned', 'in_progress', 'evacuated', 'safe', 'unknown') then
    raise exception 'Unknown evacuation step.';
  end if;
  if assign is not null and not exists (select 1 from public.profiles p where p.id = assign and p.role = 'rescuer') then
    raise exception 'Choose an active rescue team.';
  end if;
  if destination is not null and destination is distinct from current_case.destination_center_id
    and not exists (select 1 from public.evacuation_centers c where c.id = destination and c.is_open) then
    raise exception 'That evacuation center is closed or was removed. Choose another.';
  end if;

  next_case := current_case;
  if unassign then
    next_case.assigned_to := null;
    next_case.assigned_at := null;
  elsif assign is not null and assign is distinct from current_case.assigned_to then
    next_case.assigned_to := assign;
    next_case.assigned_at := now();
  end if;
  next_case.destination_center_id := coalesce(destination, current_case.destination_center_id);
  next_case.destination_note := coalesce(public.clean_evacuation_text(destination_text), current_case.destination_note);
  next_case.share_home := coalesce(share_home_with_team, current_case.share_home);
  next_case.assistance := coalesce(public.clean_evacuation_text(assistance_text), current_case.assistance);
  next_case.outcome := coalesce(public.clean_evacuation_text(outcome_text), current_case.outcome);
  next_case.remarks := coalesce(public.clean_evacuation_text(remarks_text), current_case.remarks);
  next_case.stage := coalesce(new_stage,
    case when next_case.assigned_to is not null and current_case.stage in ('needs_assistance', 'not_evacuated', 'unknown') then 'assigned'
         when next_case.assigned_to is null and current_case.stage = 'assigned' then 'needs_assistance'
         else current_case.stage end);

  if next_case.stage in ('assigned', 'in_progress') and next_case.assigned_to is null then
    raise exception 'Assign a rescue team first.';
  end if;
  if next_case.stage = 'evacuated' and next_case.destination_center_id is null and next_case.destination_note is null then
    raise exception 'Record where the household was taken.';
  end if;
  if char_length(next_case.destination_note) > 200 or char_length(next_case.assistance) > 300
    or char_length(next_case.outcome) > 300 or char_length(next_case.remarks) > 500 then
    raise exception 'Keep the notes shorter.';
  end if;
  if next_case is not distinct from current_case then
    return current_case;
  end if;

  if next_case.stage = 'in_progress' and current_case.moving_at is null then next_case.moving_at := now(); end if;
  if next_case.stage = 'evacuated' then next_case.arrived_at := coalesce(current_case.arrived_at, now()); end if;
  if next_case.stage in ('evacuated', 'safe') then next_case.closed_at := now(); end if;
  next_case.updated_at := now();

  update public.household_evacuations e set
    stage = next_case.stage, assigned_to = next_case.assigned_to, assigned_at = next_case.assigned_at,
    destination_center_id = next_case.destination_center_id, destination_note = next_case.destination_note,
    share_home = next_case.share_home, assistance = next_case.assistance, outcome = next_case.outcome,
    remarks = next_case.remarks, moving_at = next_case.moving_at, arrived_at = next_case.arrived_at,
    closed_at = next_case.closed_at, updated_at = next_case.updated_at
  where e.id = case_id;

  insert into public.household_evacuation_events (
    evacuation_id, actor_id, actor_role, stage, assigned_to, destination_center_id, destination_note, assistance, outcome, remarks
  ) values (
    case_id, caller, caller_role, next_case.stage, next_case.assigned_to, next_case.destination_center_id,
    next_case.destination_note, public.clean_evacuation_text(assistance_text), public.clean_evacuation_text(outcome_text),
    public.clean_evacuation_text(remarks_text)
  ) returning id into event_id;
  perform public.request_evacuation_push(event_id);
  return next_case;
end;
$$;
revoke all on function public.update_household_evacuation(uuid, text, uuid, boolean, uuid, text, boolean, text, text, text) from public, anon;
grant execute on function public.update_household_evacuation(uuid, text, uuid, boolean, uuid, text, boolean, text, text, text) to authenticated;

-- What the assigned team sees for one open case.
create or replace function public.evacuation_household(case_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  caller_role text := public.current_user_role();
  target public.household_evacuations%rowtype;
  full_view boolean;
  result jsonb;
begin
  select * into target from public.household_evacuations e where e.id = case_id;
  if not found then
    raise exception 'This evacuation help was not found.';
  end if;
  if caller_role = 'rescuer' then
    if target.closed_at is not null or target.assigned_to is distinct from caller then
      raise exception 'Only the team assigned to this household can see it.' using errcode = '42501';
    end if;
  elsif caller_role is distinct from 'admin' then
    raise exception 'Only the team assigned to this household can see it.' using errcode = '42501';
  end if;
  full_view := caller_role = 'admin' or exists (
    select 1 from public.profiles p
    where p.id = target.owner_id and p.priority_consent_at >= public.household_terms_date()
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
    'barangay', (select p.barangay from public.profiles p where p.id = target.owner_id),
    'contact_name', case when caller_role = 'admin' or target.share_home then (select p.display_name from public.profiles p where p.id = target.owner_id) end,
    'phone', case when caller_role = 'admin' or target.share_home then (select p.phone from public.profiles p where p.id = target.owner_id) end,
    'home_latitude', case when caller_role = 'admin' or target.share_home then (select h.home_latitude from public.households h where h.owner_id = target.owner_id) end,
    'home_longitude', case when caller_role = 'admin' or target.share_home then (select h.home_longitude from public.households h where h.owner_id = target.owner_id) end,
    'home_landmark', case when caller_role = 'admin' or target.share_home then (select h.home_landmark from public.households h where h.owner_id = target.owner_id) end
  ) into result
  from public.priority_members m
  where m.user_id = target.owner_id;

  if caller_role = 'rescuer' then
    insert into public.household_access_log (viewer_id, viewer_role, context, owner_id)
    values (caller, caller_role, 'rescuer_evacuation', target.owner_id);
  end if;
  return result;
end;
$$;
revoke all on function public.evacuation_household(uuid) from public, anon;
grant execute on function public.evacuation_household(uuid) to authenticated;

-- Changes that should refresh the priority list without waiting for the poll.
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['households', 'household_priority_adjustments', 'household_evacuations'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;

commit;
