-- Schedule a background reorder check every 5 minutes.
-- This makes out-of-stock push/email alerts work even when the PWA is closed.
--
-- Requires pg_cron and pg_net extensions (available on Supabase hosted projects).
-- The edge function uses its own service-role secret internally and is deduped,
-- so calling it with the public anon key is safe.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema extensions;

-- The project URL and publishable key are NOT stored in this file. Create them
-- once in the SQL Editor (Supabase Vault), then this schedule reads them:
--
--   select vault.create_secret('https://YOUR_PROJECT_REF.supabase.co', 'scanpluse_project_url');
--   select vault.create_secret('YOUR_PUBLISHABLE_KEY', 'scanpluse_publishable_key');
--
-- The call is skipped until both secrets exist, so an unconfigured database
-- never hits a placeholder URL every 5 minutes.

-- Remove existing schedule if present (idempotent re-runs).
select cron.unschedule(jobname)
from cron.job
where jobname = 'scanpluse-check-reorder';

select cron.schedule(
  'scanpluse-check-reorder',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := (
      select decrypted_secret
      from vault.decrypted_secrets
      where name = 'scanpluse_project_url'
    ) || '/functions/v1/check-reorder',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'scanpluse_publishable_key'
      ),
      'Authorization', 'Bearer ' || (
        select decrypted_secret
        from vault.decrypted_secrets
        where name = 'scanpluse_publishable_key'
      )
    ),
    body := '{}'::jsonb
  )
  where exists (
    select 1 from vault.decrypted_secrets where name = 'scanpluse_project_url'
  ) and exists (
    select 1 from vault.decrypted_secrets where name = 'scanpluse_publishable_key'
  );
  $$
);
