import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Receives Surfboard order events and settles the matching `subscriptions` row.
//
// Config:
//   SURFBOARD_WEBHOOK_SECRET   the secret shown once when you create the webhook in the Console
//
// Signature: the x-webhook-signature header is base64(HMAC-SHA512(secret, rawBody)).
// Every request is verified before the body is even parsed.

const MONTHS_DAYS = 60

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-webhook-signature',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function serviceBase() {
  const raw = Deno.env.get('SUPABASE_URL') || ''
  const withScheme = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw
  return withScheme.replace(/\/$/, '')
}

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
}

async function sign(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-512' },
    false,
    ['sign']
  )
  return toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))))
}

// Constant-time compare so a mismatch leaks no timing information.
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })

  const secret = Deno.env.get('SURFBOARD_WEBHOOK_SECRET') || ''
  if (!secret) {
    console.error('SURFBOARD_WEBHOOK_SECRET is not set')
    return new Response('Webhook not configured', { status: 503 })
  }

  // The signature covers the exact bytes sent, so read the body as text and
  // verify before trusting anything in it.
  const rawBody = await req.text()
  const received = req.headers.get('x-webhook-signature') || ''
  if (!received || !safeEqual(await sign(secret, rawBody), received)) {
    console.error('surfboard webhook signature mismatch')
    return new Response('Invalid signature', { status: 401 })
  }

  let event: any = {}
  try {
    event = JSON.parse(rawBody || '{}')
  } catch (_) {
    return new Response('Bad Request', { status: 400 })
  }

  const eventType: string = event?.eventType || ''
  const eventId: string = event?.metadata?.eventId || ''
  const data = event?.data || {}

  // Console connectivity test.
  if (eventType === 'test.webhook') {
    return new Response('ok', { headers: { ...CORS, 'Content-Type': 'application/json' } })
  }

  const supabase = createClient(
    serviceBase(),
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  )

  // Match on the Surfboard orderId first, then fall back to the referenceId we
  // generated, so a row is still found if the order was created before the
  // provider_order_id column was written.
  const orderId: string = data.orderId || ''
  const referenceId: string = data.referenceId || ''

  let query = supabase.from('subscriptions').select('*').eq('provider', 'surfboard')
  if (orderId) query = query.eq('provider_order_id', orderId)
  else if (referenceId) query = query.eq('payment_id', referenceId)
  else return new Response('ok', { headers: CORS })

  const { data: rows, error } = await query.limit(1)
  if (error) {
    console.error('surfboard webhook lookup failed:', error)
    return new Response('Server Error', { status: 500 })
  }

  const order: any = rows && rows.length ? rows[0] : null
  if (!order) {
    // Not ours, or the order row was never created. Acknowledge so Surfboard
    // does not retry a delivery that will never succeed.
    console.warn('surfboard webhook matched no order:', eventType, orderId || referenceId)
    return new Response('ok', { headers: CORS })
  }

  // Surfboard delivers at least once and can deliver out of order. Terminal
  // states are final; a late non-terminal event must not undo them.
  const TERMINAL = ['paid', 'active', 'rejected', 'revoked', 'failed']
  if (TERMINAL.includes(order.status)) {
    if (eventId && order.webhook_event_id !== eventId) {
      await supabase
        .from('subscriptions')
        .update({ webhook_event_id: eventId })
        .eq('id', order.id)
    }
    return new Response('ok', { headers: CORS })
  }

  if (eventId && order.webhook_event_id === eventId) {
    return new Response('ok', { headers: CORS })
  }

  const patch: Record<string, any> = {}
  if (eventId) patch.webhook_event_id = eventId

  if (eventType === 'order.paymentcompleted') {
    // A sale is a goods checkout and does not grant Pro; the Pro plans do.
    if (order.plan === 'sale') {
      patch.status = 'paid'
    } else {
      patch.status = 'active'
      if (order.plan === 'monthly') {
        const expires = new Date(Date.now() + MONTHS_DAYS * 24 * 60 * 60 * 1000)
        patch.expires_at = expires.toISOString()
      }
    }
  } else if (
    eventType === 'order.paymentfailed' ||
    eventType === 'order.paymentcancelled' ||
    eventType === 'order.cancelled'
  ) {
    patch.status = 'failed'
  } else {
    // order.updated, order.paymentinitiated, terminal events — nothing to settle.
    return new Response('ok', { headers: CORS })
  }

  const { error: updateErr } = await supabase
    .from('subscriptions')
    .update(patch)
    .eq('id', order.id)
  if (updateErr) {
    console.error('surfboard webhook update failed:', updateErr)
    return new Response('Server Error', { status: 500 })
  }

  console.log('surfboard order settled', eventType, order.payment_id, patch.status)
  return new Response('ok', { headers: CORS })
})
