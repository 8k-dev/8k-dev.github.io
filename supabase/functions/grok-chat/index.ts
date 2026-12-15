import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Grok (xAI) chat proxy for the in-app assistant.
//
// The xAI API key is a server secret and must NEVER ship inside the app. This
// function holds it, verifies the caller has a valid Supabase session, and
// forwards the conversation to xAI's Chat Completions endpoint.
//
// Config (set with `supabase secrets set`):
//   XAI_API_KEY   the key from https://console.x.ai — required
//   GROK_MODEL    optional, defaults to grok-4.7
//
// Deploy:
//   supabase functions deploy grok-chat
//   supabase secrets set XAI_API_KEY=xai-... (optionally GROK_MODEL=...)

const XAI_CHAT_URL = 'https://api.x.ai/v1/chat/completions'
const DEFAULT_MODEL = 'grok-4.7'

// Hard caps so a single request can never balloon the xAI bill.
const MAX_MESSAGES = 20
const MAX_CHARS_PER_MESSAGE = 2000
const MAX_CONTEXT_CHARS = 6000
const MAX_OUTPUT_TOKENS = 700

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  })

function serviceBase() {
  const raw = Deno.env.get('SUPABASE_URL') || ''
  const withScheme = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw
  return withScheme.replace(/\/$/, '')
}

const SYSTEM_PROMPT = [
  'You are the assistant inside SupersellScanner, a barcode-scanning, inventory',
  'and point-of-sale app. Answer briefly and helpfully. When the user asks about',
  'their stock, sales or pricing, use the snapshot of their inventory supplied as',
  'context. Never invent items or numbers that are not in the context. Currency is',
  'the same as shown in the app.',
].join(' ')

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const apiKey = Deno.env.get('XAI_API_KEY')
  if (!apiKey) {
    return json(
      {
        error: 'Grok is not configured on the server.',
        code: 'not_configured',
        hint: 'Run: supabase secrets set XAI_API_KEY=...',
      },
      503
    )
  }

  const supabase = createClient(
    serviceBase(),
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  )

  // Authenticate the caller — the assistant is billed to the merchant's xAI
  // account, so anonymous callers must be rejected.
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  if (!token) return json({ error: 'Missing authorization token' }, 401)
  const { data: userData, error: userErr } = await supabase.auth.getUser(token)
  if (userErr || !userData?.user) {
    return json({ error: 'Invalid or expired session' }, 401)
  }

  let body: any = {}
  try {
    body = await req.json()
  } catch (_) {
    return json({ error: 'Invalid JSON body' }, 400)
  }

  const incoming: any[] = Array.isArray(body.messages) ? body.messages : []
  const messages = incoming
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .slice(-MAX_MESSAGES)
    .map((m) => ({
      role: m.role,
      content: String(m.content ?? '').slice(0, MAX_CHARS_PER_MESSAGE),
    }))
    .filter((m) => m.content.length > 0)

  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    return json({ error: 'A user message is required' }, 400)
  }

  const context =
    typeof body.context === 'string' ? body.context.slice(0, MAX_CONTEXT_CHARS) : ''

  const systemContent = context
    ? `${SYSTEM_PROMPT}\n\nCurrent inventory snapshot:\n${context}`
    : SYSTEM_PROMPT

  let response: Response
  try {
    response = await fetch(XAI_CHAT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: Deno.env.get('GROK_MODEL') || DEFAULT_MODEL,
        messages: [{ role: 'system', content: systemContent }, ...messages],
        max_tokens: MAX_OUTPUT_TOKENS,
        stream: false,
      }),
    })
  } catch (_) {
    return json({ error: 'Could not reach xAI' }, 502)
  }

  const raw = await response.text()
  let parsed: any = {}
  try {
    parsed = raw ? JSON.parse(raw) : {}
  } catch (_) {
    parsed = {}
  }

  if (!response.ok) {
    console.error('xAI chat failed', response.status, raw)
    const detail =
      parsed?.error?.message || parsed?.error || 'Grok request failed'
    return json({ error: String(detail), code: 'upstream_error' }, 502)
  }

  const reply = parsed?.choices?.[0]?.message?.content
  if (!reply) {
    return json({ error: 'Grok returned an empty reply' }, 502)
  }

  return json({ success: true, reply, model: parsed?.model || undefined })
})
