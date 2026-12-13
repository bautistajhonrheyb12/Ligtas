-- QA-04 and QA-10: keep correction photos available and validate new file references.
-- Rollback: restore the alert photo constraint and deletion policy from
-- 20261207090000_alert_photos.sql and 20261213094000_audit_phase5_alerts_storage_and_ip.sql,
-- then drop the four validate_storage_path triggers and the two helper functions below.

begin;

alter table public.alerts
  drop constraint alerts_photo_path_check,
  add constraint alerts_photo_path_check check (
    photo_path is null
    or (
      photo_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$'
      and (
        split_part(photo_path, '/', 1) = created_by::text
        or (
          alert_kind = 'correction'
          and photo_path ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$'
        )
      )
    )
  );

-- Only the admin revision RPC can set alert_kind on a client request.
-- Rescuers need the reference check to see corrections beyond their alert RLS.
create function public.is_alert_photo_in_use(photo_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when (select public.current_user_role()) = 'rescuer'
      and split_part($1, '/', 1) = (select auth.uid())::text
    then exists (
      select 1 from public.alerts a
      where a.photo_path = $1
        and (a.expires_at is null or a.expires_at > now())
    )
    else false
  end
$$;

revoke all on function public.is_alert_photo_in_use(text) from public, anon, authenticated, service_role;
grant execute on function public.is_alert_photo_in_use(text) to authenticated;

alter policy "Senders and admins can remove alert photos" on storage.objects
  using (
    bucket_id = 'alert-photos'
    and (
      public.current_user_role() = 'admin'
      or (
        public.current_user_role() = 'rescuer'
        and (storage.foldername(name))[1] = (select auth.uid())::text
        and not public.is_alert_photo_in_use(name)
      )
    )
  );

-- Validate changed references. Historical rows can still be updated or deleted
-- independently of their file path, including reporter anonymization.
create function public.validate_private_storage_path()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  path text := to_jsonb(new) ->> tg_argv[0];
begin
  if tg_op = 'UPDATE' and path is not distinct from (to_jsonb(old) ->> tg_argv[0]) then
    return new;
  end if;
  if path is not null and (
    path !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[A-Za-z0-9][A-Za-z0-9._-]*\.(jpg|jpeg|png|webp|pdf)$'
    or position('..' in path) > 0
    or (tg_argv[0] <> 'proof_path' and right(path, 4) = '.pdf')
  ) then
    raise check_violation using message = 'Invalid storage path.';
  end if;
  return new;
end;
$$;

revoke all on function public.validate_private_storage_path() from public, anon, authenticated, service_role;

create trigger validate_storage_path
  before insert or update of avatar_path on public.profiles
  for each row execute function public.validate_private_storage_path('avatar_path');

create trigger validate_storage_path
  before insert or update of photo_path on public.incident_reports
  for each row execute function public.validate_private_storage_path('photo_path');

create trigger validate_storage_path
  before insert or update of proof_path on public.priority_members
  for each row execute function public.validate_private_storage_path('proof_path');

create trigger validate_storage_path
  before insert or update of photo_path on public.sos_messages
  for each row execute function public.validate_private_storage_path('photo_path');

commit;
