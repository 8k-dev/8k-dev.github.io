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
