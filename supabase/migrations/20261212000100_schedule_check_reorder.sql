-- Schedule a background reorder check every 5 minutes.
-- This makes out-of-stock push/email alerts work even when the PWA is closed.
--
-- Requires pg_cron and pg_net extensions (available on Supabase hosted projects).
-- The edge function uses its own service-role secret internally and is deduped,
-- so calling it with the public anon key is safe.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema extensions;

-- Remove existing schedule if present (idempotent re-runs).
select cron.unschedule(jobname)
from cron.job
where jobname = 'scanpluse-check-reorder';

select cron.schedule(
  'scanpluse-check-reorder',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://rrevdrqnyveofsyvrtty.supabase.co/functions/v1/check-reorder',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', 'sb_publishable_I9ufFAro4p2TknfrqrieOQ_o2j-d6Ge',
      'Authorization', 'Bearer sb_publishable_I9ufFAro4p2TknfrqrieOQ_o2j-d6Ge'
    ),
    body := '{}'::jsonb
  );
  $$
);
