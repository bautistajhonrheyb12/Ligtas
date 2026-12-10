begin;

-- Automatic proximity clusters are candidate matches. Only an explicit
-- administrative determination changes which reports count in history.
create table public.confirmed_incident_duplicates (
  report_id uuid primary key references public.incident_reports (id) on delete cascade,
  canonical_report_id uuid not null references public.incident_reports (id) on delete cascade,
  confirmed_by uuid references auth.users (id) on delete set null,
  confirmed_at timestamptz not null default now(),
  check (report_id <> canonical_report_id)
);
create index confirmed_incident_duplicates_canonical_idx
  on public.confirmed_incident_duplicates (canonical_report_id);
alter table public.confirmed_incident_duplicates enable row level security;
revoke all on public.confirmed_incident_duplicates from public, anon, authenticated;

create function public.manage_incident_duplicate(target_report uuid, canonical_report uuid, command text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  result uuid;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Verified administrator required' using errcode = '42501';
  end if;
  if command = 'read' then
    select canonical_report_id into result from public.confirmed_incident_duplicates where report_id = target_report;
  elsif command = 'confirm' then
    -- Lock both endpoints in a consistent order to prevent concurrent chains.
    perform 1 from public.incident_reports where id in (target_report, canonical_report) order by id for update;
    if target_report is null or canonical_report is null or target_report = canonical_report
      or not exists (
        select 1 from public.incident_reports a
        join public.incident_reports b on b.id = canonical_report and b.report_type = a.report_type
        where a.id = target_report and a.status in ('Verified', 'Resolved')
          and b.status in ('Verified', 'Resolved')
      )
      or exists (
        select 1 from public.confirmed_incident_duplicates
        where report_id = canonical_report or canonical_report_id = target_report
      ) then
      raise exception 'Choose a verified original report of the same type' using errcode = '22023';
    end if;
    insert into public.confirmed_incident_duplicates (report_id, canonical_report_id, confirmed_by)
      values (target_report, canonical_report, (select auth.uid()))
      on conflict (report_id) do update
        set canonical_report_id = excluded.canonical_report_id, confirmed_by = excluded.confirmed_by, confirmed_at = now();
    insert into public.report_events (report_id, actor_id, action, detail)
      values (target_report, (select auth.uid()), 'Duplicate confirmed', canonical_report::text);
    result := canonical_report;
  elsif command = 'unlink' then
    perform 1 from public.incident_reports where id = target_report for update;
    delete from public.confirmed_incident_duplicates where report_id = target_report;
    if found then
      insert into public.report_events (report_id, actor_id, action)
        values (target_report, (select auth.uid()), 'Duplicate link removed');
    end if;
  else
    raise exception 'Unknown duplicate operation' using errcode = '22023';
  end if;
  return result;
end;
$$;
revoke all on function public.manage_incident_duplicate(uuid, uuid, text) from public, anon;
grant execute on function public.manage_incident_duplicate(uuid, uuid, text) to authenticated;

create function public.historical_incident_hotspots(start_date date, end_date date, report_category text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Verified administrator required' using errcode = '42501';
  end if;
  if start_date is null or end_date is null or start_date > end_date
    or start_date < date '2020-01-01' or end_date > (now() at time zone 'Asia/Manila')::date then
    raise exception 'Invalid historical period' using errcode = '22023';
  end if;

  with cells as (
    select floor(r.latitude::numeric / 0.005) * 0.005 as south,
      floor(r.longitude::numeric / 0.005) * 0.005 as west, count(*) as incidents
    from public.incident_reports r
    where r.created_at >= (start_date::timestamp at time zone 'Asia/Manila')
      and r.created_at < ((end_date + 1)::timestamp at time zone 'Asia/Manila')
      and r.latitude between -90 and 90 and r.longitude between -180 and 180
      and r.report_type in ('Flooding', 'Fire', 'Landslide', 'Vehicular accident', 'Blocked road', 'Fallen tree', 'Downed power line', 'Power outage')
      and (report_category is null or r.report_type = report_category)
      and (
        r.status = 'Verified'
        or (r.status = 'Resolved' and exists (
          select 1 from public.report_events e where e.report_id = r.id and e.action = 'Verified'
        ))
      )
      and not exists (
        select 1 from public.confirmed_incident_duplicates d
        join public.incident_reports original on original.id = d.canonical_report_id
        where d.report_id = r.id and original.report_type = r.report_type
          and (original.status = 'Verified' or (original.status = 'Resolved' and exists (
            select 1 from public.report_events e where e.report_id = original.id and e.action = 'Verified'
          )))
      )
    group by 1, 2
  )
  select jsonb_build_object(
    'total', coalesce(sum(incidents), 0),
    'cells', coalesce(jsonb_agg(to_jsonb(cells) order by incidents desc, south, west)
      filter (where incidents >= 2), '[]'::jsonb)
  ) into result from cells;
  return result;
end;
$$;
revoke all on function public.historical_incident_hotspots(date, date, text) from public, anon;
grant execute on function public.historical_incident_hotspots(date, date, text) to authenticated;

commit;
