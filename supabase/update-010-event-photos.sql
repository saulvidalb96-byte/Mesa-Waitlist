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
