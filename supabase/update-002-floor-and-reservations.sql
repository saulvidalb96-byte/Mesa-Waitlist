-- ============================================================
-- Mesa update 002 — floor plan + reservations
-- Run once in Supabase → SQL Editor on a database that already has schema.sql.
-- Safe to re-run: every step checks before it changes anything.
-- ============================================================

-- ---------- Business settings for reservations ----------
alter table public.businesses add column if not exists timezone text not null default 'America/Los_Angeles';
alter table public.businesses add column if not exists sms_res_confirm text not null
  default 'Hi {name}! You''re confirmed at {business} for {size} on {date} at {time}. Need to change it? Just call us. Reply STOP to opt out.';
alter table public.businesses add column if not exists sms_res_reminder text not null
  default 'Hi {name}, a reminder of your reservation at {business} {date} at {time} for {size}. We look forward to seeing you! Reply STOP to opt out.';
alter table public.businesses add column if not exists res_duration_min int not null default 90;

-- ---------- Tables on the floor plan ----------
create table if not exists public.dining_tables (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses on delete cascade,
  label         text not null check (char_length(label) between 1 and 12),
  seats         int  not null default 4 check (seats between 1 and 40),
  shape         text not null default 'square' check (shape in ('round','square','rect','booth','bar')),
  section       text check (char_length(section) <= 30),
  x             numeric not null default 100,
  y             numeric not null default 100,
  w             numeric not null default 80 check (w between 20 and 600),
  h             numeric not null default 80 check (h between 20 and 600),
  rotation      int  not null default 0,
  needs_bussing boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists dining_tables_biz_idx on public.dining_tables(business_id);

-- ---------- Reservations ----------
create table if not exists public.reservations (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references public.businesses on delete cascade,
  name          text not null check (char_length(name) between 1 and 60),
  phone         text check (phone ~ '^\+[1-9][0-9]{9,14}$'),
  size          int  not null check (size between 1 and 99),
  starts_at     timestamptz not null,
  duration_min  int  not null default 90 check (duration_min between 15 and 600),
  table_id      uuid references public.dining_tables on delete set null,
  notes         text check (char_length(notes) <= 300),
  tags          text[] not null default '{}',
  status        text not null default 'booked'
                check (status in ('booked','arrived','seated','cancelled','noshow')),
  source        text not null default 'staff' check (source in ('staff','online')),
  party_id      uuid references public.parties on delete set null,
  confirmed_at  timestamptz,
  reminded_at   timestamptz,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now()
);
create index if not exists reservations_day_idx on public.reservations(business_id, starts_at);

-- ---------- Parties: which table, and links to reservations ----------
alter table public.parties add column if not exists table_id uuid references public.dining_tables on delete set null;
alter table public.parties add column if not exists cleared_at timestamptz;
alter table public.parties add column if not exists reservation_id uuid references public.reservations on delete set null;
alter table public.parties drop constraint if exists parties_source_check;
alter table public.parties add constraint parties_source_check check (source in ('host','guest','reservation'));

alter table public.messages add column if not exists reservation_id uuid references public.reservations on delete set null;

-- ---------- Keep data honest whatever the browser sends ----------
create or replace function public.parties_stamp()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.added_at := now();
    new.phone := public.normalize_phone(new.phone);
    if new.status = 'seated' then new.seated_at := now(); end if;
  else
    new.business_id := old.business_id;
    new.public_token := old.public_token;
    new.added_at := old.added_at;
    if new.phone is distinct from old.phone then new.phone := public.normalize_phone(new.phone); end if;
    if new.status <> old.status then
      if new.status = 'notified' then new.notified_at := now(); end if;
      if new.status = 'seated'   then new.seated_at := now(); new.cleared_at := null; end if;
      if new.status in ('cancelled','noshow') then new.removed_at := now(); end if;
      if new.status = 'waiting' then
        new.seated_at := null; new.removed_at := null; new.table_id := null; new.cleared_at := null;
      end if;
    end if;
  end if;
  return new;
end $$;

create or replace function public.keep_business()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' then new.business_id := old.business_id; end if;
  if tg_table_name = 'reservations' then
    if tg_op = 'INSERT' then
      new.phone := public.normalize_phone(new.phone);
    elsif new.phone is distinct from old.phone then
      new.phone := public.normalize_phone(new.phone);
    end if;
  end if;
  return new;
end $$;

drop trigger if exists dining_tables_keep on public.dining_tables;
create trigger dining_tables_keep before update on public.dining_tables
  for each row execute function public.keep_business();
drop trigger if exists reservations_keep on public.reservations;
create trigger reservations_keep before insert or update on public.reservations
  for each row execute function public.keep_business();

-- A table or party must belong to the same business it's used in.
create or replace function public.check_same_business()
returns trigger language plpgsql as $$
begin
  if new.table_id is not null and not exists (
       select 1 from public.dining_tables t where t.id = new.table_id and t.business_id = new.business_id) then
    raise exception 'table belongs to another business' using errcode = '42501';
  end if;
  if tg_table_name = 'parties' then
    if new.reservation_id is not null and not exists (
         select 1 from public.reservations r where r.id = new.reservation_id and r.business_id = new.business_id) then
      raise exception 'reservation belongs to another business' using errcode = '42501';
    end if;
  end if;
  if tg_table_name = 'reservations' then
    if new.party_id is not null and not exists (
         select 1 from public.parties p where p.id = new.party_id and p.business_id = new.business_id) then
      raise exception 'party belongs to another business' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists parties_same_biz on public.parties;
create trigger parties_same_biz after insert or update on public.parties
  for each row execute function public.check_same_business();
drop trigger if exists reservations_same_biz on public.reservations;
create trigger reservations_same_biz after insert or update on public.reservations
  for each row execute function public.check_same_business();

-- ---------- Row-level security ----------
alter table public.dining_tables enable row level security;
alter table public.reservations  enable row level security;

drop policy if exists tbl_read   on public.dining_tables;
drop policy if exists tbl_insert on public.dining_tables;
drop policy if exists tbl_update on public.dining_tables;
drop policy if exists tbl_delete on public.dining_tables;
create policy tbl_read   on public.dining_tables for select to authenticated using (public.is_member(business_id));
create policy tbl_insert on public.dining_tables for insert to authenticated
  with check (public.is_member(business_id, array['owner','manager']));
create policy tbl_update on public.dining_tables for update to authenticated   -- hosts mark tables bussed
  using (public.is_member(business_id)) with check (public.is_member(business_id));
create policy tbl_delete on public.dining_tables for delete to authenticated
  using (public.is_member(business_id, array['owner','manager']));

drop policy if exists res_read   on public.reservations;
drop policy if exists res_insert on public.reservations;
drop policy if exists res_update on public.reservations;
drop policy if exists res_delete on public.reservations;
create policy res_read   on public.reservations for select to authenticated using (public.is_member(business_id));
create policy res_insert on public.reservations for insert to authenticated with check (public.is_member(business_id));
create policy res_update on public.reservations for update to authenticated
  using (public.is_member(business_id)) with check (public.is_member(business_id));
create policy res_delete on public.reservations for delete to authenticated
  using (public.is_member(business_id, array['owner','manager']));

-- ---------- Live updates ----------
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='dining_tables') then
      alter publication supabase_realtime add table public.dining_tables;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename='reservations') then
      alter publication supabase_realtime add table public.reservations;
    end if;
  end if;
end $$;
