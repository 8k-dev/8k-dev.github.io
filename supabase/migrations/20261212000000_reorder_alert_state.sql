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
