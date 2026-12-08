-- Audit fixes (8 Dec 2026): LIG-02 and LIG-06, and names for Google accounts
-- made while 20261105090000 was not yet applied to the live project.
-- Requires 20261105090000_ph_mobile_and_google.sql and
-- 20261106090000_security_hardening.sql (both must be applied first).

-- ---------------------------------------------------------------------------
-- LIG-02: rescuers can send at most 5 alerts an hour and 20 a day
-- ---------------------------------------------------------------------------
-- Every alert can reach every citizen's phone, so a misused rescuer password
-- must not be able to flood them. Admins (who sign in with an authenticator
-- app) keep only the short burst limit of 10 in 10 minutes.
create or replace function public.alerts_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.created_at := now();

  if (
    select count(*)
    from public.alerts
    where created_by = new.created_by
      and created_at > now() - interval '10 minutes'
  ) >= 10 then
    raise exception 'You have sent many alerts in the last few minutes. Please wait before sending another.';
  end if;

  if public.current_user_role() = 'rescuer' then
    if (
      select count(*)
      from public.alerts
      where created_by = new.created_by
        and created_at > now() - interval '1 hour'
    ) >= 5 then
      raise exception 'Rescuers can send at most 5 alerts an hour. Ask an administrator to send this one, or wait a little.';
    end if;
    if (
      select count(*)
      from public.alerts
      where created_by = new.created_by
        and created_at > now() - interval '24 hours'
    ) >= 20 then
      raise exception 'Rescuers can send at most 20 alerts a day. Ask an administrator to send this one.';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.alerts_before_insert() from public;

-- ---------------------------------------------------------------------------
-- LIG-06: an alert stays when the account that sent it is deleted
-- ---------------------------------------------------------------------------
-- Alerts are the record of official warnings. Removing a staff member's
-- account (instead of deactivating it) used to delete every alert they sent.
alter table public.alerts alter column created_by drop not null;
alter table public.alerts drop constraint alerts_created_by_fkey;
alter table public.alerts
  add constraint alerts_created_by_fkey
    foreign key (created_by) references auth.users (id) on delete set null;

-- ---------------------------------------------------------------------------
-- Names for Google accounts
-- ---------------------------------------------------------------------------
-- Accounts made with Google before handle_new_user read Google's full_name or
-- name were saved without a name, so rescuers saw their SOS without one. Only
-- empty names are filled; nobody's own choice is overwritten.
update public.profiles as p
set display_name = left(google.name, 80)
from (
  select u.id, coalesce(
    nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''),
    nullif(trim(u.raw_user_meta_data ->> 'name'), '')
  ) as name
  from auth.users as u
) as google
where google.id = p.id
  and p.display_name is null
  and google.name is not null;
