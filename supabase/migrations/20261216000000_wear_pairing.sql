-- Wear OS sign-in pairing codes.
--
-- The phone app (Edge Function `wear-pair`, service role) creates a short-lived
-- 6-digit code for the signed-in user. The watch exchanges the code for a
-- one-time magic-link token and gets its own separate Supabase session.
--
-- No anon/authenticated policies: the table is only touched by the Edge
-- Function using the service role, so codes can never be listed or read
-- directly through the REST API.

create table if not exists public.wear_pairing (
  code text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  email text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);

create index if not exists wear_pairing_user_id_idx on public.wear_pairing (user_id);
create index if not exists wear_pairing_expires_at_idx on public.wear_pairing (expires_at);

alter table public.wear_pairing enable row level security;

revoke all on table public.wear_pairing from anon, authenticated;
grant all on table public.wear_pairing to service_role;
