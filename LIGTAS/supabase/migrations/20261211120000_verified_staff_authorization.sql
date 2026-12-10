begin;

-- Role claims come from the application profile and a live, non-banned Auth
-- session. Reporting restrictions on citizens still follow the existing SOS
-- and appeals rules. A suspended staff account loses its operational access.
create function public.active_account_role(account_id uuid, session_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  select p.role
  from public.profiles p
  join auth.users u on u.id = p.id
  join auth.sessions s on s.user_id = p.id and s.id = $2
  where p.id = $1
    and (u.banned_until is null or u.banned_until <= now())
    and p.role in ('admin', 'rescuer', 'citizen', 'guest')
    and not (
      p.role in ('admin', 'rescuer')
      and exists (
        select 1 from public.account_restrictions a
        where a.user_id = p.id and a.level = 'suspended'
      )
    )
$$;

revoke all on function public.active_account_role(uuid, uuid) from public, anon, authenticated, service_role;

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
    when role = 'admin' and (jwt ->> 'aal') is distinct from 'aal2' then 'admin-unverified'
    else role
  end from verified
$$;

revoke all on function public.current_user_role() from public, anon;
grant execute on function public.current_user_role() to authenticated;

alter table public.account_audit drop constraint account_audit_action_check;
alter table public.account_audit add constraint account_audit_action_check check (
  action in ('violation_confirmed', 'violation_revoked', 'restriction_set',
    'restriction_lifted', 'appeal_submitted', 'appeal_accepted', 'appeal_declined',
    'settings_changed', 'sessions_ended', 'rescuer_created', 'rescuer_deactivated',
    'security_flags_cleared', 'reports_exported')
);

create or replace function public.end_user_sessions(target_user uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  ended integer;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can sign other people out.' using errcode = '42501';
  end if;
  delete from auth.sessions where user_id = target_user;
  get diagnostics ended = row_count;
  if ended > 0 then
    insert into public.account_audit (user_id, actor_id, action, detail)
    values (target_user, (select auth.uid()), 'sessions_ended', ended::text);
  end if;
  return ended;
end;
$$;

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
  delete from auth.sessions where user_id = rescuer_id;

  insert into public.account_audit (user_id, actor_id, action)
  values (rescuer_id, (select auth.uid()), 'rescuer_deactivated');
end;
$$;

create or replace function public.clear_security_flags(flagged_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can clear security flags.' using errcode = '42501';
  end if;
  update public.security_flags
  set cleared_at = now(), cleared_by = (select auth.uid())
  where user_id = flagged_user and cleared_at is null;
  if found then
    insert into public.account_audit (user_id, actor_id, action)
    values (flagged_user, (select auth.uid()), 'security_flags_cleared');
  end if;
end;
$$;

revoke all on function public.end_user_sessions(uuid), public.deactivate_rescuer(uuid),
  public.clear_security_flags(uuid) from public, anon;
grant execute on function public.end_user_sessions(uuid), public.deactivate_rescuer(uuid),
  public.clear_security_flags(uuid) to authenticated;

-- Called only by the Edge Function after validating the requester and creating
-- the Auth account. Check the requester's session again before enabling staff
-- access and record the creation in the same transaction as the role change.
create function public.finish_rescuer_creation(new_user uuid, rescuer_name text, actor uuid, actor_session uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.active_account_role(actor, actor_session) is distinct from 'admin' then
    raise exception 'Only admins can create rescuer accounts.' using errcode = '42501';
  end if;
  if rescuer_name is null or char_length(trim(rescuer_name)) not between 2 and 80 then
    raise exception 'Enter a team or rescuer name of 2 to 80 characters.';
  end if;
  update public.profiles p
  set role = 'rescuer', display_name = trim(rescuer_name)
  where p.id = new_user and p.role = 'citizen'
    and exists (
      select 1 from auth.users u where u.id = p.id and u.created_at >= now() - interval '5 minutes'
    );
  if not found then
    raise exception 'The new account could not be enabled as a rescuer.';
  end if;
  insert into public.account_audit (user_id, actor_id, action)
  values (new_user, actor, 'rescuer_created');
end;
$$;

revoke all on function public.finish_rescuer_creation(uuid, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.finish_rescuer_creation(uuid, text, uuid, uuid) to service_role;
revoke update (role, display_name) on table public.profiles from service_role;

-- Older ownership-only policies did not check that the token's sign-in still
-- exists. Keep their individual permissions and require a live session too.
create policy "Active session required for profiles" on public.profiles
  as restrictive for all to authenticated
  using ((select public.current_user_role()) is not null)
  with check ((select public.current_user_role()) is not null);

create policy "Active session required for incident reports" on public.incident_reports
  as restrictive for all to authenticated
  using ((select public.current_user_role()) is not null)
  with check ((select public.current_user_role()) is not null);

create policy "Active session required for report events" on public.report_events
  as restrictive for select to authenticated
  using ((select public.current_user_role()) is not null);

create policy "Active session required for rescuer locations" on public.rescuer_locations
  as restrictive for all to authenticated
  using ((select public.current_user_role()) is not null)
  with check ((select public.current_user_role()) is not null);

create policy "Active non-guest session required for safety check-ins" on public.safety_checkins
  as restrictive for all to authenticated
  using ((select public.current_user_role()) in ('admin', 'admin-unverified', 'citizen', 'rescuer'))
  with check ((select public.current_user_role()) in ('admin', 'admin-unverified', 'citizen', 'rescuer'));

create policy "Active session required for app files" on storage.objects
  as restrictive for all to authenticated
  using (bucket_id not in ('report-photos', 'alert-photos', 'priority-proofs', 'avatars')
    or (select public.current_user_role()) is not null)
  with check (bucket_id not in ('report-photos', 'alert-photos', 'priority-proofs', 'avatars')
    or (select public.current_user_role()) is not null);

commit;
