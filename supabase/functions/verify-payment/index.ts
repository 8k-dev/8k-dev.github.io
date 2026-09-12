import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const APP_URL = 'supersellscanner://payment'

serve(async (req) => {
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  )

  if (req.method === 'POST') {
    const { payment_id, user_id, email, plan, amount, currency } = await req.json()

    const { error } = await supabase.from('subscriptions').upsert([
      {
        user_id,
        email,
        plan,
        amount,
        currency,
        payment_id,
        status: 'active',
      },
    ])

    if (error) {
      return new Response(JSON.stringify({ error: error.message }), { status: 400 })
    }

    return new Response(JSON.stringify({ success: true }), { status: 200 })
  }

  if (req.method === 'GET') {
    const url = new URL(req.url)
    const paymentId = url.searchParams.get('payment_id')
    const userId = url.searchParams.get('user_id')
    const email = url.searchParams.get('email')
    const plan = url.searchParams.get('plan')
    const amount = url.searchParams.get('amount')
    const currency = url.searchParams.get('currency')
    const status = url.searchParams.get('status')

    if (status === 'completed' && userId && paymentId) {
      const { error } = await supabase.from('subscriptions').upsert([
        {
          user_id: userId,
          email,
          plan,
          amount: parseInt(amount) || 0,
          currency: currency || 'EUR',
          payment_id: paymentId,
          status: 'active',
        },
      ])

      if (error) {
        return new Response(
          `<html><body><script>window.location.href='${APP_URL}?payment=failed'</script></body></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html' } }
        )
      }

      return new Response(
        `<html><body><script>window.location.href='${APP_URL}?payment=success'</script></body></html>`,
        { status: 200, headers: { 'Content-Type': 'text/html' } }
      )
    }

    return new Response(
      `<html><body><script>window.location.href='${APP_URL}?payment=failed'</script></body></html>`,
      { status: 200, headers: { 'Content-Type': 'text/html' } }
    )
  }

  return new Response(JSON.stringify({ error: 'Method not allowed' }), { status: 405 })
})