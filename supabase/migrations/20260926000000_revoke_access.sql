-- Revocation support: lets the merchant cut off a buyer's access AFTER
-- approval (e.g. if payment was never actually received).
-- Like approval_token, revoke_token is a one-time secret mailed to the merchant.
ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS revoke_token TEXT;

CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON public.subscriptions (status);