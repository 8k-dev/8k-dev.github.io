# ScanPluse for Wear OS (phone-code sign-in, stock notifications, no phone)

A native Wear OS app that shows **stock alerts on an Android smartwatch**. It is
online-only, requires a **Supabase sign-in done with a 6-digit code shown in the
phone app**, and has **no barcode scanning and no selling**. Stock is managed in
the ScanPluse phone/web app; the watch signs in, reads that account's stock from
Supabase, and notifies you about it. It runs entirely on the watch — no paired
phone is needed at runtime.

## How sign-in works (no email/password typing on the watch)

1. In the ScanPluse phone app (or the web app at https://8k-dev.github.io/),
   open **Settings → Pair Wear OS watch → Get code**.
2. The phone shows a 6-digit code that is valid for **5 minutes** and works
   **once**.
3. On the watch, type that code on the on-screen keypad and tap **Sign in**.
4. The watch calls the `wear-pair` Edge Function with the code, receives a
   one-time magic-link token, and exchanges it at Supabase Auth for its **own
   fresh session** (separate refresh token). The phone's session is never shared
   with the watch, so syncing on one device does not sign the other one out.

### One-time server setup (required before pairing works)

Run in the Supabase project `rrevdrqnyveofsyvrtty`:

1. Apply the SQL migration in the SQL Editor:
   [`supabase/migrations/20261216000000_wear_pairing.sql`](../supabase/migrations/20261216000000_wear_pairing.sql)
   (creates the `wear_pairing` table; RLS is on and only the service role can
   read/write it).
2. Deploy the Edge Function (needs `npx supabase login` or `SUPABASE_ACCESS_TOKEN`):

   ```bash
   npx supabase functions deploy wear-pair --no-verify-jwt --project-ref rrevdrqnyveofsyvrtty
   ```

3. Deploy the updated phone/web app so Settings shows **Pair Wear OS watch**
   (push to `main` deploys the web app; rebuild the phone APK for the native
   app).

## Build configuration (no keys in source)

The watch app reads its Supabase URL and publishable key from
`wear/local.properties` (gitignored) or environment variables at build time:

```properties
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_ANON_KEY=YOUR_PUBLISHABLE_KEY
```

Then build as usual (e.g. `cd wear && ./gradlew :app:assembleRelease`). Missing
values build an app that cannot reach Supabase rather than shipping hardcoded
ones.

## What the watch app does

- **Code sign-in screen** — 6 code slots + numeric keypad + Sign in. Nothing is
  shown until signed in.
- **Online only** — stock is fetched from Supabase over the watch's Wi‑Fi/LTE.
  There is no offline editing/stock database (only the last fetched list is
  cached for display if a refresh fails).
- **Stock alerts as notifications**:
  - Out of stock (quantity ≤ 0)
  - Low stock (quantity 1–5)
  - Back in stock
  - Restocked / stock down (old → new quantity)
  - New item added / item removed
- **Foreground + background checks** — opening the app or tapping **Refresh
  now** checks immediately. A WorkManager job also checks about every 15 minutes
  (when the watch has a network connection) and posts a notification when
  something changed, even if the app is closed.
- **Read-only stock view** — alerts at the top, then in-stock items, plus
  item/alert counts and last-updated time.
- **Session handling** — access tokens refresh automatically. If the refresh
  token expires the watch signs out and asks for a new phone code; a
  notification is posted when that happens in the background. Signing out on
  the phone does not affect the watch session (use **Sign out** on the watch).
- If notification permission is missing, the home screen shows a **Turn on
  notifications** button.

## Requirements

- A Wear OS 3.0+ watch (API 30+). The APK is standalone
  (`com.google.android.wearable.standalone = true`).
- Internet access on the watch (Wi‑Fi or LTE) and a ScanPluse account with
  stock saved in Supabase.
- To build: Android SDK platform 37 (`platforms;android-37.0`), build-tools
  37.0.0 and JDK 17+ (JDK 26 works).

## Build

From this folder:

```powershell
.\gradlew.bat assembleRelease
# output: app\build\outputs\apk\release\app-release.apk
```

The release build is signed with the same debug keystore as the phone app so it
can be sideloaded directly. A prebuilt copy is at the repository root:
`ScanPluse-Wear-1.2.0.apk`.

## Install on the watch

Enable **Developer options → ADB debugging** (and Wi‑Fi debugging if you are not
using USB) on the watch, then from a computer with `adb`:

```bash
adb install -r ScanPluse-Wear-1.2.0.apk
```

For a watch on Wi‑Fi: `adb connect <watch-ip>:5555` first. You can also copy the
APK to the watch with a file manager and tap it to install.

## Using it

1. Open **ScanPluse** from the watch app list.
2. On the phone: **Settings → Pair Wear OS watch → Get code**.
3. Type the 6-digit code on the watch and tap **Sign in**.
4. Allow notifications when asked.
5. The home screen lists alerts first, then items in stock. Tap **Refresh now**
   to check immediately; future changes arrive as notifications automatically.
6. **Sign out** is at the bottom of the home screen.

The Supabase URL and publishable key live in
`app/src/main/java/com/scanpluse/wear/data/SupabaseClient.kt` and match the
phone app (`App.js`).

## Project layout

```
wear/
  app/src/main/java/com/scanpluse/wear/
    MainActivity.kt          Compose host activity; refreshes on resume
    AppController.kt         code sign-in, refresh, sign out
    StockSync.kt             change detection, notifications, WorkManager worker
    data/Storage.kt          session + cached stock/snapshot storage
    data/SupabaseClient.kt   pairing claim, magic-link verify, Auth refresh,
                             read-only inventory REST client
    ui/Theme.kt              colors, buttons, fields, list helpers
    ui/App.kt                code sign-in screen + stock/alerts home screen
supabase/functions/wear-pair/index.ts              pairing Edge Function
supabase/migrations/20261216000000_wear_pairing.sql  pairing codes table
```
