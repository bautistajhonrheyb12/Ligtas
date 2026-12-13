-- Phase 5 (AUD-13, AUD-19, AUD-28, AUD-29, AUD-30):
--   1. Enforce 24 h max alert expiry for rescuers in alerts_before_insert().
--   2. Preserve original.photo_path on 'correction' alert revisions.
--   3. Add server-clock end_alert(uuid) RPC for verified admins.
--   4. Prefer cf-connecting-ip over x-forwarded-for in request_ip_hash() and
--      incident_reports_location_check().
--   5. Harden storage.objects RLS: block path traversal, block suspended uploads
--      on report-photos & priority-proofs, allow unattached report photo cleanup,
--      and restrict alert-photos delete to admins or rescuers removing unlinked files.

begin;

-- ---------------------------------------------------------------------------
-- 1. AUD-13: Enforce 24 h rescuer expiry ceiling in alerts_before_insert()
-- ---------------------------------------------------------------------------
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
    if new.expires_at is null then
      new.expires_at := now() + interval '24 hours';
    elsif new.expires_at > now() + interval '24 hours 5 minutes' then
      raise exception 'Rescuers can set an alert to end at most 24 hours from now. Choose an earlier end time or ask an administrator.';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.alerts_before_insert() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. AUD-28: Preserve photo_path when issuing an alert correction
-- ---------------------------------------------------------------------------
create or replace function public.revise_local_alert(
  target_alert uuid, revision_kind text, new_title text, new_message text,
  authority text, source text, reference_url text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  original public.alerts;
  replacement public.alerts;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Verified administrator required' using errcode = '42501';
  end if;
  if revision_kind is null or revision_kind not in ('correction', 'all_clear')
    or coalesce(length(btrim(authority)), 0) < 2 or coalesce(length(btrim(source)), 0) < 2 then
    raise exception 'A valid revision type, authority and source are required' using errcode = '22023';
  end if;
  select * into original from public.alerts where id = target_alert for update;
  if not found or exists (select 1 from public.alert_revisions where original_id = target_alert) then
    raise exception 'This alert is unavailable or already superseded' using errcode = '22023';
  end if;
  if original.alert_kind = 'all_clear' and revision_kind = 'all_clear' then
    raise exception 'This is already an all-clear notice' using errcode = '22023';
  end if;

  insert into public.alerts (
    created_by, alert_type, alert_type_other, severity, title, message, location,
    target_roles, barangays, expires_at, issuing_authority, source_name, source_url,
    alert_kind, photo_path
  ) values (
    (select auth.uid()), original.alert_type, original.alert_type_other,
    case when revision_kind = 'all_clear' then 'Low' else original.severity end,
    case when revision_kind = 'all_clear' then 'All-clear: ' else 'Correction: ' end || btrim(new_title),
    btrim(new_message), original.location, original.target_roles, original.barangays,
    case when revision_kind = 'all_clear' then now() + interval '24 hours'
         when original.expires_at is null then null
         else greatest(original.expires_at, now() + interval '1 hour') end,
    btrim(authority), btrim(source), nullif(btrim(reference_url), ''), revision_kind,
    case when revision_kind = 'correction' then original.photo_path else null end
  ) returning * into replacement;
  update public.alerts set expires_at = now() where id = target_alert and (expires_at is null or expires_at > now());
  insert into public.alert_revisions (original_id, replacement_id, revised_by, original, replacement)
    values (original.id, replacement.id, (select auth.uid()), to_jsonb(original), to_jsonb(replacement));
  return replacement.id;
end;
$$;

revoke all on function public.revise_local_alert(uuid, text, text, text, text, text, text) from public, anon, service_role;
grant execute on function public.revise_local_alert(uuid, text, text, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. AUD-29: Server-clock end_alert(uuid) RPC for verified administrators
-- ---------------------------------------------------------------------------
create or replace function public.end_alert(target_alert uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Verified administrator required' using errcode = '42501';
  end if;
  update public.alerts
     set expires_at = least(coalesce(expires_at, now()), now())
   where id = target_alert;
  return found;
end;
$$;

revoke all on function public.end_alert(uuid) from public, anon, service_role;
grant execute on function public.end_alert(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. AUD-19: Prefer cf-connecting-ip over spoofable X-Forwarded-For leftmost
-- ---------------------------------------------------------------------------
create or replace function public.request_ip_hash()
returns text
language sql
stable
set search_path = ''
as $$
  select case when ip is null then null else encode(sha256(convert_to('ligtas:' || ip, 'UTF8')), 'hex') end
  from (
    select coalesce(
      nullif(trim(headers ->> 'cf-connecting-ip'), ''),
      nullif(trim(split_part(coalesce(headers ->> 'x-forwarded-for', ''), ',', 1)), '')
    ) as ip
    from (select nullif(current_setting('request.headers', true), '')::json as headers) h0
  ) h
$$;

revoke all on function public.request_ip_hash() from public, anon, authenticated, service_role;

create or replace function public.incident_reports_location_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  country text := public.request_country();
  ip_hash text := public.request_ip_hash();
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

-- ---------------------------------------------------------------------------
-- 5. AUD-30: Storage bucket RLS hardening
-- ---------------------------------------------------------------------------
drop policy if exists "Block path traversal in app buckets" on storage.objects;
create policy "Block path traversal in app buckets"
  on storage.objects
  as restrictive
  for all
  to authenticated
  using (
    bucket_id not in ('report-photos', 'alert-photos', 'priority-proofs', 'avatars')
    or (
      name !~ '(^|/)\.\.(/|$)'
      and position('\' in name) = 0
      and left(name, 1) <> '/'
      and position('//' in name) = 0
    )
  )
  with check (
    bucket_id not in ('report-photos', 'alert-photos', 'priority-proofs', 'avatars')
    or (
      name !~ '(^|/)\.\.(/|$)'
      and position('\' in name) = 0
      and left(name, 1) <> '/'
      and position('//' in name) = 0
    )
  );

drop policy if exists "Citizens can upload report photos to their own folder" on storage.objects;
create policy "Citizens can upload report photos to their own folder"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'report-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and not public.current_user_suspended()
    and public.recent_photo_uploads() < 10
  );

drop policy if exists "Citizens can upload priority proofs to their own folder" on storage.objects;
create policy "Citizens can upload priority proofs to their own folder"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'priority-proofs'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and not public.current_user_suspended()
    and public.recent_proof_uploads() < 20
  );

drop policy if exists "Owners can remove unattached report photos" on storage.objects;
create policy "Owners can remove unattached report photos"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'report-photos'
    and (select public.current_user_role()) is not null
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and not exists (select 1 from public.incident_reports r where r.photo_path = objects.name)
    and not exists (select 1 from public.sos_messages m where m.photo_path = objects.name)
  );

drop policy if exists "Senders and admins can remove alert photos" on storage.objects;
create policy "Senders and admins can remove alert photos"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'alert-photos'
    and (
      public.current_user_role() = 'admin'
      or (
        public.current_user_role() = 'rescuer'
        and (storage.foldername(name))[1] = (select auth.uid())::text
        and not exists (
          select 1 from public.alerts a
          where a.photo_path = objects.name
            and (a.expires_at is null or a.expires_at > now())
        )
      )
    )
  );

commit;
