// SMS providers for send-sms: 'mock' (test mode, nothing is sent), Semaphore
// and PhilSMS (Philippine SMS gateways) and Twilio. Each turns one try into an outcome
// the database understands (sms_mark):
//   submitted  the provider took the message
//   delivered  the provider says it reached the network or phone
//   failed     refused for good (wrong number, no credit, bad key)
//   retry      refused for now (too many requests): try again later
//   unknown    no clear answer (timeout, server error): it may have gone, so
//              it is NOT sent again by itself; it is looked up later instead
//
// Never logs numbers or message text.

export type Outcome = 'submitted' | 'delivered' | 'failed' | 'retry' | 'unknown'
export type SendResult = { outcome: Outcome; providerId?: string; error?: string; retrySeconds?: number }
export type Found = { providerId: string; outcome: 'submitted' | 'delivered' | 'failed' }

export interface Provider {
  name: string
  send(to: string, body: string): Promise<SendResult>
  // A later status for a message the provider took (null: no news).
  status(providerId: string): Promise<'submitted' | 'delivered' | 'failed' | null>
  // Finds a message whose send had no clear answer (same number and text, sent
  // on or after `since`). null: not found (yet).
  find(to: string, body: string, since: Date): Promise<Found | null>
}

type Fetch = typeof fetch
const TIMEOUT_MS = 10000

// +639171234567 -> +63917•••567 (for logs and admin screens).
export const maskNumber = (number: string) => `${number.slice(0, 6)}•••${number.slice(-3)}`
// The last 10 digits (9XXXXXXXXX), to compare numbers written differently.
const tenDigits = (value: string) => String(value ?? '').replace(/\D/g, '').slice(-10)

// Waits before trying again: 30 s, 1 min, 2 min, 4 min… up to 15 min.
export const backoffSeconds = (attempts: number) => Math.min(900, 30 * 2 ** Math.max(0, attempts - 1))

type Reply = { response: Response; data: unknown } | { failure: 'timeout' | 'network'; detail: string }

async function call(fetcher: Fetch, url: string, init: RequestInit): Promise<Reply> {
  try {
    const response = await fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
    const text = await response.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    return { response, data }
  } catch (error) {
    const name = (error as Error)?.name ?? ''
    return { failure: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', detail: String((error as Error)?.message ?? error).slice(0, 120) }
  }
}

// What an HTTP answer means for a send.
function classify(reply: Reply, label: string): SendResult | null {
  if ('failure' in reply) return { outcome: 'unknown', error: `${label}: ${reply.failure === 'timeout' ? 'no answer in 10 s' : 'connection problem'}` }
  const { response } = reply
  if (response.status === 429) {
    const wait = Number(response.headers.get('retry-after'))
    return { outcome: 'retry', error: `${label}: too many requests (429)`, retrySeconds: Number.isFinite(wait) && wait > 0 ? wait : undefined }
  }
  if (response.status >= 500) return { outcome: 'unknown', error: `${label}: server error ${response.status}` }
  if (response.status >= 400) return { outcome: 'failed', error: `${label}: refused (${response.status})` }
  return null
}

// ---------------------------------------------------------------------------
// Test mode: nothing leaves LIGTAS.
// ---------------------------------------------------------------------------
export const mockProvider: Provider = {
  name: 'mock',
  send() {
    return Promise.resolve({ outcome: 'delivered', providerId: `mock-${crypto.randomUUID()}` })
  },
  status() {
    return Promise.resolve(null)
  },
  find() {
    return Promise.resolve(null)
  },
}

// ---------------------------------------------------------------------------
// Semaphore (https://api.semaphore.co/docs). No delivery callbacks: statuses
// are looked up. Its "Sent" means handed to the mobile network.
// ---------------------------------------------------------------------------
const SEMAPHORE = 'https://api.semaphore.co/api/v4/messages'
const semaphoreOutcome = (status: unknown): 'submitted' | 'delivered' | 'failed' | null => {
  const value = String(status ?? '').toLowerCase()
  if (value === 'queued' || value === 'pending') return 'submitted'
  if (value === 'sent' || value === 'success') return 'delivered'
  if (value === 'failed' || value === 'refunded') return 'failed'
  return null
}
const firstMessage = (data: unknown) => (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null

export function semaphoreProvider(apiKey: string, senderName: string | undefined, fetcher: Fetch = fetch): Provider {
  return {
    name: 'semaphore',
    async send(to, body) {
      const form = new URLSearchParams({ apikey: apiKey, number: `0${tenDigits(to)}`, message: body })
      if (senderName) form.set('sendername', senderName)
      const reply = await call(fetcher, SEMAPHORE, { method: 'POST', body: form })
      const problem = classify(reply, 'Semaphore')
      if (problem) return problem
      const message = firstMessage((reply as { data: unknown }).data)
      const id = message?.message_id
      if (id == null) {
        // A 200 with field errors instead of a message (e.g. a bad number).
        const fields = message && typeof message === 'object' ? Object.keys(message).slice(0, 3).join(', ') : 'no message'
        return { outcome: 'failed', error: `Semaphore: not accepted (${fields})` }
      }
      const outcome = semaphoreOutcome(message?.status) ?? 'submitted'
      return outcome === 'failed'
        ? { outcome, providerId: String(id), error: 'Semaphore: failed' }
        : { outcome, providerId: String(id) }
    },
    async status(providerId) {
      const reply = await call(fetcher, `${SEMAPHORE}/${encodeURIComponent(providerId)}?${new URLSearchParams({ apikey: apiKey })}`, { method: 'GET' })
      if ('failure' in reply || !reply.response.ok) return null
      return semaphoreOutcome(firstMessage(reply.data)?.status)
    },
    async find(to, body, since) {
      const query = new URLSearchParams({ apikey: apiKey, limit: '100', startDate: since.toISOString().slice(0, 10) })
      const reply = await call(fetcher, `${SEMAPHORE}?${query}`, { method: 'GET' })
      if ('failure' in reply || !reply.response.ok || !Array.isArray(reply.data)) return null
      const match = (reply.data as Record<string, unknown>[]).find((m) => tenDigits(String(m.recipient ?? '')) === tenDigits(to) && m.message === body)
      if (!match?.message_id) return null
      return { providerId: String(match.message_id), outcome: semaphoreOutcome(match.status) ?? 'submitted' }
    },
  }
}

// ---------------------------------------------------------------------------
// PhilSMS (https://app.philsms.com/developers/documentation, API v3). No
// delivery callbacks: statuses are looked up. Its documentation shows the
// envelope ({ status: 'success' | 'error', data | message }) but not the
// fields inside data, so the message id and status are read from the usual
// places (data.uid, or the first item of a list). A send it accepted without
// an id we can read counts as submitted, never as unknown: unknown would
// invite sending it again.
// Accounts live on dashboard.philsms.com: its tokens are refused
// ("Unauthenticated.") by app.philsms.com, the host the documentation shows
// (checked 10 Dec 2026 with a real token, by reading the balance).
// ---------------------------------------------------------------------------
const PHILSMS = 'https://dashboard.philsms.com/api/v3/sms'
export const philsmsOutcome = (status: unknown): 'submitted' | 'delivered' | 'failed' | null => {
  const value = String(status ?? '').trim().toLowerCase()
  if (value === 'delivered' || value === 'delivrd') return 'delivered'
  if (['sent', 'submitted', 'accepted', 'queued', 'pending', 'scheduled', 'processing', 'enroute', 'success'].includes(value)) return 'submitted'
  if (['failed', 'undelivered', 'undeliv', 'rejected', 'rejectd', 'expired', 'error', 'cancelled', 'canceled'].includes(value)) return 'failed'
  return null
}
// The message record inside a PhilSMS answer: data itself, or the first of a list.
const philsmsRecord = (data: unknown): Record<string, unknown> | null => {
  const inner = (data as Record<string, unknown> | null)?.data
  const record = Array.isArray(inner) ? inner[0] : inner
  return record && typeof record === 'object' ? record as Record<string, unknown> : null
}
// A list of messages: data as a list, or a page ({ data: [...] }).
const philsmsList = (data: unknown): Record<string, unknown>[] => {
  const inner = (data as Record<string, unknown> | null)?.data
  if (Array.isArray(inner)) return inner as Record<string, unknown>[]
  const page = (inner as Record<string, unknown> | null)?.data
  return Array.isArray(page) ? page as Record<string, unknown>[] : []
}
const philsmsId = (record: Record<string, unknown> | null) => {
  const id = record?.uid ?? record?.message_id ?? record?.id
  return id == null || id === '' ? undefined : String(id)
}
// Its own words, short, with any long run of digits (a number) taken out.
const philsmsReason = (data: unknown) => String((data as Record<string, unknown> | null)?.message ?? 'refused')
  .replace(/\+?\d[\d\s-]{6,}\d/g, '•••').slice(0, 100)

export function philsmsProvider(apiToken: string, senderId: string, fetcher: Fetch = fetch): Provider {
  const headers = { Authorization: `Bearer ${apiToken}`, Accept: 'application/json' }
  return {
    name: 'philsms',
    async send(to, body) {
      const reply = await call(fetcher, `${PHILSMS}/send`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: `63${tenDigits(to)}`, sender_id: senderId, type: 'plain', message: body }),
      })
      const problem = classify(reply, 'PhilSMS')
      if (problem) {
        const reason = 'data' in reply && reply.data ? philsmsReason(reply.data) : ''
        return reason && problem.outcome === 'failed' ? { ...problem, error: `${problem.error}: ${reason}` } : problem
      }
      const data = (reply as { data: unknown }).data as Record<string, unknown> | null
      const answer = String(data?.status ?? '').toLowerCase()
      if (answer === 'error') return { outcome: 'failed', error: `PhilSMS: ${philsmsReason(data)}` }
      if (answer !== 'success') return { outcome: 'unknown', error: 'PhilSMS: unclear answer' }
      const record = philsmsRecord(data)
      const providerId = philsmsId(record)
      const outcome = philsmsOutcome(record?.status) ?? 'submitted'
      if (outcome === 'failed') return { outcome, providerId, error: `PhilSMS: ${String(record?.status).slice(0, 40)}` }
      return providerId ? { outcome, providerId } : { outcome }
    },
    async status(providerId) {
      const reply = await call(fetcher, `${PHILSMS}/${encodeURIComponent(providerId)}`, { method: 'GET', headers })
      if ('failure' in reply || !reply.response.ok) return null
      return philsmsOutcome(philsmsRecord(reply.data)?.status)
    },
    async find(to, body, since) {
      const reply = await call(fetcher, PHILSMS, { method: 'GET', headers })
      if ('failure' in reply || !reply.response.ok) return null
      const match = philsmsList(reply.data).find((m) => {
        const createdAt = Date.parse(String(m.created_at ?? ''))
        return tenDigits(String(m.to ?? m.recipient ?? '')) === tenDigits(to)
          && (m.message ?? m.body) === body
          && Number.isFinite(createdAt)
          && createdAt >= since.getTime()
      })
      const providerId = philsmsId(match ?? null)
      if (!providerId) return null
      return { providerId, outcome: philsmsOutcome(match?.status) ?? 'submitted' }
    },
  }
}

// ---------------------------------------------------------------------------
// Twilio (Messages API). Delivery reports come back to send-sms through a
// signed callback (verifyTwilioSignature).
// ---------------------------------------------------------------------------
export const twilioOutcome = (status: unknown): 'submitted' | 'delivered' | 'failed' | null => {
  const value = String(status ?? '').toLowerCase()
  if (['accepted', 'scheduled', 'queued', 'sending', 'sent'].includes(value)) return 'submitted'
  if (value === 'delivered') return 'delivered'
  if (['undelivered', 'failed', 'canceled'].includes(value)) return 'failed'
  return null
}

export function twilioProvider(
  accountSid: string, authToken: string, from: { number?: string; messagingServiceSid?: string }, callbackUrl: string | null, fetcher: Fetch = fetch,
): Provider {
  const base = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages`
  const headers = { Authorization: `Basic ${btoa(`${accountSid}:${authToken}`)}` }
  return {
    name: 'twilio',
    async send(to, body) {
      const form = new URLSearchParams({ To: to, Body: body })
      if (from.messagingServiceSid) form.set('MessagingServiceSid', from.messagingServiceSid)
      else if (from.number) form.set('From', from.number)
      if (callbackUrl) form.set('StatusCallback', callbackUrl)
      const reply = await call(fetcher, `${base}.json`, { method: 'POST', headers, body: form })
      const problem = classify(reply, 'Twilio')
      if (problem) {
        const code = 'data' in reply ? (reply.data as Record<string, unknown> | null)?.code : null
        return code ? { ...problem, error: `${problem.error}, code ${code}` } : problem
      }
      const data = (reply as { data: Record<string, unknown> | null }).data
      if (!data?.sid) return { outcome: 'unknown', error: 'Twilio: answer without a message id' }
      const outcome = twilioOutcome(data.status) ?? 'submitted'
      return outcome === 'failed'
        ? { outcome, providerId: String(data.sid), error: `Twilio: ${data.status}${data.error_code ? `, code ${data.error_code}` : ''}` }
        : { outcome, providerId: String(data.sid) }
    },
    async status(providerId) {
      const reply = await call(fetcher, `${base}/${encodeURIComponent(providerId)}.json`, { method: 'GET', headers })
      if ('failure' in reply || !reply.response.ok) return null
      return twilioOutcome((reply.data as Record<string, unknown> | null)?.status)
    },
    async find(to, body, since) {
      const query = new URLSearchParams({ To: to, 'DateSent>': since.toISOString().slice(0, 10), PageSize: '50' })
      const reply = await call(fetcher, `${base}.json?${query}`, { method: 'GET', headers })
      if ('failure' in reply || !reply.response.ok) return null
      const list = ((reply.data as Record<string, unknown> | null)?.messages ?? []) as Record<string, unknown>[]
      const match = list.find((m) => m.body === body)
      if (!match?.sid) return null
      return { providerId: String(match.sid), outcome: twilioOutcome(match.status) ?? 'submitted' }
    },
  }
}

// Twilio signs each callback: base64(HMAC-SHA1(auth token, URL + each POST
// field name and value, sorted by name)), in the X-Twilio-Signature header.
export async function verifyTwilioSignature(authToken: string, url: string, params: URLSearchParams, signature: string | null) {
  if (!signature) return false
  const names = [...new Set([...params.keys()])].sort()
  const data = url + names.map((name) => params.getAll(name).map((value) => name + value).join('')).join('')
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(authToken), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)))
  const expected = btoa(String.fromCharCode(...mac))
  // Same length and every character compared, so timing says nothing.
  if (expected.length !== signature.length) return false
  let difference = 0
  for (let index = 0; index < expected.length; index += 1) difference |= expected.charCodeAt(index) ^ signature.charCodeAt(index)
  return difference === 0
}
