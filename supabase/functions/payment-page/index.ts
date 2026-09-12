import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

serve(async (req) => {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  )

  const url = new URL(req.url)
  const userId = url.searchParams.get('user_id')
  const email = url.searchParams.get('email')
  const plan = url.searchParams.get('plan')

  if (req.method === 'GET') {
    const html = `<!DOCTYPE html>
<html>
<head>
  <title>Payment - SupersellScanner</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    body { font-family: sans-serif; max-width: 400px; margin: 0 auto; padding: 20px; text-align: center; }
    h1 { color: #333; }
    .btn { display: block; width: 100%; padding: 16px; margin: 12px 0; border: none; border-radius: 12px; font-size: 16px; font-weight: bold; cursor: pointer; text-decoration: none; color: white; }
    .btn-paid { background-color: #ff9f0a; }
    .btn-later { background-color: #ccc; color: #333; }
  </style>
</head>
<body>
  <h1>🔒 Upgrade to Lifetime</h1>
  <p>You've reached the 10-item limit.</p>
  <p>Upgrade for unlimited access: <strong>€20</strong></p>
  <p style="color: #888; font-size: 12px;">Plan: ${plan || 'lifetime'}</p>
  <form action="/payment" method="POST">
    <input type="hidden" name="user_id" value="${userId || ''}">
    <input type="hidden" name="email" value="${email || ''}">
    <input type="hidden" name="plan" value="${plan || 'lifetime'}">
    <button type="submit" class="btn btn-paid">I have paid €20 - Activate</button>
  </form>
  <a href="supersellscanner://payment?payment=cancelled" class="btn btn-later">Maybe later</a>
</body>
</html>`
    return new Response(html, { headers: { 'Content-Type': 'text/html' } })
  }

  if (req.method === 'POST') {
    const formData = await req.formData()
    const userId = formData.get('user_id') as string
    const email = formData.get('email') as string
    const plan = formData.get('plan') as string

    if (!userId) {
      return new Response('Missing user_id', { status: 400 })
    }

    const { error } = await supabase.from('subscriptions').upsert([
      {
        user_id: userId,
        email,
        plan,
        amount: plan === 'monthly' ? 200 : 2000,
        currency: 'EUR',
        payment_id: 'MANUAL_' + Date.now(),
        status: 'active',
      },
    ])

    if (error) {
      return new Response('Error: ' + error.message, { status: 400 })
    }

    return new Response(
      `<html><body><h1>✅ Payment Confirmed!</h1><p>Your subscription is now active.</p><p>You can close this page and return to the app.</p><script>setTimeout(function{ window.location.href = 'supersellscanner://payment?payment=success'; }, 3000);</script></body></html>`,
      { status: 200, headers: { 'Content-Type': 'text/html' } }
    )
  }

  return new Response('Method not allowed', { status: 405 })
})