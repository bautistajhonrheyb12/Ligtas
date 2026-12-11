begin;

create or replace function public.is_explicit_prank(message text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  wording text := lower(coalesce(public.clean_text(message), ''));
  piece text;
  clause text;
  clause_number integer := 0;
  last_unexplained integer := 0;
  last_admission integer := 0;
  joked boolean := false;
  only_word constant text := '(lang|lng|lgn|lamang|only)';
  speaker constant text := '(ako|kami|kame|km[i1]|kme|ko|k0|namin|namen|nmin|nmen|nmn)';
  joke constant text := '(j[o0]+k[e3]*|prank|b[i1]+r[o0u]+|biruan|tr[i1]+p+|trp|trip2|trip trip|troll(ing)?|char+([o0]+t|ing)?|chz|ch[o0][sz]|ech[o0]s|eme|jk)';
  fabrication constant text := '(ginawa gawa|ginawa2|gawa gawa|gawa2|inimbento|inimbentu|imbento|imbentu|finake|fineyk)';
  report_word constant text := '(report|rpt|ulat|balita|kwento|kuwento|sos)';
  own_report constant text := '((itong|ito yung|yung|ung|ang|yong|tong) ' || report_word || '( (ko|namin))?|' || report_word || ' (ko|namin)|to|ito|yun|yon|yan|iyan)';
  fake constant text := '(fake|feyk|f3k|peke|pekeng|made up|gawa gawa|gawa2)';
  denial constant text := '(wala(ng)?|wla(ng)?|walng|there (is|was) no|no)';
  incident constant text := '(sun[o0]g|snog|fire|baha|flood|flooding|aksidente|aksident|accident|emergency|emergensya|insidente|incident|sakuna|kalamidad|nangyari)';
  apology constant text := '(sorry|pasensya|sensya|patawad)( (po|na|na po))?';
  filler constant text := '((ha|he|hi){2,}|lol|lmao|rofl|po|poh)';
begin
  -- A category prefix can be inserted by the guest SOS form.
  wording := regexp_replace(wording, '^(sos|flood|fire|medical emergency|trapped, needs rescue|vehicular accident|landslide|emergency):[[:space:]]*', '');

  -- Text inside quotations is not a statement by the person submitting it.
  -- Keep a placeholder so a quoted emergency still supplies context.
  wording := regexp_replace(wording, '["“][^"”]+["”]', ' quoted statement ', 'g');
  wording := regexp_replace(wording, $quote$(^|[[:space:](])['‘][^'‘’\r\n]+['’]$quote$, '\1 quoted statement ', 'g');
  wording := regexp_replace(wording, $quote$([a-z])['’]([a-z])$quote$, '\1\2', 'g');
  -- Keep an attribution attached to a following phrase after a comma.
  wording := regexp_replace(wording, '(\m(sabi|sinabi|sabe|sbi|ayon|said|told|according to)\M[^,.!?;\r\n]*),', '\1 ', 'g');
  wording := regexp_replace(wording, '\?', ' questioned;', 'g');
  wording := regexp_replace(wording, '\m(pero|ngunit|subalit|kaso|but|however)\M', ';', 'g');
  wording := regexp_replace(wording, '[[:blank:]]+' || denial || '[[:blank:]]+', ';\1 ', 'g');

  foreach piece in array regexp_split_to_array(wording, '[.,!;\r\n]+') loop
    clause := btrim(regexp_replace(piece, '[^a-z0-9ñ]+', ' ', 'g'));
    clause := regexp_replace(clause, '^(' || apology || '|aminado ako|actually|honestly) ', '');
    clause := regexp_replace(clause, '( ' || filler || ')+$', '');
    if clause = '' or clause ~ ('^(' || apology || '|' || filler || ')$') then
      continue;
    end if;

    clause_number := clause_number + 1;
    -- Match complete assertions so negation, attribution, questions and
    -- unrelated uses such as "don't joke about this" do not count.
    if piece ~ '["“”]' then
      last_unexplained := clause_number;
    elsif clause ~ '^((i|we) (just )?(made (it|this|that|everything|this report|the report) (all )?up|made up (this|that|the|my|our) report|faked (it|this|this report|the report|my report|our report)))$'
        or clause ~ ('^((this|my|our) report (is|was) (just )?|' || own_report || ' (ay |is |was )?)' || fake || '$')
        or clause ~ ('^' || fabrication || ' (' || speaker || '( ' || only_word || ')?|' || only_word || '( ' || speaker || ')?)( ' || own_report || ')?$')
        or clause ~ ('^' || fake || ' (' || only_word || ' )?' || own_report || '$')
        or clause ~ ('^(false alarm|fake report) ' || only_word || ' ' || speaker || '$') then
      last_admission := clause_number;
    elsif clause ~ ('^(' || joke || '( ' || speaker || ')? ' || only_word || '( ' || speaker || '| (ito|to|yun|yon|yan))?|'
        || 'just (kidding|joking)|(a )?(joke|prank) only|(this|it|that) (is|was) (just )?a (joke|prank)|char+[o0]+t|charing|jk)$') then
      joked := true;
    elsif clause ~ ('^' || denial || '( (naman|namang|namng|nmn|talagang|talaga|tlga|po|pong|actual|real))* '
        || incident || '( (dito|d2|doon|dun|dyan|diyan|naman|talaga|tlga|pala|here))*( (sa|s) (kusina|kitchen|bahay|bhy|lugar|street)( namin)?)?$')
        or clause ~ ('^(there (isnt|wasnt)|there (is|was) not|hindi naman|di naman) (a |isang )?' || incident || '$') then
      -- A denial supplies context for a joke. Alone it may be a correction.
      continue;
    else
      last_unexplained := clause_number;
    end if;
  end loop;

  -- An explicit retraction can follow the initial account. Additional
  -- unexplained context after it may describe a real emergency.
  return last_admission > last_unexplained or (joked and last_unexplained = 0);
end;
$$;

create or replace function public.message_flags(message text)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  low text := lower(coalesce(public.clean_text(message), ''));
  plain text := btrim(regexp_replace(low, '[^a-z0-9ñ]+', ' ', 'g'));
  squeezed text := regexp_replace(btrim(regexp_replace(low, '[^a-zñ]+', ' ', 'g')), '([a-zñ])\1+', '\1', 'g');
  letters text;
  vowels integer;
  found text[] := '{}';
begin
  if plain ~ '^(test(ing)?[0-9]*|tst|try|trial|sample)( (lang|lng|lgn|only|po|ulit|again|test(ing)?[0-9]*|[0-9]+))*$'
    or plain ~ '^(this is a test|just testing|test message|pa test|pang test|test(ing)? (lang|lng)|sinusubukan ko lang|try lang|try lng|trial lang)( (po|only|lang|lng|ng (app|system)|the (app|system)))*$' then
    found := found || 'test'::text;
  end if;

  if public.is_explicit_prank(message) then
    found := found || 'prank'::text;
  end if;

  -- Common abbreviated swears may contain mostly consonants. They are not
  -- random keystrokes and should not contribute to the gibberish check.
  squeezed := regexp_replace(squeezed, '\m(p?tng[i]?n(a|m)?(mo|m|nyo)?|pnyta|pnyeta|bstrds?|wtf|stfu|ffs)\M', '', 'g');
  letters := array_to_string(array(select w from unnest(string_to_array(squeezed, ' ')) w where char_length(w) >= 4), '');
  vowels := char_length(regexp_replace(letters, '[^aeiouy]', '', 'g'));
  if squeezed ~ '(asdf|sdfg|dfgh|fghj|ghjk|hjkl|qwer|rtyu|tyui|yuio|uiop|zxcv|xcvb|cvbn|vbnm)'
    or squeezed ~ '[bcdfghjklmnpqrstvwxz]{6,}'
    or (char_length(letters) >= 6 and vowels::numeric / char_length(letters) < 0.12) then
    found := found || 'gibberish'::text;
  end if;

  return found;
end;
$$;

-- The content check records prank flags. It must never hold a new report
-- or change the ordinary, citizen SOS or guest SOS response path.
create or replace function public.incident_reports_prank_review()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'Paused' then
      raise check_violation using message = 'New reports cannot be submitted as Paused.';
    end if;
  else
    if new.status = 'Paused' and old.status <> 'Paused' then
      raise check_violation using message = 'Reports cannot be moved to Paused.';
    end if;
    if old.status = 'Paused' and new.status not in ('Paused', 'Verified', 'Rejected') then
      raise check_violation using message = 'Verify or reject this paused report after review.';
    end if;
  end if;
  return new;
end;
$$;

commit;
