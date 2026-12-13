begin;

create or replace function public.alert_barangay_key(name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case key when 'santotomas' then 'tabingbakod' when 'stotomas' then 'tabingbakod' else key end
  from (select regexp_replace(
    regexp_replace(
      regexp_replace(lower(coalesce(name, '')), '^[[:space:]]*(brgy|barangay)(\.[[:space:]]*|[[:space:]]+)', ''),
      '^[[:space:]]*sta(\.[[:space:]]*|[[:space:]]+)', 'santa'),
    '[^a-z]', '', 'g') as key) s
$$;

commit;
