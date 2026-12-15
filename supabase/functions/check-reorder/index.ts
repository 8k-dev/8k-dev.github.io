import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import * as webpush from 'jsr:@negrel/webpush@0.5.0'

// Scheduled/background reorder check.
// Runs without the app open: finds items that are out of stock, alerts the
// merchant once per item (push + email), and records state so it doesn't spam.
//
// Trigger:
//   - pg_cron / external scheduler: POST with Authorization: Bearer <anon or service role key>
//   - manual: same
//
// Secrets used:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY fallback for reads blocked by RLS)
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
//   RESEND_API_KEY, MERCHANT_EMAIL, EMAIL_FROM

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
}

const APP_URL = 'https://supersellscanner.netlify.app'

type OutItem = {
  name: string
  barcode: string
  quantity: number
  price: number
}

function env(name: string) {
  return Deno.env.get(name) || ''
}

function serviceRoleKey() {
  return (
    env('SUPABASE_SERVICE_ROLE_KEY') ||
    env('SUPABASE_SERVICE_ROLE') ||
    env('SERVICE_ROLE_KEY') ||
    env('SSUPABASE_SERVICE_ROLE_KEY')
  )
}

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
    const publicKey = env('VAPID_PUBLIC_KEY')
    const privateKey = env('VAPID_PRIVATE_KEY')
    if (!publicKey || !privateKey) {
      lastKeyError = 'VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY missing'
      return null
    }
    const raw = b64urlToBytes(publicKey)
    const x = bytesToB64url(raw.slice(1, 33))
    const y = bytesToB64url(raw.slice(33, 65))
    const exportedKeys = {
      publicKey: { kty: 'EC', crv: 'P-256', x, y },
      privateKey: { kty: 'EC', crv: 'P-256', x, y, d: privateKey },
    }
    const vapidKeys = await webpush.importVapidKeys(exportedKeys, { extractable: false })
    return await webpush.ApplicationServer.new({
      contactInformation: env('VAPID_SUBJECT') || 'mailto:admin@scanpluse.app',
      vapidKeys,
    })
  })()
  try {
    return await appServerPromise
  } catch (e) {
    lastKeyError = e?.message || String(e)
    console.error('check-reorder: VAPID import failed:', e)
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

function escapeHtml(input: string) {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

async function sendPushToSubscription(sub: any, items: OutItem[]) {
  const appServer = await getAppServer()
  if (!appServer) return { ok: false, reason: lastKeyError || 'push not configured' }

  const title = items.length === 1 ? 'Out of stock' : `Reorder needed (${items.length} items)`
  const preview = items
    .slice(0, 10)
    .map((i) => `${i.name} — ${i.quantity <= 0 ? 'OUT OF STOCK' : `${i.quantity} left`}`)
    .join('\n')
  const extra = items.length > 10 ? `\n...and ${items.length - 10} more` : ''
  const body =
    items.length === 1
      ? `${items[0].name} is out of stock. Time to reorder.`
      : `${items.length} items ran out of stock:\n${preview}${extra}`

  try {
    const subscriber = appServer.subscribe(sub)
    await subscriber.pushTextMessage(
      JSON.stringify({ title, body, url: APP_URL, tag: 'scanpluse-reorder' }),
      { ttl: 60 * 60 * 24 }
    )
    return { ok: true as const }
  } catch (e) {
    return { ok: false as const, reason: e?.message || String(e) }
  }
}

async function sendEmail(items: OutItem[]) {
  const apiKey = env('RESEND_API_KEY')
  const merchantEmail = env('MERCHANT_EMAIL')
  const from = env('EMAIL_FROM') || 'ScanPluse <onboarding@resend.dev>'
  if (!apiKey || !merchantEmail) return { ok: false, reason: 'email not configured' }

  const rows = items
    .map(
      (i) => `
        <tr>
          <td style="padding:8px 6px;border-bottom:1px solid #eee;">${escapeHtml(i.name)}</td>
          <td style="padding:8px 6px;border-bottom:1px solid #eee;color:#666;">#${escapeHtml(i.barcode)}</td>
          <td style="padding:8px 6px;border-bottom:1px solid #eee;font-weight:700;color:#d93025;">OUT OF STOCK</td>
          <td style="padding:8px 6px;border-bottom:1px solid #eee;">$${(Number(i.price) || 0).toFixed(2)}</td>
        </tr>`
    )
    .join('')

  const subject =
    items.length === 1
      ? `Out of stock: ${items[0].name}`
      : `Reorder needed: ${items.length} items ran out`

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [merchantEmail],
      subject,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 620px; margin: 0 auto;">
          <h2 style="margin-bottom: 4px;">Items to reorder</h2>
          <p style="color:#666;">These items are out of stock in your ScanPluse inventory.</p>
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
            Sent automatically by ScanPluse when an item is out of stock.
          </p>
        </div>
      `,
    }),
  })

  if (!res.ok) {
    const text = await res.text()
    console.error('check-reorder: Resend error:', res.status, text)
    return { ok: false, reason: `email ${res.status}` }
  }
  return { ok: true as const }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const url = new URL(req.url)
  const debug = url.searchParams.get('debug') === '1'

  try {
    const supabaseUrl = env('SUPABASE_URL')
    const srk = serviceRoleKey()
    if (!supabaseUrl || !srk) {
      return new Response(
        JSON.stringify({ ok: false, error: 'Missing SUPABASE_URL or service role key' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const admin = createClient(supabaseUrl, srk, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    // 1) Load out-of-stock inventory rows.
    // (Live schema is global/no user_id; we treat inventory as one merchant store.)
    const { data: outRows, error: invErr } = await admin
      .from('inventory')
      .select('barcode, item_name, quantity, price')
      .lte('quantity', 0)

    if (invErr) throw invErr

    const outItems: OutItem[] = (outRows || [])
      .filter((r: any) => r && r.barcode)
      .map((r: any) => ({
        barcode: String(r.barcode),
        name: String(r.item_name || 'Unnamed item').slice(0, 120),
        quantity: Number(r.quantity) || 0,
        price: Number(r.price) || 0,
      }))

    // 2) Clear state for items that are back in stock (so they can alert again later).
    const { data: stateRows, error: stateErr } = await admin
      .from('reorder_alert_state')
      .select('barcode')
    if (stateErr) throw stateErr

    const outKey = new Set(outItems.map((i) => i.barcode))
    const stale = (stateRows || []).filter((s: any) => !outKey.has(String(s.barcode)))
    if (stale.length > 0) {
      for (const s of stale) {
        await admin.from('reorder_alert_state').delete().eq('barcode', s.barcode)
      }
    }

    // 3) Find which out-of-stock items are not yet notified.
    const already = new Set((stateRows || []).map((s: any) => String(s.barcode)))
    const newlyOut = outItems.filter((i) => !already.has(i.barcode))

    if (newlyOut.length === 0) {
      return new Response(
        JSON.stringify({
          ok: true,
          checked: outItems.length,
          notified: 0,
          cleared: stale.length,
          ...(debug ? { pushError: lastKeyError } : {}),
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    // 4) Push to any registered phone(s). The PWA stores the subscription in
    // auth user_metadata.web_push; scan users and push to all valid subscriptions.
    let pushedDevices = 0
    let pushFailures = 0
    let subsFound = 0
    try {
      const { data: listData, error: listErr } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 })
      if (!listErr && listData?.users) {
        for (const u of listData.users) {
          const sub = (u as any)?.user_metadata?.web_push
          if (!validSubscription(sub)) continue
          subsFound++
          const result = await sendPushToSubscription(sub, newlyOut)
          if (result.ok) pushedDevices++
          else {
            pushFailures++
            console.error('check-reorder: push failed for user', (u as any).id, result.reason)
          }
        }
      } else if (listErr) {
        console.error('check-reorder: listUsers failed:', listErr.message)
      }
    } catch (e) {
      console.error('check-reorder: user scan failed:', e)
    }

    // 5) Email the merchant (global). One email per run for newly-out items.
    const emailResult = await sendEmail(newlyOut)

    // 6) Mark as notified when at least one channel succeeded, to avoid spam.
    const delivered = pushedDevices > 0 || emailResult.ok
    let marked = 0
    if (delivered) {
      const rows = newlyOut.map((i) => ({
        barcode: i.barcode,
        notified_at: new Date().toISOString(),
      }))
      const { error: upsertErr } = await admin
        .from('reorder_alert_state')
        .upsert(rows, { onConflict: 'barcode' })
      if (upsertErr) {
        console.error('check-reorder: state upsert failed:', upsertErr)
      } else {
        marked = rows.length
      }
    }

    return new Response(
      JSON.stringify({
        ok: true,
        checked: outItems.length,
        newlyOut: newlyOut.length,
        notified: marked,
        pushedDevices,
        pushFailures,
        subsFound,
        email: emailResult.ok,
        cleared: stale.length,
        ...(debug ? { pushError: lastKeyError, emailReason: (emailResult as any).reason || null } : {}),
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  } catch (e) {
    console.error('check-reorder error:', e)
    return new Response(JSON.stringify({ ok: false, error: e?.message || 'Unexpected error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
})
