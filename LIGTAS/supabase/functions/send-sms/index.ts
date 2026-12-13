// Sends the text messages queued in public.sms_outbox (SMS about an SOS to a
// citizen's emergency contacts, and to a monitored dispatch number).
//
//   POST { type: 'process' }   send what is due, then look up statuses
//                              (called by the database after an SOS, and every
//                              minute by pg_cron while there is work)
//   POST ?callback=twilio      Twilio delivery report (signature checked)
//
// The database supplies a single-use ticket, and Twilio signs its callbacks.
// The worker sends only what the database queued. sms_claim hands each
// message to one caller at a time.
//
// Test mode ('mock' in sms_settings) sends nothing. Real texts need an admin
// to choose 'live' AND these secrets (names only; values live in Supabase):
//   SMS_PROVIDER                  'philsms', 'semaphore' or 'twilio'
//   PHILSMS_API_TOKEN             PhilSMS API token (Dashboard > Developers)
//   PHILSMS_SENDER_ID             PhilSMS sender ID the account may use
//   SEMAPHORE_API_KEY             Semaphore account API key
//   SEMAPHORE_SENDER_NAME         optional: an approved sender name
//   TWILIO_ACCOUNT_SID            Twilio account SID
//   TWILIO_AUTH_TOKEN             Twilio auth token (also checks callbacks)
//   TWILIO_FROM_NUMBER            or TWILIO_MESSAGING_SERVICE_SID
import { createClient } from 'npm:@supabase/supabase-js@2'
import { backoffSeconds, maskNumber, mockProvider, philsmsProvider, semaphoreProvider, twilioOutcome, twilioProvider, verifyTwilioSignature, type Provider } from './providers.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
}

// The project's API keys. The new keys (sb_secret_…) come first; the legacy
// JWT-based key is only a fallback until it is turned off.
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

let adminClient: ReturnType<typeof createClient> | null = null
function getAdmin() {
  if (adminClient) return adminClient
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const key = apiKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !key) return null
  adminClient = createClient(url, key, { auth: { persistSession: false } })
  return adminClient
}
function getCallbackUrl() {
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  return url ? `${url}/functions/v1/send-sms?callback=twilio` : null
}

// The live provider from the secrets, or null (with why) when it is not set up.
function liveProvider(): { provider: Provider | null; problem?: string } {
  const name = (Deno.env.get('SMS_PROVIDER') ?? '').trim().toLowerCase()
  if (name === 'philsms') {
    const token = Deno.env.get('PHILSMS_API_TOKEN')
    const sender = (Deno.env.get('PHILSMS_SENDER_ID') ?? '').trim()
    if (!token || !sender) return { provider: null, problem: 'Live SMS is not set up: PHILSMS_API_TOKEN or PHILSMS_SENDER_ID is missing.' }
    return { provider: philsmsProvider(token, sender) }
  }
  if (name === 'semaphore') {
    const key = Deno.env.get('SEMAPHORE_API_KEY')
    if (!key) return { provider: null, problem: 'Live SMS is not set up: SEMAPHORE_API_KEY is missing.' }
    return { provider: semaphoreProvider(key, Deno.env.get('SEMAPHORE_SENDER_NAME') || undefined) }
  }
  if (name === 'twilio') {
    const sid = Deno.env.get('TWILIO_ACCOUNT_SID')
    const token = Deno.env.get('TWILIO_AUTH_TOKEN')
    const number = Deno.env.get('TWILIO_FROM_NUMBER') || undefined
    const messagingServiceSid = Deno.env.get('TWILIO_MESSAGING_SERVICE_SID') || undefined
    if (!sid || !token || (!number && !messagingServiceSid)) return { provider: null, problem: 'Live SMS is not set up: a Twilio secret is missing.' }
    return { provider: twilioProvider(sid, token, { number, messagingServiceSid }, callbackUrl) }
  }
  return { provider: null, problem: 'Live SMS is not set up: SMS_PROVIDER is not philsms, semaphore or twilio.' }
}

type Row = { id: number; kind: string; recipient: string; body: string; mode: 'mock' | 'live'; attempts: number; provider: string | null; provider_message_id: string | null; status: string; created_at: string }

async function mark(admin: ReturnType<typeof createClient>, id: number, outcome: string, provider: string | null, providerId: string | null, error: string | null, retrySeconds: number) {
  const { error: markError } = await admin.rpc('sms_mark', { message_id: id, outcome, provider_name: provider, provider_id: providerId, error, retry_seconds: retrySeconds })
  if (markError) console.error(`sms ${id}: could not record the result (${markError.message})`)
}

async function sendDue(admin: ReturnType<typeof createClient>) {
  const { data, error } = await admin.rpc('sms_claim', { batch: 20 })
  if (error) throw new Error(`sms_claim: ${error.message}`)
  const rows = (data ?? []) as Row[]
  const live = rows.some((row) => row.mode === 'live') ? liveProvider() : null
  let sent = 0
  for (const row of rows) {
    const provider = row.mode === 'mock' ? mockProvider : live?.provider ?? null
    if (!provider) {
      await mark(admin, row.id, 'failed', null, null, live?.problem ?? 'Live SMS is not set up.', 60)
      console.log(`sms ${row.id} ${row.kind} to ${maskNumber(row.recipient)}: not sent (live SMS not set up)`)
      continue
    }
    let result
    try {
      result = await provider.send(row.recipient, row.body)
    } catch (sendError) {
      result = { outcome: 'unknown' as const, error: `${provider.name}: ${String((sendError as Error)?.message ?? sendError).slice(0, 120)}` }
    }
    await mark(admin, row.id, result.outcome, provider.name, result.providerId ?? null, result.error ?? null, result.retrySeconds ?? backoffSeconds(row.attempts))
    if (result.outcome === 'submitted' || result.outcome === 'delivered') sent += 1
    console.log(`sms ${row.id} ${row.kind} to ${maskNumber(row.recipient)} via ${provider.name}: ${result.outcome}${result.error ? ` (${result.error})` : ''}`)
  }
  return { claimed: rows.length, sent }
}

// Live messages still in doubt: their delivery, or (no clear answer when sent)
// whether they went at all. One that is not found stays 'unknown' for an
// admin to decide; it is never resent by itself.
async function checkStatuses(admin: ReturnType<typeof createClient>) {
  const { data, error } = await admin.rpc('sms_to_check', { batch: 20 })
  if (error) throw new Error(`sms_to_check: ${error.message}`)
  const rows = (data ?? []) as Row[]
  if (!rows.length) return 0
  const { provider } = liveProvider()
  if (!provider) return 0
  let changed = 0
  for (const row of rows) {
    if (row.provider && row.provider !== provider.name) continue
    try {
      if (row.provider_message_id) {
        const outcome = await provider.status(row.provider_message_id)
        if (outcome && outcome !== row.status) {
          await admin.rpc('sms_mark_by_provider', { provider_name: provider.name, provider_id: row.provider_message_id, outcome, error: outcome === 'failed' ? `${provider.name}: failed` : null })
          changed += 1
        }
      } else if (row.status === 'unknown') {
        const found = await provider.find(row.recipient, row.body, new Date(Date.parse(row.created_at) - 60000))
        if (found) {
          await mark(admin, row.id, found.outcome, provider.name, found.providerId, found.outcome === 'failed' ? `${provider.name}: failed` : null, 60)
          changed += 1
          console.log(`sms ${row.id}: found at ${provider.name} after an unclear send (${found.outcome})`)
        }
      }
    } catch (checkError) {
      console.error(`sms ${row.id}: status check failed (${String((checkError as Error)?.message ?? checkError).slice(0, 120)})`)
    }
  }
  return changed
}

async function twilioCallback(request: Request) {
  const token = Deno.env.get('TWILIO_AUTH_TOKEN')
  const callbackUrl = getCallbackUrl()
  if (!token || !callbackUrl) return new Response('Not set up', { status: 404 })
  const admin = getAdmin()
  if (!admin) return new Response('Service unavailable', { status: 503 })
  const params = new URLSearchParams(await request.text())
  if (!(await verifyTwilioSignature(token, callbackUrl, params, request.headers.get('X-Twilio-Signature')))) {
    console.warn('sms callback refused: bad Twilio signature')
    return new Response('Forbidden', { status: 403 })
  }
  const sid = params.get('MessageSid')
  const outcome = twilioOutcome(params.get('MessageStatus'))
  if (sid && outcome) {
    const code = params.get('ErrorCode')
    const { error } = await admin.rpc('sms_mark_by_provider', { provider_name: 'twilio', provider_id: sid, outcome, error: outcome === 'failed' ? `Twilio: ${params.get('MessageStatus')}${code ? `, code ${code}` : ''}` : null })
    if (error) {
      console.error(`sms callback: could not record (${error.message})`)
      return new Response('Could not record delivery status', { status: 503 })
    }
  }
  return new Response(null, { status: 204 })
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405)
  const url = new URL(request.url)
  if (url.searchParams.get('callback') === 'twilio') return twilioCallback(request)
  const workerTicket = request.headers.get('X-Ligtas-Worker-Ticket')
  if (!workerTicket) return json({ error: 'Forbidden.' }, 403)
  const payload = await request.json().catch(() => null)
  if (payload?.type !== 'process') return json({ error: 'Invalid request body.' }, 400)
  const admin = getAdmin()
  if (!admin) return json({ error: 'SMS service unavailable.' }, 503)
  try {
    const { data: authorized, error: authError } = await admin.rpc('notification_worker_authorized', {
      worker_name: 'send-sms', supplied_ticket: workerTicket, request_body: payload,
    })
    if (authError) throw authError
    if (!authorized) return json({ error: 'Forbidden.' }, 403)
    const { data: settings, error: settingsError } = await admin.rpc('sms_worker_settings')
    if (settingsError) throw settingsError
    const result = await sendDue(admin)
    const checked = settings?.mode === 'live' ? await checkStatuses(admin) : 0
    return json({ mode: settings?.mode ?? null, ...result, checked })
  } catch (error) {
    console.error(`send-sms: ${String((error as Error)?.message ?? error)}`)
    return json({ error: 'SMS processing failed.' }, 500)
  }
})
