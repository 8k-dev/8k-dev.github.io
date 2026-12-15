// Shared HTTP helpers for SupersellScanner Edge Functions.
//
// Gives every function:
//   - an origin allowlist instead of `Access-Control-Allow-Origin: *`
//   - security headers on JSON responses
//   - a per-IP rate limit (Postgres-backed, see rate-limit.ts)
//   - a catch-all that logs one structured JSON line and returns a safe 500
//
// Usage:
//   import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
//   import { guarded, json, bearerToken } from '../_shared/http.ts'
//
//   serve(guarded('grok-chat', { limit: 20, windowSeconds: 60 }, async (req) => {
//     if (req.method !== 'POST') return json(req, { error: 'Method not allowed' }, 405)
//     const token = bearerToken(req)
//     ...
//   }))
//
// Suggested limits (tune after launch):
//   payment-page        30/min per IP
//   verify-payment      60/min per IP
//   approve-payment     20/min per IP
//   telemetry           10/min per IP   (it sends email)
//   surfboard-checkout  30/min per IP   (plus auth check inside)
//   surfboard-webhook   120/min per IP  (HMAC verified inside)
//   grok-chat           20/min per IP   (plus per-user limit inside)
//   health              120/min per IP

import { checkRateLimit } from './rate-limit.ts'

const DEFAULT_ORIGINS = [
  'https://supersellscanner.app',
  'https://www.supersellscanner.app',
  'http://localhost:8081',
  'http://localhost:19006',
]

export type GuardOptions = {
  /** Requests allowed per IP inside the window. */
  limit: number
  /** Window length in seconds. */
  windowSeconds: number
}

type Handler = (req: Request) => Promise<Response> | Response

function allowedOrigins(): string[] {
  const raw = Deno.env.get('ALLOWED_ORIGINS')
  if (!raw) return DEFAULT_ORIGINS
  return raw
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
}

export function isAllowedOrigin(origin: string | null): boolean {
  // Native apps and server-to-server callers send no Origin header. CORS is a
  // browser control, so there is nothing to enforce for them.
  if (!origin) return true

  try {
    const url = new URL(origin)
    const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    if (url.protocol !== 'https:' && !isLocal) return false

    return allowedOrigins().some((entry) => {
      if (entry === origin) return true
      if (entry.startsWith('*.')) {
        const suffix = entry.slice(1) // "*.netlify.app" -> ".netlify.app"
        return (
          url.hostname === entry.slice(2) || url.hostname.endsWith(suffix)
        )
      }
      return false
    })
  } catch {
    return false
  }
}

export function corsHeaders(req: Request): HeadersInit {
  const origin = req.headers.get('origin')
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers':
      'authorization, x-client-info, apikey, content-type, x-request-id',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'x-request-id',
    Vary: 'Origin',
  }
  if (origin && isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
  }
  return headers
}

export function json(
  req: Request,
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(req),
      ...extraHeaders,
    },
  })
}

export function bearerToken(req: Request): string {
  return (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
}

export function clientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for')
  if (forwarded) return forwarded.split(',')[0].trim()
  return req.headers.get('x-real-ip') || 'unknown'
}

export function guarded(
  name: string,
  opts: GuardOptions,
  handler: Handler
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    if (!isAllowedOrigin(req.headers.get('origin'))) {
      return json(req, { error: 'Origin not allowed' }, 403)
    }

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(req) })
    }

    const limit = await checkRateLimit(
      `${name}:${clientIp(req)}`,
      opts.limit,
      opts.windowSeconds
    )
    if (!limit.allowed) {
      return json(
        req,
        { error: 'Too many requests', code: 'rate_limited' },
        429,
        { 'Retry-After': String(limit.retryAfter) }
      )
    }

    try {
      return await handler(req)
    } catch (err) {
      const requestId = req.headers.get('x-request-id') || crypto.randomUUID()
      const message = err instanceof Error ? err.message : String(err)
      const stack = err instanceof Error ? err.stack : undefined

      // One JSON line per failure: Supabase captures stdout/stderr and a log
      // drain can forward it to Sentry, Datadog, Loki, etc.
      console.error(
        JSON.stringify({
          level: 'error',
          event: 'unhandled_exception',
          function: name,
          requestId,
          message,
          stack: stack?.slice(0, 4000),
          at: new Date().toISOString(),
        })
      )

      return json(
        req,
        { error: 'Internal server error', code: 'internal_error', request_id: requestId },
        500,
        { 'x-request-id': requestId }
      )
    }
  }
}
