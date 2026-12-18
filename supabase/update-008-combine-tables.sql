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
