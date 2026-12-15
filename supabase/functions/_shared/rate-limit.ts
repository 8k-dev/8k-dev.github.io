// Postgres-backed fixed-window rate limiter.
//
// Why Postgres: this project already has Supabase, so there is no extra vendor
// to configure. The RPC is atomic (INSERT ... ON CONFLICT locks one row), and
// only the service role can execute it. For high traffic, swap the body of
// checkRateLimit() for Upstash Redis and keep the same interface.
//
// Apply supabase/migrations/*_rate_limits.sql before deploying.

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'

let admin: SupabaseClient | null = null

function client(): SupabaseClient {
  if (!admin) {
    admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false, autoRefreshToken: false } }
    )
  }
  return admin
}

export type RateLimitResult = {
  allowed: boolean
  remaining: number
  retryAfter: number
}

export async function checkRateLimit(
  bucket: string,
  limit: number,
  windowSeconds: number
): Promise<RateLimitResult> {
  try {
    const { data, error } = await client().rpc('consume_rate_limit', {
      p_key: bucket,
      p_limit: limit,
      p_window_seconds: windowSeconds,
    })
    if (error) throw error

    const row = Array.isArray(data) ? data[0] : data
    return {
      allowed: row?.allowed === true,
      remaining: Number(row?.remaining ?? 0),
      retryAfter: Number(row?.retry_after ?? windowSeconds),
    }
  } catch (err) {
    // Fail open. A database hiccup should not take the API down; auth and
    // input validation are still enforced, and this is abuse control only.
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'rate_limit_unavailable',
        bucket,
        message: err instanceof Error ? err.message : String(err),
        at: new Date().toISOString(),
      })
    )
    return { allowed: true, remaining: limit, retryAfter: 0 }
  }
}
