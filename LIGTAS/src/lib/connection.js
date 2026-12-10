// How LIGTAS's own server requests are doing, beyond the phone's "online" flag:
// a phone can say it is online while the Wi-Fi has no internet, the mobile
// signal is too weak to finish a request, or the server is down.
//
// Every request to the LIGTAS server goes through trackedFetch (lib/supabase.js
// passes it to the client), so nothing extra is sent while all is well:
//   'ok'        requests are answered;
//   'unstable'  a request failed or took very long in the last minute or two;
//   'down'      two requests in a row failed while the phone says it is online.
// While unstable or down, a tiny health check runs every 15 s (only while
// LIGTAS is on screen) so the state recovers on its own when answers return.
// Not used for map tiles or route requests: those are other services.

const SLOW_MS = 8000
const FAILURE_MEMORY_MS = 60 * 1000
const SLOW_MEMORY_MS = 2 * 60 * 1000
const SLOW_COUNT = 2
const DOWN_AFTER = 2
const PROBE_EVERY_MS = 15 * 1000

let consecutiveFailures = 0
let lastFailureAt = 0
let slowAt = []
let health = 'ok'
let probeTarget = null
let probeTimer = null
let expiryTimer = null
const listeners = new Set()

const phoneOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false

export function isNetworkError(error) {
  const message = error?.message ?? String(error ?? '')
  return error instanceof TypeError || error?.name === 'AuthRetryableFetchError' || /failed to fetch|networkerror|load failed|network request failed/i.test(message)
}

function compute(now = Date.now()) {
  slowAt = slowAt.filter((at) => now - at < SLOW_MEMORY_MS)
  if (consecutiveFailures >= DOWN_AFTER) return 'down'
  if (now - lastFailureAt < FAILURE_MEMORY_MS || slowAt.length >= SLOW_COUNT) return 'unstable'
  return 'ok'
}

function update() {
  const next = compute()
  // 'unstable' wears off by itself once the failures and slow answers are old.
  clearTimeout(expiryTimer)
  if (next === 'unstable') expiryTimer = setTimeout(update, 5000)
  scheduleProbe(next)
  if (next === health) return
  health = next
  listeners.forEach((listener) => listener(next))
}

function scheduleProbe(state) {
  if (state === 'ok' || !probeTarget) {
    clearTimeout(probeTimer)
    probeTimer = null
    return
  }
  if (probeTimer) return
  probeTimer = setTimeout(() => {
    probeTimer = null
    probe()
  }, PROBE_EVERY_MS)
}

function probe() {
  if (!probeTarget || health === 'ok') return
  if (!phoneOnline() || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
    scheduleProbe(health)
    return
  }
  trackedFetch(probeTarget.url, { headers: { apikey: probeTarget.key }, cache: 'no-store' }).catch(() => {})
}

function recordSuccess(elapsedMs) {
  // Answers again after being down: that is "back", not "weak".
  if (consecutiveFailures >= DOWN_AFTER) lastFailureAt = 0
  consecutiveFailures = 0
  if (elapsedMs > SLOW_MS) slowAt.push(Date.now())
  update()
}

function recordFailure() {
  // Offline is shown as offline; failures then say nothing about the server.
  if (!phoneOnline()) return
  consecutiveFailures += 1
  lastFailureAt = Date.now()
  update()
}

// Server errors that mean "not answering" (not a refused request: 4xx are
// answers, and 501 is a feature the server does not have).
const isServerTrouble = (status) => status === 500 || (status >= 502 && status <= 504) || (status >= 520 && status <= 524)

export function trackedFetch(input, init) {
  const started = Date.now()
  return fetch(input, init).then((response) => {
    if (isServerTrouble(response.status)) recordFailure()
    else recordSuccess(Date.now() - started)
    return response
  }, (error) => {
    // Cancelled by LIGTAS itself (a timeout or a screen closing): not the network.
    if (error?.name !== 'AbortError') recordFailure()
    throw error
  })
}

// Where the health check asks (the sign-in service's health page).
export function setHealthProbe(url, key) {
  probeTarget = url && key ? { url: `${url.replace(/\/$/, '')}/auth/v1/health`, key } : null
}

export function requestHealth() {
  return health
}

export function onRequestHealth(listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

if (typeof window !== 'undefined') {
  // Back online: what failed while offline is forgotten, and the server is
  // asked at once instead of waiting for the next request.
  window.addEventListener('online', () => {
    consecutiveFailures = 0
    lastFailureAt = 0
    update()
  })
}

// For tests: forget everything.
export function resetRequestHealth() {
  consecutiveFailures = 0
  lastFailureAt = 0
  slowAt = []
  clearTimeout(probeTimer)
  probeTimer = null
  update()
}
