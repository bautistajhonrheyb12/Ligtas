begin;

-- Export a fixed projection in the UI's selected order. Staff can continue
-- reading authorized individual records in the dashboard.
create function public.export_incident_report_summary(report_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  rows jsonb;
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Only admins can export incident reports.' using errcode = '42501';
  end if;
  if coalesce(cardinality(report_ids), 0) not between 1 and 1000 then
    raise exception 'Filter the report list to between 1 and 1000 reports before exporting.';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'report_type', r.report_type,
    'created_at', r.created_at,
    'status', r.status,
    'priority', r.priority,
    'people_affected', r.people_affected,
    'vulnerable_people', r.vulnerable_people,
    'request_mode', case when r.report_type = 'SOS' then r.request_mode end,
    'response_stage', r.response_stage,
    'resolved_at', r.resolved_at,
    'resolution_outcome', r.resolution_outcome
  ) order by input.position), '[]'::jsonb) into rows
  from (
    select id, min(position) as position
    from unnest(report_ids) with ordinality as u(id, position)
    group by id
  ) input
  join public.incident_reports r on r.id = input.id;

  insert into public.account_audit (actor_id, action, detail)
  values ((select auth.uid()), 'reports_exported', jsonb_array_length(rows)::text);

  return rows;
end;
$$;

revoke all on function public.export_incident_report_summary(uuid[]) from public, anon;
grant execute on function public.export_incident_report_summary(uuid[]) to authenticated;

commit;
