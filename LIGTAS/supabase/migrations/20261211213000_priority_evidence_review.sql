-- Priority rescue verification: what kind of evidence a household sent, a
-- parent's or guardian's consent for a child's photo, and a history of every
-- review decision.
--
-- * proof_kind: 'document' (a supporting document: PWD ID, senior citizen ID,
--   birth certificate, prenatal record, medical certificate; preferred) or
--   'photo' (a photo of the person; an alternative that may not show
--   eligibility alone). NULL on proofs sent before this change.
-- * guardian_consent: the household confirms a parent or guardian agreed to
--   sending a child's photo. Required for a photo of anyone under 18.
-- * priority_review_log: one row per admin decision (approve, reject, revoke),
--   with the reviewer, the time and the reason. Admins read it; nobody writes
--   to it directly.
--
-- Unchanged: evidence stays optional. Every declared person counts on calls
-- and in the household ranking whether pending, verified or rejected, and SOS
-- never waits for a review. Only verified admins (two-step sign-in) can
-- review, as before (policy "Admins can review priority members" and
-- priority_members_check).
--
-- To undo (nothing else depends on these):
--   drop trigger if exists priority_members_review_log on public.priority_members;
--   drop trigger if exists priority_members_evidence on public.priority_members;
--   drop function if exists public.priority_members_review_log();
--   drop function if exists public.priority_members_evidence();
--   drop table if exists public.priority_review_log;
--   alter table public.priority_members drop column if exists guardian_consent, drop column if exists proof_kind;

begin;

alter table public.priority_members
  add column if not exists proof_kind text check (proof_kind is null or proof_kind in ('document', 'photo')),
  add column if not exists guardian_consent boolean not null default false;

comment on column public.priority_members.proof_kind is
  'document (preferred) or photo of the person (alternative; may not show eligibility alone). NULL: sent before this was asked.';
comment on column public.priority_members.guardian_consent is
  'The household confirmed a parent or guardian agreed to sending this child''s photo.';

grant insert (proof_kind, guardian_consent) on table public.priority_members to authenticated;
grant update (proof_kind, guardian_consent) on table public.priority_members to authenticated;

-- Runs after priority_members_check (triggers run in name order), so the
-- categories are already worked out.
create or replace function public.priority_members_evidence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := (select auth.uid());
  is_child boolean;
begin
  if tg_op = 'UPDATE' and caller is not null and new.user_id <> caller
     and (new.proof_kind, new.guardian_consent) is distinct from (old.proof_kind, old.guardian_consent) then
    raise exception 'Admins can only verify or decline a proof.';
  end if;

  if new.proof_path is null then
    new.proof_kind := null;
    new.guardian_consent := false;
    return new;
  end if;

  if new.proof_kind = 'photo' then
    if lower(new.proof_path) like '%.pdf' then
      raise exception 'A photo of the person must be a picture, not a PDF.';
    end if;
    is_child := public.member_categories(new) && array['child', 'infant']::text[]
      or (new.birth_date is not null and new.birth_date > current_date - interval '18 years')
      or (new.birth_year is not null and extract(year from now())::integer - new.birth_year < 18);
    if is_child and not new.guardian_consent then
      raise exception 'A parent or guardian must agree before a child''s photo is sent.';
    end if;
  else
    new.guardian_consent := false;
  end if;

  -- A new kind of evidence for the same file is looked at again.
  if tg_op = 'UPDATE' and caller is not null and new.user_id = caller
     and new.proof_kind is distinct from old.proof_kind and new.status = old.status and old.status <> 'pending' then
    new.status := 'pending';
    new.review_note := null;
    new.reviewed_by := null;
    new.reviewed_at := null;
  end if;
  return new;
end;
$$;
revoke all on function public.priority_members_evidence() from public, anon, authenticated;

drop trigger if exists priority_members_evidence on public.priority_members;
create trigger priority_members_evidence
  before insert or update on public.priority_members
  for each row execute function public.priority_members_evidence();

create table if not exists public.priority_review_log (
  id bigint generated always as identity primary key,
  member_id uuid references public.priority_members (id) on delete set null,
  owner_id uuid references public.profiles (id) on delete cascade,
  reviewer_id uuid references auth.users (id) on delete set null,
  decision text not null check (decision in ('verified', 'rejected', 'pending')),
  previous_status text,
  note text check (note is null or char_length(note) <= 300),
  proof_kind text,
  had_proof boolean not null default false,
  decided_at timestamptz not null default now()
);
create index if not exists priority_review_log_member_idx on public.priority_review_log (member_id, decided_at desc);
create index if not exists priority_review_log_decided_idx on public.priority_review_log (decided_at desc);

comment on table public.priority_review_log is
  'Every admin decision on a household member''s priority status: who, when, what and why. Written by a trigger only.';

alter table public.priority_review_log enable row level security;
revoke all on table public.priority_review_log from anon, authenticated;
grant select on table public.priority_review_log to authenticated;
drop policy if exists "Admins read the priority review log" on public.priority_review_log;
create policy "Admins read the priority review log"
  on public.priority_review_log for select to authenticated
  using (public.current_user_role() = 'admin');

-- An admin decision is the one that stamps reviewed_by (priority_members_check).
create or replace function public.priority_members_review_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.reviewed_by is not null and new.reviewed_by <> new.user_id
     and (new.status, new.review_note, new.reviewed_at) is distinct from (old.status, old.review_note, old.reviewed_at) then
    insert into public.priority_review_log (member_id, owner_id, reviewer_id, decision, previous_status, note, proof_kind, had_proof)
    values (new.id, new.user_id, new.reviewed_by, new.status, old.status, new.review_note, new.proof_kind, new.proof_path is not null);
  end if;
  return null;
end;
$$;
revoke all on function public.priority_members_review_log() from public, anon, authenticated;

drop trigger if exists priority_members_review_log on public.priority_members;
create trigger priority_members_review_log
  after update on public.priority_members
  for each row execute function public.priority_members_review_log();

commit;
