# ScanPluse

A barcode scanning, inventory management, and point-of-sale (POS) app built with **Expo / React Native** and backed by **Supabase**. Scan a barcode, add it to your stock instantly, and start selling from your phone.

## Live site and deployment

- **Live app:** https://8k-dev.github.io/ (the site currently served at
  https://supersellscanner.netlify.app/). The PWA gate sends normal browser
  visitors to the landing page; open https://8k-dev.github.io/?browser=1 to
  use the app in a browser tab without installing.
- **Landing page:** https://8k-dev.github.io/landing.html

The published site is the prebuilt static export checked in under
[`site/`](site/) — an exact copy of the Netlify production build. Every push
to `main` runs [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml),
which uploads `site/` to GitHub Pages. Nothing is built from source and
nothing is deployed to Netlify, so no Netlify credits are used.

To deploy manually from this machine instead (for example to a Netlify draft),
run `npx expo export -p web` and upload `dist/`.

### Supabase setup still required

- Run [`supabase/APPLY_MISSING.sql`](supabase/APPLY_MISSING.sql) in the Supabase
  SQL Editor. It adds `inventory.user_id` with per-user RLS and the tables the
  Edge Functions expect. Until it is applied, new items save with
  `user_id = NULL` and the anon key can read every row.
- In Supabase → Authentication → URL Configuration, set the Site URL to
  `https://8k-dev.github.io/?browser=1` and add it to the redirect allow list so
  sign-up confirmation links come back to the app.
- Edge Function secrets (`SURFBOARD_*`, `XAI_API_KEY`, `RESEND_*`, ...) belong
  in Supabase secrets only, never in this repo. `.env*.local` files are
  gitignored.

## Features

- π“· **Smart Barcode Scanner** β€” supports QR, EAN-13, EAN-8, UPC-A, UPC-E, Code 39/93/128, Codabar, ITF-14, PDF417, Aztec and Data Matrix, with a centered scan frame and confirmation beep.
- β΅ **Scan to Stock** β€” scanning a barcode opens a quick form to name the item, set a price and quantity, then saves it straight to the cloud.
- π›’ **Sell Mode** β€” scan items into a live cart, adjust quantities, checkout, and the stock count is deducted automatically.
- π“¦ **Inventory Dashboard (Vault)** β€” total units, total value, top item, search by name or barcode, quantity/price filters, and low-stock alerts.
- π”€ **FIFO / LIFO ordering** β€” toggle how your inventory is arranged.
- π“΄ **Offline mode** β€” inventory is cached locally, so you can still browse your stock without a connection.
- π•¦ **Sync log** β€” the Vault shows your last sync time plus a log of recent syncs (item & unit counts), so you always know how fresh your data is.
- π–¨οΈ **POS Register** β€” local point-of-sale view with products, sales history and printed-style receipts.
- π’¬ **WhatsApp receipts** β€” the POS register can send the printed-style receipt to a customer over WhatsApp with one tap.
- π“© **Crash & usage reports** β€” anonymous errors plus a daily usage digest are emailed to you automatically via a Supabase Edge Function.
- π” **Accounts** β€” email/password sign up & sign in managed by Supabase Auth.

## Pro tier (in-app upgrade)

- Unlimited inventory items (free plan is limited to 10)
- Low-stock threshold alerts
- Manual barcode entry for codes the camera can't read

## Tech stack

- [Expo](https://expo.dev) / React Native
- [Supabase](https://supabase.com) β€” Auth, database, and Edge Functions for payment verification
- @react-native-async-storage/async-storage β€” local caching & settings
- expo-camera, expo-audio, expo-blur
- react-native-animatable β€” UI animations

## Getting started

### 1. Prerequisites

- [Node.js](https://nodejs.org) (v18 or newer) with **npm**
- The **Expo Go** app on your phone ([Android](https://play.google.com/store/apps/details?id=host.exp.exponent) / [iOS](https://apps.apple.com/app/expo-go/id982107779)) β€” or an Android/iOS emulator
- A [Supabase](https://supabase.com) project (free tier is fine)

### 2. Install dependencies

Open a terminal inside the project folder and run:

```bash
npm install
```

### 3. Set up Supabase

1. Create a project at [supabase.com](https://supabase.com).
2. In the **SQL Editor**, run `supabase/migrations/20260805000000_create_subscriptions.sql` to create the `subscriptions` table.
3. Enable the **Email** auth provider (Authentication β†’ Providers β†’ Email).
4. Copy your project's `URL` and `anon` key from **Project Settings β†’ API**.
5. Open `App.js` and replace the `SUPABASE_URL` and `SUPABASE_ANON_KEY` values with your own.
6. (Optional, for payment checking) Deploy the Edge Functions in `supabase/functions/` and set the `SUPABASE_SERVICE_ROLE_KEY` secret.

### 4. Run the app

```bash
npm start          # start Metro / Expo dev server
npm run android    # run on Android (emulator)
npm run ios        # run on iOS (emulator)
npm run web        # run in the browser
```

After `npm start`, scan the QR code shown in the terminal with the **Expo Go** app on your phone.

### 5. Test the app

1. **Create an account** β€” open the app and tap *Make one!!!!* to sign up with an email and password (or sign in if you already have one).
2. **Scan a barcode** β€” point the camera at any product barcode inside the blue scan frame. A beep confirms the scan.
3. **Add an item to stock** β€” in the form that appears, enter a product name, price and quantity, then tap **Save Stock**. It now appears in the **Vault**.
4. **Check the dashboard** β€” open the **Vault** tab to see total units, total value, your top item, and use search / filters / the FIFO switch.
5. **Sell an item** β€” open the **Sell** tab and scan the same barcode. It joins the cart; tap **Checkout** to deduct the stock.
6. **Refresh** β€” pull down on the Vault list to re-sync from Supabase. Turn off your connection to see offline (cached) mode.
7. **Try the POS** β€” switch to the POS register tab, add products, and complete a sale to see the receipt flow.

> The free plan allows 10 items. Upgrade to Pro (via the in-app payment modal) to unlock unlimited items, low-stock alerts, and manual barcode entry.

## Project structure

```
App.js                # main app: auth, scanner, sell mode, inventory
POSApp.js             # local POS register
supabase/             # Supabase migrations + Edge Functions (payment)
public/               # web build assets
assets/               # icons, splash, scan beep sound
```

## About payments

The `supabase/functions/payment-page` and `verify-payment` Edge Functions use Supabase environment variables (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`) β€” no secrets are stored in this repository.

Flow: the app opens the hosted payment page (`payment-page`), which creates a pending order. The buyer pays via the merchant's payout link and taps **I've paid**. The order becomes `awaiting_approval` β€” **this never unlocks the app on its own** β€” and the merchant receives an email with **Approve** and **Reject** links. The buyer's app polls via the `ScanPluse://payment?payment=pending` deep link but stays locked until the merchant confirms.

Clicking **Approve** (after you've confirmed the money arrived) runs `approve-payment`, activates the subscription server-side, and the buyer's app unlocks. You then get a confirmation email containing a one-time **π« Revoke access** link β€” use it to cut the buyer off instantly if the payment never actually shows up.

Clicking **Reject** keeps the app locked.

> All activation goes through your approval. The old auto-activate `verify-payment?status=completed` path is disabled β€” a buyer can never self-unlock by requesting, only by your explicit approval.

### Setup

1. Deploy the Edge Functions and run the migrations (see `supabase/migrations/`).
   ```sh
   supabase functions deploy payment-page
   supabase functions deploy verify-payment
   supabase functions deploy approve-payment
   supabase db push
   ```
2. Set the merchant's real payout link on the `payment-page` function β€” this is where "Pay now" sends the buyer:
   ```sh
   supabase secrets set --env-file ./supabase/.env.local PAYOUT_URL=https://paypal.me/yourhandle
   ```
   (Without it the "Pay now" button stays disabled. Use a PayPal.Me link, Ko-fi page, etc.)
3. Set up approval emails with [Resend](https://resend.com): create an account, get an API key, and set these secrets. `MERCHANT_EMAIL` is where the Approve/Reject emails go.
   ```sh
   supabase secrets set RESEND_API_KEY=re_xxxxxxxx
   supabase secrets set MERCHANT_EMAIL=you@example.com
   ```
   (Optionally set `EMAIL_FROM`; the default `ScanPluse <onboarding@resend.dev>` is fine for testing.)
4. Rebuild the app so the `ScanPluse` URL scheme is registered (deep-link back into the app):
   ```sh
   npx expo run:android   # or: eas build
   ```
5. Prices live in two places and must match: `LIFETIME_AMOUNT_CENTS` / `MONTHLY_AMOUNT_CENTS` in `App.js` and the `PLANS` map in `supabase/functions/payment-page/index.ts`.

## Card payments with Surfboard Payments

The **Sell** tab can take card payments through [Surfboard Payments](https://www.surfboardpayments.com) instead of the manual payout link. This is the *Sell* tab only β€” the Pro upgrade paywall still uses the manual flow above.

Two Edge Functions do the work:

| Function | Role |
| --- | --- |
| `surfboard-checkout` | Creates the order against Surfboard's hosted payment page and returns a checkout link |
| `surfboard-webhook` | Receives signed order events and settles the order server-side |

Flow: the app POSTs its cart to `surfboard-checkout`, which prices it **from the `inventory` table** (the client only sends barcodes and quantities, so a tampered total cannot be charged) and calls `POST /orders` against the store's `PaymentPage` terminal. The response carries a `paymentPageLink`, which the app opens. The customer pays on Surfboard's own page β€” **no card data ever reaches this codebase**. They are redirected back to `ScanPluse://payment?orderId=...`, where the app reads what the server already settled.

**The app never activates its own order.** The `order.paymentcompleted` webhook β€” verified with HMAC-SHA512 against `SURFBOARD_WEBHOOK_SECRET` before the body is parsed β€” is what flips the row to `paid`. Returning from the browser only proves the customer left the page, which is why `App.js` polls the row rather than unlocking on the deep link.

Until the Surfboard secrets are set, `surfboard-checkout` returns `503 not_configured` and the app offers the manual payment link instead, so the Sell tab keeps working either way.

### Setup

1. Create a developer account and a merchant at the [Developer Portal](https://developers.surfboardpayments.com), then complete KYB. Start in **Demo** β€” only test cards work there, and a real card in Demo is auto-voided after 30 minutes.
2. Create an **online store** with an `onlineInfo` block (webshop URL, terms, privacy policy) and verify the domains by publishing the returned TXT records. Domain verification is what unlocks online terminal types.
3. Copy the `PaymentPage` terminal id from the store's terminal list:
   ```sh
   curl "$SURFBOARD_API_URL/merchants/$SURFBOARD_MERCHANT_ID/stores/$STORE_ID/terminals" \
     -H "API-KEY: $SURFBOARD_API_KEY" -H "API-SECRET: $SURFBOARD_API_SECRET"
   ```
4. Deploy and configure:
   ```sh
   supabase functions deploy surfboard-checkout
   supabase functions deploy surfboard-webhook
   supabase db push
   ```
   ```sh
   supabase secrets set --env-file ./supabase/.env.local \
     SURFBOARD_API_URL=https://<your-carbon-host> \
     SURFBOARD_API_KEY=... \
     SURFBOARD_API_SECRET=... \
     SURFBOARD_MERCHANT_ID=... \
     SURFBOARD_PAYMENT_PAGE_TERMINAL_ID=... \
     SURFBOARD_WEBHOOK_SECRET=...
   ```
   `SURFBOARD_API_URL` is issued per account in the console and **differs between Demo and Live** β€” there is no host to copy out of the docs.
5. In the console, add a webhook pointing at
   `https://<project-ref>.supabase.co/functions/v1/surfboard-webhook`, subscribed to
   `order.paymentcompleted`, `order.paymentfailed` and `order.paymentcancelled`. Save the secret it shows once into `SURFBOARD_WEBHOOK_SECRET`, then use **Test webhooks** to confirm the endpoint answers.
6. Run the migration and rebuild so the `ScanPluse` URL scheme is registered.

### Options

| Secret | Default | Notes |
| --- | --- | --- |
| `SURFBOARD_CURRENCY` | `EUR` | Alpha code; mapped to the numeric ISO 4217 Surfboard requires (`EUR` β†’ `978`). |
| `SURFBOARD_REDIRECT_URL` | `ScanPluse://payment` | Surfboard appends the `orderId`. |
| `SURFBOARD_FAILURE_REDIRECT_URL` | `ScanPluse://payment` | |
| `SURFBOARD_PAYMENT_PAGE_VALID_FOR` | `2h` | Link lifetime (`15m`, `2h`, `3d`). Keep it short so a stale link cannot be paid after the order is gone. |
| `SURFBOARD_PAYMENT_METHOD` | `CARD` | |

> **Currency mismatch to be aware of:** the Sell cart is displayed with `$` in `App.js`, while the Pro plans and the default here are EUR. Set `SURFBOARD_CURRENCY` to match whichever you actually bill in β€” Surfboard charges the currency you send, and the amount is read straight from `inventory.price` without conversion.

## About telemetry

The `supabase/functions/telemetry` Edge Function emails you anonymous **crash reports** and a **daily usage digest** (platform, app version, item/unit counts, Pro status). The app scrubs emails and phone-like numbers before sending and never includes your identity β€” it's purely diagnostic, and failures are silently ignored so it can never break the app.

### Setup

```sh
supabase functions deploy telemetry
```

It reuses the same secrets as the payment emails β€” `RESEND_API_KEY` and `MERCHANT_EMAIL`. If they aren't set, the function returns 200 and silently does nothing.

## About push notifications (ntfy)

Every merchant notification (subscription request with **Approve**/**Reject** buttons, approval confirmation with a **Revoke** button, and revoke/reject confirmations) is also pushed to your phone as a **ntfy** notification β€” in addition to email β€” so you never miss a request.

[ntfy](https://ntfy.sh) is a free, open-source push-notification service: no accounts, no bots, no approval. The server simply publishes to a private topic you subscribe to on your phone.

> Viber bots are no longer free (β‚¬115/month since 2024), which is why notifications use ntfy instead. Wording/config is easy to swap.

### Setup

1. Install the **ntfy** app on your phone ([Android](https://play.google.com/store/apps/details?id=io.heckel.ntfy) / [iOS](https://apps.apple.com/app/ntfy/id1625396347)).
2. Open it, tap **+** and subscribe to a private topic β€” pick something random you'll keep secret, e.g.:
   ```
   https://ntfy.sh/ScanPluse-k8x3mQ9zWvL4tH2
   ```
   Keep the machine name after `/` β€” that's your topic.
3. Set the topic as a secret:
   ```sh
   supabase secrets set NTFY_TOPIC=ScanPluse-k8x3mQ9zWvL4tH2
   ```
   (In the Dashboard: Project Settings β†’ Edge Functions β†’ Secrets.)
4. Update/deploy `verify-payment` and `approve-payment`:
   ```sh
   supabase functions deploy verify-payment approve-payment
   ```
   (In the Dashboard: replace the code of each with the files in `supabase/functions/`.)

That's it. Test by opening `https://ntfy.sh/<your-topic>` in a browser and running:
```sh
curl -H "Content-Type: application/json" -d '{"topic":"<your-topic>","title":"Test","message":"Hello from ScanPluse"}' https://ntfy.sh/<your-topic>
```
The notification should appear on your phone instantly.

### Options

- `NTFY_URL` β€” set to your own self-hosted ntfy server if you use one (defaults to `https://ntfy.sh`).
- `NTFY_USER` / `NTFY_PASS` β€” HTTP basic auth, for self-hosted servers that require it.
- ntfy topics are public to anyone who knows the name, so keep the topic secret β€” the safe default is a long random string.

## PWA push notifications (ScanPluse app alerts)

The installed ScanPluse PWA can show its own notifications on the phone, without the ntfy app.
It is used for reorder alerts ("items ran out of stock") alongside the Resend email.

### Setup

1. Generate a VAPID key pair (P-256) and set the secrets:
   `sh
   supabase secrets set 
     VAPID_PUBLIC_KEY=your-base64url-public-key 
     VAPID_PRIVATE_KEY=your-base64url-private-key 
     VAPID_SUBJECT=mailto:you@example.com
   `
   The public key is also baked into `App.js` as `VAPID_PUBLIC_KEY`, so both must be the same pair.
2. Deploy the function: `supabase functions deploy notify-reorder`.
3. In the installed PWA open **Settings** and switch on **Push Notifications**.

### iPhone notes

- iOS 16.4+ only delivers web push to apps added to the Home Screen (Share > Add to Home Screen).
- The permission prompt must come from a tap, which is why it is a settings switch.
- The subscription is stored in the signed-in user's metadata (`user_metadata.web_push`)
  and refreshed on every app launch.

The notification is sent when the app syncs inventory and finds an item at 0 units.
Email alerts (`MERCHANT_EMAIL`) still work even if notifications are off.