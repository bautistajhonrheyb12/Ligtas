begin;

create table public.incident_hazard_publications (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null unique references public.incident_reports (id) on delete cascade,
  published_at timestamptz not null,
  expires_at timestamptz not null,
  check (expires_at > published_at and expires_at <= published_at + interval '24 hours')
);
alter table public.incident_hazard_publications enable row level security;
revoke all on public.incident_hazard_publications from public, anon, authenticated;

create function public.manage_incident_hazard(target_report uuid, command text)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  expiry timestamptz;
  current_report public.incident_reports;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Verified administrator required' using errcode = '42501';
  end if;
  case command
    when 'read' then
      select expires_at into expiry from public.incident_hazard_publications
        where report_id = target_report and expires_at > now();
    when 'publish' then
      select * into current_report from public.incident_reports where id = target_report for update;
      if not found or current_report.status <> 'Verified'
        or current_report.report_type not in ('Flooding', 'Blocked road', 'Fallen tree', 'Landslide', 'Fire', 'Vehicular accident', 'Downed power line')
        or current_report.latitude is null or current_report.longitude is null
        or not coalesce(public.inside_santa_maria(current_report.latitude, current_report.longitude), false) then
        raise exception 'Only verified, located public road hazards may be published' using errcode = '22023';
      end if;
      insert into public.incident_hazard_publications (report_id, published_at, expires_at)
        values (target_report, now(), now() + interval '6 hours')
        on conflict (report_id) do update set published_at = excluded.published_at, expires_at = excluded.expires_at
        returning expires_at into expiry;
      insert into public.report_events (report_id, actor_id, action)
        values (target_report, (select auth.uid()), 'Public hazard published');
    when 'withdraw' then
      -- Use the same lock order as publication and incident updates.
      perform 1 from public.incident_reports where id = target_report for update;
      delete from public.incident_hazard_publications where report_id = target_report;
      if found then
        insert into public.report_events (report_id, actor_id, action)
          values (target_report, (select auth.uid()), 'Public hazard withdrawn');
      end if;
    else
      raise exception 'Unknown publication operation' using errcode = '22023';
  end case;
  return expiry;
end;
$$;
revoke all on function public.manage_incident_hazard(uuid, text) from public, anon;
grant execute on function public.manage_incident_hazard(uuid, text) to authenticated;

create function public.remove_changed_incident_hazard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.incident_hazard_publications where report_id = new.id;
  if found then
    insert into public.report_events (report_id, actor_id, action)
      values (new.id, (select auth.uid()), 'Public hazard withdrawn');
  end if;
  return new;
end;
$$;
revoke all on function public.remove_changed_incident_hazard() from public, anon, authenticated;
create trigger remove_changed_incident_hazard
  after update of status, report_type, latitude, longitude on public.incident_reports
  for each row when (
    old.status is distinct from new.status or old.report_type is distinct from new.report_type
    or old.latitude is distinct from new.latitude or old.longitude is distinct from new.longitude
  )
  execute function public.remove_changed_incident_hazard();

create function public.public_incident_hazards()
returns table (
  id uuid, report_type text, latitude double precision, longitude double precision,
  status text, expires_at timestamptz, updated_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, r.report_type,
    (round(r.latitude::numeric / 0.002) * 0.002)::double precision,
    (round(r.longitude::numeric / 0.002) * 0.002)::double precision,
    r.status, p.expires_at, date_trunc('hour', p.published_at)
  from public.incident_hazard_publications p
  join public.incident_reports r on r.id = p.report_id
  where p.expires_at > now() and r.status = 'Verified'
    and r.report_type in ('Flooding', 'Blocked road', 'Fallen tree', 'Landslide', 'Fire', 'Vehicular accident', 'Downed power line')
    and r.latitude between -90 and 90 and r.longitude between -180 and 180
  order by p.published_at desc
$$;
revoke all on function public.public_incident_hazards() from public;
grant execute on function public.public_incident_hazards() to anon, authenticated;

commit;
