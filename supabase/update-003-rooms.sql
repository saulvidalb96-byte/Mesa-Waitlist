-- ============================================================
-- Mesa update 003 — rooms (Dining room, Bar, Patio…) and bar counters
-- Run once in Supabase → SQL Editor after update-002. Safe to re-run.
-- Nothing is deleted: "drop constraint" lines only replace two rules
-- with wider ones (allowing 0 seats and the new bar-counter shape).
-- ============================================================

-- Which room each table is in
alter table public.dining_tables add column if not exists room text not null default 'Dining room';
alter table public.dining_tables drop constraint if exists dining_tables_room_check;
alter table public.dining_tables add constraint dining_tables_room_check check (char_length(room) between 1 and 30);

-- Bar counters are drawn on the plan but can't be seated, so they have 0 seats
alter table public.dining_tables drop constraint if exists dining_tables_seats_check;
alter table public.dining_tables add constraint dining_tables_seats_check check (seats between 0 and 40);
alter table public.dining_tables drop constraint if exists dining_tables_shape_check;
alter table public.dining_tables add constraint dining_tables_shape_check
  check (shape in ('round','square','rect','booth','bar','counter'));
alter table public.dining_tables drop constraint if exists dining_tables_w_check;
alter table public.dining_tables add constraint dining_tables_w_check check (w between 20 and 1200);
alter table public.dining_tables drop constraint if exists dining_tables_h_check;
alter table public.dining_tables add constraint dining_tables_h_check check (h between 20 and 1200);

-- The rooms a business has, in the order its tabs appear
alter table public.businesses add column if not exists rooms text[] not null default array['Dining room'];
