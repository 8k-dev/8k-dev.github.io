// Wear OS sign-in pairing.
//
// The phone app (signed in) asks for a 6-digit code; the watch types that code
// and gets its own fresh Supabase session — no email/password typing on the
// watch, and the phone's session is never shared with or revoked by the watch.
//
//   POST { action: 'start' }  (Authorization: Bearer <user access token>)
//     -> { code, expiresInSeconds }
//   POST { action: 'claim', code: '123456' }   (anon apikey only)
//     -> { hashedToken, email }  (single-use; the watch exchanges hashedToken
//        at /auth/v1/verify with type=magiclink for a real session)
//
// Deploy with --no-verify-jwt (claim is called by the watch before it has a
// user session):
//
//   npx supabase functions deploy wear-pair --no-verify-jwt
//
// Apply supabase/migrations/20261216000000_wear_pairing.sql first.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { bearerToken, guarded, json } from '../_shared/http.ts'

const CODE_TTL_SECONDS = 300

function adminClient() {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false, autoRefreshToken: false } }
  )
}

function makeCode(): string {
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  const n =
    ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0
  return String(n % 1_000_000).padStart(6, '0')
}

function logError(event: string, message: string) {
  console.error(
    JSON.stringify({
      level: 'error',
      event,
      function: 'wear-pair',
      message,
      at: new Date().toISOString(),
    })
  )
}

serve(
  guarded('wear-pair', { limit: 60, windowSeconds: 60 }, async (req) => {
    if (req.method !== 'POST') {
      return json(req, { error: 'Method not allowed' }, 405)
    }

    let body: Record<string, unknown>
    try {
      body = await req.json()
    } catch {
      return json(req, { error: 'Invalid JSON body' }, 400)
    }

    const action = String(body?.action ?? '')
    const admin = adminClient()

    // ---- Phone: create a one-time code for the signed-in user ----------------
    if (action === 'start') {
      const token = bearerToken(req)
      const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
      if (!token || token === anonKey) {
        return json(req, { error: 'Sign in on your phone first.' }, 401)
      }

      const { data: userData, error: userError } = await admin.auth.getUser(token)
      const user = userData?.user
      if (userError || !user?.email) {
        return json(req, { error: 'Sign in on your phone first.' }, 401)
      }

      const nowIso = new Date().toISOString()
      // One active code per user; also sweep expired rows.
      await admin.from('wear_pairing').delete().eq('user_id', user.id)
      await admin.from('wear_pairing').delete().lt('expires_at', nowIso)

      let code = ''
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = makeCode()
        const { error } = await admin.from('wear_pairing').insert({
          code: candidate,
          user_id: user.id,
          email: user.email,
          expires_at: new Date(Date.now() + CODE_TTL_SECONDS * 1000).toISOString(),
        })
        if (!error) {
          code = candidate
          break
        }
        if (error.code !== '23505') {
          logError('wear_pair_insert_failed', error.message)
          return json(req, { error: 'Could not create a pairing code.' }, 500)
        }
      }
      if (!code) {
        return json(req, { error: 'Could not create a pairing code.' }, 500)
      }
      return json(req, { code, expiresInSeconds: CODE_TTL_SECONDS })
    }

    // ---- Watch: exchange the code for a one-time magic-link token -----------
    if (action === 'claim') {
      const code = String(body?.code ?? '').replace(/\D/g, '')
      if (code.length !== 6) {
        return json(req, { error: 'Enter the 6-digit code from your phone.' }, 400)
      }

      const nowIso = new Date().toISOString()
      // Atomic single-use: only one claim can consume a code before it expires.
      const { data: consumed, error: consumeError } = await admin
        .from('wear_pairing')
        .update({ consumed_at: nowIso })
        .eq('code', code)
        .is('consumed_at', null)
        .gt('expires_at', nowIso)
        .select('user_id, email')
        .maybeSingle()

      if (consumeError) {
        logError('wear_pair_consume_failed', consumeError.message)
        return json(req, { error: 'Could not check the code. Try again.' }, 500)
      }
      if (!consumed) {
        return json(
          req,
          { error: 'Code expired or already used. Get a new code on your phone.' },
          400
        )
      }

      const { data: link, error: linkError } = await admin.auth.admin.generateLink({
        type: 'magiclink',
        email: consumed.email,
      })
      const hashedToken = link?.properties?.hashed_token
      if (linkError || !hashedToken) {
        logError('wear_pair_link_failed', linkError?.message ?? 'no hashed_token')
        return json(req, { error: 'Could not finish sign in. Get a new code and try again.' }, 500)
      }

      return json(req, { hashedToken, email: consumed.email })
    }

    return json(req, { error: 'Unknown action' }, 400)
  })
)
