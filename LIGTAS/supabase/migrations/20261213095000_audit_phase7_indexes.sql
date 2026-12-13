-- Phase 7 (AUD-52): Add non-blocking indexes for high-frequency RLS
-- subqueries, foreign keys, and operational queries identified in the audit.

begin;

create index if not exists incident_reports_photo_path_idx
  on public.incident_reports (photo_path)
  where photo_path is not null;

create index if not exists sos_messages_photo_path_idx
  on public.sos_messages (photo_path)
  where photo_path is not null;

create index if not exists report_events_action_created_idx
  on public.report_events (action, created_at desc);

create index if not exists report_events_report_action_idx
  on public.report_events (report_id, action);

create index if not exists push_subscriptions_session_idx
  on public.push_subscriptions (session_id);

create index if not exists profiles_role_idx
  on public.profiles (role);

create index if not exists alerts_created_by_created_idx
  on public.alerts (created_by, created_at desc);

create index if not exists alerts_expires_at_idx
  on public.alerts (expires_at);

create index if not exists household_evacuations_owner_started_idx
  on public.household_evacuations (owner_id, started_at desc);

create index if not exists household_evacuations_closed_idx
  on public.household_evacuations (closed_at);

create index if not exists household_evacuations_center_idx
  on public.household_evacuations (destination_center_id);

create index if not exists sos_outcome_requests_person_safe_idx
  on public.sos_outcome_requests (reviewed_at desc)
  where kind = 'person_safe' and decision = 'accepted';

create index if not exists safety_checkins_safe_updated_idx
  on public.safety_checkins (status, updated_at desc)
  where status = 'Safe';

create index if not exists families_owner_idx
  on public.families (owner_id);

create index if not exists account_violations_user_created_idx
  on public.account_violations (user_id, created_at desc);

create index if not exists account_appeals_user_created_idx
  on public.account_appeals (user_id, created_at desc);

create index if not exists sos_submission_keys_report_idx
  on public.sos_submission_keys (report_id);

commit;
