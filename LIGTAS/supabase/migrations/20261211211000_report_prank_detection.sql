-- Separate report-specific admissions from the existing broad review flags.
-- No profanity, capitalization, urgency or spelling-based score decides a hold.

begin;

create function public.is_explicit_prank(message text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  wording text := lower(coalesce(public.clean_text(message), ''));
  piece text;
  part text;
  part_number integer := 0;
  last_unexplained integer := 0;
  last_admission integer := 0;
  joked boolean := false;
  denied_emergency boolean := false;
  only_word constant text := '(lang|lng|lgn|lamang|only)';
  speaker constant text := '(ko|k0|ako|kami|kme|namin|namen|nmen|nmn)';
  joke_word constant text := '(j[o0]+k(e|3)?|prank|b[i1]+r[o0]+|biruan|tr[i1]+p+|trp|trip2|trip trip|char+([o0]t|ing)?|chz|chos|echos|eme|jk)';
  denial constant text := '(wala(ng)?|wla(ng)?|walng|there (is|was) no|no)';
  emergency constant text := '(sun[o0]g|snog|fire|baha|flood|flooding|aksidente|accident|emergency|emergensya|insidente|incident|sakuna|kalamidad|nangyari)';
  disclaimer constant text := '(sorry|pasensya|sensya|patawad)( (po|na|na po))?';
  own_report constant text := '((itong|ito yung|yung|ung|ang|yong) (report|ulat|balita|kwento|kuwento)( (ko|namin))?|report (ko|namin)|to|ito|yun|yon|yan|iyan)';
  fabrication constant text := '(ginawa gawa|ginawa2|gawa gawa|gawa2|inimbento|inimbentu|imbento|imbentu|finake|fineyk)';
begin
  -- Treat questions and attributed or quoted statements as context rather
  -- than a first-person admission.
  if wording ~ '[?“”"]'
    or wording ~ $quote$(^|[[:space:]])['‘][^'‘’]+['’]$quote$
    or wording ~ '\m(daw|raw|sabi|sinabi|sabe|sbi|ayon|quoted|said|told)\M' then
    return false;
  end if;

  -- Guest SOS prefixes the chosen category before the reporter's own text.
  wording := regexp_replace(wording, '^(sos|flood|fire|medical emergency|trapped, needs rescue|vehicular accident|landslide|emergency):[[:space:]]*', '');

  -- A contrast starts a new assertion. A denial can also follow a joke
  -- without punctuation in chat ("trip lng namin wla namang sunog").
  wording := regexp_replace(wording, '\m(pero|ngunit|subalit|but|however)\M', ';', 'g');
  wording := regexp_replace(wording, '[[:blank:]]+' || denial || '[[:blank:]]+', ';\1 ', 'g');

  foreach piece in array regexp_split_to_array(wording, '[.,!;:\r\n]+') loop
    part := btrim(regexp_replace(piece, '[^a-z0-9ñ]+', ' ', 'g'));
    if part = '' then
      continue;
    end if;

    -- Optional apology, politeness and laughter do not change the meaning.
    part := regexp_replace(part, '^(' || disclaimer || '|aminado ako|actually|honestly) ', '');
    part := btrim(regexp_replace(part, '( ((ha|he|hi){2,}|lol|lmao|rofl|po|poh))+$', ''));
    if part = ''
      or part ~ ('^(' || disclaimer || '|(ha|he|hi){2,}|lol|lmao|rofl)$') then
      continue;
    end if;

    part_number := part_number + 1;

    -- Explicit retraction of this report. The report may describe an
    -- emergency before the retraction. Unexplained information after it
    -- could be a correction or another emergency and keeps the normal flow.
    if part ~ '^((i|we) (just )?(made (it|this|that|everything|this report|the report) (all )?up|made up (this|that|the|my|our) report|faked (it|this|this report|the report|my report|our report))|(this|my|our) report (is|was) (just )?(fake|made up))$'
      or part ~ ('^' || fabrication || ' (' || speaker || '( ' || only_word || ')?|' || only_word || '( ' || speaker || ')?)( ' || own_report || ')?$')
      or part ~ ('^(peke|pekeng|fake|feyk|f3k) (' || only_word || ' )?' || own_report || '$')
      or part ~ ('^(false alarm|fake report) ' || only_word || ' ' || speaker || '$') then
      last_admission := part_number;
    -- A short slang expression can be ambiguous. It requires a separate
    -- explicit denial of an emergency, with no unexplained statement.
    elsif part ~ ('^(' || joke_word || '( ' || speaker || ')? ' || only_word || '( ' || speaker || '| (ito|to|yun|yon|yan))?|just (kidding|joking)|(a )?(joke|prank) only|(this|it|that) (is|was) (just )?a (joke|prank))$') then
      joked := true;
    elsif part ~ ('^' || denial || '( (naman|namang|nmn|talagang|talaga|tlga|po|pong|actual|real))* '
      || emergency || '( (dito|d2|doon|dun|dyan|diyan|naman|talaga|tlga|pala|here))*( sa (kusina|kitchen|bahay|bhy|lugar|street)( namin)?)?$')
      or part ~ '^(there (isn t|wasn t|isnt|wasnt)|there (is|was) not|hindi naman|di naman) (a |isang )?(fire|flood|emergency|sunog|baha|sakuna)$' then
      denied_emergency := true;
    else
      last_unexplained := part_number;
    end if;
  end loop;

  return last_admission > last_unexplained
    or (joked and denied_emergency and last_unexplained = 0);
end;
$$;

revoke all on function public.is_explicit_prank(text) from public, anon;
grant execute on function public.is_explicit_prank(text) to authenticated;

-- Keep the established broad signals in the reviewer-facing flag list.
-- The prank flag is a review indicator. A hold must call is_explicit_prank.
create or replace function public.message_flags(message text)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  low text := lower(coalesce(public.clean_text(message), ''));
  plain text := btrim(regexp_replace(regexp_replace(low, '[^a-z0-9ñ]+', ' ', 'g'), '\s+', ' ', 'g'));
  squeezed text := regexp_replace(btrim(regexp_replace(low, '[^a-zñ]+', ' ', 'g')), '([a-zñ])\1+', '\1', 'g');
  letters text := array_to_string(array(select w from unnest(string_to_array(squeezed, ' ')) w where char_length(w) >= 4), '');
  vowels int := char_length(regexp_replace(letters, '[^aeiouy]', '', 'g'));
  found text[] := '{}';
begin
  if plain ~ '^(test(ing)?[0-9]*|tst|try|trial|sample)( (lang|lng|only|po|ulit|again|test(ing)?[0-9]*|[0-9]+))*$'
    or plain ~ '\m(test lang|test lng|testing lang|testing lng|test only|testing only|test message|just testing|this is a test|pa test|pang test|sinusubukan ko lang|try lang|try lng|trial lang)\M' then
    found := found || 'test'::text;
  end if;

  if plain ~ '\m(joke lang|joke lng|joke only|biro lang|biro lng|charot|charing|char lang|chos|echos|just kidding|jk|prank|trip lang|trip lng|lol|lmao|rofl)\M'
    or plain ~ '\m(ha){3,}\M' or plain ~ '\m(he){3,}\M' or plain ~ '\m(hi){3,}\M'
    or public.is_explicit_prank(message) then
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

commit;
