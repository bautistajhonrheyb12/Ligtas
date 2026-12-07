-- An optional photo on an alert (for example the flooded street it is about).
--
-- Only adds: a column on alerts, a private bucket and its storage rules.
-- Existing alerts keep working unchanged (they have no photo).
--
-- * Who can add one: the people who can publish alerts (admins, and rescuers
--   for alerts to citizens and rescuers), into their own folder only, at most
--   10 photos every 10 minutes, from a sign-in that is still active.
-- * Who can see one: whoever can see its alert (the alerts table's own read
--   rules decide), and the person who uploaded it.
-- * No one can overwrite a photo. The uploader can remove their own (a photo
--   left behind when publishing failed); admins can remove any (when an alert
--   is deleted).

-- ---------------------------------------------------------------------------
-- The column: the photo's place in the bucket, in the sender's own folder.
-- ---------------------------------------------------------------------------
alter table public.alerts add column if not exists photo_path text;

alter table public.alerts drop constraint if exists alerts_photo_path_check;
alter table public.alerts add constraint alerts_photo_path_check check (
  photo_path is null
  or (
    photo_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$'
    and split_part(photo_path, '/', 1) = created_by::text
  )
);

-- Storage looks alerts up by photo when a photo is opened.
create index if not exists alerts_photo_path_idx on public.alerts (photo_path) where photo_path is not null;

-- ---------------------------------------------------------------------------
-- The bucket (private; JPEG, PNG or WebP up to 5 MB; the app sends about
-- 300 KB after resizing)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('alert-photos', 'alert-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Photos this person added in the last 10 minutes.
create or replace function public.recent_alert_photo_uploads()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from storage.objects
  where bucket_id = 'alert-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and created_at > now() - interval '10 minutes'
$$;

revoke all on function public.recent_alert_photo_uploads() from public;
grant execute on function public.recent_alert_photo_uploads() to authenticated;

drop policy if exists "Alert senders can add alert photos" on storage.objects;
create policy "Alert senders can add alert photos"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'alert-photos'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.current_user_role() in ('admin', 'rescuer')
    and public.recent_alert_photo_uploads() < 10
  );

-- The subquery runs with the reader's own rights, so the alerts table's read
-- rules decide who sees which alert's photo.
drop policy if exists "People who can see an alert can see its photo" on storage.objects;
create policy "People who can see an alert can see its photo"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'alert-photos'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or exists (select 1 from public.alerts where alerts.photo_path = objects.name)
    )
  );

drop policy if exists "Senders and admins can remove alert photos" on storage.objects;
create policy "Senders and admins can remove alert photos"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'alert-photos'
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or public.current_user_role() = 'admin'
    )
  );
