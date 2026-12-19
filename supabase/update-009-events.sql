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
