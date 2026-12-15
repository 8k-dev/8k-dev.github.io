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
