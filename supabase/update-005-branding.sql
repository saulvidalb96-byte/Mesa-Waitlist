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
