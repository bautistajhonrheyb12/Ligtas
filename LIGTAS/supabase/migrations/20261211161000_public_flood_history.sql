begin;

-- Brief §17: residents and guests may see where flooding was often reported,
-- without any single report, person or exact place. Only grid squares of about
-- one kilometre with at least three verified flood reports in the last three
-- years are returned. Confirmed duplicates count once, SOS calls never count,
-- and the result describes past reports, not a forecast.
create function public.public_flood_history()
returns table (south double precision, west double precision, size double precision, reports integer, last_year integer)
language sql
stable
security definer
set search_path = ''
as $$
  select (floor(r.latitude::numeric / 0.01) * 0.01)::double precision,
    (floor(r.longitude::numeric / 0.01) * 0.01)::double precision,
    0.01::double precision,
    count(*)::integer,
    max(extract(year from r.created_at at time zone 'Asia/Manila'))::integer
  from public.incident_reports r
  where r.report_type = 'Flooding'
    and r.created_at >= now() - interval '3 years'
    and r.latitude between -90 and 90 and r.longitude between -180 and 180
    and (
      r.status = 'Verified'
      or (r.status = 'Resolved' and exists (
        select 1 from public.report_events e where e.report_id = r.id and e.action = 'Verified'
      ))
    )
    and not exists (select 1 from public.confirmed_incident_duplicates d where d.report_id = r.id)
  group by 1, 2
  having count(*) >= 3
  order by 4 desc
$$;
revoke all on function public.public_flood_history() from public;
grant execute on function public.public_flood_history() to anon, authenticated;

commit;
