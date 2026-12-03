-- Report checks: flags for staff on messages that look like a test, a prank,
-- random keys, the same person repeating themselves or a copy of someone
-- else's report; and where a report's photo came from.
--
-- Nothing here refuses or hides a report. People in an emergency type fast,
-- misspell and leave words out, so short messages, spelling and missing words
-- are never flagged; a flag only tells staff to check first. English, Filipino
-- and Taglish phrases are covered.
--
-- 1. incident_reports.content_flags (set by the database before each report;
--    the app cannot set or change them):
--      test       the message is only test words, or has a test phrase
--      prank      "joke lang", "charot", "just kidding", "hahaha"…
--      gibberish  keyboard runs ("asdf"), six consonants in a row, or six
--                 or more letters in words of 4+ letters with almost no vowels (after squeezing
--                 repeated letters, so "tulongggg" is "tulong")
--      repeated   the same person's third identical message within a day
--      copied     the same message (15+ characters) as another person's
--                 report within a day
--    The app's default SOS text never counts as repeated or copied.
-- 2. incident_reports.photo_source ('camera' | 'gallery') and photo_taken_at,
--    sent by the app (camera first, gallery labelled); kept only with a photo,
--    never in the future, and not changeable afterwards.
-- Requires 20261203110000_one_open_sos.sql.

begin;

alter table public.incident_reports
  add column if not exists content_flags text[] not null default '{}',
  add column if not exists photo_source text check (photo_source in ('camera', 'gallery')),
  add column if not exists photo_taken_at timestamptz;

comment on column public.incident_reports.content_flags is
  'Set by the database: test, prank, gibberish, repeated, copied. For staff to check; never refuses a report.';
comment on column public.incident_reports.photo_source is
  'camera: taken with the camera in the app just before sending; gallery: chosen from the phone''s photos.';

-- The text flags of one message (test, prank, gibberish), on their own so they
-- can be checked and tested apart from the table.
create or replace function public.message_flags(message text)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  low text := lower(coalesce(public.clean_text(message), ''));
  -- Words only: punctuation and hyphens become spaces ("pa-test" → "pa test").
  plain text := btrim(regexp_replace(regexp_replace(low, '[^a-z0-9ñ]+', ' ', 'g'), '\s+', ' ', 'g'));
  -- Letters with repeats squeezed, per word ("tulongggg" → "tulong").
  squeezed text := regexp_replace(btrim(regexp_replace(low, '[^a-zñ]+', ' ', 'g')), '([a-zñ])\1+', '\1', 'g');
  -- Text-speak drops vowels in short words ("pls hlp kmi d2 s bhy"), so the
  -- vowel test looks only at words of four letters or more.
  letters text := array_to_string(array(select w from unnest(string_to_array(squeezed, ' ')) w where char_length(w) >= 4), '');
  vowels int := char_length(regexp_replace(letters, '[^aeiouy]', '', 'g'));
  found text[] := '{}';
begin
  if plain ~ '^(test(ing)?[0-9]*|tst|try|trial|sample)( (lang|lng|only|po|ulit|again|test(ing)?[0-9]*|[0-9]+))*$'
    or plain ~ '\m(test lang|test lng|testing lang|testing lng|test only|testing only|test message|just testing|this is a test|pa test|pang test|sinusubukan ko lang|try lang|try lng|trial lang)\M' then
    found := found || 'test'::text;
  end if;

  if plain ~ '\m(joke lang|joke lng|joke only|biro lang|biro lng|charot|charing|char lang|chos|echos|just kidding|jk|prank|trip lang|trip lng|lol|lmao|rofl)\M'
    or plain ~ '\m(ha){3,}\M' or plain ~ '\m(he){3,}\M' or plain ~ '\m(hi){3,}\M' then
    found := found || 'prank'::text;
  end if;

  if squeezed ~ '(asdf|sdfg|dfgh|fghj|ghjk|hjkl|qwer|rtyu|tyui|yuio|uiop|zxcv|xcvb|cvbn|vbnm)'
    or squeezed ~ '[bcdfghjklmnpqrstvwxz]{6,}'
    or (char_length(letters) >= 6 and vowels::numeric / char_length(letters) < 0.12) then
    found := found || 'gibberish'::text;
  end if;

  return found;
end;
$$;

revoke all on function public.message_flags(text) from public, anon;
grant execute on function public.message_flags(text) to authenticated;

create or replace function public.incident_reports_content_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- The same message whatever its case, spacing or punctuation.
  normal text := btrim(regexp_replace(lower(coalesce(new.notes, '')), '[^a-z0-9ñ]+', ' ', 'g'));
  -- What the app writes when an SOS is sent without a note.
  is_default boolean := new.notes in ('SOS: needs immediate help.');
begin
  if tg_op = 'UPDATE' then
    new.content_flags := old.content_flags;
    new.photo_source := old.photo_source;
    new.photo_taken_at := old.photo_taken_at;
    return new;
  end if;

  new.content_flags := public.message_flags(new.notes);

  if char_length(normal) >= 15 and not is_default then
    if (
      select count(*)
      from public.incident_reports r
      where r.reporter_id = new.reporter_id
        and r.created_at > now() - interval '24 hours'
        and btrim(regexp_replace(lower(r.notes), '[^a-z0-9ñ]+', ' ', 'g')) = normal
    ) >= 2 then
      new.content_flags := new.content_flags || 'repeated'::text;
    end if;
    if exists (
      select 1
      from public.incident_reports r
      where r.reporter_id is distinct from new.reporter_id
        and r.created_at > now() - interval '24 hours'
        and btrim(regexp_replace(lower(r.notes), '[^a-z0-9ñ]+', ' ', 'g')) = normal
    ) then
      new.content_flags := new.content_flags || 'copied'::text;
    end if;
  end if;

  if new.photo_path is null then
    new.photo_source := null;
    new.photo_taken_at := null;
  elsif new.photo_taken_at > now() + interval '5 minutes' then
    new.photo_taken_at := null;
  end if;
  return new;
end;
$$;

revoke all on function public.incident_reports_content_check() from public;

-- Runs after incident_reports_clean_text (triggers of a kind run in name order),
-- so it reads the cleaned message.
drop trigger if exists incident_reports_content_check on public.incident_reports;
create trigger incident_reports_content_check
  before insert or update on public.incident_reports
  for each row execute function public.incident_reports_content_check();

commit;
