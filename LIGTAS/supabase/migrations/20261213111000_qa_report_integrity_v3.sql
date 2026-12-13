begin;

-- Preserve existing signatures while allowing the report-integrity Edge Function to sign v3.
alter table public.incident_reports
  drop constraint incident_reports_integrity_sig_check,
  add constraint incident_reports_integrity_sig_check
    check (integrity_sig is null or integrity_sig ~ '^(?:v[123]:)?[0-9a-f]{64}$');

commit;
