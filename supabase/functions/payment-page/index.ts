import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

// The scheme the installed app registers (must match app.json "scheme").
const APP_DEEP_LINK = 'supersellscanner://payment'

// Amounts in euro-cents. Edit these to change your prices.
const PLANS = {
  lifetime: { label: 'Lifetime', amount: 2000, currency: 'EUR' }, // €20
  monthly:  { label: '2 Months', amount: 500,  currency: 'EUR' }, // €5
  sale:     { label: 'Sale', amount: 0, currency: 'EUR' },
}

const FUNC_BASE = (() => {
  const raw = Deno.env.get('SUPABASE_URL') || ''
  const withScheme = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw
  return withScheme.replace(/\/$/, '')
})()

serve(async (req) => {
  if (req.method !== 'GET') return new Response('Method not allowed', { status: 405 })

  const supabase = createClient(
    FUNC_BASE,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  )

  const url = new URL(req.url)
  const userId = url.searchParams.get('user_id') || ''
  const email = url.searchParams.get('email') || ''
  const planKey = url.searchParams.get('plan') || 'lifetime'
  const plan = PLANS[planKey] || PLANS.lifetime

  // amount is in euro-cents (e.g. 500 = €5.00)
  const rawAmount = parseInt(url.searchParams.get('amount') || '0', 10)
  const amount = (plan.amount > 0 ? plan.amount : rawAmount) || 0
  const fmt = (amount / 100).toFixed(2).replace('.', ',')

  // The merchant's real payout link (PayPal.Me, Ko-fi, etc).
  // Set this env var on the payment-page function, e.g.:
  //   supabase secrets set PAYOUT_URL=https://paypal.me/yourhandle
  const payoutUrl = Deno.env.get('PAYOUT_URL') || ''

  // Create a pending order the customer is about to pay for.
  // This one-time token is only shown on this page; verify-payment
  // requires it to activate the account.
  let verificationToken = ''
  let paymentId = ''
  if (userId) {
    paymentId = 'ORD_' + Date.now() + '_' + crypto.randomUUID().slice(0, 8)
    verificationToken = crypto.randomUUID()
    await supabase.from('subscriptions').upsert(
      {
        user_id: userId,
        email,
        plan: planKey,
        amount,
        currency: plan.currency,
        payment_id: paymentId,
        verification_token: verificationToken,
        status: 'pending',
      },
      { onConflict: 'payment_id' }
    )
  }

  const verifyUrl = `${FUNC_BASE}/functions/v1/verify-payment`

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<title>${plan.label} · SupersellScanner</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; min-height: 100%; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    background: radial-gradient(1100px 600px at 50% -10%, #12203a 0%, #090d16 55%);
    background-color: #090d16;
    color: #fff;
    display: flex; align-items: center; justify-content: center; padding: 24px; min-height: 100vh;
  }
  .card {
    width: 100%; max-width: 420px;
    background: #0e1524; border: 1px solid rgba(255,255,255,0.10);
    border-radius: 22px; padding: 28px 24px;
    box-shadow: 0 20px 60px rgba(0,0,0,0.5);
  }
  .logo {
    width: 56px; height: 56px; border-radius: 14px;
    background: linear-gradient(135deg,#1c2a47,#0e1524);
    border: 1px solid rgba(255,255,255,0.10);
    display: flex; align-items: center; justify-content: center; font-size: 26px; margin-bottom: 16px;
  }
  h1 { font-size: 20px; margin: 0 0 4px; letter-spacing: -0.3px; }
  .sub { color: #8e8e93; font-size: 13px; margin: 0 0 22px; line-height: 1.5; }
  .bought { color: #30d158; display: ${amount > 0 ? 'none' : 'block'}; font-size: 13px; margin: 0 0 16px; }
  .total {
    display: flex; justify-content: space-between; align-items: center;
    padding: 16px 0; border-top: 1px solid rgba(255,255,255,0.08);
    border-bottom: 1px solid rgba(255,255,255,0.08); margin-bottom: 20px;
  }
  .total .lbl { color: #8e8e93; font-size: 13px; font-weight: 600; }
  .total .val { font-size: 26px; font-weight: 800; }
  .pay-btn {
    width: 100%; height: 56px;
    background: linear-gradient(135deg,#3a86ff,#2563eb);
    border: none; border-radius: 14px; color: #fff; font-size: 16px; font-weight: 800;
    cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px;
    transition: filter .15s ease;
  }
  .pay-btn:hover { filter: brightness(1.08); }
  .pay-btn:disabled { opacity: .5; cursor: not-allowed; }
  .step { margin: 18px 0 6px; font-size: 12px; font-weight: 700; color: #8e8e93; text-transform: uppercase; letter-spacing: .5px; }
  .verified-btn {
    width: 100%; height: 52px; margin-top: 6px;
    background: #10b981; border: none; border-radius: 14px; color: #fff;
    font-size: 15px; font-weight: 800; cursor: pointer;
    transition: filter .15s ease;
  }
  .verified-btn:hover { filter: brightness(1.08); }
  .later { display: block; margin-top: 18px; text-align: center; font-size: 13px; color: #8e8e93; cursor: pointer; }
  .msg { display: none; margin-top: 14px; padding: 12px; border-radius: 10px; font-size: 13px; line-height: 1.5; }
  .msg.err { display: block; background: rgba(255,69,58,0.12); border: 1px solid rgba(255,69,58,0.4); color: #ff453a; }
  .msg.ok { display: block; background: rgba(48,209,88,0.12); border: 1px solid rgba(48,209,88,0.4); color: #30d158; }
  .spinner { display:none; width:18px; height:18px; border:2px solid rgba(255,255,255,.35); border-top-color:#fff; border-radius:50%; animation: spin .7s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
</head>
<body>
<div class="card">
  <div class="logo">📦</div>
  <h1>🔓 Unlock SupersellScanner Pro</h1>
  <p class="sub">${plan.label} plan${amount ? ` — pay once, use unlimited items, photos, low-stock alerts & manual barcode entry.` : ''}</p>
  ${amount > 0 ? `<div class="total"><span class="lbl">Total to pay</span><span class="val">€${fmt}</span></div>` : `<p class="bought">This is a checkout link without a fixed price. Pay what your cart shows above.</p><div class="total"><span class="lbl">Total to pay</span><span class="val">—</span></div>`}

  <div class="step">Step 1 · Pay</div>
  ${payoutUrl ? `<button class="pay-btn" id="payBtn">💳 Pay now</button>` : `<button class="pay-btn" id="payBtn" disabled>Pay now (configure PAYOUT_URL first)</button>`}
  <p class="sub" style="margin:12px 0 0">Opens your secure payment page in a new tab.</p>

  <div class="step">Step 2 · Confirm</div>
  <button class="verified-btn" id="confirmBtn">I have paid — Request confirmation</button>

  <a class="later" href="${APP_DEEP_LINK}?payment=cancelled">Maybe later</a>
  <div class="msg" id="msg"></div>
</div>

<script>
  var VERIFY_URL = ${JSON.stringify(verifyUrl)};
  var PAYOUT_URL = ${JSON.stringify(payoutUrl)};
  var DEEP_LINK = ${JSON.stringify(APP_DEEP_LINK)};
  var payload = {
    user_id: ${JSON.stringify(userId)},
    email: ${JSON.stringify(email)},
    plan: ${JSON.stringify(planKey)},
    amount: ${amount},
    currency: ${JSON.stringify(plan.currency)},
    payment_id: ${JSON.stringify(paymentId)},
    verification_token: ${JSON.stringify(verificationToken)}
  };

  var payBtn = document.getElementById('payBtn');
  var confirmBtn = document.getElementById('confirmBtn');
  var msgEl = document.getElementById('msg');

  function showMsg(type, text) {
    msgEl.className = 'msg ' + type;
    msgEl.textContent = text;
  }

  payBtn.addEventListener('click', function () {
    window.open(PAYOUT_URL, '_blank');
  });

  confirmBtn.addEventListener('click', async function () {
    if (!payload.user_id) { showMsg('err', 'Missing account link. Open this from inside the app.'); return; }
    confirmBtn.disabled = true;
    confirmBtn.innerHTML = '<span class="spinner" style="display:inline-block"></span> Verifying…';
    try {
      var res = await fetch(VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      var data = await res.json();
      if (res.ok && data.success) {
        showMsg('ok', '📨 Request sent to the shop. Keep your app open — the app unlocks as soon as the seller confirms.');
        setTimeout(function () { window.location.href = DEEP_LINK + '?payment=pending&plan=' + payload.plan; }, 1600);
      } else {
        showMsg('err', (data && data.error) || 'Request failed. Please try again.');
        confirmBtn.disabled = false;
        confirmBtn.textContent = "I have paid — Request confirmation";
      }
    } catch (e) {
      showMsg('err', 'Network error. Please check your connection and try again.');
      confirmBtn.disabled = false;
      confirmBtn.textContent = "I have paid — Request confirmation";
    }
  });
</script>
</body>
</html>`

  return new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })
})