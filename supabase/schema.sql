-- ============================================================
-- Mesa Waitlist — database schema (Supabase / Postgres)
-- Paste this whole file into Supabase → SQL Editor → Run.
-- Safe to run once on a fresh project.
-- ============================================================

create extension if not exists pgcrypto;

-- ---------- Businesses (one row per restaurant / customer) ----------
create table public.businesses (
  id            uuid primary key default gen_random_uuid(),
  slug          text not null unique
                check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  name          text not null check (char_length(name) between 1 and 80),
  brand_color   text not null default '#9C4A26'
                check (brand_color ~ '^#[0-9A-Fa-f]{6}$'),
  sms_ready     text not null default 'Hi {name}! Your table at {business} is ready. Please check in with the host within 10 minutes. Gracias!'
                check (char_length(sms_ready) <= 320),
  sms_added     text not null default 'Hi {name}, you''re on the waitlist at {business}! Estimated wait: about {wait} min. See your spot in line: {link}'
                check (char_length(sms_added) <= 320),
  self_checkin  boolean not null default false,
  seat_options  text[] not null default array['Any','Inside','Patio','Bar','Booth'],
  quote_options int[]  not null default array[5,10,15,20,25,30,45,60],
  created_at    timestamptz not null default now()
);

-- Platform-only settings (Twilio number, plan). No client access at all.
create table public.business_private (
  business_id uuid primary key references public.businesses on delete cascade,
  sms_from    text,                       -- Twilio number for this business, e.g. +13605551234
  plan        text not null default 'trial',
  created_at  timestamptz not null default now()
);

-- ---------- Staff ----------
create table public.members (
  business_id uuid not null references public.businesses on delete cascade,
  user_id     uuid not null references auth.users on delete cascade,
  role        text not null check (role in ('owner','manager','host')),
  email       text,
  created_at  timestamptz not null default now(),
  primary key (business_id, user_id)
);
create index members_user_idx on public.members(user_id);

-- ---------- Waitlist parties ----------
create table public.parties (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses on delete cascade,
  name         text not null check (char_length(name) between 1 and 60),
  phone        text check (phone ~ '^\+[1-9][0-9]{9,14}$'),
  size         int  not null check (size between 1 and 99),
  quote_min    int  check (quote_min between 0 and 600),
  seat         text check (char_length(seat) <= 30),
  tags         text[] not null default '{}',
  notes        text check (char_length(notes) <= 300),
  status       text not null default 'waiting'
               check (status in ('waiting','notified','seated','cancelled','noshow')),
  source       text not null default 'host' check (source in ('host','guest')),
  public_token uuid not null unique default gen_random_uuid(),
  added_at     timestamptz not null default now(),
  notified_at  timestamptz,
  seated_at    timestamptz,
  removed_at   timestamptz,
  created_by   uuid default auth.uid()
);
create index parties_board_idx on public.parties(business_id, status, added_at);

-- ---------- Text message log ----------
create table public.messages (
  id          bigint generated always as identity primary key,
  business_id uuid not null references public.businesses on delete cascade,
  party_id    uuid references public.parties on delete set null,
  to_phone    text not null,
  body        text not null,
  kind        text not null,              -- 'ready' | 'added' | 'custom'
  status      text not null,              -- 'sent' | 'failed'
  provider_id text,
  error       text,
  sent_by     uuid,
  created_at  timestamptz not null default now()
);
create index messages_business_idx on public.messages(business_id, created_at desc);

-- ============================================================
-- Helpers
-- ============================================================
create or replace function public.is_member(b uuid, roles text[] default array['owner','manager','host'])
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.members
    where business_id = b and user_id = auth.uid() and role = any(roles)
  );
$$;

create or replace function public.normalize_phone(p text)
returns text language plpgsql immutable as $$
declare d text := regexp_replace(coalesce(p,''), '\D', '', 'g');
begin
  if d = '' then return null; end if;
  if length(d) = 10 then return '+1' || d; end if;
  if length(d) = 11 and left(d,1) = '1' then return '+' || d; end if;
  if length(d) between 11 and 15 then return '+' || d; end if;
  raise exception 'invalid phone number' using errcode = '22023';
end $$;

-- Keep timestamps honest whatever the client sends.
create or replace function public.parties_stamp()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.added_at := now();
    new.phone := public.normalize_phone(new.phone);
  else
    new.business_id := old.business_id;          -- parties never move between businesses
    new.public_token := old.public_token;
    new.added_at := old.added_at;
    if new.phone is distinct from old.phone then new.phone := public.normalize_phone(new.phone); end if;
    if new.status <> old.status then
      if new.status = 'notified' then new.notified_at := now(); end if;
      if new.status = 'seated'   then new.seated_at := now(); end if;
      if new.status in ('cancelled','noshow') then new.removed_at := now(); end if;
      if new.status = 'waiting' then new.seated_at := null; new.removed_at := null; end if;
    end if;
  end if;
  return new;
end $$;
create trigger parties_stamp before insert or update on public.parties
  for each row execute function public.parties_stamp();

-- ============================================================
-- Row-level security
-- ============================================================
alter table public.businesses       enable row level security;
alter table public.business_private enable row level security;
alter table public.members          enable row level security;
alter table public.parties          enable row level security;
alter table public.messages         enable row level security;

create policy biz_read   on public.businesses for select to authenticated using (public.is_member(id));
create policy biz_update on public.businesses for update to authenticated
  using (public.is_member(id, array['owner','manager'])) with check (public.is_member(id, array['owner','manager']));

create policy mem_read   on public.members for select to authenticated using (public.is_member(business_id));
create policy mem_update on public.members for update to authenticated
  using (public.is_member(business_id, array['owner']) and user_id <> auth.uid())
  with check (public.is_member(business_id, array['owner']));
create policy mem_delete on public.members for delete to authenticated
  using (public.is_member(business_id, array['owner']) and user_id <> auth.uid());

create policy party_read   on public.parties for select to authenticated using (public.is_member(business_id));
create policy party_insert on public.parties for insert to authenticated with check (public.is_member(business_id));
create policy party_update on public.parties for update to authenticated
  using (public.is_member(business_id)) with check (public.is_member(business_id));
create policy party_delete on public.parties for delete to authenticated
  using (public.is_member(business_id, array['owner','manager']));

create policy msg_read on public.messages for select to authenticated using (public.is_member(business_id));
-- business_private: no policies → only the server (service role) can touch it.

-- ============================================================
-- Functions the app calls
-- ============================================================

-- Sign-up flow: a signed-in user creates their business and becomes owner.
create or replace function public.create_business(p_name text, p_slug text)
returns public.businesses language plpgsql security definer set search_path = public as $$
declare b public.businesses;
begin
  if auth.uid() is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if (select count(*) from public.members where user_id = auth.uid() and role = 'owner') >= 3 then
    raise exception 'business limit reached' using errcode = '54000';
  end if;
  insert into public.businesses(name, slug) values (trim(p_name), lower(trim(p_slug))) returning * into b;
  insert into public.business_private(business_id) values (b.id);
  insert into public.members(business_id, user_id, role, email)
    values (b.id, auth.uid(), 'owner', auth.jwt() ->> 'email');
  return b;
end $$;

-- Guest status page: "You're #3 in line".
create or replace function public.get_party_status(p_token uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business',    b.name,
    'brand_color', b.brand_color,
    'name',        split_part(p.name, ' ', 1),
    'size',        p.size,
    'status',      p.status,
    'quote_min',   p.quote_min,
    'added_at',    p.added_at,
    'position',    case when p.status in ('waiting','notified') then (
                     select count(*) + 1 from public.parties q
                     where q.business_id = p.business_id
                       and q.status in ('waiting','notified')
                       and q.added_at < p.added_at) end
  )
  from public.parties p join public.businesses b on b.id = p.business_id
  where p.public_token = p_token
    and p.added_at > now() - interval '1 day';
$$;

-- Guest leaves the line from their status page.
create or replace function public.guest_cancel(p_token uuid)
returns boolean language sql security definer set search_path = public as $$
  with u as (
    update public.parties set status = 'cancelled'
    where public_token = p_token and status in ('waiting','notified')
      and added_at > now() - interval '1 day'
    returning 1)
  select exists (select 1 from u);
$$;

-- QR self check-in page info.
create or replace function public.get_join_info(p_slug text)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'name', b.name, 'brand_color', b.brand_color, 'open', b.self_checkin,
    'waiting', (select count(*) from public.parties p
                where p.business_id = b.id and p.status in ('waiting','notified')))
  from public.businesses b where b.slug = lower(p_slug);
$$;

-- QR self check-in: guest adds themselves. Returns their status-page token.
create or replace function public.guest_join(p_slug text, p_name text, p_phone text, p_size int)
returns uuid language plpgsql security definer set search_path = public as $$
declare b public.businesses; ph text; tok uuid;
begin
  select * into b from public.businesses where slug = lower(p_slug);
  if b.id is null or not b.self_checkin then
    raise exception 'check-in is closed' using errcode = '42501';
  end if;
  ph := public.normalize_phone(p_phone);
  if ph is null then raise exception 'phone required' using errcode = '22023'; end if;
  if p_size is null or p_size < 1 or p_size > 20 then
    raise exception 'invalid party size' using errcode = '22023';
  end if;
  -- Same phone already in line → hand back their existing spot.
  select public_token into tok from public.parties
    where business_id = b.id and phone = ph and status in ('waiting','notified')
    order by added_at desc limit 1;
  if tok is not null then return tok; end if;
  if (select count(*) from public.parties where business_id = b.id and source = 'guest'
        and added_at > now() - interval '1 hour') >= 60 then
    raise exception 'too many check-ins, please see the host' using errcode = '54000';
  end if;
  insert into public.parties(business_id, name, phone, size, source, created_by)
    values (b.id, left(trim(p_name), 60), ph, p_size, 'guest', null)
    returning public_token into tok;
  return tok;
end $$;

-- ============================================================
-- Permissions
-- ============================================================
revoke all on function public.create_business(text,text)                from public, anon;
revoke all on function public.get_party_status(uuid)                     from public;
revoke all on function public.guest_cancel(uuid)                         from public;
revoke all on function public.get_join_info(text)                        from public;
revoke all on function public.guest_join(text,text,text,int)             from public;
grant execute on function public.create_business(text,text)              to authenticated;
grant execute on function public.get_party_status(uuid)                  to anon, authenticated;
grant execute on function public.guest_cancel(uuid)                      to anon, authenticated;
grant execute on function public.get_join_info(text)                     to anon, authenticated;
grant execute on function public.guest_join(text,text,text,int)          to anon, authenticated;

-- Live updates for the host screen.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.parties;
  end if;
end $$;

-- ============================================================
-- Included update 002 (floor plan + reservations)
-- ============================================================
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

-- ============================================================
-- Included update 003 (rooms + bar counters)
-- ============================================================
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

-- ============================================================
-- Included update 004 (online booking)
-- ============================================================
-- ============================================================
-- Mesa update 004 — online reservations (guest booking link + QR)
-- Run once in Supabase → SQL Editor after update-003. Safe to re-run.
-- Nothing is deleted.
-- ============================================================

-- ---------- Booking settings per business ----------
alter table public.businesses add column if not exists booking_enabled     boolean not null default false;
alter table public.businesses add column if not exists booking_open        time    not null default '07:00';
alter table public.businesses add column if not exists booking_last        time    not null default '14:30';
alter table public.businesses add column if not exists booking_slot_min    int     not null default 30;
alter table public.businesses add column if not exists booking_cap         int     not null default 20;   -- guests per time slot
alter table public.businesses add column if not exists booking_min_party   int     not null default 1;
alter table public.businesses add column if not exists booking_max_party   int     not null default 18;
alter table public.businesses add column if not exists booking_days_ahead  int     not null default 30;
alter table public.businesses add column if not exists booking_closed_days int[]   not null default '{}';  -- 0 = Sunday … 6 = Saturday
alter table public.businesses add column if not exists booking_note        text;

alter table public.businesses drop constraint if exists businesses_booking_check;
alter table public.businesses add constraint businesses_booking_check check (
  booking_slot_min in (15, 30, 60)
  and booking_cap between 1 and 500
  and booking_min_party between 1 and 99
  and booking_max_party between booking_min_party and 99
  and booking_days_ahead between 1 and 365
  and booking_last >= booking_open
  and (booking_note is null or char_length(booking_note) <= 300)
);

-- ---------- Reservations: guest link, email, text consent ----------
alter table public.reservations add column if not exists public_token uuid not null default gen_random_uuid();
create unique index if not exists reservations_token_idx on public.reservations(public_token);
alter table public.reservations add column if not exists email text;
alter table public.reservations drop constraint if exists reservations_email_check;
alter table public.reservations add constraint reservations_email_check
  check (email is null or (char_length(email) <= 120 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'));
alter table public.reservations add column if not exists sms_consent boolean not null default true;

-- ============================================================
-- Functions the public booking page calls (no login)
-- ============================================================

-- Page header + rules.
create or replace function public.get_booking_info(p_slug text)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'name', b.name, 'brand_color', b.brand_color, 'enabled', b.booking_enabled,
    'open', to_char(b.booking_open, 'HH24:MI'), 'last', to_char(b.booking_last, 'HH24:MI'),
    'slot_min', b.booking_slot_min, 'min_party', b.booking_min_party, 'max_party', b.booking_max_party,
    'days_ahead', b.booking_days_ahead, 'closed_days', b.booking_closed_days, 'note', b.booking_note,
    'timezone', b.timezone, 'today', to_char((now() at time zone b.timezone)::date, 'YYYY-MM-DD'))
  from public.businesses b where b.slug = lower(p_slug);
$$;

-- Times for one day, each marked available or not for this party size.
create or replace function public.get_booking_slots(p_slug text, p_date date, p_size int)
returns json language plpgsql stable security definer set search_path = public as $$
declare b public.businesses; today date; out json;
begin
  select * into b from public.businesses where slug = lower(p_slug);
  if b.id is null or not b.booking_enabled then return '[]'::json; end if;
  today := (now() at time zone b.timezone)::date;
  if p_date < today or p_date > today + b.booking_days_ahead
     or extract(dow from p_date)::int = any(b.booking_closed_days)
     or p_size is null or p_size < b.booking_min_party or p_size > b.booking_max_party then
    return '[]'::json;
  end if;
  select coalesce(json_agg(json_build_object(
           'time', to_char(ts, 'HH24:MI'),
           'starts_at', ts at time zone b.timezone,
           'available', (ts at time zone b.timezone) > now() + interval '15 minutes'
                        and coalesce((select sum(r.size) from public.reservations r
                                      where r.business_id = b.id and r.status in ('booked','arrived')
                                        and r.starts_at >= ts at time zone b.timezone
                                        and r.starts_at <  (ts at time zone b.timezone) + make_interval(mins => b.booking_slot_min)), 0)
                            + p_size <= b.booking_cap)
         order by ts), '[]'::json)
    into out
  from generate_series(p_date + b.booking_open, p_date + b.booking_last, make_interval(mins => b.booking_slot_min)) as g(ts);
  return out;
end $$;

-- Book it. Returns the guest's private reservation link token.
create or replace function public.guest_book(
  p_slug text, p_name text, p_phone text, p_email text, p_size int,
  p_starts_at timestamptz, p_notes text, p_sms_consent boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare b public.businesses; local_ts timestamp; d date; t time; ph text; taken int; tok uuid;
begin
  select * into b from public.businesses where slug = lower(p_slug) for update;   -- one booking at a time per restaurant
  if b.id is null or not b.booking_enabled then
    raise exception 'online booking is closed' using errcode = '42501';
  end if;
  if p_size is null or p_size < b.booking_min_party or p_size > b.booking_max_party then
    raise exception 'party size not available online' using errcode = '22023';
  end if;
  if char_length(trim(coalesce(p_name, ''))) < 1 then raise exception 'name required' using errcode = '22023'; end if;
  ph := public.normalize_phone(p_phone);
  if ph is null then raise exception 'phone required' using errcode = '22023'; end if;

  local_ts := p_starts_at at time zone b.timezone;
  d := local_ts::date; t := local_ts::time;
  if p_starts_at < now() + interval '15 minutes'
     or d > (now() at time zone b.timezone)::date + b.booking_days_ahead
     or extract(dow from d)::int = any(b.booking_closed_days)
     or t < b.booking_open or t > b.booking_last
     or (extract(epoch from (t - b.booking_open)) / 60)::int % b.booking_slot_min <> 0 then
    raise exception 'that time is not available' using errcode = '22023';
  end if;

  select coalesce(sum(size), 0) into taken from public.reservations
   where business_id = b.id and status in ('booked','arrived')
     and starts_at >= p_starts_at and starts_at < p_starts_at + make_interval(mins => b.booking_slot_min);
  if taken + p_size > b.booking_cap then
    raise exception 'that time just filled up' using errcode = '22023';
  end if;

  if exists (select 1 from public.reservations
              where business_id = b.id and phone = ph and status in ('booked','arrived')
                and (starts_at at time zone b.timezone)::date = d) then
    raise exception 'you already have a reservation that day' using errcode = '23505';
  end if;
  if (select count(*) from public.reservations where business_id = b.id and source = 'online'
        and created_at > now() - interval '1 hour') >= 40 then
    raise exception 'too many online bookings, please call' using errcode = '54000';
  end if;

  insert into public.reservations(business_id, name, phone, email, size, starts_at, duration_min,
                                  notes, source, sms_consent, created_by)
  values (b.id, left(trim(p_name), 60), ph, nullif(lower(trim(coalesce(p_email, ''))), ''), p_size, p_starts_at,
          coalesce(b.res_duration_min, 90), nullif(left(trim(coalesce(p_notes, '')), 300), ''), 'online',
          coalesce(p_sms_consent, false), null)
  returning public_token into tok;
  return tok;
end $$;

-- Guest's own reservation page.
create or replace function public.get_guest_reservation(p_token uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business', b.name, 'brand_color', b.brand_color, 'slug', b.slug, 'timezone', b.timezone,
    'name', split_part(r.name, ' ', 1), 'size', r.size, 'starts_at', r.starts_at, 'status', r.status,
    'can_cancel', r.status = 'booked' and r.starts_at > now())
  from public.reservations r join public.businesses b on b.id = r.business_id
  where r.public_token = p_token and r.starts_at > now() - interval '2 days';
$$;

create or replace function public.guest_cancel_reservation(p_token uuid)
returns boolean language sql security definer set search_path = public as $$
  with u as (
    update public.reservations set status = 'cancelled'
    where public_token = p_token and status = 'booked' and starts_at > now()
    returning 1)
  select exists (select 1 from u);
$$;

revoke all on function public.get_booking_info(text)                                       from public;
revoke all on function public.get_booking_slots(text, date, int)                           from public;
revoke all on function public.guest_book(text,text,text,text,int,timestamptz,text,boolean) from public;
revoke all on function public.get_guest_reservation(uuid)                                  from public;
revoke all on function public.guest_cancel_reservation(uuid)                               from public;
grant execute on function public.get_booking_info(text)                                       to anon, authenticated;
grant execute on function public.get_booking_slots(text, date, int)                           to anon, authenticated;
grant execute on function public.guest_book(text,text,text,text,int,timestamptz,text,boolean) to anon, authenticated;
grant execute on function public.get_guest_reservation(uuid)                                  to anon, authenticated;
grant execute on function public.guest_cancel_reservation(uuid)                               to anon, authenticated;

-- ============================================================
-- Included update 005 (branding photo + logo)
-- ============================================================
-- ============================================================
-- Mesa update 005 — restaurant photo + logo on guest pages
-- Run once in Supabase → SQL Editor after update-004. Safe to re-run.
-- Nothing is deleted.
-- ============================================================

alter table public.businesses add column if not exists cover_url text;
alter table public.businesses add column if not exists logo_url  text;
alter table public.businesses drop constraint if exists businesses_branding_check;
alter table public.businesses add constraint businesses_branding_check check (
  (cover_url is null or (cover_url ~ '^https://' and char_length(cover_url) <= 500)) and
  (logo_url  is null or (logo_url  ~ '^https://' and char_length(logo_url)  <= 500)));

-- ---------- Image storage: anyone can view, only a business's owner/manager can upload ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('branding', 'branding', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp'];

-- Files live under <business id>/..., so the folder name says whose they are.
create or replace function public.branding_owner(object_name text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare folder text := split_part(object_name, '/', 1);
begin
  if folder !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  return public.is_member(folder::uuid, array['owner','manager']);
end $$;

drop policy if exists "branding read"   on storage.objects;
drop policy if exists "branding insert" on storage.objects;
drop policy if exists "branding update" on storage.objects;
drop policy if exists "branding delete" on storage.objects;
create policy "branding read"   on storage.objects for select to anon, authenticated using (bucket_id = 'branding');
create policy "branding insert" on storage.objects for insert to authenticated with check (bucket_id = 'branding' and public.branding_owner(name));
create policy "branding update" on storage.objects for update to authenticated using (bucket_id = 'branding' and public.branding_owner(name)) with check (bucket_id = 'branding' and public.branding_owner(name));
create policy "branding delete" on storage.objects for delete to authenticated using (bucket_id = 'branding' and public.branding_owner(name));

-- ---------- Guest pages also get the photo and logo ----------
create or replace function public.get_join_info(p_slug text)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'name', b.name, 'brand_color', b.brand_color, 'open', b.self_checkin,
    'cover_url', b.cover_url, 'logo_url', b.logo_url,
    'waiting', (select count(*) from public.parties p
                where p.business_id = b.id and p.status in ('waiting','notified')))
  from public.businesses b where b.slug = lower(p_slug);
$$;

create or replace function public.get_party_status(p_token uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business',    b.name,
    'brand_color', b.brand_color,
    'cover_url',   b.cover_url,
    'logo_url',    b.logo_url,
    'name',        split_part(p.name, ' ', 1),
    'size',        p.size,
    'status',      p.status,
    'quote_min',   p.quote_min,
    'added_at',    p.added_at,
    'position',    case when p.status in ('waiting','notified') then (
                     select count(*) + 1 from public.parties q
                     where q.business_id = p.business_id
                       and q.status in ('waiting','notified')
                       and q.added_at < p.added_at) end
  )
  from public.parties p join public.businesses b on b.id = p.business_id
  where p.public_token = p_token
    and p.added_at > now() - interval '1 day';
$$;

create or replace function public.get_booking_info(p_slug text)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'name', b.name, 'brand_color', b.brand_color, 'enabled', b.booking_enabled,
    'cover_url', b.cover_url, 'logo_url', b.logo_url,
    'open', to_char(b.booking_open, 'HH24:MI'), 'last', to_char(b.booking_last, 'HH24:MI'),
    'slot_min', b.booking_slot_min, 'min_party', b.booking_min_party, 'max_party', b.booking_max_party,
    'days_ahead', b.booking_days_ahead, 'closed_days', b.booking_closed_days, 'note', b.booking_note,
    'timezone', b.timezone, 'today', to_char((now() at time zone b.timezone)::date, 'YYYY-MM-DD'))
  from public.businesses b where b.slug = lower(p_slug);
$$;

create or replace function public.get_guest_reservation(p_token uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business', b.name, 'brand_color', b.brand_color, 'slug', b.slug, 'timezone', b.timezone,
    'cover_url', b.cover_url, 'logo_url', b.logo_url,
    'name', split_part(r.name, ' ', 1), 'size', r.size, 'starts_at', r.starts_at, 'status', r.status,
    'can_cancel', r.status = 'booked' and r.starts_at > now())
  from public.reservations r join public.businesses b on b.id = r.business_id
  where r.public_token = p_token and r.starts_at > now() - interval '2 days';
$$;

revoke all on function public.branding_owner(text) from public;
grant execute on function public.branding_owner(text) to authenticated;
-- ============================================================
-- Mesa update 006: guest feedback + Google review requests
-- Safe to run more than once. Run in Supabase → SQL Editor.
-- ============================================================

-- ---------- Settings ----------
alter table public.businesses add column if not exists google_review_url text;
alter table public.businesses add column if not exists sms_review text not null
  default 'Thanks for joining us at {business}, {name}! How was everything? Tell us in 10 seconds: {link}';
alter table public.businesses drop constraint if exists businesses_google_review_url_check;
alter table public.businesses add constraint businesses_google_review_url_check
  check (google_review_url is null or (google_review_url ~ '^https://' and char_length(google_review_url) <= 500));
alter table public.businesses drop constraint if exists businesses_sms_review_check;
alter table public.businesses add constraint businesses_sms_review_check
  check (char_length(sms_review) <= 320);

alter table public.parties add column if not exists review_asked_at timestamptz;

-- When a table is marked bussed: ask the host to send the review text, send it, or do nothing.
alter table public.businesses add column if not exists review_trigger text not null default 'prompt';
alter table public.businesses drop constraint if exists businesses_review_trigger_check;
alter table public.businesses add constraint businesses_review_trigger_check
  check (review_trigger in ('prompt','auto','off'));


-- ---------- Feedback (one per visit) ----------
create table if not exists public.feedback (
  id                uuid primary key default gen_random_uuid(),
  business_id       uuid not null references public.businesses on delete cascade,
  party_id          uuid unique references public.parties on delete set null,
  public_token      uuid not null unique default gen_random_uuid(),
  guest_name        text check (char_length(guest_name) <= 60),
  party_size        int,
  rating            smallint check (rating between 1 and 5),
  comment           text check (char_length(comment) <= 1000),
  created_at        timestamptz not null default now(),
  submitted_at      timestamptz,
  google_clicked_at timestamptz
);
create index if not exists feedback_business_idx on public.feedback(business_id, created_at desc);

alter table public.feedback enable row level security;
drop policy if exists fb_read   on public.feedback;
drop policy if exists fb_delete on public.feedback;
create policy fb_read   on public.feedback for select to authenticated using (public.is_member(business_id));
create policy fb_delete on public.feedback for delete to authenticated
  using (public.is_member(business_id, array['owner','manager']));
-- Rows are created only through request_feedback() and filled only through submit_feedback().

do $$ begin
  alter publication supabase_realtime add table public.feedback;
exception when others then null; end $$;

-- ---------- Staff: get (or make) the feedback link for a seated party ----------
create or replace function public.request_feedback(p_party uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare p public.parties; t uuid;
begin
  select * into p from public.parties where id = p_party;
  if p.id is null or not public.is_member(p.business_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select public_token into t from public.feedback where party_id = p.id;
  if t is null then
    insert into public.feedback (business_id, party_id, guest_name, party_size)
    values (p.business_id, p.id, p.name, p.size)
    on conflict (party_id) do nothing
    returning public_token into t;
    if t is null then select public_token into t from public.feedback where party_id = p.id; end if;
  end if;
  return t;
end $$;
revoke all on function public.request_feedback(uuid) from public, anon;
grant execute on function public.request_feedback(uuid) to authenticated;

-- ---------- Guest page ----------
create or replace function public.get_feedback(p_token uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business',    b.name,
    'brand_color', b.brand_color,
    'cover_url',   b.cover_url,
    'logo_url',    b.logo_url,
    'google_url',  b.google_review_url,
    'name',        split_part(coalesce(f.guest_name, ''), ' ', 1),
    'rating',      f.rating,
    'comment',     f.comment,
    'submitted',   f.submitted_at is not null
  )
  from public.feedback f join public.businesses b on b.id = f.business_id
  where f.public_token = p_token
    and f.created_at > now() - interval '30 days';
$$;

create or replace function public.submit_feedback(p_token uuid, p_rating int, p_comment text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_rating is null or p_rating < 1 or p_rating > 5 then
    raise exception 'pick 1 to 5 stars' using errcode = '22023';
  end if;
  update public.feedback
     set rating = p_rating,
         comment = nullif(left(trim(coalesce(p_comment, '')), 1000), ''),
         submitted_at = now()
   where public_token = p_token
     and created_at > now() - interval '30 days';
  return found;
end $$;

create or replace function public.feedback_google_click(p_token uuid)
returns void language sql security definer set search_path = public as $$
  update public.feedback set google_clicked_at = coalesce(google_clicked_at, now())
  where public_token = p_token and created_at > now() - interval '30 days';
$$;

grant execute on function public.get_feedback(uuid)              to anon, authenticated;
grant execute on function public.submit_feedback(uuid, int, text) to anon, authenticated;
grant execute on function public.feedback_google_click(uuid)     to anon, authenticated;
-- ============================================================
-- Mesa update 007: restaurant pagers on the waitlist
-- Safe to run more than once. Run in Supabase → SQL Editor.
-- ============================================================
alter table public.parties add column if not exists pager smallint;
alter table public.parties drop constraint if exists parties_pager_check;
alter table public.parties add constraint parties_pager_check check (pager is null or pager between 1 and 999);
-- ============================================================
-- Mesa update 008: combine tables for big parties
-- Safe to run more than once. Run in Supabase → SQL Editor.
-- ============================================================
-- table_id stays the party's main table; joined_table_ids are the extra tables pushed together with it.
alter table public.parties add column if not exists joined_table_ids uuid[] not null default '{}';
alter table public.parties drop constraint if exists parties_joined_tables_check;
alter table public.parties add constraint parties_joined_tables_check
  check (cardinality(joined_table_ids) <= 12 and (cardinality(joined_table_ids) = 0 or table_id is not null));

-- Every joined table must belong to the same business.
create or replace function public.check_joined_tables()
returns trigger language plpgsql as $$
begin
  if cardinality(new.joined_table_ids) > 0 and exists (
       select 1 from unnest(new.joined_table_ids) j(id)
       where not exists (select 1 from public.dining_tables t where t.id = j.id and t.business_id = new.business_id)) then
    raise exception 'table belongs to another business' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists parties_joined_tables on public.parties;
create trigger parties_joined_tables after insert or update of joined_table_ids, business_id on public.parties
  for each row execute function public.check_joined_tables();
-- ============================================================
-- Mesa update 009: special event nights (e.g. Canela Nights)
-- Safe to run more than once. Run in Supabase → SQL Editor.
-- Nothing is deleted.
-- ============================================================

create table if not exists public.booking_events (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  event_date  date not null,
  title       text not null check (char_length(trim(title)) between 1 and 60),
  note        text check (char_length(note) <= 300),
  open_time   time not null default '18:00',
  last_time   time not null default '21:00',
  slot_min    int  not null default 30 check (slot_min in (15, 30, 60)),
  cap         int  not null default 20 check (cap between 1 and 500),        -- guests per time slot
  min_party   int  not null default 1  check (min_party between 1 and 99),
  max_party   int  not null default 10 check (max_party between 1 and 99),
  enabled     boolean not null default true,                                 -- open for online booking
  created_at  timestamptz not null default now(),
  unique (business_id, event_date),
  check (last_time >= open_time and max_party >= min_party)
);
create index if not exists booking_events_biz_date on public.booking_events(business_id, event_date);

alter table public.booking_events enable row level security;
drop policy if exists ev_read   on public.booking_events;
drop policy if exists ev_insert on public.booking_events;
drop policy if exists ev_update on public.booking_events;
drop policy if exists ev_delete on public.booking_events;
create policy ev_read   on public.booking_events for select to authenticated using (public.is_member(business_id));
create policy ev_insert on public.booking_events for insert to authenticated
  with check (public.is_member(business_id, array['owner','manager']));
create policy ev_update on public.booking_events for update to authenticated
  using (public.is_member(business_id, array['owner','manager'])) with check (public.is_member(business_id, array['owner','manager']));
create policy ev_delete on public.booking_events for delete to authenticated
  using (public.is_member(business_id, array['owner','manager']));

-- Which event a reservation is for (null = a regular day booking).
alter table public.reservations add column if not exists event_id uuid references public.booking_events on delete set null;

create or replace function public.check_reservation_event()
returns trigger language plpgsql as $$
begin
  if new.event_id is not null and not exists (
       select 1 from public.booking_events e where e.id = new.event_id and e.business_id = new.business_id) then
    raise exception 'event belongs to another business' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists reservations_event_biz on public.reservations;
create trigger reservations_event_biz after insert or update of event_id, business_id on public.reservations
  for each row execute function public.check_reservation_event();

-- ============================================================
-- Public booking page (no login)
-- ============================================================

-- Header + rules, now with upcoming open event nights.
create or replace function public.get_booking_info(p_slug text)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'name', b.name, 'brand_color', b.brand_color, 'enabled', b.booking_enabled,
    'cover_url', b.cover_url, 'logo_url', b.logo_url,
    'open', to_char(b.booking_open, 'HH24:MI'), 'last', to_char(b.booking_last, 'HH24:MI'),
    'slot_min', b.booking_slot_min, 'min_party', b.booking_min_party, 'max_party', b.booking_max_party,
    'days_ahead', b.booking_days_ahead, 'closed_days', b.booking_closed_days, 'note', b.booking_note,
    'timezone', b.timezone, 'today', to_char((now() at time zone b.timezone)::date, 'YYYY-MM-DD'),
    'events', coalesce((
      select json_agg(json_build_object(
               'id', e.id, 'date', to_char(e.event_date, 'YYYY-MM-DD'), 'title', e.title, 'note', e.note,
               'open', to_char(e.open_time, 'HH24:MI'), 'last', to_char(e.last_time, 'HH24:MI'),
               'min_party', e.min_party, 'max_party', e.max_party) order by e.event_date)
      from public.booking_events e
      where e.business_id = b.id and e.enabled
        and e.event_date between (now() at time zone b.timezone)::date and (now() at time zone b.timezone)::date + 180), '[]'::json))
  from public.businesses b where b.slug = lower(p_slug);
$$;

-- Times for one day (or one event night), each marked available or not for this party size.
drop function if exists public.get_booking_slots(text, date, int);
create or replace function public.get_booking_slots(p_slug text, p_date date, p_size int, p_event uuid default null)
returns json language plpgsql stable security definer set search_path = public as $$
declare b public.businesses; e public.booking_events; today date;
        v_open time; v_last time; v_slot int; v_cap int; out json;
begin
  select * into b from public.businesses where slug = lower(p_slug);
  if b.id is null then return '[]'::json; end if;
  today := (now() at time zone b.timezone)::date;
  if p_date < today or p_size is null then return '[]'::json; end if;

  if p_event is not null then
    select * into e from public.booking_events
     where id = p_event and business_id = b.id and enabled and event_date = p_date;
    if e.id is null or p_size < e.min_party or p_size > e.max_party then return '[]'::json; end if;
    v_open := e.open_time; v_last := e.last_time; v_slot := e.slot_min; v_cap := e.cap;
  else
    if not b.booking_enabled or p_date > today + b.booking_days_ahead
       or extract(dow from p_date)::int = any(b.booking_closed_days)
       or p_size < b.booking_min_party or p_size > b.booking_max_party then
      return '[]'::json;
    end if;
    v_open := b.booking_open; v_last := b.booking_last; v_slot := b.booking_slot_min; v_cap := b.booking_cap;
  end if;

  select coalesce(json_agg(json_build_object(
           'time', to_char(ts, 'HH24:MI'),
           'starts_at', ts at time zone b.timezone,
           'available', (ts at time zone b.timezone) > now() + interval '15 minutes'
                        and coalesce((select sum(r.size) from public.reservations r
                                      where r.business_id = b.id and r.status in ('booked','arrived')
                                        and r.event_id is not distinct from e.id
                                        and r.starts_at >= ts at time zone b.timezone
                                        and r.starts_at <  (ts at time zone b.timezone) + make_interval(mins => v_slot)), 0)
                            + p_size <= v_cap)
         order by ts), '[]'::json)
    into out
  from generate_series(p_date + v_open, p_date + v_last, make_interval(mins => v_slot)) as g(ts);
  return out;
end $$;

-- Book it. Returns the guest's private reservation link token.
drop function if exists public.guest_book(text, text, text, text, int, timestamptz, text, boolean);
create or replace function public.guest_book(
  p_slug text, p_name text, p_phone text, p_email text, p_size int,
  p_starts_at timestamptz, p_notes text, p_sms_consent boolean, p_event uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare b public.businesses; e public.booking_events; local_ts timestamp; d date; t time; ph text; taken int; tok uuid;
        v_open time; v_last time; v_slot int; v_cap int;
begin
  select * into b from public.businesses where slug = lower(p_slug) for update;   -- one booking at a time per restaurant
  if b.id is null then raise exception 'online booking is closed' using errcode = '42501'; end if;
  if char_length(trim(coalesce(p_name, ''))) < 1 then raise exception 'name required' using errcode = '22023'; end if;
  ph := public.normalize_phone(p_phone);
  if ph is null then raise exception 'phone required' using errcode = '22023'; end if;

  local_ts := p_starts_at at time zone b.timezone;
  d := local_ts::date; t := local_ts::time;

  if p_event is not null then
    select * into e from public.booking_events where id = p_event and business_id = b.id and enabled;
    if e.id is null then raise exception 'online booking is closed' using errcode = '42501'; end if;
    if p_size is null or p_size < e.min_party or p_size > e.max_party then
      raise exception 'party size not available online' using errcode = '22023';
    end if;
    if d <> e.event_date then raise exception 'that time is not available' using errcode = '22023'; end if;
    v_open := e.open_time; v_last := e.last_time; v_slot := e.slot_min; v_cap := e.cap;
  else
    if not b.booking_enabled then raise exception 'online booking is closed' using errcode = '42501'; end if;
    if p_size is null or p_size < b.booking_min_party or p_size > b.booking_max_party then
      raise exception 'party size not available online' using errcode = '22023';
    end if;
    if d > (now() at time zone b.timezone)::date + b.booking_days_ahead
       or extract(dow from d)::int = any(b.booking_closed_days) then
      raise exception 'that time is not available' using errcode = '22023';
    end if;
    v_open := b.booking_open; v_last := b.booking_last; v_slot := b.booking_slot_min; v_cap := b.booking_cap;
  end if;

  if p_starts_at < now() + interval '15 minutes'
     or t < v_open or t > v_last
     or (extract(epoch from (t - v_open)) / 60)::int % v_slot <> 0 then
    raise exception 'that time is not available' using errcode = '22023';
  end if;

  select coalesce(sum(size), 0) into taken from public.reservations
   where business_id = b.id and status in ('booked','arrived') and event_id is not distinct from e.id
     and starts_at >= p_starts_at and starts_at < p_starts_at + make_interval(mins => v_slot);
  if taken + p_size > v_cap then
    raise exception 'that time just filled up' using errcode = '22023';
  end if;

  if exists (select 1 from public.reservations
              where business_id = b.id and phone = ph and status in ('booked','arrived')
                and event_id is not distinct from e.id
                and (starts_at at time zone b.timezone)::date = d) then
    raise exception 'you already have a reservation that day' using errcode = '23505';
  end if;
  if (select count(*) from public.reservations where business_id = b.id and source = 'online'
        and created_at > now() - interval '1 hour') >= 40 then
    raise exception 'too many online bookings, please call' using errcode = '54000';
  end if;

  insert into public.reservations(business_id, name, phone, email, size, starts_at, duration_min,
                                  notes, source, sms_consent, created_by, event_id)
  values (b.id, left(trim(p_name), 60), ph, nullif(lower(trim(coalesce(p_email, ''))), ''), p_size, p_starts_at,
          coalesce(b.res_duration_min, 90), nullif(left(trim(coalesce(p_notes, '')), 300), ''), 'online',
          coalesce(p_sms_consent, false), null, e.id)
  returning public_token into tok;
  return tok;
end $$;

-- Guest's own reservation page: now shows the event name.
create or replace function public.get_guest_reservation(p_token uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'business', b.name, 'brand_color', b.brand_color, 'slug', b.slug, 'timezone', b.timezone,
    'cover_url', b.cover_url, 'logo_url', b.logo_url,
    'name', split_part(r.name, ' ', 1), 'size', r.size, 'starts_at', r.starts_at, 'status', r.status,
    'event', (select e.title from public.booking_events e where e.id = r.event_id),
    'can_cancel', r.status = 'booked' and r.starts_at > now())
  from public.reservations r join public.businesses b on b.id = r.business_id
  where r.public_token = p_token and r.starts_at > now() - interval '2 days';
$$;

grant execute on function public.get_booking_info(text)                          to anon, authenticated;
grant execute on function public.get_booking_slots(text, date, int, uuid)        to anon, authenticated;
grant execute on function public.guest_book(text, text, text, text, int, timestamptz, text, boolean, uuid) to anon, authenticated;
grant execute on function public.get_guest_reservation(uuid)                     to anon, authenticated;
-- ============================================================
-- Mesa update 010: a photo or flyer for each special event
-- Run after update-009. Safe to run more than once.
-- Run in Supabase → SQL Editor. Nothing is deleted.
-- ============================================================
alter table public.booking_events add column if not exists image_url text;
alter table public.booking_events drop constraint if exists booking_events_image_url_check;
alter table public.booking_events add constraint booking_events_image_url_check
  check (image_url is null or (image_url ~ '^https://' and char_length(image_url) <= 500));

-- Booking page gets each event's photo.
create or replace function public.get_booking_info(p_slug text)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'name', b.name, 'brand_color', b.brand_color, 'enabled', b.booking_enabled,
    'cover_url', b.cover_url, 'logo_url', b.logo_url,
    'open', to_char(b.booking_open, 'HH24:MI'), 'last', to_char(b.booking_last, 'HH24:MI'),
    'slot_min', b.booking_slot_min, 'min_party', b.booking_min_party, 'max_party', b.booking_max_party,
    'days_ahead', b.booking_days_ahead, 'closed_days', b.booking_closed_days, 'note', b.booking_note,
    'timezone', b.timezone, 'today', to_char((now() at time zone b.timezone)::date, 'YYYY-MM-DD'),
    'events', coalesce((
      select json_agg(json_build_object(
               'id', e.id, 'date', to_char(e.event_date, 'YYYY-MM-DD'), 'title', e.title, 'note', e.note,
               'open', to_char(e.open_time, 'HH24:MI'), 'last', to_char(e.last_time, 'HH24:MI'),
               'min_party', e.min_party, 'max_party', e.max_party, 'image_url', e.image_url) order by e.event_date)
      from public.booking_events e
      where e.business_id = b.id and e.enabled
        and e.event_date between (now() at time zone b.timezone)::date and (now() at time zone b.timezone)::date + 180), '[]'::json))
  from public.businesses b where b.slug = lower(p_slug);
$$;
grant execute on function public.get_booking_info(text) to anon, authenticated;
-- ============================================================
-- Mesa update 011: push notifications to staff phones and tablets
-- Safe to run more than once. Run in Supabase → SQL Editor.
-- Nothing is deleted.
-- ============================================================

-- One row per device that turned notifications on.
create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  user_id     uuid not null references auth.users on delete cascade,
  endpoint    text not null unique check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  p256dh      text not null check (char_length(p256dh) <= 200),
  auth        text not null check (char_length(auth) <= 100),
  kinds       text[] not null default '{join,book,cancel,feedback}',
  device      text check (char_length(device) <= 80),
  created_at  timestamptz not null default now()
);
create index if not exists push_subs_biz on public.push_subscriptions(business_id);
alter table public.push_subscriptions enable row level security;
drop policy if exists push_own_read on public.push_subscriptions;
create policy push_own_read on public.push_subscriptions for select to authenticated using (user_id = auth.uid());
-- Writes go through the functions below (a shared tablet can switch logins).

-- Each guest event alerts staff once.
create table if not exists public.push_log (key text primary key, created_at timestamptz not null default now());
alter table public.push_log enable row level security;

-- Server-only settings (the notification signing keys are created here on first use).
create table if not exists public.app_secrets (name text primary key, value text not null);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;
revoke all on public.push_log from anon, authenticated;

create or replace function public.save_push_subscription(
  p_business uuid, p_endpoint text, p_p256dh text, p_auth text, p_kinds text[], p_device text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_member(p_business) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_kinds is null or not (p_kinds <@ array['join','book','cancel','feedback']) then
    raise exception 'bad kinds' using errcode = '22023';
  end if;
  insert into public.push_subscriptions(business_id, user_id, endpoint, p256dh, auth, kinds, device)
  values (p_business, auth.uid(), p_endpoint, p_p256dh, p_auth, p_kinds, left(p_device, 80))
  on conflict (endpoint) do update
     set business_id = excluded.business_id, user_id = excluded.user_id, p256dh = excluded.p256dh,
         auth = excluded.auth, kinds = excluded.kinds, device = excluded.device;
end $$;

create or replace function public.remove_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.push_subscriptions
  where endpoint = p_endpoint and (user_id = auth.uid() or public.is_member(business_id, array['owner','manager']));
$$;

revoke all on function public.save_push_subscription(uuid, text, text, text, text[], text) from public, anon;
revoke all on function public.remove_push_subscription(text) from public, anon;
grant execute on function public.save_push_subscription(uuid, text, text, text, text[], text) to authenticated;
grant execute on function public.remove_push_subscription(text) to authenticated;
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
