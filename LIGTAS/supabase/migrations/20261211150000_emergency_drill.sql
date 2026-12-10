begin;

-- A drill has no foreign keys to operations or notification tables. Its
-- fixtures are deliberately contained in this table, outside the API schema.
create schema if not exists ligtas_drill;
revoke all on schema ligtas_drill from public, anon, authenticated;

create table ligtas_drill.runs (
  id uuid primary key default gen_random_uuid(),
  operator_id uuid unique not null,
  scenario text not null check (scenario in ('self', 'third_party')),
  stage integer not null default 0 check (stage between 0 and 4),
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table ligtas_drill.runs enable row level security;
revoke all on ligtas_drill.runs from public, anon, authenticated;

-- Disabled on every installation until provisioned explicitly in the isolated
-- defense database. No authenticated API caller can enable this switch.
create table ligtas_drill.configuration (
  id integer primary key check (id = 1),
  enabled boolean not null default false
);
alter table ligtas_drill.configuration enable row level security;
revoke all on ligtas_drill.configuration from public, anon, authenticated;
insert into ligtas_drill.configuration (id) values (1);

create function public.emergency_drill(
  command text default 'read',
  scenario_value text default null,
  expected_id uuid default null,
  expected_stage integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  operator uuid := (select auth.uid());
  drill ligtas_drill.runs;
begin
  if operator is null or public.current_user_role() is distinct from 'admin' then
    raise exception 'Drill controls require a verified administrator' using errcode = '42501';
  end if;
  if not exists (select 1 from ligtas_drill.configuration where id = 1 and enabled) then
    return jsonb_build_object('enabled', false);
  end if;

  case command
    when 'start' then
      if scenario_value is null or scenario_value not in ('self', 'third_party') then
        raise exception 'Unknown drill scenario' using errcode = '22023';
      end if;
      insert into ligtas_drill.runs (operator_id, scenario)
        values (operator, scenario_value)
        on conflict (operator_id) do nothing;
    when 'advance' then
      update ligtas_drill.runs
        set stage = stage + 1, updated_at = now()
        where operator_id = operator
          and id = expected_id and stage = expected_stage and stage < 4;
    when 'clear' then
      delete from ligtas_drill.runs where operator_id = operator and id = expected_id;
    when 'read' then
      null;
    else
      raise exception 'Unknown drill operation' using errcode = '22023';
  end case;

  select * into drill from ligtas_drill.runs where operator_id = operator;
  return jsonb_build_object(
    'enabled', true,
    'run', case when drill.id is not null then jsonb_build_object(
      'id', drill.id, 'scenario', drill.scenario, 'stage', drill.stage,
      'started_at', drill.started_at, 'updated_at', drill.updated_at,
      'household_size', 3, 'simulated_occupancy', case when drill.stage >= 3 then 13 else 10 end
    ) end
  );
end;
$$;
revoke all on function public.emergency_drill(text, text, uuid, integer) from public, anon;
grant execute on function public.emergency_drill(text, text, uuid, integer) to authenticated;

commit;
