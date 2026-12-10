-- Marked safe list (design: docs/superpowers/specs/2026-12-11-marked-safe-list-design.md).
--
-- During a disaster, teams should not spend time on people who are already safe.
--   * admin_safe_checkins(): admins (with two-step sign-in) see who marked
--     themselves safe in the last 3 days (name, barangay, time, whether their own
--     SOS is still open), and people from an SOS sent for someone else whose
--     "the person is safe" was accepted by a team or admin. No locations or phones.
--   * safe_checkin_counts(): rescuers and admins see how many per barangay, no names.
--   * A team on an open household evacuation case may read that household
--     account holder's check-in, only one made after the case started, so an
--     old "I'm safe" never makes someone look safe now.
-- Rescuers still cannot look up residents outside their own calls and cases.
-- Non-destructive: two functions, one helper, one added read rule.

begin;

create function public.admin_safe_checkins()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if public.current_user_role() is distinct from 'admin' then
    raise exception 'Verified administrator required' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'kind', e.kind, 'id', e.id, 'name', e.name, 'barangay', e.barangay, 'at', e.at, 'open_sos', e.open_sos
      ) order by e.at desc, e.id)
    from (
      select 'resident'::text as kind, c.user_id as id, nullif(btrim(p.display_name), '') as name,
        nullif(btrim(p.barangay), '') as barangay, c.updated_at as at,
        exists (
          select 1 from public.incident_reports r
          where r.reporter_id = c.user_id and r.report_type = 'SOS'
            and r.status in ('Pending', 'Verified') and r.request_mode = 'self'
        ) as open_sos
      from public.safety_checkins c
      join public.profiles p on p.id = c.user_id
      where c.status = 'Safe' and c.updated_at > now() - interval '3 days' and p.role = 'citizen'
      union all
      -- The person in an SOS sent for them has no account: the name typed in the
      -- SOS, and no barangay (LIGTAS has no boundaries to work it out from a pin).
      select 'third_party', r.id, nullif(btrim(r.victim_name), ''), null, q.reviewed_at, false
      from public.sos_outcome_requests q
      join public.incident_reports r on r.id = q.report_id
      where q.kind = 'person_safe' and q.decision = 'accepted' and q.reviewed_at > now() - interval '3 days'
    ) e
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.admin_safe_checkins() from public, anon;
grant execute on function public.admin_safe_checkins() to authenticated;

create function public.safe_checkin_counts()
returns table (barangay text, people integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(public.current_user_role(), '') not in ('admin', 'rescuer') then
    raise exception 'Rescue staff only' using errcode = '42501';
  end if;
  return query
    select s.place, count(*)::integer
    from (
      select nullif(btrim(p.barangay), '') as place
      from public.safety_checkins c
      join public.profiles p on p.id = c.user_id
      where c.status = 'Safe' and c.updated_at > now() - interval '3 days' and p.role = 'citizen'
      union all
      select null::text
      from public.sos_outcome_requests q
      where q.kind = 'person_safe' and q.decision = 'accepted' and q.reviewed_at > now() - interval '3 days'
    ) s
    group by s.place
    order by count(*) desc, s.place nulls last;
end;
$$;
revoke all on function public.safe_checkin_counts() from public, anon;
grant execute on function public.safe_checkin_counts() to authenticated;

-- The team on an open evacuation case sees the household account holder's
-- check-in, if it was made after the case started.
create function public.evacuation_team_sees_checkin(person uuid, checked_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select public.current_user_role()) = 'rescuer' and exists (
    select 1 from public.household_evacuations e
    where e.owner_id = person and e.closed_at is null
      and e.assigned_to = (select auth.uid()) and checked_at >= e.started_at
  )
$$;
revoke all on function public.evacuation_team_sees_checkin(uuid, timestamptz) from public, anon;
grant execute on function public.evacuation_team_sees_checkin(uuid, timestamptz) to authenticated;

create policy "Evacuation teams read the household's check-in since the case started"
  on public.safety_checkins for select to authenticated
  using (public.evacuation_team_sees_checkin(user_id, updated_at));

commit;
