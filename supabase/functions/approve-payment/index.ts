import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// ---- ntfy push notifications (optional; silently skipped if not configured) ----
// Set the NTFY_TOPIC secret (the private topic you subscribed to in the ntfy app).
const NTFY_BASE = (Deno.env.get('NTFY_URL') || 'https://ntfy.sh').replace(/\/$/, '')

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

// Monthly plans last 2 months. Change to taste.
const MONTHS_DAYS = 60

// Always produce a full https:// base, even if the SUPABASE_URL secret is
// missing the scheme (a common copy-paste slip that breaks the button links).
function serviceBase() {
  const raw = Deno.env.get('SUPABASE_URL') || ''
  const withScheme = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw
  return withScheme.replace(/\/$/, '')
}

serve(async (req) => {
  if (req.method !== 'GET') {
    return new Response('Method not allowed', { status: 405 })
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  )

  const url = new URL(req.url)
  const paymentId = url.searchParams.get('payment_id')
  const token = url.searchParams.get('approval_token') || url.searchParams.get('revoke_token')
  const decision = url.searchParams.get('decision') // 'approve' | 'reject' | 'revoke'

  if (!paymentId || !token || (decision !== 'approve' && decision !== 'reject' && decision !== 'revoke')) {
    return html('bad', 'Missing or invalid approval link.')
  }

  // Approve/Reject use the approval_token; Revoke uses the revoke_token minted
  // at request time and sent to the merchant again after approval.
  const tokenField = decision === 'revoke' ? 'revoke_token' : 'approval_token'
  const { data, error } = await supabase
    .from('subscriptions')
    .select('*')
    .eq('payment_id', paymentId)
    .eq(tokenField, token)
    .maybeSingle()

  if (error || !data) {
    return html('bad', decision === 'revoke'
      ? 'This revoke link is invalid or already used. Reply to the original email for help.'
      : 'This approval link is invalid or already used. Please reply to the original email.')
  }

  if (decision === 'revoke') {
    if (data.status !== 'active' && data.status !== 'paid') {
      return html('bad', 'This access is not active, so there is nothing to revoke.')
    }

    const { error: up } = await supabase
      .from('subscriptions')
      .update({ status: 'revoked', expires_at: null, approval_token: null, revoke_token: null })
      .eq('payment_id', paymentId)

    if (up) {
      return html('bad', 'Revoke failed: ' + up.message)
    }

    await notifyMerchant({
      subject: '🚫 Access revoked',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto;">
          <h2 style="margin-bottom: 4px;">Access has been revoked</h2>
          <p style="color:#666;">The buyer below no longer has Pro access. The app will lock itself on its next sync.</p>
          <table style="width:100%; border-collapse:collapse; margin:16px 0;">
            <tr><td style="padding:6px 0;color:#888;">Plan</td><td style="padding:6px 0;font-weight:700;">${data.plan}</td></tr>
            <tr><td style="padding:6px 0;color:#888;">Buyer</td><td style="padding:6px 0;font-weight:700;">${data.email}</td></tr>
            <tr><td style="padding:6px 0;color:#888;">Order</td><td style="padding:6px 0;font-weight:700;">${data.payment_id}</td></tr>
          </table>
        </div>
      `,
    })

    await sendNtfy({
      title: '🚫 Access revoked',
      message: `${data.email || '(no email)'} is locked out of Pro.`,
      tag: '🚫',
      priority: 4,
    })

    return html('ok', '🚫 Access revoked. The buyer’s app will lock on its next sync.')
  }

  if (data.status === 'revoked') {
    return html('bad', 'This access was revoked. Contact the shop if that was a mistake.')
  }
  if (data.status === 'active' || data.status === 'paid') {
    return html('ok', 'This payment was already approved. Nothing to do.')
  }
  if (data.status === 'rejected') {
    return html('bad', 'This payment was already rejected.')
  }

  const isSale = data.plan === 'sale'
  const expires =
    !isSale && data.plan === 'monthly'
      ? new Date(Date.now() + MONTHS_DAYS * 24 * 60 * 60 * 1000).toISOString()
      : null

  if (decision === 'approve') {
    const nextStatus = isSale ? 'paid' : 'active'
    // Keep revoke_token alive so the merchant can cut access later if needed.
    const { error: up } = await supabase
      .from('subscriptions')
      .update({
        status: nextStatus,
        expires_at: expires,
        approval_token: null,
      })
      .eq('payment_id', paymentId)

    if (up) {
      return html('bad', 'Approval failed: ' + up.message)
    }

    // Confirmation email with a revoke link, so the merchant can undo this
    // approval later (e.g. if the money was never actually received).
    const base = serviceBase()
    const revokeUrl = `${base}/functions/v1/approve-payment?payment_id=${encodeURIComponent(
      paymentId
    )}&revoke_token=${encodeURIComponent(data.revoke_token || '')}&decision=revoke`
    await notifyMerchant({
      subject: '✅ Approved — buyer unlocked',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto;">
          <h2 style="margin-bottom: 4px;">You approved this access</h2>
          <p style="color:#666;">The buyer is now unlocked. If the money never arrives, click below to cut them off instantly.</p>
          <table style="width:100%; border-collapse:collapse; margin:16px 0;">
            <tr><td style="padding:6px 0;color:#888;">Plan</td><td style="padding:6px 0;font-weight:700;">${data.plan}</td></tr>
            <tr><td style="padding:6px 0;color:#888;">Buyer</td><td style="padding:6px 0;font-weight:700;">${data.email}</td></tr>
            <tr><td style="padding:6px 0;color:#888;">Order</td><td style="padding:6px 0;font-weight:700;">${data.payment_id}</td></tr>
          </table>
          <a href="${revokeUrl}" style="display:inline-block;background:#ff453a;color:#fff;padding:14px 22px;border-radius:12px;text-decoration:none;font-weight:800;">🚫 Revoke access</a>
          <p style="color:#aaa;font-size:12px;margin-top:20px;">Keep this email — the revoke link stops working after it's used once.</p>
        </div>
      `,
    })

    await sendNtfy({
      title: '✅ Approved — buyer unlocked',
      message: `${data.email || '(no email)'} now has ${isSale ? 'the sale recorded' : 'Pro access'}. If the money never arrives, tap below to revoke.`,
      tag: '✅',
      priority: 4,
      actions: [{ name: '🚫 Revoke access', url: revokeUrl }],
    })

    return html(
      'ok',
      isSale
        ? '✅ Payment approved. The sale is recorded.'
        : '✅ Approved! The customer’s app is now Pro-unlocked. Check payout before this leaves your inbox.'
    )
  }

  const { error: up } = await supabase
    .from('subscriptions')
    .update({ status: 'rejected', expires_at: null, approval_token: null, revoke_token: null })
    .eq('payment_id', paymentId)

  if (up) {
    return html('bad', 'Rejection failed: ' + up.message)
  }

  await sendNtfy({
      title: '❌ Rejected',
      message: `${data.email || '(no email)'} stays locked.`,
      tag: '❌',
    })

  return html('bad', '❌ Payment rejected. The app stays locked for this buyer.')
})

async function notifyMerchant(opts: { subject: string; html: string }) {
  const apiKey = Deno.env.get('RESEND_API_KEY')
  const merchantEmail = Deno.env.get('MERCHANT_EMAIL')
  const from = Deno.env.get('EMAIL_FROM') || 'SupersellScanner <onboarding@resend.dev>'
  if (!apiKey || !merchantEmail) return null

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [merchantEmail],
      subject: opts.subject,
      html: opts.html,
    }),
  })

  if (!res.ok) {
    console.error('Confirmation email failed:', res.status, await res.text())
  }
  return null
}

function html(kind: 'ok' | 'bad', message: string) {
  const color = kind === 'ok' ? '#10b981' : '#ff453a'
  const icon = kind === 'ok' ? '✅' : '⚠️'
  return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Payment approval · SupersellScanner</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
         background: #090d16; color: #fff; min-height: 100vh; margin: 0;
         display: flex; align-items: center; justify-content: center; padding: 24px; }
  .card { background: #0e1524; border: 1px solid rgba(255,255,255,0.1); border-radius: 22px;
          padding: 32px 28px; max-width: 420px; text-align: center; }
  .icon { font-size: 44px; }
  .msg { color: ${color}; font-weight: 800; font-size: 17px; margin: 16px 0 4px; }
  .sub { color: #8e8e93; font-size: 14px; line-height: 1.5; }
</style>
</head>
<body>
  <div class="card">
    <div class="icon">${icon}</div>
    <div class="msg">${message}</div>
    <div class="sub">You can close this page now.</div>
  </div>
</body>
</html>`, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}