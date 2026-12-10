-- Shorter SMS to emergency contacts: one text part instead of two.
--
-- The brief's wording was 175 characters, which providers bill as 2 parts
-- (a single part holds 160). This keeps its meaning in 140 characters:
--   LIGTAS: An emergency request was sent in Santa Maria, Bulacan.
--   Ref: AB12CD34. Open LIGTAS for updates. This is not confirmation of
--   dispatch.
-- The dispatch text (at most 158) and status updates (at most 129) already
-- fit in one part and are unchanged.
--
-- Non-destructive: only the trigger function is replaced; texts already
-- queued keep their wording.

begin;

create or replace function public.incident_reports_queue_sms()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  settings public.sms_settings;
  ref text := public.sms_ref(new.id);
  queued boolean := false;
  contact record;
begin
  if new.report_type <> 'SOS' then
    return new;
  end if;
  select * into settings from public.sms_settings where id = 1;
  if settings.mode is null or settings.mode = 'off' then
    return new;
  end if;

  -- The citizen's own SOS: the contacts who agreed to texts.
  if settings.sos_contacts and coalesce(new.request_mode, 'self') = 'self' and coalesce(new.reporter_kind, 'citizen') <> 'guest' then
    for contact in
      select c.id, c.phone from public.emergency_contacts c
      where c.owner_id = new.reporter_id and c.sms_opt_in
      order by c.created_at
    loop
      queued := public.sms_queue(
        'sos:' || new.id || ':' || contact.id, new.id, new.reporter_id, contact.id, contact.phone, 'contact', 'sos_created',
        'LIGTAS: An emergency request was sent in Santa Maria, Bulacan. Ref: ' || ref
          || '. Open LIGTAS for updates. This is not confirmation of dispatch.',
        settings) or queued;
    end loop;
  end if;

  -- The monitored dispatch number (an SOS that reached rescuers).
  if settings.dispatch_enabled and settings.dispatch_number is not null and new.status = 'Verified' then
    queued := public.sms_queue(
      'sos:' || new.id || ':dispatch', new.id, null, null, settings.dispatch_number, 'dispatch', 'sos_created',
      'LIGTAS SOS Ref ' || ref || case when new.request_mode = 'other' then ' (for someone else)' else '' end
        -- '·' (in "Pin lat, lng · landmark") is not in the basic SMS alphabet
        -- and would make the whole text cost more parts: a plain dash instead.
        || ': ' || left(translate(regexp_replace(coalesce(new.location, ''), '\s+', ' ', 'g'), '·•', '--'), 80)
        || '. Open LIGTAS (staff) for details.',
      settings) or queued;
  end if;

  if queued then
    perform public.request_sms_send();
  end if;
  return new;
exception when others then
  -- Texts never stop an SOS.
  raise warning 'LIGTAS could not queue SMS for SOS %: %', new.id, sqlerrm;
  return new;
end;
$$;

revoke all on function public.incident_reports_queue_sms() from public;

commit;
