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
