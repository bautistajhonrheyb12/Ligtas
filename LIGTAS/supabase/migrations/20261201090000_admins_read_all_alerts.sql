-- Admins can see every alert, so they can end or delete any of them.
--
-- Rescuers may send alerts only to citizens and rescuers. The read rule let an
-- admin see an alert only when it was sent to admins or when that admin wrote
-- it, so an alert a rescuer sent never showed on the admin screen. Ending or
-- deleting it changed nothing, without an error: Postgres applies the read
-- rule to updates and deletes as well. Example: the "road blocked" flood
-- alert for Catmon of 13 November 2026, still active with no end time.
--
-- Only the read rule changes: a verified admin (two-step code entered; see
-- current_user_role in 20261104090000_admin_two_step.sql) now reads every
-- alert. Who may end or delete alerts is unchanged (verified admins only),
-- what admins may change is unchanged (only expires_at), and citizens,
-- rescuers and admins without the code read exactly what they did before.

drop policy "Users can read alerts for their role or alerts they created" on public.alerts;

create policy "Admins read every alert; others read alerts for their role or that they created"
  on public.alerts
  for select
  to authenticated
  using (
    public.current_user_role() = 'admin'
    or public.current_user_role() = any (target_roles)
    or (
      created_by = (select auth.uid())
      and public.current_user_role() in ('admin', 'rescuer')
    )
  );
