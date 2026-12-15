// Public liveness endpoint for uptime monitors (Better Stack, UptimeRobot, etc.).
// Deploy with --no-verify-jwt. It exposes no secrets or user data.
//
//   https://<project-ref>.supabase.co/functions/v1/health

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { guarded, json } from '../_shared/http.ts'

serve(
  guarded('health', { limit: 120, windowSeconds: 60 }, (req) => {
    if (req.method !== 'GET') {
      return json(req, { error: 'Method not allowed' }, 405)
    }

    return json(req, {
      ok: true,
      service: 'supersellscanner',
      environment: Deno.env.get('ENVIRONMENT') ?? 'production',
      time: new Date().toISOString(),
    })
  })
)
