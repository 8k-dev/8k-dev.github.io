-- Enforce RLS: a user can only read their own subscription row(s).
-- Edge Functions use the service role key, which bypasses RLS.
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read their own subscription" ON public.subscriptions;
CREATE POLICY "Users can read their own subscription"
  ON public.subscriptions
  FOR SELECT
  USING (auth.uid() = user_id);

-- Columns used by the payment link flow.
ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS verification_token TEXT;
ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS approval_token TEXT;
ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

-- Payment id must be unique so activation targets exactly one order.
DO $$
BEGIN
  ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_payment_id_key UNIQUE (payment_id);
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN duplicate_table THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON public.subscriptions (user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_payment_id ON public.subscriptions (payment_id);