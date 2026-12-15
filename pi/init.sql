-- ============================================================================
-- SupersellScanner - schema for a self-hosted Supabase instance (Raspberry Pi)
--
-- Run this in the Dashboard => SQL Editor after the stack is healthy.
-- Creates every table the app reads/writes: inventory + subscriptions.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- inventory - used by Scan build, Vault, Sell/POS, offline cache
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inventory (
  id         UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  barcode    TEXT NOT NULL UNIQUE,
  item_name  TEXT NOT NULL,
  price      DOUBLE PRECISION DEFAULT 0,
  quantity   INTEGER DEFAULT 1,
  scanned_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- subscriptions - same schema as supabase/migrations/20260805000000_...
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subscriptions (
  id         UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id    UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  email      TEXT,
  plan       TEXT,
  amount     INTEGER,
  currency   TEXT,
  payment_id TEXT,
  status     TEXT DEFAULT 'pending',
  created_at TIMESTAMP DEFAULT NOW()
);

-- ---------------------------------------------------------------------------
-- Row Level Security
--
-- The app signs in (Supabase Auth) and then reads/writes the inventory
-- without per-user filtering, so a permissive policy for authenticated users
-- reproduces that behaviour. Tighten these later if you start scoping rows
-- to auth.uid().
-- ---------------------------------------------------------------------------
ALTER TABLE public.inventory     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY inventory_access ON public.inventory
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY subscriptions_access ON public.subscriptions
  FOR ALL TO authenticated USING (true) WITH CHECK (true);