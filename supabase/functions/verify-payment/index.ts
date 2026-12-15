import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const APP_URL = 'supersellscanner://payment'

// ---- ntfy push notifications (optional; silently skipped if not configured) ----
// Set the NTFY_TOPIC secret (the private topic you subscribed to in the ntfy app).
// NTFY_URL defaults to https://ntfy.sh; NTFY_USER / NTFY_PASS optional for self-hosted.
const NTFY_BASE = (Deno.env.get('NTFY_URL') || 'https://ntfy.sh').replace(/\/$/, '')

// Always produce a full https:// base, even if the SUPABASE_URL secret is
// missing the scheme (a common copy-paste slip that breaks the button links).
function serviceBase() {
  const raw = Deno.env.get('SUPABASE_URL') || ''
  const withScheme = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw
  return withScheme.replace(/\/$/, '')
}

async function sendNtfy(opts: {
  title: string
  message: string
  tag?: string
  priority?: number
  click?: string
  actions?: { name: string; url: string }[]
}) {
  const topic = Deno.env.get('NTFY_TOPIC') || ''
  if (!topic) return

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const user = Deno.env.get('NTFY_USER')
  const pass = Deno.env.get('NTFY_PASS')
  if (user) {
    headers['Authorization'] = 'Basic ' + btoa(`${user}:${pass || ''}`)
  }

  const payload: any = { topic, title: opts.title, message: opts.message }
  if (opts.tag) payload.tags = [opts.tag]
  if (opts.priority) payload.priority = opts.priority
  if (opts.click) payload.click = opts.click
  if (opts.actions && opts.actions.length) {
    payload.actions = opts.actions.map((a) => ({
      action: 'view',
      label: a.name,
      url: a.url,
      clear: false,
    }))
  }

  try {
    const res = await fetch(`${NTFY_BASE}/${topic}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      console.error('ntfy send failed:', res.status, await res.text())
    }
  } catch (e) {
    console.error('ntfy send failed:', e)
  }
}

const PLAN_LABELS: Record<string, string> = {
  lifetime: 'Lifetime (€20)',
  monthly: '2 Months (€5)',
  sale: 'Sale / goods',
}

serve(async (req) => {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  )

  if (req.method === 'POST') {
    let body: any = {}
    const type = req.headers.get('content-type') || ''
    if (type.includes('application/json')) {
      body = await req.json()
    } else {
      const form = await req.formData()
      for (const [k, v] of form.entries()) body[k] = v
    }

    const {
      user_id,
      email,
      plan = 'lifetime',
      amount = 0,
      currency = 'EUR',
      payment_id,
      verification_token,
    } = body

    if (!user_id || !payment_id) {
      return new Response(JSON.stringify({ error: 'Missing user_id or payment_id' }), { status: 400 })
    }

    // Pro activation ALWAYS requires the merchant's explicit approval.
    // This request never unlocks the app by itself — it flags the order as
    // awaiting_approval and emails the merchant, who confirms the money is
    // present before approving (see approve-payment).
    let order: any = null
    if (verification_token) {
      const { data, error } = await supabase
        .from('subscriptions')
        .select('*')
        .eq('payment_id', payment_id)
        .eq('verification_token', verification_token)
        .eq('status', 'pending')
        .maybeSingle()

      if (error || !data) {
        return new Response(
          JSON.stringify({ error: 'Invalid or expired payment confirmation. Please open the payment link again.' }),
          { status: 400 }
        )
      }
      order = data
    } else {
      // Even trusted callers can't self-activate: upsert the order (or reuse an
      // existing pending one) and route it through merchant approval too.
      const { data, error } = await supabase
        .from('subscriptions')
        .upsert(
          {
            user_id,
            email,
            plan,
            amount: parseInt(amount) || 0,
            currency,
            payment_id,
            status: 'pending',
          },
          { onConflict: 'payment_id' }
        )
        .select('*')
        .single()

      if (error) {
        return new Response(JSON.stringify({ error: error.message }), { status: 400 })
      }
      order = data
    }

    // Mark as awaiting merchant approval so a duplicate click can't re-fire,
    // and mint the tokens the merchant emails will use.
    const approval_token = crypto.randomUUID()
    const revoke_token = crypto.randomUUID()
    const { error: updateError } = await supabase
      .from('subscriptions')
      .update({
        status: 'awaiting_approval',
        approval_token,
        revoke_token,
        expires_at: null,
      })
      .eq('payment_id', payment_id)

    if (updateError) {
      return new Response(JSON.stringify({ error: updateError.message }), { status: 400 })
    }

    // Notify the merchant by email with Approve / Reject links.
    const emailError = await notifyMerchant({
      email: order.email || email || '(no email)',
      plan: order.plan || plan,
      amount: order.amount || parseInt(amount) || 0,
      currency: order.currency || currency,
      payment_id,
      approval_token,
    })
    if (emailError) {
      console.error('Merchant email failed:', emailError)
    }

    // Also push the request to the merchant's phone via ntfy (with buttons).
    const base = serviceBase()
    const approveUrl = `${base}/functions/v1/approve-payment?payment_id=${encodeURIComponent(
      payment_id
    )}&approval_token=${encodeURIComponent(approval_token)}&decision=approve`
    const rejectUrl = `${base}/functions/v1/approve-payment?payment_id=${encodeURIComponent(
      payment_id
    )}&approval_token=${encodeURIComponent(approval_token)}&decision=reject`
    await sendNtfy({
      title: '💶 Access request',
      message: `${fiat(order.amount || parseInt(amount) || 0, order.currency || currency)} · ${
        PLAN_LABELS[order.plan || plan] || order.plan || plan
      }\nFrom: ${order.email || email || '(no email)'}\nCheck your payout BEFORE approving — the app stays locked until you do.`,
      tag: '💶',
      priority: 5,
      actions: [
        { name: '✅ Approve & unlock', url: approveUrl },
        { name: '❌ Reject', url: rejectUrl },
      ],
    })

    return new Response(JSON.stringify({ success: true, pending: true }), { status: 200 })
  }

  // Legacy GET activation (`?status=completed`) is intentionally DISABLED so
  // nobody can self-activate. If anything still redirects here, send the buyer
  // to the pending screen — nothing unlocks without merchant approval.
  if (req.method === 'GET') {
    return redirect(`${APP_URL}?payment=pending`)
  }

  return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 })
})

async function notifyMerchant(opts: {
  email: string
  plan: string
  amount: number
  currency: string
  payment_id: string
  approval_token: string
}) {
  const apiKey = Deno.env.get('RESEND_API_KEY')
  const merchantEmail = Deno.env.get('MERCHANT_EMAIL')
  const from = Deno.env.get('EMAIL_FROM') || 'SupersellScanner <onboarding@resend.dev>'
  if (!apiKey || !merchantEmail) {
    return new Error('RESEND_API_KEY / MERCHANT_EMAIL not configured')
  }

  const base = serviceBase()
  const approveUrl = `${base}/functions/v1/approve-payment?payment_id=${encodeURIComponent(
    opts.payment_id
  )}&approval_token=${encodeURIComponent(opts.approval_token)}&decision=approve`
  const rejectUrl = `${base}/functions/v1/approve-payment?payment_id=${encodeURIComponent(
    opts.payment_id
  )}&approval_token=${encodeURIComponent(opts.approval_token)}&decision=reject`

  const eur = fiat(opts.amount, opts.currency)
  const planLabel = PLAN_LABELS[opts.plan] || opts.plan

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [merchantEmail],
      subject: `💶 Payment awaiting your approval — ${eur} (${planLabel})`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto;">
          <h2 style="margin-bottom: 4px;">A payment is awaiting your approval</h2>
          <p style="color:#666;">Someone requested access to your app. Check your payout, then confirm before they get Pro.</p>
          <table style="width:100%; border-collapse:collapse; margin:16px 0;">
            <tr><td style="padding:6px 0;color:#888;">Plan</td><td style="padding:6px 0;font-weight:700;">${planLabel}</td></tr>
            <tr><td style="padding:6px 0;color:#888;">Amount</td><td style="padding:6px 0;font-weight:700;">${eur} ${opts.currency}</td></tr>
            <tr><td style="padding:6px 0;color:#888;">Buyer</td><td style="padding:6px 0;font-weight:700;">${opts.email}</td></tr>
            <tr><td style="padding:6px 0;color:#888;">Order</td><td style="padding:6px 0;font-weight:700;">${opts.payment_id}</td></tr>
          </table>
          <p style="color:#ff453a;font-size:12px;margin:0 0 14px;">⚠️ The app stays locked for this buyer until you click Approve.</p>
          <a href="${approveUrl}" style="display:inline-block;background:#10b981;color:#fff;padding:14px 22px;border-radius:12px;text-decoration:none;font-weight:800;margin-right:10px;">✅ Approve & unlock</a>
          <a href="${rejectUrl}" style="display:inline-block;background:#ff453a;color:#fff;padding:14px 22px;border-radius:12px;text-decoration:none;font-weight:800;">❌ Reject</a>
          <p style="color:#aaa;font-size:12px;margin-top:20px;">SupersellScanner · approve only after you confirm the money arrived.</p>
        </div>
      `,
    }),
  })

  if (!res.ok) {
    const text = await res.text()
    return new Error(`Resend error ${res.status}: ${text}`)
  }
  return null
}

function fiat(amount: number, currency: string) {
  if (currency === 'EUR') return `€${(amount / 100).toFixed(2).replace('.', ',')}`
  return `${currency} ${(amount / 100).toFixed(2)}`
}

function redirect(location: string) {
  return new Response(
    `<html><body><script>window.location.href='${location}'</script></body></html>`,
    { status: 200, headers: { 'Content-Type': 'text/html' } }
  )
}