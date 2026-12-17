-- ============================================================
-- Mesa update 007: restaurant pagers on the waitlist
-- Safe to run more than once. Run in Supabase → SQL Editor.
-- ============================================================
alter table public.parties add column if not exists pager smallint;
alter table public.parties drop constraint if exists parties_pager_check;
alter table public.parties add constraint parties_pager_check check (pager is null or pager between 1 and 999);
