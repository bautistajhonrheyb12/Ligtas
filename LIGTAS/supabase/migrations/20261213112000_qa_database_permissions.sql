-- QA-02, QA-09, QA-11 and QA-19: tighten the listed self-service writes.
-- Rollback: restore the altered policies and check-in grants from
-- 20261102090000_field_operations.sql and 20261123090000_profile_photos.sql.
-- Restore the four self-service functions from 20261213091000_audit_phase2_auth_and_integrity.sql
-- and the family create/join definitions from 20261119120000_family_safety.sql.

begin;

-- The claim RPC is the sole way for a rescuer to take an unassigned report.
alter policy "Rescuers can claim and progress verified reports" on public.incident_reports
  using (
    status = 'Verified'
    and assigned_to = (select auth.uid())
    and public.current_user_role() = 'rescuer'
  );

-- The check-in RPCs can still link an SOS. Direct writes keep the other columns.
revoke insert, update on public.safety_checkins from authenticated;
revoke insert (report_id), update (report_id) on public.safety_checkins from authenticated;
grant insert (user_id, status, note, latitude, longitude, updated_at),
      update (user_id, status, note, latitude, longitude, updated_at)
  on public.safety_checkins to authenticated;

alter policy "Users can update their own profile details" on public.profiles
  using (
    id = (select auth.uid())
    and (select public.current_user_role()) in ('admin', 'rescuer', 'citizen')
  )
  with check (
    id = (select auth.uid())
    and (select public.current_user_role()) in ('admin', 'rescuer', 'citizen')
  );

alter policy "People can add their own profile photo" on storage.objects
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.current_user_role()) in ('admin', 'rescuer', 'citizen')
    and not public.current_user_suspended()
    and public.recent_avatar_uploads() < 10
  );

alter policy "People can remove their own profile photo" on storage.objects
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select public.current_user_role()) <> 'admin-unverified'
  );

alter policy "Users can create their own check-in" on public.safety_checkins
  with check (
    user_id = (select auth.uid())
    and (select public.current_user_role()) in ('admin', 'rescuer', 'citizen')
  );

alter policy "Users can update their own check-in" on public.safety_checkins
  using (
    user_id = (select auth.uid())
    and (select public.current_user_role()) in ('admin', 'rescuer', 'citizen')
  )
  with check (
    user_id = (select auth.uid())
    and (select public.current_user_role()) in ('admin', 'rescuer', 'citizen')
  );

create or replace function public.clear_priority_information()
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  proofs text[];
begin
  if (select auth.uid()) is null or (public.current_user_role() <> 'admin-unverified') is not true then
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
  if me is null or (public.current_user_role() <> 'admin-unverified') is not true then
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

create or replace function public.accept_terms(version text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or (public.current_user_role() <> 'admin-unverified') is not true then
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

create or replace function public.remove_push_subscription(push_endpoint text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null or (public.current_user_role() <> 'admin-unverified') is not true then
    raise exception 'Sign in first.';
  end if;
  delete from public.push_subscriptions
  where endpoint = push_endpoint
    and user_id = (select auth.uid());
end;
$$;

create or replace function public.create_family()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.family_caller();
  new_code text;
  new_id uuid;
begin
  if public.is_account_suspended(me) then
    raise insufficient_privilege using message = 'A suspended account cannot start a family.';
  end if;
  if exists (select 1 from public.family_members where user_id = me) then
    raise exception 'You are already in a family. Leave it first to start a new one.';
  end if;
  loop
    new_code := public.make_family_code();
    insert into public.families (code, owner_id) values (new_code, me)
    on conflict (code) do nothing
    returning id into new_id;
    exit when new_id is not null;
  end loop;
  insert into public.family_members (user_id, family_id) values (me, new_id);
  return new_code;
end;
$$;

create or replace function public.join_family(join_code text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := public.family_caller();
  clean text := upper(regexp_replace(coalesce(join_code, ''), '[^A-Za-z0-9]', '', 'g'));
  fam_id uuid;
begin
  if public.is_account_suspended(me) then
    raise insufficient_privilege using message = 'A suspended account cannot join a family.';
  end if;
  if exists (select 1 from public.family_members where user_id = me) then
    raise exception 'You are already in a family. Leave it first to join another.';
  end if;
  if (
    select count(*) from public.family_join_attempts
    where user_id = me and attempted_at > now() - interval '1 hour'
  ) >= 10 then
    raise exception 'Too many tries. Wait an hour, then try again.';
  end if;
  insert into public.family_join_attempts (user_id) values (me);
  delete from public.family_join_attempts where attempted_at < now() - interval '1 day';

  select id into fam_id from public.families where code = clean;
  if fam_id is null then
    return 'not-found';
  end if;
  if (select count(*) from public.family_members where family_id = fam_id) >= 12 then
    return 'full';
  end if;
  insert into public.family_members (user_id, family_id) values (me, fam_id);
  return 'joined';
end;
$$;

commit;
