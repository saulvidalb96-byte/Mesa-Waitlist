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
