-- SOS tracking: only a recent rescuer position is shown to the person they are
-- going to (follow-up to 20261203090000_sos_tracking.sql).
--
-- rescuer_locations keeps each rescuer's last shared position until they stop
-- sharing or sign out. A rescuer who closed the app at home yesterday and is
-- assigned an SOS today would otherwise show the person where they were then.
-- Now the person who sent the SOS sees the position only if it was updated in
-- the last 15 minutes: long enough for the app to say "Location not updating"
-- (after 10 minutes), never long enough to reveal old whereabouts. While a
-- rescuer shares on an SOS, the app updates it at least every 30 seconds.
--
-- Nothing else changes: rescuers still read their own position, admins all.

begin;

drop policy if exists "Reporters see the rescuer on their open SOS" on public.rescuer_locations;
create policy "Reporters see the rescuer on their open SOS"
  on public.rescuer_locations
  for select
  to authenticated
  using (
    public.sos_responder_for(rescuer_id)
    and updated_at > now() - interval '15 minutes'
  );

commit;
