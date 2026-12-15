-- ============================================================================
-- Tenant isolation + subscription secret protection
--
-- Fixes three production blockers:
--   1. Every signed-in user shared one inventory (RLS policy used `true`).
--   2. `barcode` was globally unique, so two shops could not stock the same
--      product.
--   3. `select('*')` on subscriptions exposed approval_token / revoke_token /
--      verification_token to the buyer. Possession of approval_token is the
--      only check in approve-payment, so a buyer could self-activate Pro.
--
-- Apply BEFORE shipping the matching app build (it changes barcode conflict
-- handling to `user_id,barcode`).
--
-- Existing rows: if the project has exactly one auth user, all unowned rows
-- are assigned to that user. If you already have real data from multiple
-- merchants, stop and assign `user_id` manually before creating the unique
-- index.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Inventory: one row set per auth user
-- ---------------------------------------------------------------------------
create table if not exists public.inventory (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  barcode text not null,
  item_name text not null,
  price double precision default 0,
  quantity integer default 1,
  scanned_at timestamptz default now(),
  created_at timestamptz default now()
);

alter table public.inventory
  add column if not exists user_id uuid references auth.users(id) on delete cascade;

-- Drop any legacy UNIQUE constraint that covers only barcode.
do $$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.conrelid = 'public.inventory'::regclass
      and c.contype = 'u'
      and a.attname = 'barcode'
  loop
    execute format('alter table public.inventory drop constraint %I', v_conname);
  end loop;
end $$;

drop index if exists public.inventory_barcode_key;

-- Backfill only when ownership is unambiguous.
do $$
declare
  v_users integer;
  v_owner uuid;
begin
  select count(*) into v_users from auth.users;
  if v_users = 1 then
    select id into v_owner from auth.users limit 1;
    update public.inventory set user_id = v_owner where user_id is null;
  end if;
end $$;

alter table public.inventory alter column user_id set default auth.uid();

do $$
begin
  if not exists (select 1 from public.inventory where user_id is null) then
    alter table public.inventory alter column user_id set not null;
  end if;
end $$;

create unique index if not exists inventory_user_barcode_key
  on public.inventory (user_id, barcode);

create index if not exists inventory_user_id_idx
  on public.inventory (user_id);

alter table public.inventory enable row level security;

drop policy if exists inventory_access on public.inventory;
drop policy if exists inventory_owner_all on public.inventory;

create policy inventory_owner_all on public.inventory
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

revoke all on public.inventory from anon;
grant select, insert, update, delete on public.inventory to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Subscriptions: read your own row, but never the token columns
-- ---------------------------------------------------------------------------
alter table public.subscriptions enable row level security;

alter table public.subscriptions add column if not exists expires_at timestamptz;
alter table public.subscriptions add column if not exists provider text;
alter table public.subscriptions add column if not exists provider_order_id text;

drop policy if exists subscriptions_access on public.subscriptions;
drop policy if exists "Users can read their own subscription" on public.subscriptions;
drop policy if exists subscriptions_select_own on public.subscriptions;

create policy subscriptions_select_own on public.subscriptions
  for select
  to authenticated
  using (auth.uid() = user_id);

-- Remove table-wide read access first, then grant only the columns the app
-- actually renders. `select('*')` will now fail by design.
revoke all on public.subscriptions from anon, authenticated;

grant select (
  id,
  user_id,
  plan,
  amount,
  currency,
  status,
  created_at,
  expires_at,
  provider,
  provider_order_id
) on public.subscriptions to authenticated;

-- Service role keeps full access for the Edge Functions (approve/reject,
-- Surfboard webhook, entitlement refresh).
