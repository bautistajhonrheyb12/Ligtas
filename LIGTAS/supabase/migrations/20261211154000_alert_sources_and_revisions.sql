begin;

alter table public.alerts
  add column issuing_authority text check (length(btrim(issuing_authority)) between 2 and 120),
  add column source_name text check (length(btrim(source_name)) between 2 and 120),
  add column source_url text check (length(source_url) <= 500 and source_url ~ '^https://[^[:space:]]+$'),
  add column alert_kind text not null default 'advisory' check (alert_kind in ('advisory', 'correction', 'all_clear'));

revoke insert on public.alerts from authenticated;
grant insert (created_by, alert_type, alert_type_other, severity, title, message, location, target_roles,
  barangays, expires_at, photo_path, issuing_authority, source_name, source_url) on public.alerts to authenticated;

create function public.alert_barangay_key(name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case key when 'santotomas' then 'tabingbakod' when 'stotomas' then 'tabingbakod' else key end
  from (select regexp_replace(lower(coalesce(name, '')), '[^a-z]', '', 'g') as key) s
$$;
revoke all on function public.alert_barangay_key(text) from public, anon;
grant execute on function public.alert_barangay_key(text) to authenticated;

create function public.validate_alert_barangays()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from unnest(new.barangays) b(name)
    where public.alert_barangay_key(b.name) not in (
      'bagbaguin','balasing','buenavista','bulac','camangyanan','catmon','caypombo','caysio',
      'guyong','lalakhan','magasawangsapa','mahabangparang','manggahan','parada','poblacion',
      'pulongbuhangin','sangabriel','sanjosepatag','sanvicente','santaclara','santacruz',
      'silangan','tabingbakod','tumana'
    )
  ) then
    raise exception 'Choose barangays from the Santa Maria inventory' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.validate_alert_barangays() from public, anon, authenticated;
create trigger validate_alert_barangays before insert on public.alerts
  for each row execute function public.validate_alert_barangays();

create function public.is_alert_recipient(barangays text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(cardinality(barangays), 0) = 0 or exists (
    select 1 from public.profiles p, unnest(barangays) b(name)
    where p.id = (select auth.uid()) and public.alert_barangay_key(p.barangay) <> ''
      and public.alert_barangay_key(p.barangay) = public.alert_barangay_key(b.name)
  )
$$;
revoke all on function public.is_alert_recipient(text[]) from public, anon;
grant execute on function public.is_alert_recipient(text[]) to authenticated;

drop policy "Admins read every alert; others read alerts for their role or that they created" on public.alerts;
create policy "Authorized alert recipients and staff" on public.alerts for select to authenticated
  using (
    (select public.current_user_role()) = 'admin'
    or ((select public.current_user_role()) = 'rescuer'
        and ('rescuer' = any(target_roles) or created_by = (select auth.uid())))
    or ((select public.current_user_role()) = 'citizen' and 'citizen' = any(target_roles)
        and public.is_alert_recipient(barangays))
  );

-- Guest map audiences have no verified barangay. Keep the existing points and
-- center payload while publishing only municipality-wide citizen advisories.
alter function public.public_map_data() rename to public_map_data_snapshot;
revoke all on function public.public_map_data_snapshot() from public, anon, authenticated;
create function public.public_map_data()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_set(public.public_map_data_snapshot(), '{alerts}', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', a.id, 'alert_type', a.alert_type, 'alert_type_other', a.alert_type_other, 'severity', a.severity,
      'title', a.title, 'message', a.message, 'location', a.location, 'target_roles', a.target_roles,
      'created_at', a.created_at, 'expires_at', a.expires_at, 'alert_kind', a.alert_kind,
      'issuing_authority', a.issuing_authority, 'source_name', a.source_name, 'source_url', a.source_url
    ) order by a.created_at desc)
    from (
      select * from public.alerts
      where 'citizen' = any(target_roles) and coalesce(cardinality(barangays), 0) = 0
        and (expires_at is null or expires_at > now())
      order by created_at desc limit 50
    ) a
  ), '[]'::jsonb))
$$;
revoke all on function public.public_map_data() from public;
grant execute on function public.public_map_data() to anon, authenticated;

create table public.alert_revisions (
  original_id uuid primary key,
  replacement_id uuid unique not null,
  revised_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  original jsonb not null,
  replacement jsonb not null
);
alter table public.alert_revisions enable row level security;
revoke all on public.alert_revisions from public, anon, authenticated;
grant select on public.alert_revisions to authenticated;
create policy "Verified admins read alert history" on public.alert_revisions for select to authenticated
  using ((select public.current_user_role()) = 'admin');

create function public.revise_local_alert(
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
    target_roles, barangays, expires_at, issuing_authority, source_name, source_url, alert_kind
  ) values (
    (select auth.uid()), original.alert_type, original.alert_type_other,
    case when revision_kind = 'all_clear' then 'Low' else original.severity end,
    case when revision_kind = 'all_clear' then 'All-clear: ' else 'Correction: ' end || btrim(new_title),
    btrim(new_message), original.location, original.target_roles, original.barangays,
    case when revision_kind = 'all_clear' then now() + interval '24 hours'
         when original.expires_at is null then null
         else greatest(original.expires_at, now() + interval '1 hour') end,
    btrim(authority), btrim(source), nullif(btrim(reference_url), ''), revision_kind
  ) returning * into replacement;
  update public.alerts set expires_at = now() where id = target_alert and (expires_at is null or expires_at > now());
  insert into public.alert_revisions (original_id, replacement_id, revised_by, original, replacement)
    values (original.id, replacement.id, (select auth.uid()), to_jsonb(original), to_jsonb(replacement));
  return replacement.id;
end;
$$;
revoke all on function public.revise_local_alert(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.revise_local_alert(uuid, text, text, text, text, text, text) to authenticated;

-- Normalize the same inventory aliases as the table policy before selecting
-- citizen notification recipients.
create or replace function public.push_subscribers(
  target_roles text[] default '{}', target_users uuid[] default '{}',
  target_barangays text[] default null, skip_user uuid default null
)
returns table (sub_id uuid, sub_user uuid, sub_role text, endpoint text, p256dh text, auth_secret text, language text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, s.user_id, p.role, s.endpoint, s.p256dh, s.auth_secret, s.language
  from public.push_subscriptions s
  join public.profiles p on p.id = s.user_id
  where exists (select 1 from auth.sessions x where x.id = s.session_id and x.user_id = s.user_id)
    and (skip_user is null or s.user_id <> skip_user)
    and (
      s.user_id = any (coalesce(target_users, '{}'))
      or (p.role = any (coalesce(target_roles, '{}')) and (
        p.role <> 'citizen' or coalesce(cardinality(target_barangays), 0) = 0 or (
          public.alert_barangay_key(p.barangay) <> '' and public.alert_barangay_key(p.barangay) in (
            select public.alert_barangay_key(b.name) from unnest(target_barangays) b(name)
          )
        )
      ))
    )
$$;
revoke all on function public.push_subscribers(text[], uuid[], text[], uuid) from public, anon, authenticated;
grant execute on function public.push_subscribers(text[], uuid[], text[], uuid) to service_role;

commit;
