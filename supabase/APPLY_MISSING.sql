-- ============================================================================
-- ScanPluse - apply the migrations that are MISSING from the live database.
--
-- Verified against project rrevdrqnyveofsyvrtty on 2026-12-13:
--   applied : subscriptions (base + token/expiry columns), inventory (base)
--   missing : inventory.user_id + per-user RLS, subscriptions.provider*,
--             rate_limits, reorder_alert_state
--
-- Every statement is idempotent (IF NOT EXISTS / DROP POLICY IF EXISTS), so it
-- is safe to run twice.
--
-- HOW TO RUN
--   Supabase Dashboard -> SQL Editor -> New query -> paste this whole file -> Run.
--   Check the "Success. No rows returned" message, then reload the app.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 20260930000000_surfboard_provider.sql
-- ---------------------------------------------------------------------------
-- Surfboard Payments provider columns.
--
-- The `subscriptions` table already doubles as the order table (plan 'sale' is a
-- goods checkout, 'lifetime'/'monthly' are Pro entitlements). These columns let a
-- row carry the PSP that actually handled it, so a Surfboard order can be matched
-- back from a webhook without guessing.
--
-- provider           -- 'surfboard' | NULL (NULL = the legacy manual payout link flow)
-- provider_order_id  -- Surfboard orderId, the key the webhook comes back on
-- payment_link       -- the hosted paymentPageLink we handed to the customer
-- webhook_event_id   -- last processed metadata.eventId, for idempotency (at-least-once delivery)

ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS provider TEXT,
  ADD COLUMN IF NOT EXISTS provider_order_id TEXT,
  ADD COLUMN IF NOT EXISTS payment_link TEXT,
  ADD COLUMN IF NOT EXISTS webhook_event_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_provider_order
  ON subscriptions (provider_order_id)
  WHERE provider_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subscriptions_webhook_event
  ON subscriptions (webhook_event_id)
  WHERE webhook_event_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 20261026000000_rate_limits.sql
-- ---------------------------------------------------------------------------
-- ============================================================================
-- Rate limiting for Edge Functions
--
-- Fixed-window counter keyed by an arbitrary bucket string (e.g.
-- "telemetry:203.0.113.7"). The Edge Function calls the RPC with the service
-- role; no client can execute it.
--
-- Apply before deploying functions/_shared/http.ts.
-- ============================================================================

create table if not exists public.rate_limits (
  "key" text primary key,
  window_start timestamptz not null default now(),
  "count" integer not null default 0
);

alter table public.rate_limits enable row level security;

-- No policies on purpose: only the service role (which bypasses RLS) may touch
-- this table. Revoking grants is belt-and-braces.
revoke all on public.rate_limits from anon, authenticated;

create or replace function public.consume_rate_limit(
  p_key text,
  p_limit integer,
  p_window_seconds integer
)
returns table (allowed boolean, remaining integer, retry_after integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_start timestamptz;
begin
  if p_limit < 1 or p_window_seconds < 1 then
    raise exception 'p_limit and p_window_seconds must be positive';
  end if;

  -- One atomic upsert. The row lock serializes concurrent requests for the
  -- same bucket, so two requests cannot both read the same count.
  insert into public.rate_limits as rl ("key", window_start, "count")
  values (p_key, now(), 1)
  on conflict ("key") do update
    set "count" = case
          when rl.window_start <= now() - make_interval(secs => p_window_seconds)
            then 1
          else rl."count" + 1
        end,
        window_start = case
          when rl.window_start <= now() - make_interval(secs => p_window_seconds)
            then now()
          else rl.window_start
        end
  returning rl."count", rl.window_start into v_count, v_start;

  return query
    select
      v_count <= p_limit,
      greatest(p_limit - v_count, 0),
      greatest(
        ceil(
          extract(epoch from (v_start + make_interval(secs => p_window_seconds) - now()))
        )::integer,
        0
      );
end;
$$;

revoke all on function public.consume_rate_limit(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer)
  to service_role;

create index if not exists idx_rate_limits_window_start
  on public.rate_limits (window_start);

-- Optional housekeeping. Enable pg_cron first if you want this automated:
-- select cron.schedule(
--   'prune-rate-limits',
--   '17 3 * * *',
--   $$delete from public.rate_limits where window_start < now() - interval '2 days'$$
-- );

-- ---------------------------------------------------------------------------
-- 20261026000100_tenant_isolation.sql
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 20261212000000_reorder_alert_state.sql
-- ---------------------------------------------------------------------------
-- Track which out-of-stock items we've already alerted about, so the
-- scheduled reorder check doesn't spam on every run.
-- (Global/barcode-keyed to match the live inventory schema.)
create table if not exists public.reorder_alert_state (
  barcode text primary key,
  notified_at timestamptz not null default now()
);

alter table public.reorder_alert_state enable row level security;

-- Only the service role (edge functions / cron) manages this table.
revoke all on public.reorder_alert_state from anon, authenticated;
grant select, insert, update, delete on public.reorder_alert_state to service_role;

-- ---------------------------------------------------------------------------
-- Verification: every line below must read "ok"
-- ---------------------------------------------------------------------------
select
  case when exists (select 1 from information_schema.columns
        where table_schema='public' and table_name='inventory' and column_name='user_id')
       then 'ok' else 'MISSING' end as inventory_user_id,
  case when exists (select 1 from information_schema.columns
        where table_schema='public' and table_name='subscriptions' and column_name='provider_order_id')
       then 'ok' else 'MISSING' end as subscriptions_provider_order_id,
  case when to_regclass('public.rate_limits') is not null then 'ok' else 'MISSING' end as rate_limits,
  case when to_regclass('public.reorder_alert_state') is not null then 'ok' else 'MISSING' end as reorder_alert_state,
  case when exists (select 1 from pg_indexes
        where schemaname='public' and indexname='inventory_user_barcode_key')
       then 'ok' else 'MISSING' end as per_user_barcode_index,
  case when exists (select 1 from pg_policies
        where schemaname='public' and tablename='inventory' and policyname='inventory_owner_all')
       then 'ok' else 'MISSING' end as per_user_rls_policy;

commit;
