import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  try {
    const body = await req.json().catch(() => ({}))
    const email = String(body.email || '').trim().toLowerCase()
    const platform = String(body.platform || 'unknown').slice(0, 40)
    const version = String(body.version || 'unknown').slice(0, 40)
    const createdAt = new Date().toISOString()

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return new Response(JSON.stringify({ error: 'Invalid email' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const apiKey = Deno.env.get('RESEND_API_KEY')
    const merchantEmail = Deno.env.get('MERCHANT_EMAIL')
    const from = Deno.env.get('EMAIL_FROM') || 'ScanPluse <onboarding@resend.dev>'

    if (!apiKey || !merchantEmail) {
      console.error('notify-registration: RESEND_API_KEY / MERCHANT_EMAIL not configured')
      return new Response(JSON.stringify({ success: false, error: 'Email not configured' }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const safeEmail = escapeHtml(email)
    const safePlatform = escapeHtml(platform)
    const safeVersion = escapeHtml(version)

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [merchantEmail],
        subject: `New ScanPluse registration: ${email}`,
        html: `
          <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto;">
            <h2 style="margin-bottom: 4px;">New user registration</h2>
            <p style="color:#666;">Someone just registered in your ScanPluse app.</p>
            <table style="width:100%; border-collapse:collapse; margin:16px 0;">
              <tr><td style="padding:8px 0;color:#888;">Email</td><td style="padding:8px 0;font-weight:700;">${safeEmail}</td></tr>
              <tr><td style="padding:8px 0;color:#888;">Platform</td><td style="padding:8px 0;font-weight:700;">${safePlatform}</td></tr>
              <tr><td style="padding:8px 0;color:#888;">App version</td><td style="padding:8px 0;font-weight:700;">${safeVersion}</td></tr>
              <tr><td style="padding:8px 0;color:#888;">Time (UTC)</td><td style="padding:8px 0;font-weight:700;">${escapeHtml(createdAt)}</td></tr>
            </table>
            <p style="color:#aaa;font-size:12px;margin-top:20px;">ScanPluse — automatic registration notification.</p>
          </div>
        `,
      }),
    })

    if (!res.ok) {
      const text = await res.text()
      console.error('Resend error:', res.status, text)
      return new Response(JSON.stringify({ success: false, error: 'Email send failed' }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  } catch (e) {
    console.error('notify-registration error:', e)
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
