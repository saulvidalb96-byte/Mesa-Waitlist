-- ============================================================
-- Mesa update 012: business insights calendar pins
-- Safe to run more than once. Run in Supabase → SQL Editor.
-- Nothing is deleted.
-- ============================================================
-- Your own dates to remember on the insights calendar (a local festival, a big game, a promo).
-- Holidays (Valentine's, Mother's Day, Día de las Madres…) are built in and don't need rows.
create table if not exists public.calendar_pins (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  pin_date    date not null,
  title       text not null check (char_length(trim(title)) between 1 and 60),
  note        text check (char_length(note) <= 300),
  yearly      boolean not null default false,        -- repeat every year on this date
  created_at  timestamptz not null default now()
);
create index if not exists calendar_pins_biz on public.calendar_pins(business_id, pin_date);
alter table public.calendar_pins enable row level security;
drop policy if exists pins_read  on public.calendar_pins;
drop policy if exists pins_write on public.calendar_pins;
create policy pins_read  on public.calendar_pins for select to authenticated using (public.is_member(business_id));
create policy pins_write on public.calendar_pins for all to authenticated
  using (public.is_member(business_id, array['owner','manager'])) with check (public.is_member(business_id, array['owner','manager']));

-- Faster month-by-month reports.
create index if not exists parties_added_idx on public.parties(business_id, added_at);
create index if not exists reservations_created_idx on public.reservations(business_id, created_at);
