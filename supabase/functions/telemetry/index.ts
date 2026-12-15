import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

// Anonymous crash & usage reports relayed to the merchant's email via Resend.
// The app never sends personally-identifiable info: no email, no user id,
// no device id. Anything that looks like an email or phone number is scrubbed
// here as a second layer of protection.

const MAX_STACK_BYTES = 4000

serve(async (req) => {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 })
  }

  try {
    const body = await req.json()

    const type = String(body.type || 'usage') // 'usage' | 'crash'
    const platform = String(body.platform || 'unknown')
    const version = String(body.version || 'unknown')
    const message = sanitize(String(body.message || ''))
    const stack = sanitize(String(body.stack || '')).slice(0, MAX_STACK_BYTES)
    const counts = body.counts && typeof body.counts === 'object' ? body.counts : {}
    const pro = !!body.pro

    const mailError = await sendReport({ type, platform, version, message, stack, counts, pro })
    if (mailError) {
      console.error('Telemetry email failed:', mailError)
    }

    return new Response(JSON.stringify({ success: true }), { status: 200 })
  } catch (e) {
    return new Response(
      JSON.stringify({ error: e.message || 'Invalid payload' }),
      { status: 400 }
    )
  }
})

async function sendReport(opts: {
  type: string
  platform: string
  version: string
  message: string
  stack: string
  counts: Record<string, number>
  pro: boolean
}) {
  const apiKey = Deno.env.get('RESEND_API_KEY')
  const merchantEmail = Deno.env.get('MERCHANT_EMAIL')
  const from = Deno.env.get('EMAIL_FROM') || 'SupersellScanner <onboarding@resend.dev>'
  if (!apiKey || !merchantEmail) {
    return new Error('RESEND_API_KEY / MERCHANT_EMAIL not configured')
  }

  const isCrash = opts.type === 'crash'
  const countRows = Object.entries(opts.counts)
    .map(([k, v]) => `<tr><td style="padding:4px 0;color:#888;">${escapeHtml(k)}</td><td style="padding:4px 0;font-weight:700;">${v}</td></tr>`)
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
      subject: isCrash
        ? `💥 Crash report — ${opts.platform} (${opts.version})`
        : `📊 Daily usage — ${opts.platform} (${opts.version})`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto;">
          <h2 style="margin-bottom: 4px;">${isCrash ? '💥 Anonymous crash report' : '📊 Anonymous daily usage'}</h2>
          <p style="color:#666;">No personal data is included — this is fully anonymous telemetry.</p>
          <table style="width:100%; border-collapse:collapse; margin:16px 0;">
            <tr><td style="padding:6px 0;color:#888;">Type</td><td style="padding:6px 0;font-weight:700;">${isCrash ? 'Crash' : 'Usage'}</td></tr>
            <tr><td style="padding:6px 0;color:#888;">Platform</td><td style="padding:6px 0;font-weight:700;">${escapeHtml(opts.platform)}</td></tr>
            <tr><td style="padding:6px 0;color:#888;">App version</td><td style="padding:6px 0;font-weight:700;">${escapeHtml(opts.version)}</td></tr>
            <tr><td style="padding:6px 0;color:#888;">Pro</td><td style="padding:6px 0;font-weight:700;">${opts.pro ? 'Yes' : 'No'}</td></tr>
            ${countRows}
          </table>
          ${isCrash ? `
            <div style="background:#1a1a2e; border:1px solid #ff453a; border-radius:12px; padding:14px; margin:12px 0;">
              <div style="color:#ff6b61;font-weight:800;margin-bottom:6px;">Message</div>
              <pre style="color:#ddd;font-size:12px;white-space:pre-wrap;margin:0;">${escapeHtml(opts.message || '(no message)')}</pre>
            </div>
            ${opts.stack ? `
            <div style="background:#111; border-radius:12px; padding:14px; margin:12px 0;">
              <div style="color:#60a5fa;font-weight:800;margin-bottom:6px;">Stack trace</div>
              <pre style="color:#ddd;font-size:11px;white-space:pre-wrap;margin:0;max-height:320px;overflow:auto;">${escapeHtml(opts.stack)}</pre>
            </div>` : ''}
          ` : ''}
          <p style="color:#aaa;font-size:12px;margin-top:20px;">SupersellScanner · sent automatically from the app.</p>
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

// Scrubs emails and phone-like numbers plus common noise so nothing
// personally-identifiable ends up in the report.
function sanitize(input: string) {
  return String(input)
    .replace(/[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/g, '[email]')
    .replace(/(\+?\d[\d\s\-().]{7,}\d)/g, '[phone]')
    .trim()
}

function escapeHtml(input: string) {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}