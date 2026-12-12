-- Phase 2 Security Remediation (AUD-03, AUD-21, AUD-37, AUD-38, AUD-39):
--   1. AUD-21: Reject OAuth/id_token JWTs for staff (admin, rescuer) in current_user_role().
--   2. AUD-03: Close active-session revocation bypasses across 7 tables & 4 mutating RPCs.
--   3. AUD-37: Block self/peer admin restriction and clean up suspended rescuer assignments.
--   4. AUD-38: Complete deactivate_rescuer() cleanup and retain deactivated rescuer history
--              in is_reviewable_rescuer_action().
--   5. AUD-39: Force resolution_outcome/resolution_note NULL on INSERT and rate-limit
--              dropped security_flags flooding.
--
-- Reversible rollback:
--   1. Restore previous current_user_role(), set_account_restriction(), deactivate_rescuer(),
--      is_reviewable_rescuer_action(), incident_reports_before_insert(),
--      incident_reports_location_check(), clear_priority_information(), leave_family(),
--      accept_terms(), and remove_push_subscription().
--   2. Drop the 4 new restrictive active-session policies and restore prior restrictive
--      guest policies and INSERT policies on incident_reports.

begin;

-- ---------------------------------------------------------------------------
-- 1. AUD-21: Staff (admin / rescuer) must authenticate with password/email,
--    never Google OAuth/id_token. Citizens retain Google sign-in.
-- ---------------------------------------------------------------------------
create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  with claims as (select (select auth.jwt()) as jwt),
  verified as (
    select jwt, public.active_account_role((select auth.uid()), case
      when (jwt ->> 'session_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then (jwt ->> 'session_id')::uuid
    end) as role
    from claims
  )
  select case
    when role in ('admin', 'rescuer')
      and jsonb_typeof(jwt -> 'amr') = 'array'
      and exists (
        select 1 from jsonb_array_elements(jwt -> 'amr') m
        where (m ->> 'method') in ('oauth', 'id_token')
      ) then null
    when role = 'admin' and (jwt ->> 'aal') is distinct from 'aal2' then 'admin-unverified'
    else role
  end from verified
$$;

revoke all on function public.current_user_role() from public, anon;
grant execute on function public.current_user_role() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. AUD-03: Enforce active-session checks on remaining tables and RPCs.
-- ---------------------------------------------------------------------------
drop policy if exists "Active session required for priority members" on public.priority_members;
create policy "Active session required for priority members"
  on public.priority_members as restrictive for all to authenticated
  using ((select public.current_user_role()) is not null)
  with check ((select public.current_user_role()) is not null);

drop policy if exists "Active session required for households" on public.households;
create policy "Active session required for households"
  on public.households as restrictive for all to authenticated
  using ((select public.current_user_role()) is not null)
  with check ((select public.current_user_role()) is not null);

drop policy if exists "Active session required for emergency contacts" on public.emergency_contacts;
create policy "Active session required for emergency contacts"
  on public.emergency_contacts as restrictive for all to authenticated
  using ((select public.current_user_role()) is not null)
  with check ((select public.current_user_role()) is not null);

drop policy if exists "Active session required for SMS outbox" on public.sms_outbox;
create policy "Active session required for SMS outbox"
  on public.sms_outbox as restrictive for select to authenticated
  using ((select public.current_user_role()) is not null);

-- Replace `is distinct from 'guest'` checks (which evaluated TRUE on NULL)
-- with explicit active non-guest role checks.
drop policy if exists "Guests read the public map through public_map_data" on public.evacuation_centers;
create policy "Guests read the public map through public_map_data"
  on public.evacuation_centers as restrictive for select to authenticated
  using ((select public.current_user_role()) in ('admin', 'admin-unverified', 'citizen', 'rescuer'));

drop policy if exists "Guests read the public map through public_map_data" on public.map_points;
create policy "Guests read the public map through public_map_data"
  on public.map_points as restrictive for select to authenticated
  using ((select public.current_user_role()) in ('admin', 'admin-unverified', 'citizen', 'rescuer'));

drop policy if exists "Guests do not read the trust settings" on public.trust_settings;
create policy "Guests do not read the trust settings"
  on public.trust_settings as restrictive for select to authenticated
  using ((select public.current_user_role()) in ('admin', 'admin-unverified', 'citizen', 'rescuer'));

create or replace function public.clear_priority_information()
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  proofs text[];
begin
  if (select auth.uid()) is null or public.current_user_role() is null then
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
revoke all on function public.clear_priority_information() from public, anon;
grant execute on function public.clear_priority_information() to authenticated;

create or replace function public.leave_family()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  fam_id uuid;
begin
  if me is null or public.current_user_role() is null then
    raise exception 'Sign in first.';
  end if;
  delete from public.family_members where user_id = me returning family_id into fam_id;
  if fam_id is null then
    return;
  end if;
  if not exists (select 1 from public.family_members where family_id = fam_id) then
    delete from public.families where id = fam_id;
  else
    update public.families f
      set owner_id = (select user_id from public.family_members where family_id = fam_id order by joined_at limit 1)
      where f.id = fam_id
        and not exists (select 1 from public.family_members m where m.family_id = fam_id and m.user_id = f.owner_id);
  end if;
end;
$$;
revoke all on function public.leave_family() from public, anon;
grant execute on function public.leave_family() to authenticated;

create or replace function public.accept_terms(version text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or public.current_user_role() is null then
    raise exception 'Sign in first.';
  end if;
  if not coalesce(public.is_terms_version(version), false) or version::date > current_date + 1 then
    raise exception 'Unknown version of the Terms of Use.';
  end if;
  update public.profiles
    set terms_version = version,
        terms_accepted_at = now()
    where id = (select auth.uid());
end;
$$;
revoke all on function public.accept_terms(text) from public, anon;
grant execute on function public.accept_terms(text) to authenticated;

create or replace function public.remove_push_subscription(push_endpoint text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or public.current_user_role() is null then
    raise exception 'Sign in first.';
  end if;
  delete from public.push_subscriptions
  where endpoint = push_endpoint
    and user_id = (select auth.uid());
end;
$$;
revoke all on function public.remove_push_subscription(text) from public, anon;
grant execute on function public.remove_push_subscription(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. AUD-37: Protect admin accounts from self/peer suspension and clean up
--    rescuer assignments & active sessions on rescuer suspension.
-- ---------------------------------------------------------------------------
create or replace function public.set_account_restriction(target uuid, new_level text, new_until timestamptz, reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := btrim(regexp_replace(coalesce(public.clean_text(reason), ''), '\s+', ' ', 'g'));
  target_role text;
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

  select role into target_role from public.profiles where id = target;
  if target = (select auth.uid()) or target_role = 'admin' then
    raise exception 'Administrator accounts cannot be restricted here.';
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

  if target_role = 'rescuer' and new_level = 'suspended' then
    update public.incident_reports
      set assigned_to = null
      where assigned_to = target and status = 'Verified';
    delete from public.sos_backup_teams b where b.rescuer_id = target;
    delete from public.rescuer_locations l where l.rescuer_id = target;
    delete from public.rescuer_status s where s.rescuer_id = target;
    update public.household_evacuations
      set assigned_to = null,
          assigned_at = null,
          stage = case when stage in ('assigned', 'in_progress') then 'needs_assistance' else stage end,
          updated_at = now()
      where assigned_to = target and closed_at is null;
    delete from auth.sessions where user_id = target;
  end if;
end;
$$;
revoke all on function public.set_account_restriction(uuid, text, timestamptz, text) from public, anon;
grant execute on function public.set_account_restriction(uuid, text, timestamptz, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. AUD-38: Clean up rescuer_status and open household_evacuations on
--    deactivation, and preserve historical rescuer actions for admin review.
-- ---------------------------------------------------------------------------
create or replace function public.deactivate_rescuer(rescuer_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can deactivate rescuers.' using errcode = '42501';
  end if;

  update public.profiles set role = 'citizen' where id = rescuer_id and role = 'rescuer';
  if not found then
    raise exception 'That account is not an active rescuer.';
  end if;

  update public.incident_reports
    set assigned_to = null
    where assigned_to = rescuer_id and status = 'Verified';
  delete from public.sos_backup_teams b where b.rescuer_id = deactivate_rescuer.rescuer_id;
  delete from public.rescuer_locations l where l.rescuer_id = deactivate_rescuer.rescuer_id;
  delete from public.rescuer_status s where s.rescuer_id = deactivate_rescuer.rescuer_id;
  update public.household_evacuations
    set assigned_to = null,
        assigned_at = null,
        stage = case when stage in ('assigned', 'in_progress') then 'needs_assistance' else stage end,
        updated_at = now()
    where assigned_to = deactivate_rescuer.rescuer_id and closed_at is null;
  delete from auth.sessions where user_id = rescuer_id;

  insert into public.account_audit (user_id, actor_id, action)
  values (rescuer_id, (select auth.uid()), 'rescuer_deactivated');
end;
$$;
revoke all on function public.deactivate_rescuer(uuid) from public, anon;
grant execute on function public.deactivate_rescuer(uuid) to authenticated;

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
      and (
        p.role = 'rescuer'
        or exists (
          select 1 from public.account_audit a
          where a.user_id = p.id
            and a.action = 'rescuer_deactivated'
            and a.created_at >= e.created_at
        )
      )
      and (
        e.action in ('Unassigned', 'Backup team left')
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

-- ---------------------------------------------------------------------------
-- 5. AUD-39: Clear resolution_outcome on INSERT (trigger + RLS) and cap
--    dropped security_flags per user to stop Realtime flooding.
-- ---------------------------------------------------------------------------
create or replace function public.incident_reports_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  digits text;
begin
  if new.report_type <> 'SOS' and new.priority = 'Critical' then
    raise exception 'Only SOS reports can be marked Critical.';
  end if;

  new.created_at := now();
  new.assigned_at := null;
  new.resolved_at := null;
  new.resolution_outcome := null;
  new.resolution_note := null;

  if new.reporter_kind = 'guest' then
    new.contact_name := nullif(left(btrim(regexp_replace(coalesce(public.clean_text(new.contact_name), ''), '\s+', ' ', 'g')), 80), '');
    digits := left(regexp_replace(coalesce(new.contact_phone, ''), '[^0-9+]', '', 'g'), 24);
    new.contact_phone := coalesce(public.normalize_ph_mobile(new.contact_phone), case when char_length(digits) >= 7 then digits end);
    return new;
  end if;

  select display_name, phone
    into new.contact_name, new.contact_phone
    from public.profiles
    where id = new.reporter_id;
  return new;
end;
$$;
revoke all on function public.incident_reports_before_insert() from public, anon, authenticated, service_role;

alter policy "Citizens can submit incident reports" on public.incident_reports
  with check (
    reporter_id = (select auth.uid())
    and public.current_user_role() = 'citizen'
    and not public.current_user_suspended()
    and assigned_to is null
    and response_stage is null
    and resolution_outcome is null
    and resolution_note is null
    and (photo_path is null or photo_path like (select auth.uid())::text || '/%')
    and (
      (status in ('Pending', 'Paused') and report_type <> 'SOS')
      or (status in ('Verified', 'Paused') and report_type = 'SOS' and priority = 'Critical')
    )
  );

alter policy "Guests can send an SOS when it is turned on" on public.incident_reports
  with check (
    reporter_id = (select auth.uid())
    and public.current_user_role() = 'guest'
    and public.guest_sos_enabled()
    and report_type = 'SOS'
    and priority = 'Critical'
    and status in ('Verified', 'Pending', 'Paused')
    and assigned_to is null
    and response_stage is null
    and resolution_outcome is null
    and resolution_note is null
    and photo_path is null
  );

create or replace function public.incident_reports_location_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  headers json := nullif(current_setting('request.headers', true), '')::json;
  country text := public.request_country();
  client_ip text := nullif(trim(split_part(coalesce(headers ->> 'x-forwarded-for', ''), ',', 1)), '');
  ip_hash text := case
    when client_ip is null then null
    else encode(sha256(convert_to('ligtas:' || client_ip, 'UTF8')), 'hex')
  end;
  is_sos boolean := new.report_type = 'SOS';
  previous record;
  moved_km double precision;
  minutes double precision;
  problem_kind text;
  problem text;
begin
  new.location_flag := null;

  if new.latitude is not null then
    if not public.inside_santa_maria(new.latitude, new.longitude) then
      problem_kind := 'outside_area';
      problem := format('Location %s, %s is outside Santa Maria',
        round(new.latitude::numeric, 4), round(new.longitude::numeric, 4));
    elsif new.request_mode = 'self' and (is_sos or new.location_source = 'gps') then
      select r.latitude, r.longitude, r.created_at
        into previous
        from public.incident_reports r
        where r.reporter_id = new.reporter_id
          and r.latitude is not null
          and r.request_mode = 'self'
          and (r.report_type = 'SOS' or r.location_source = 'gps')
          and r.created_at > now() - interval '2 hours'
        order by r.created_at desc
        limit 1;

      if found then
        moved_km := public.distance_km(previous.latitude, previous.longitude, new.latitude, new.longitude);
        minutes := greatest(extract(epoch from now() - previous.created_at) / 60, 0.5);
        if moved_km > 3 and moved_km / (minutes / 60) > 150 then
          problem_kind := 'impossible_travel';
          problem := format('Moved %s km in %s min since the last GPS report',
            round(moved_km::numeric, 1), round(minutes::numeric));
        end if;
      end if;
    end if;
  end if;

  if problem_kind is null and country is not null and country not in ('PH', 'XX', 'T1') then
    problem_kind := 'foreign_network';
    problem := format('Sent from a network outside the Philippines (%s)', country);
  end if;

  if problem_kind is null then
    return new;
  end if;

  if is_sos or problem_kind = 'foreign_network' then
    new.location_flag := problem;
    insert into public.security_flags (user_id, report_id, kind, detail, ip_hash)
      values (new.reporter_id, new.id, problem_kind, problem, ip_hash);
    return new;
  end if;

  -- Rate-limit dropped-report flags per reporter so repeated invalid inserts
  -- cannot flood security_flags or admin Realtime broadcasts.
  if (
    select count(*) from public.security_flags sf
    where sf.user_id = new.reporter_id and sf.created_at > now() - interval '10 minutes'
  ) < 10 then
    insert into public.security_flags (user_id, kind, detail, ip_hash)
      values (new.reporter_id, problem_kind, problem, ip_hash);
  end if;
  return null;
end;
$$;
revoke all on function public.incident_reports_location_check() from public, anon, authenticated, service_role;

commit;
