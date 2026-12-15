import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// Creates a Surfboard order against the store's PaymentPage terminal and returns
// the hosted checkout link. The app then opens that link; no card data ever
// touches this codebase (PCI scope stays with Surfboard).
//
// Config (Supabase secrets are project-wide, set with `supabase secrets set`):
//   SURFBOARD_API_URL                  base URL issued in the Developer Portal (differs demo vs live)
//   SURFBOARD_API_KEY
//   SURFBOARD_API_SECRET
//   SURFBOARD_MERCHANT_ID              sent as the MERCHANT-ID header, not a path segment
//   SURFBOARD_PAYMENT_PAGE_TERMINAL_ID the PaymentPage terminal$id of an approved online store
//   SURFBOARD_CURRENCY                 numeric ISO 4217; defaults to 978 (EUR)
//   SURFBOARD_REDIRECT_URL             where the customer lands after paying
//   SURFBOARD_FAILURE_REDIRECT_URL     where they land after a failure
//   SURFBOARD_PAYMENT_PAGE_VALID_FOR   link lifetime, e.g. 2h. Defaults to 2h
//   SURFBOARD_PAYMENT_METHOD           defaults to CARD

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function serviceBase() {
  const raw = Deno.env.get('SUPABASE_URL') || ''
  const withScheme = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw
  return withScheme.replace(/\/$/, '')
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  })

// Surfboard wants numeric ISO 4217 codes as strings, not alpha codes.
const CURRENCY_BY_ALPHA: Record<string, string> = {
  EUR: '978',
  SEK: '752',
  NOK: '578',
  DKK: '208',
  GBP: '826',
  USD: '840',
}

function missingEnv(): string[] {
  return [
    'SURFBOARD_API_URL',
    'SURFBOARD_API_KEY',
    'SURFBOARD_API_SECRET',
    'SURFBOARD_MERCHANT_ID',
    'SURFBOARD_PAYMENT_PAGE_TERMINAL_ID',
  ].filter((k) => !Deno.env.get(k))
}

// The app is priced in euro-cents, matching the rest of the payment config.
const alphaCurrency = (Deno.env.get('SURFBOARD_CURRENCY') || 'EUR').toUpperCase()
const currencyCode = CURRENCY_BY_ALPHA[alphaCurrency] || alphaCurrency

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const absent = missingEnv()
  if (absent.length) {
    return json(
      {
        error: 'Surfboard Payments is not configured on the server.',
        code: 'not_configured',
        missing: absent,
      },
      503
    )
  }

  const supabase = createClient(
    serviceBase(),
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  )

  let body: any = {}
  try {
    body = await req.json()
  } catch (_) {
    return json({ error: 'Invalid JSON body' }, 400)
  }

  // Authenticate the caller. The order is charged to a real merchant account,
  // so an unauthenticated caller must never be able to create one.
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  if (!token) return json({ error: 'Missing authorization token' }, 401)

  const { data: userData, error: userErr } = await supabase.auth.getUser(token)
  if (userErr || !userData?.user) {
    return json({ error: 'Invalid or expired session' }, 401)
  }
  const user = userData.user
  if (body.user_id && body.user_id !== user.id) {
    return json({ error: 'user_id does not match the authenticated user' }, 403)
  }

  const lines: any[] = Array.isArray(body.lines) ? body.lines : []
  if (!lines.length) return json({ error: 'Cart is empty' }, 400)

  const barcodes = [
    ...new Set(
      lines
        .map((l) => String(l?.barcode ?? '').trim())
        .filter((b) => b.length > 0)
    ),
  ]
  if (!barcodes.length) return json({ error: 'No barcodes supplied' }, 400)

  // Prices come from the database, never from the request. The client only says
  // which barcodes and how many; a tampered total cannot be charged.
  const { data: items, error: itemsErr } = await supabase
    .from('inventory')
    .select('barcode, item_name, price')
    .in('barcode', barcodes)
  if (itemsErr) return json({ error: 'Could not load cart items' }, 500)

  const byBarcode = new Map<string, any>((items || []).map((i: any) => [i.barcode, i]))

  const orderLines: any[] = []
  let total = 0
  for (const [idx, line] of lines.entries()) {
    const barcode = String(line?.barcode ?? '').trim()
    const item = byBarcode.get(barcode)
    if (!item) {
      return json({ error: `Unknown barcode: ${barcode}` }, 400)
    }
    const qty = Math.max(1, Math.min(999, parseInt(String(line?.quantity ?? 1), 10) || 1))
    // inventory.price is a double; round once into minor units.
    const unit = Math.round(Number(item.price || 0) * 100)
    if (!Number.isFinite(unit) || unit < 0) {
      return json({ error: `Invalid price for ${barcode}` }, 400)
    }
    total += unit * qty
    orderLines.push({
      id: `LINE-${idx + 1}-${barcode}`.slice(0, 64),
      name: String(item.item_name || barcode).slice(0, 120),
      quantity: qty,
      amount: {
        regular: unit,
        total: unit,
        currency: currencyCode,
        // Required even at zero rate — a VAT entry with zeros, not an omission.
        tax: [{ amount: 0, percentage: 0, type: 'VAT' }],
      },
    })
  }

  if (total <= 0) {
    return json({ error: 'Order total is zero — nothing to charge' }, 400)
  }

  const paymentId = `ORD_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`

  // Record the intent first, so a charge that succeeds is never untracked if the
  // database write that follows fails.
  const { error: insertErr } = await supabase.from('subscriptions').insert({
    user_id: user.id,
    email: user.email || '',
    plan: 'sale',
    amount: total,
    currency: alphaCurrency,
    payment_id: paymentId,
    provider: 'surfboard',
    status: 'pending',
  })
  if (insertErr) {
    return json({ error: 'Could not record the order' }, 500)
  }

  const apiUrl = (Deno.env.get('SURFBOARD_API_URL') || '').replace(/\/$/, '')
  const redirectUrl =
    Deno.env.get('SURFBOARD_REDIRECT_URL') || 'supersellscanner://payment'
  const failureRedirectUrl =
    Deno.env.get('SURFBOARD_FAILURE_REDIRECT_URL') || 'supersellscanner://payment'

  const requestBody = {
    'terminal$id': Deno.env.get('SURFBOARD_PAYMENT_PAGE_TERMINAL_ID'),
    referenceId: paymentId,
    customer: {
      person: { email: user.email || undefined },
    },
    orderLines,
    totalOrderAmount: {
      regular: total,
      total,
      currency: currencyCode,
      tax: [{ amount: 0, percentage: 0, type: 'VAT' }],
    },
    controlFunctions: {
      initiatePaymentsOptions: {
        paymentMethod: Deno.env.get('SURFBOARD_PAYMENT_METHOD') || 'CARD',
        amount: total,
      },
      online: {
        currency: currencyCode,
        paymentPageValidFor:
          Deno.env.get('SURFBOARD_PAYMENT_PAGE_VALID_FOR') || '2h',
        payButtonType: 'PAY',
        enforce3DSecure: true,
        generateShortLink: true,
        redirectUrl,
        failureRedirectUrl,
      },
    },
  }

  let response: Response
  try {
    response = await fetch(`${apiUrl}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'API-KEY': Deno.env.get('SURFBOARD_API_KEY')!,
        'API-SECRET': Deno.env.get('SURFBOARD_API_SECRET')!,
        'MERCHANT-ID': Deno.env.get('SURFBOARD_MERCHANT_ID')!,
      },
      body: JSON.stringify(requestBody),
    })
  } catch (e) {
    await supabase
      .from('subscriptions')
      .update({ status: 'failed' })
      .eq('payment_id', paymentId)
    return json({ error: 'Could not reach Surfboard Payments' }, 502)
  }

  const raw = await response.text()
  let parsed: any = {}
  try {
    parsed = raw ? JSON.parse(raw) : {}
  } catch (_) {
    parsed = {}
  }

  if (!response.ok || parsed.status !== 'SUCCESS') {
    await supabase
      .from('subscriptions')
      .update({ status: 'failed' })
      .eq('payment_id', paymentId)
    console.error('surfboard create order failed', response.status, raw)
    return json(
      {
        error: parsed.message || 'Surfboard rejected the order',
        code: parsed.code || 'order_failed',
      },
      502
    )
  }

  const paymentPageLink: string = parsed.data?.paymentPageLink || ''
  if (!paymentPageLink) {
    await supabase
      .from('subscriptions')
      .update({ status: 'failed' })
      .eq('payment_id', paymentId)
    return json({ error: 'Surfboard returned no payment page link' }, 502)
  }

  await supabase
    .from('subscriptions')
    .update({
      provider_order_id: parsed.data?.orderId || null,
      payment_link: paymentPageLink,
    })
    .eq('payment_id', paymentId)

  return json({
    success: true,
    paymentPageLink,
    shortLinkUrl: parsed.data?.shortLinkUrl || null,
    providerOrderId: parsed.data?.orderId || null,
    paymentId,
    amount: total,
    currency: alphaCurrency,
  })
})
