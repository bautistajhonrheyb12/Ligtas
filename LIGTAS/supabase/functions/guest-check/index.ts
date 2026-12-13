// The bot check for an SOS sent without an account (guest mode).
//
// The guest's browser solves a Cloudflare Turnstile check and sends its token
// here with the guest's sign-in. This function asks Cloudflare whether the
// token is genuine and records the answer in guest_checks (passed, failed, or
// unavailable when Cloudflare could not be asked). The database reads the
// latest answer when the SOS arrives: a guest SOS is never refused for it, it
// is only marked, and past the limits held for an admin to check first.
//
//   POST { token }   with the guest's sign-in   -> { result }
//
// Secrets: TURNSTILE_SECRET (from the Cloudflare dashboard). Optional:
// TURNSTILE_HOSTNAMES, a comma-separated list of the site's host names; when
// set, a token solved on any other site counts as failed.
import { createClient } from 'npm:@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
// The widget's action name in the app (components/Turnstile.jsx).
const ACTION = 'guest-sos'
// A guest may record at most this many checks an hour.
const MAX_CHECKS_PER_HOUR = 10
// Cloudflare's answers that mean "could not check", not "not a person".
const CLOUDFLARE_TROUBLE = ['internal-error', 'missing-input-secret', 'invalid-input-secret']

function apiKey(newKeysName: string, legacyName: string) {
  try {
    const keys = JSON.parse(Deno.env.get(newKeysName) ?? '{}')
    const value = keys.default ?? Object.values(keys)[0]
    if (typeof value === 'string' && value) return value
  } catch {
    // Not set or not JSON: use the legacy key.
  }
  return Deno.env.get(legacyName)
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

// The caller's address, preferring the trusted CDN header before X-Forwarded-For.
function callerAddress(req: Request) {
  const cfIp = (req.headers.get('cf-connecting-ip') ?? '').trim()
  if (cfIp) return cfIp
  const forwarded = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim()
  return forwarded || null
}

// The same hash the database keeps (never the address itself).
async function addressHash(address: string | null) {
  if (!address) return null
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ligtas:${address}`))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function askCloudflare(secret: string, token: string, address: string | null): Promise<'passed' | 'failed' | 'unavailable'> {
  const form = new FormData()
  form.append('secret', secret)
  form.append('response', token)
  if (address) form.append('remoteip', address)
  form.append('idempotency_key', crypto.randomUUID())
  let answer: { success?: boolean; action?: string; hostname?: string; 'error-codes'?: string[] }
  try {
    const response = await fetch(SITEVERIFY, { method: 'POST', body: form, signal: AbortSignal.timeout(8000) })
    if (!response.ok) return 'unavailable'
    answer = await response.json()
  } catch {
    return 'unavailable'
  }
  const codes = answer['error-codes'] ?? []
  if (!answer.success) return codes.some((code) => CLOUDFLARE_TROUBLE.includes(code)) ? 'unavailable' : 'failed'
  // Test keys answer with no action; a real widget always sends ours.
  if (answer.action && answer.action !== ACTION) return 'failed'
  const hosts = (Deno.env.get('TURNSTILE_HOSTNAMES') ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean)
  if (hosts.length && !hosts.includes(String(answer.hostname ?? '').toLowerCase())) return 'failed'
  return 'passed'
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405)

  const url = Deno.env.get('SUPABASE_URL')
  const anonKey = apiKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY')
  const serviceKey = apiKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !anonKey || !serviceKey) return json({ error: 'Server is not configured.' }, 500)

  const authorization = req.headers.get('Authorization') ?? ''
  const caller = createClient(url, anonKey, { global: { headers: { Authorization: authorization } }, auth: { persistSession: false } })
  const { data: { user }, error: userError } = await caller.auth.getUser()
  if (userError || !user) return json({ error: 'Start again: the guest sign-in has ended.' }, 401)
  if (!user.is_anonymous) return json({ error: 'The bot check is only for SOS without an account.' }, 403)

  let payload: { token?: unknown }
  try {
    payload = await req.json()
  } catch {
    return json({ error: 'Invalid request body.' }, 400)
  }
  const token = typeof payload.token === 'string' ? payload.token : ''
  if (!token || token.length > 2048) return json({ error: 'Invalid request.' }, 400)

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } })
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const { count, error: countError } = await admin.from('guest_checks').select('id', { count: 'exact', head: true }).eq('user_id', user.id).gte('checked_at', since)
  if (countError) {
    console.error('guest-check count failed', countError.message)
    return json({ error: 'Could not record the check.' }, 500)
  }
  if ((count ?? 0) >= MAX_CHECKS_PER_HOUR) return json({ error: 'Too many checks. Send your SOS, or call for help.' }, 429)

  const secret = Deno.env.get('TURNSTILE_SECRET')
  const address = callerAddress(req)
  const result = secret ? await askCloudflare(secret, token, address) : 'unavailable'
  const { error: insertError } = await admin.from('guest_checks').insert({ user_id: user.id, result, ip_hash: await addressHash(address) })
  if (insertError) {
    console.error('guest-check insert failed', insertError.message)
    return json({ error: 'Could not record the check.' }, 500)
  }
  console.log('guest-check', result)
  return json({ result })
})
