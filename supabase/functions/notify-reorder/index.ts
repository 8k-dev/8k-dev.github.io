import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import * as webpush from 'jsr:@negrel/webpush@0.5.0'

// Alerts the merchant when inventory items run out.
//   1. Web push to the phone that enabled notifications in the installed PWA
//      (VAPID_KEYS / VAPID_SUBJECT secrets)
//   2. Email via Resend (RESEND_API_KEY, MERCHANT_EMAIL, EMAIL_FROM optional)
// Each channel is skipped silently when it is not configured.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const APP_URL = 'https://supersellscanner.netlify.app'
const VAPID_PUBLIC_KEY = Deno.env.get('VAPID_PUBLIC_KEY') || ''
const VAPID_PRIVATE_KEY = Deno.env.get('VAPID_PRIVATE_KEY') || ''
let appServerPromise: Promise<any> | null = null
let lastKeyError: string | null = null

function b64urlToBytes(value: string) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function bytesToB64url(bytes: Uint8Array) {
  let binary = ''
  bytes.forEach((b) => {
    binary += String.fromCharCode(b)
  })
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function getAppServer() {
  if (appServerPromise) return appServerPromise

  appServerPromise = (async () => {
    if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
      lastKeyError = 'VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY secrets are missing'
      return null
    }

    // Rebuild the JWKs expected by the library from the base64url VAPID keys.
    const raw = b64urlToBytes(VAPID_PUBLIC_KEY)
    const x = bytesToB64url(raw.slice(1, 33))
    const y = bytesToB64url(raw.slice(33, 65))
    const exportedKeys = {
      publicKey: { kty: 'EC', crv: 'P-256', x, y },
      privateKey: { kty: 'EC', crv: 'P-256', x, y, d: VAPID_PRIVATE_KEY },
    }

    const vapidKeys = await webpush.importVapidKeys(exportedKeys, { extractable: false })
    return await webpush.ApplicationServer.new({
      contactInformation: Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@scanpluse.app',
      vapidKeys,
    })
  })()

  try {
    return await appServerPromise
  } catch (e) {
    lastKeyError = e?.message || String(e)
    console.error('notify-reorder: VAPID keys could not be imported:', e)
    appServerPromise = null
    return null
  }
}

function validSubscription(sub: any) {
  return !!(
    sub &&
    typeof sub.endpoint === 'string' &&
    sub.endpoint.startsWith('https://') &&
    sub.keys &&
    typeof sub.keys.p256dh === 'string' &&
    typeof sub.keys.auth === 'string'
  )
}

// Look up the phone that enabled notifications for the signed-in user.
async function subscriptionForCaller(req: Request, body: any) {
  if (validSubscription(body?.subscription)) return body.subscription

  const authHeader = req.headers.get('Authorization') || ''
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || ''
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || ''
  if (!authHeader.startsWith('Bearer ') || !supabaseUrl || !anonKey) return null

  try {
    const supabase = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    })
    const {
      data: { user },
    } = await supabase.auth.getUser()
    const stored = user?.user_metadata?.web_push
    return validSubscription(stored) ? stored : null
  } catch (e) {
    console.error('notify-reorder: could not read subscription:', e)
    return null
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  // Lightweight health check: confirms the push keys and email secrets loaded.
  if (req.method === 'GET') {
    const appServer = await getAppServer()
    return new Response(
      JSON.stringify({
        ok: true,
        push: !!appServer,
        pushError: lastKeyError,
        email: !!(Deno.env.get('RESEND_API_KEY') && Deno.env.get('MERCHANT_EMAIL')),
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  try {
    const body = await req.json().catch(() => ({}))
    const rawItems = Array.isArray(body.items) ? body.items : []
    const items = rawItems
      .filter((i: any) => i && i.barcode)
      .slice(0, 100)
      .map((i: any) => ({
        name: String(i.name || 'Unnamed item').slice(0, 120),
        barcode: String(i.barcode).slice(0, 120),
        quantity: Number(i.quantity) || 0,
        price: Number(i.price) || 0,
        threshold: Number(i.threshold) || 0,
      }))

    if (items.length === 0) {
      return new Response(JSON.stringify({ success: true, skipped: true }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const title = items.length === 1 ? 'Out of stock' : `Reorder needed (${items.length} items)`
    const preview = items
      .slice(0, 10)
      .map((i) => `${i.name} — ${i.quantity <= 0 ? 'OUT OF STOCK' : `${i.quantity} left`}`)
      .join('\n')
    const extra = items.length > 10 ? `\n...and ${items.length - 10} more` : ''
    const pushBody =
      items.length === 1
        ? `${items[0].name} is out of stock. Time to reorder.`
        : `${items.length} items ran out of stock:\n${preview}${extra}`

    // ---- 1. Web push to the phone ----
    let pushed = false
    let pushFailure: string | null = null
    const sub = await subscriptionForCaller(req, body)
    if (sub) {
      const appServer = await getAppServer()
      if (appServer) {
        try {
          const subscriber = appServer.subscribe(sub)
          await subscriber.pushTextMessage(
            JSON.stringify({
              title,
              body: pushBody,
              url: APP_URL,
              tag: 'scanpluse-reorder',
            }),
            { ttl: 60 * 60 * 24 }
          )
          pushed = true
        } catch (e) {
          // A 404/410 means the phone uninstalled the app or revoked permission.
          pushFailure = e?.message || String(e)
          console.error('notify-reorder: web push failed:', e?.message || e)
        }
      } else {
        pushFailure = lastKeyError || 'Web push is not configured'
        console.error('notify-reorder: VAPID keys are not configured')
      }
    } else {
      pushFailure = 'No subscription saved for this account'
    }

    // ---- 2. Email (skipped when Resend is not configured) ----
    const apiKey = Deno.env.get('RESEND_API_KEY')
    const merchantEmail = Deno.env.get('MERCHANT_EMAIL')
    const from = Deno.env.get('EMAIL_FROM') || 'ScanPluse <onboarding@resend.dev>'

    let emailed = false
    if (apiKey && merchantEmail) {
      const rows = items
        .map(
          (i) => `
          <tr>
            <td style="padding:8px 6px;border-bottom:1px solid #eee;">${escapeHtml(i.name)}</td>
            <td style="padding:8px 6px;border-bottom:1px solid #eee;color:#666;">#${escapeHtml(i.barcode)}</td>
            <td style="padding:8px 6px;border-bottom:1px solid #eee;font-weight:700;color:${i.quantity <= 0 ? '#d93025' : '#b26a00'};">
              ${i.quantity <= 0 ? 'OUT OF STOCK' : `${i.quantity} left`}
            </td>
            <td style="padding:8px 6px;border-bottom:1px solid #eee;">$${i.price.toFixed(2)}</td>
          </tr>`
        )
        .join('')

      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [merchantEmail],
          subject: title,
          html: `
          <div style="font-family: Arial, sans-serif; max-width: 620px; margin: 0 auto;">
            <h2 style="margin-bottom: 4px;">Items to reorder</h2>
            <p style="color:#666;">These items ran out of stock in your ScanPluse inventory.</p>
            <table style="width:100%; border-collapse:collapse; margin:16px 0; font-size:14px;">
              <thead>
                <tr>
                  <th align="left" style="padding:6px;color:#888;font-size:12px;text-transform:uppercase;">Item</th>
                  <th align="left" style="padding:6px;color:#888;font-size:12px;text-transform:uppercase;">Barcode</th>
                  <th align="left" style="padding:6px;color:#888;font-size:12px;text-transform:uppercase;">Status</th>
                  <th align="left" style="padding:6px;color:#888;font-size:12px;text-transform:uppercase;">Price</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
            <p style="color:#aaa;font-size:12px;margin-top:20px;">
              Sent automatically by ScanPluse when an item sells out.
            </p>
          </div>
        `,
        }),
      })

      if (res.ok) {
        emailed = true
      } else {
        console.error('Resend error:', res.status, await res.text())
      }
    }

    return new Response(
      JSON.stringify({
        success: pushed || emailed,
        count: items.length,
        push: pushed,
        email: emailed,
        hasSubscription: !!sub,
        ...(body.debug === true ? { pushFailure } : {}),
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  } catch (e) {
    console.error('notify-reorder error:', e)
    return new Response(JSON.stringify({ error: e?.message || 'Unexpected error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})

function escapeHtml(input: string) {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
