-- Phase 1 Critical Security Remediation (AUD-01):
-- Harden EXECUTE privileges on SECURITY DEFINER functions and triggers where
-- earlier migrations only executed REVOKE ... FROM PUBLIC. Under Supabase's
-- standard ALTER DEFAULT PRIVILEGES (... GRANT ALL ON FUNCTIONS TO anon,
-- authenticated, service_role), direct EXECUTE grants to anon and authenticated
-- remain intact unless explicitly revoked.
--
-- Reversible rollback:
--   1. Re-grant EXECUTE on the listed functions to the prior defaults if needed
--      (not recommended for internal functions/triggers), or
--   2. Restore public.sms_queue(text, uuid, uuid, uuid, text, text, text, text,
--      public.sms_settings) to read from the passed settings argument.

begin;

-- 1. Defense-in-depth for public.sms_queue: preserve the 9-parameter signature
--    for callers while reading authoritative mode and rate caps from
--    public.sms_settings (id = 1) rather than trusting the supplied composite.
create or replace function public.sms_queue(
  key text, report uuid, owner uuid, contact uuid, recipient text,
  recipient_kind text, kind text, body text, settings public.sms_settings
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  actual_settings public.sms_settings;
  limit_reason text;
  added integer;
begin
  select * into actual_settings from public.sms_settings where id = 1;
  if actual_settings.id is null or actual_settings.mode not in ('mock', 'live') then
    return false;
  end if;
  if (select count(*) from public.sms_outbox o where o.report_id = report) >= actual_settings.per_report_cap then
    limit_reason := 'Not sent: the limit of texts for one SOS was reached.';
  elsif owner is not null and (select count(*) from public.sms_outbox o where o.owner_id = owner and o.created_at > now() - interval '1 day') >= actual_settings.per_owner_daily_cap then
    limit_reason := 'Not sent: the daily limit of texts for this person was reached.';
  elsif (select count(*) from public.sms_outbox o where o.created_at > now() - interval '1 day' and o.status <> 'failed') >= actual_settings.daily_cap then
    limit_reason := 'Not sent: the daily SMS limit was reached.';
  elsif (select count(*) from public.sms_outbox o where o.created_at > now() - interval '30 days' and o.status <> 'failed') >= actual_settings.monthly_cap then
    limit_reason := 'Not sent: the monthly SMS limit was reached.';
  end if;

  insert into public.sms_outbox (idempotency_key, report_id, owner_id, contact_id, recipient, recipient_kind, kind, body, mode, status, last_error)
  values (key, report, owner, contact, recipient, recipient_kind, kind, left(body, 320), actual_settings.mode,
    case when limit_reason is null then 'queued' else 'failed' end, limit_reason)
  on conflict (idempotency_key) do nothing;
  get diagnostics added = row_count;
  return added > 0 and limit_reason is null;
end;
$$;

-- 2. Revoke EXECUTE from all API/non-superuser roles on internal-only
--    SECURITY DEFINER helpers.
revoke all on function
  public.sms_queue(text, uuid, uuid, uuid, text, text, text, text, public.sms_settings),
  public.priority_categories(uuid, text),
  public.priority_people_count(uuid),
  public.family_caller()
from public, anon, authenticated, service_role;

-- 3. Revoke public/anon/authenticated EXECUTE on Edge-Function-only
--    SECURITY DEFINER functions while preserving service_role.
revoke all on function
  public.push_claim(text),
  public.family_of(uuid)
from public, anon, authenticated;
grant execute on function
  public.push_claim(text),
  public.family_of(uuid)
to service_role;

-- 4. Revoke EXECUTE on all SECURITY DEFINER trigger functions (PostgreSQL
--    invokes triggers without requiring caller EXECUTE privilege).
revoke all on function
  public.alerts_before_insert(),
  public.alerts_request_push(),
  public.emergency_contacts_clean(),
  public.guard_sos_insert(),
  public.handle_new_user(),
  public.households_check(),
  public.incident_reports_a_reporter_kind(),
  public.incident_reports_account_pause(),
  public.incident_reports_account_standing(),
  public.incident_reports_b_request_mode(),
  public.incident_reports_before_insert(),
  public.incident_reports_before_update(),
  public.incident_reports_cluster(),
  public.incident_reports_content_check(),
  public.incident_reports_guest_log(),
  public.incident_reports_lead_not_backup(),
  public.incident_reports_location_check(),
  public.incident_reports_prank_review(),
  public.incident_reports_priority_needs(),
  public.incident_reports_queue_sms(),
  public.incident_reports_repeat_of(),
  public.incident_reports_standing_marks(),
  public.limit_incident_report_rate(),
  public.log_incident_report_event(),
  public.notify_sos_location_event(),
  public.notify_sos_outcome_event(),
  public.priority_members_check(),
  public.priority_members_evidence(),
  public.priority_members_refresh_reports(),
  public.priority_members_review_log(),
  public.record_terms_at_signup(),
  public.remove_changed_incident_hazard(),
  public.report_events_queue_sms(),
  public.report_events_request_push(),
  public.safety_checkins_request_push(),
  public.sms_settings_stamp(),
  public.sync_rescuer_dispatch_queue()
from public, anon, authenticated, service_role;

-- 5. Revoke public/anon EXECUTE on authenticated-only SECURITY DEFINER RPCs
--    and RLS helper functions (leaving authenticated untouched, and leaving
--    guest_sos_enabled/public_* functions callable by anon as intended).
revoke all on function
  public.accept_terms(text),
  public.acknowledge_report(uuid),
  public.add_field_note(uuid, text),
  public.adjust_household_priority(uuid, text, text),
  public.answer_priority_question(boolean),
  public.call_household(uuid),
  public.clear_priority_information(),
  public.create_family(),
  public.give_priority_consent(),
  public.join_family(text),
  public.leave_family(),
  public.my_family(),
  public.my_sos_responder(uuid),
  public.recent_alert_photo_uploads(),
  public.recent_avatar_uploads(),
  public.recent_photo_uploads(),
  public.recent_proof_uploads(),
  public.record_evacuation_center_headcount(uuid, integer, integer, bigint),
  public.remove_family_member(uuid),
  public.remove_push_subscription(text),
  public.renew_family_code(),
  public.save_push_subscription(text, text, text, text),
  public.sos_responder_for(uuid),
  public.staff_household_list()
from public, anon;
grant execute on function
  public.accept_terms(text),
  public.acknowledge_report(uuid),
  public.add_field_note(uuid, text),
  public.adjust_household_priority(uuid, text, text),
  public.answer_priority_question(boolean),
  public.call_household(uuid),
  public.clear_priority_information(),
  public.create_family(),
  public.give_priority_consent(),
  public.join_family(text),
  public.leave_family(),
  public.my_family(),
  public.my_sos_responder(uuid),
  public.recent_alert_photo_uploads(),
  public.recent_avatar_uploads(),
  public.recent_photo_uploads(),
  public.recent_proof_uploads(),
  public.record_evacuation_center_headcount(uuid, integer, integer, bigint),
  public.remove_family_member(uuid),
  public.remove_push_subscription(text),
  public.renew_family_code(),
  public.save_push_subscription(text, text, text, text),
  public.sos_responder_for(uuid),
  public.staff_household_list()
to authenticated;

commit;
