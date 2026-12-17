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
alter table public.businesses add column if not exists booking_max_party   int     not null default 10;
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
