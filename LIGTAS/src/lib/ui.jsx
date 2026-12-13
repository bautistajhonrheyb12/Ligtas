import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Icon, iconHtml } from './icons.jsx'
import { currentLanguage, translate } from './i18n.js'

export function toAlertView(alert) {
  const accent = alert.severity === 'High' ? 'red' : alert.severity === 'Moderate' ? 'yellow' : 'blue'
  return {
    id: alert.id,
    type: alert.alert_type,
    // What an "Other" alert is about, such as "Chemical spill".
    typeOther: alert.alert_type_other ?? null,
    severity: `${alert.severity} Severity`,
    title: alert.title,
    description: alert.message,
    location: alert.location,
    createdAt: alert.created_at,
    time: new Date(alert.created_at).toLocaleString(),
    barangays: alert.barangays ?? null,
    expiresAt: alert.expires_at ?? null,
    targetRoles: alert.target_roles ?? [],
    kind: alert.alert_kind ?? 'advisory',
    authority: alert.issuing_authority ?? null,
    sourceName: alert.source_name ?? null,
    sourceUrl: alert.source_url ?? null,
    // An optional photo (its place in the alert-photos bucket).
    photoPath: alert.photo_path ?? null,
    accent,
  }
}

// The alert types the database accepts; "Other" comes with what it is about.
export const ALERT_TYPES = ['Flood', 'Severe weather', 'Landslide', 'Road closure', 'Other']
const ALERT_TYPES_TL = { Flood: 'Baha', 'Severe weather': 'Masamang panahon', Landslide: 'Pagguho ng lupa', 'Road closure': 'Saradong daan', Other: 'Iba pa' }

// What an alert is about, as shown on cards: "Flood", or for "Other" what the
// sender wrote (such as "Chemical spill").
export function alertTypeLabel(alert, lang = 'en') {
  if (alert.type === 'Other' && alert.typeOther) return alert.typeOther
  return lang === 'tl' ? ALERT_TYPES_TL[alert.type] ?? alert.type : alert.type
}

// Still showing: no end time, or one that has not passed. Lists filter with
// this (and useMinuteClock), so an alert disappears as soon as it ends.
export function isCurrentAlert(alert, now = Date.now()) {
  return !alert.expiresAt || Date.parse(alert.expiresAt) > now
}

export function useMinuteClock() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(timer)
  }, [])
  return now
}

// The current time for filtering alerts: it also moves forward the moment the
// next alert ends, so that alert disappears right on time.
export function useAlertClock(alerts) {
  const now = useMinuteClock()
  const [tick, setTick] = useState(0)
  const soonest = alerts.reduce((next, alert) => {
    const end = alert.expiresAt ? Date.parse(alert.expiresAt) : Infinity
    return end > Date.now() && end < next ? end : next
  }, Infinity)
  useEffect(() => {
    if (!Number.isFinite(soonest)) return undefined
    // Timers cannot wait longer than about 24 days; a day is plenty here.
    const timer = setTimeout(() => setTick((value) => value + 1), Math.min(soonest - Date.now() + 250, 86400000))
    return () => clearTimeout(timer)
  }, [soonest, tick])
  return Math.max(now, tick ? Date.now() : 0)
}

// When an alert ends, in words: "Ends today, 4:30 PM (in 3 h)".
export function alertEndText(expiresAt, now = Date.now(), lang = 'en') {
  const end = new Date(expiresAt)
  const minutes = Math.max(0, Math.round((end.getTime() - now) / 60000))
  const left = minutes < 60 ? translate(lang, 'adLeftMin', { n: minutes }) : minutes < 48 * 60 ? translate(lang, 'adLeftHr', { n: Math.round(minutes / 60) }) : translate(lang, 'adLeftDays', { n: Math.round(minutes / 1440) })
  const sameDay = end.toDateString() === new Date(now).toDateString()
  const when = end.toLocaleString(lang === 'tl' ? 'fil-PH' : [], sameDay ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return translate(lang, 'adInLeft', { when: sameDay ? translate(lang, 'adTodayAt', { time: when }) : when, left })
}

// The icon for an alert, by what it is about.
const ALERT_ICONS = { Flood: 'droplet', 'Severe weather': 'rain', Landslide: 'mountain', 'Road closure': 'blocked' }

export function alertIcon(alert) {
  return ALERT_ICONS[alert.type] ?? (alert.accent === 'blue' ? 'info' : 'alert')
}

export function alertSymbol(alert) {
  return <Icon name={alertIcon(alert)} size={20} />
}

export function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function CountUp({ value, duration = 900 }) {
  const [display, setDisplay] = useState(() => (prefersReducedMotion() ? value : 0))
  const currentRef = useRef(display)

  useEffect(() => {
    if (prefersReducedMotion()) {
      currentRef.current = value
      setDisplay(value)
      return undefined
    }
    const from = currentRef.current
    const start = performance.now()
    let frame
    const tick = (now) => {
      const progress = Math.min((now - start) / duration, 1)
      const next = Math.round(from + (value - from) * (1 - (1 - progress) ** 3))
      currentRef.current = next
      setDisplay(next)
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, duration])

  return <>{display.toLocaleString()}</>
}

export function LoadingCards({ label, count = 3 }) {
  return <div class="skeleton-list" role="status">
    <span class="sr-only">{label}</span>
    {Array.from({ length: count }, (_, index) => <div class="skeleton-card" key={index} aria-hidden="true">
      <i />
      <div><b /><span /><span /></div>
    </div>)}
  </div>
}

// Icons are Lucide icons; see lib/icons.jsx for the names.
export { Icon, iconHtml }

export function timeAgo(value, lang = 'en') {
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60000)
  if (minutes < 1) return translate(lang, 'timeJustNow')
  if (minutes < 60) return translate(lang, 'timeMinAgo', { n: minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return translate(lang, 'timeHrAgo', { n: hours })
  return new Date(value).toLocaleDateString(lang === 'tl' ? 'fil-PH' : undefined)
}

// The clock time in Santa Maria ("5:22 PM"), with the date once it is not
// from today, so rescuers can tell two SOS calls apart at a glance.
export function clockTime(value, lang = 'en') {
  const date = new Date(value)
  const locale = lang === 'tl' ? 'fil-PH' : 'en-PH'
  const day = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
  const today = day(date) === day(new Date())
  return date.toLocaleString(locale, { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', ...(today ? {} : { month: 'short', day: 'numeric' }) })
}

// The categories residents choose from when they report, in this order. The
// value is what the database stores; 'Blocked road' and 'Medical' keep their
// stored names (their meaning is unchanged), so older reports stay as they were.
export const REPORT_CATEGORIES = ['Flooding', 'Fire', 'Vehicular accident', 'Medical', 'Rescue', 'Blocked road', 'Downed power line', 'Other']

export const reportTypeStyles = {
  Flooding: { icon: 'droplet', tone: 'blue' },
  Fire: { icon: 'fire', tone: 'red' },
  'Vehicular accident': { icon: 'car', tone: 'amber' },
  Medical: { icon: 'medical', tone: 'red' },
  Rescue: { icon: 'lifebuoy', tone: 'red' },
  'Blocked road': { icon: 'blocked', tone: 'amber' },
  'Downed power line': { icon: 'powerLine', tone: 'violet' },
  Other: { icon: 'alert', tone: 'blue' },
  // Categories that are no longer offered, for reports sent before.
  'Fallen tree': { icon: 'tree', tone: 'green' },
  'Power outage': { icon: 'bolt', tone: 'violet' },
  Landslide: { icon: 'mountain', tone: 'amber' },
  SOS: { icon: 'sos', tone: 'red' },
}

export function reportTypeStyle(type) {
  return reportTypeStyles[type] ?? { icon: 'alert', tone: 'red' }
}

// Staff wording for a category, and for one report (an "Others" report shows
// what the resident wrote, for example "Others: Gas leak").
export const REPORT_TYPE_LABELS = {
  Flooding: 'Flooding',
  Fire: 'Fire',
  'Vehicular accident': 'Vehicular Accident',
  Medical: 'Medical Emergency',
  Rescue: 'Rescue / Trapped',
  'Blocked road': 'Road Obstruction',
  'Downed power line': 'Downed Power Line',
  Other: 'Others',
  'Fallen tree': 'Fallen tree',
  'Power outage': 'Power outage',
  Landslide: 'Landslide',
  SOS: 'SOS',
}

export function reportTypeLabel(report, lang = 'en') {
  const type = typeof report === 'string' ? report : report?.report_type
  const label = translate(lang, 'types')[type] ?? REPORT_TYPE_LABELS[type] ?? type ?? 'Report'
  const other = typeof report === 'object' ? report?.report_type_other : null
  return type === 'Other' && other ? `${label}: ${other}` : label
}

export function capacityLevel(occupants, capacity) {
  const ratio = occupants / capacity
  if (ratio >= 0.85) return { level: 'critical', label: 'Near capacity' }
  if (ratio >= 0.6) return { level: 'busy', label: 'Filling up' }
  return { level: 'open', label: 'Space available' }
}

// Keeps a sliding highlight under the active tab button of a nav bar.
export function useTabIndicator(activeKey) {
  const navRef = useRef(null)

  useLayoutEffect(() => {
    const nav = navRef.current
    if (!nav) return undefined
    const place = () => {
      const active = nav.querySelector('button.active')
      if (!active) return
      nav.style.setProperty('--pill-x', `${active.offsetLeft}px`)
      nav.style.setProperty('--pill-y', `${active.offsetTop}px`)
      nav.style.setProperty('--pill-w', `${active.offsetWidth}px`)
      nav.style.setProperty('--pill-h', `${active.offsetHeight}px`)
      nav.style.setProperty('--pill-r', getComputedStyle(active).borderRadius)
      nav.classList.add('has-pill')
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(nav)
    return () => observer.disconnect()
  }, [activeKey])

  return navRef
}

export function Logo({ small = false }) {
  return <div class={`logo-slot ${small ? 'logo-small' : ''}`}>
    <img src="/LigtasLogo.webp" alt="LIGTAS logo" width="256" height="256" decoding="async" onError={(event) => { event.currentTarget.style.display = 'none' }} />
  </div>
}

// The top of the sign-in, password and two-step cards: the mark and the name.
export function AuthBrand() {
  return <div class="auth-brand"><Logo small /><span>LIGTAS</span></div>
}

// Straight-line distance in kilometres (haversine).
export function distanceKm(from, to) {
  const rad = (value) => value * Math.PI / 180
  const dLat = rad(to.latitude - from.latitude)
  const dLng = rad(to.longitude - from.longitude)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(from.latitude)) * Math.cos(rad(to.latitude)) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export function formatDistance(km) {
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`
}

// Password rules, matching Supabase's strongest password setting (see SETUP.md).
// The symbols are exactly the ones Supabase counts as symbols.
// The text of each rule is in lib/i18n.js (pwLength … pwSymbol).
export const PASSWORD_RULES = [
  { id: 'length', key: 'pwLength', test: (password) => password.length >= 8 },
  { id: 'upper', key: 'pwUpper', test: (password) => /[A-Z]/.test(password) },
  { id: 'lower', key: 'pwLower', test: (password) => /[a-z]/.test(password) },
  { id: 'number', key: 'pwNumber', test: (password) => /\d/.test(password) },
  { id: 'symbol', key: 'pwSymbol', test: (password) => /[!@#$%^&*()_+\-=[\]{};'\\:"|<>?,./`~]/.test(password) },
]

// Returns '' when the password meets every rule, otherwise what is missing.
export function passwordProblem(password, lang = 'en') {
  // Supabase only uses the first 72 characters of a password.
  if (password.length > 72) return translate(lang, 'pwTooLong')
  const missing = PASSWORD_RULES.find((rule) => !rule.test(password))
  if (!missing) return ''
  const label = translate(lang, missing.key)
  return translate(lang, 'pwNeeds', { rule: `${label.charAt(0).toLowerCase()}${label.slice(1)}` })
}

// Ticks off each rule as the person types a new password.
export function PasswordChecklist({ password, lang = 'en' }) {
  return <ul class="password-rules" aria-label={translate(lang, 'pwRules')}>
    {PASSWORD_RULES.map((rule) => {
      const isMet = rule.test(password)
      return <li class={isMet ? 'is-met' : ''} key={rule.id}>
        <span class="password-rule-mark" aria-hidden="true">{isMet ? <Icon name="check" size={12} /> : null}</span>
        {translate(lang, rule.key)}
        <span class="sr-only">{` ${translate(lang, isMet ? 'pwDone' : 'pwMissing')}`}</span>
      </li>
    })}
  </ul>
}

function readPosition(options) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy,
        at: Date.now(),
      }),
      reject,
      options,
    )
  })
}

// One location fix. GPS is tried first; if it is slow (often indoors) or
// unavailable, Wi-Fi and mobile-network positioning answer instead.
export async function getCurrentPosition() {
  if (!navigator.geolocation) throw new Error('This device cannot share its location.')
  try {
    return await readPosition({ enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 })
  } catch (error) {
    if (error.code === error.PERMISSION_DENIED) throw new Error(locationErrorMessage(error))
    try {
      return await readPosition({ enableHighAccuracy: false, timeout: 10000, maximumAge: 120000 })
    } catch (fallbackError) {
      throw new Error(locationErrorMessage(fallbackError))
    }
  }
}

// In the language the person chose (it was English only before).
function locationErrorMessage(error) {
  return translate(currentLanguage(), error.code === error.PERMISSION_DENIED ? 'locDenied' : 'locUnavailable')
}

// Follows the device's location so people always see themselves on the map.
// Tracking pauses while the app is in the background to save battery, falls
// back to network positioning when high-accuracy GPS is unavailable indoors or
// on desktops, ignores noisy/stationary jitter, and stops if permission is
// refused until `retry` is called.
export function useLivePosition() {
  const [position, setPosition] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!navigator.geolocation) {
      setError('This device cannot share its location.')
      return undefined
    }
    let watchId = null
    let isDenied = false
    let highAccuracy = true
    let lastFix = null
    const stop = () => {
      if (watchId != null) navigator.geolocation.clearWatch(watchId)
      watchId = null
    }
    const acceptFix = (next) => {
      const latitude = Number(next?.coords?.latitude)
      const longitude = Number(next?.coords?.longitude)
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
        || Math.abs(latitude) > 90 || Math.abs(longitude) > 180
        || (latitude === 0 && longitude === 0)) {
        return
      }
      const accuracy = Number.isFinite(next.coords.accuracy) ? next.coords.accuracy : null
      const now = Date.now()
      if (lastFix) {
        const ageMs = now - lastFix.at
        const movedM = distanceKm(lastFix, { latitude, longitude }) * 1000
        // Ignore sudden coarse spikes (e.g. cell/IP fallback) while a recent
        // accurate GPS fix is still fresh.
        if (ageMs < 60000 && lastFix.accuracy != null && lastFix.accuracy <= 100
          && accuracy != null && accuracy > 500 && accuracy > lastFix.accuracy * 3) {
          return
        }
        // Avoid excessive re-renders from stationary micro-jitter unless
        // accuracy meaningfully improved or 15 s have passed.
        const accuracyImproved = accuracy != null && lastFix.accuracy != null
          && accuracy < lastFix.accuracy - Math.max(15, lastFix.accuracy * 0.25)
        if (movedM < 5 && !accuracyImproved && ageMs < 15000) return
      }
      lastFix = { latitude, longitude, accuracy, at: now }
      setError('')
      setPosition(lastFix)
    }
    const start = () => {
      if (watchId != null || isDenied || document.hidden) return
      watchId = navigator.geolocation.watchPosition(
        acceptFix,
        (watchError) => {
          if (watchError.code === watchError.PERMISSION_DENIED) {
            setError(locationErrorMessage(watchError))
            isDenied = true
            stop()
            return
          }
          // High-accuracy GPS can time out on desktop or indoors; fall back
          // to standard network positioning once before reporting unavailable.
          if (highAccuracy && !lastFix) {
            highAccuracy = false
            stop()
            start()
            return
          }
          setError(locationErrorMessage(watchError))
        },
        highAccuracy
          ? { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
          : { enableHighAccuracy: false, maximumAge: 60000, timeout: 20000 },
      )
    }
    const followVisibility = () => (document.hidden ? stop() : start())
    start()
    document.addEventListener('visibilitychange', followVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', followVisibility)
    }
  }, [attempt])

  // The error clears in the same render, so callers never act on the old one.
  const retry = () => {
    setError('')
    setAttempt((count) => count + 1)
  }

  return { position, error, retry }
}

export function directionsUrl({ latitude, longitude, location }) {
  const destination = latitude != null ? `${latitude},${longitude}` : `${location}, Santa Maria, Bulacan`
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`
}

// Keeps the screen on while `active` (sharing location, navigating), so the
// phone does not lock mid-response. Browsers drop the lock when the tab
// is hidden, so it is requested again when the app comes back.
export function useWakeLock(active) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return undefined
    let lock = null
    let cancelled = false
    const request = () => {
      if (document.visibilityState !== 'visible') return
      navigator.wakeLock.request('screen')
        .then((sentinel) => { if (cancelled) sentinel.release(); else lock = sentinel })
        .catch(() => {})
    }
    request()
    document.addEventListener('visibilitychange', request)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', request)
      lock?.release().catch(() => {})
    }
  }, [active])
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    const update = () => setIsOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  return isOnline
}

// Keyboard focus for a dialog (pass a ref to its outer element): focus moves
// into it when it opens (to the element it focuses itself, or to the dialog,
// never straight into a text field, so a phone keyboard does not pop up), Tab
// and Shift+Tab stay inside the top-most open dialog, and focus goes back to
// the button that opened it when it closes. A dialog can also own Escape.
const openDialogs = []
const FOCUSABLE = ':is(a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex], [contenteditable="true"]):not(:disabled, [inert], [inert] *)'
export function useDialogFocus(ref, active = true, { initialFocus, onEscape } = {}) {
  // The opener is noted while the dialog is first drawn, before any effect
  // (the dialog's own included) moves the focus into it.
  const openerRef = useRef(null)
  const wasActive = useRef(false)
  const escapeRef = useRef(onEscape)
  escapeRef.current = onEscape
  if (active && !wasActive.current && typeof document !== 'undefined') openerRef.current = document.activeElement
  wasActive.current = active
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!active || !dialog) return undefined
    const opener = openerRef.current
    openDialogs.push(dialog)
    const isTop = () => openDialogs[openDialogs.length - 1] === dialog
    if (!dialog.hasAttribute('tabindex')) dialog.setAttribute('tabindex', '-1')
    initialFocus?.current?.focus()
    // After the dialog's own effects, which may already have focused a button.
    const settle = setTimeout(() => {
      if (!isTop() || dialog.contains(document.activeElement)) return
      dialog.focus({ preventScroll: true })
    }, 0)
    const onTab = (event) => {
      if (event.key !== 'Tab' || !isTop()) return
      const items = [...dialog.querySelectorAll(FOCUSABLE)].filter((el) => (
        !(el.hasAttribute('tabindex') && el.tabIndex < 0) && el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible'
      ))
      if (!items.length) { event.preventDefault(); dialog.focus({ preventScroll: true }); return }
      const first = items[0]
      const last = items[items.length - 1]
      const current = document.activeElement
      const inside = items.includes(current)
      if (event.shiftKey && (!inside || current === first)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && (!inside || current === last)) { event.preventDefault(); first.focus() }
    }
    const dismissOnEscape = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !isTop() || !escapeRef.current) return
      event.stopPropagation()
      event.preventDefault()
      if (!event.repeat) escapeRef.current()
    }
    document.addEventListener('keydown', onTab, true)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      clearTimeout(settle)
      document.removeEventListener('keydown', onTab, true)
      document.removeEventListener('keydown', dismissOnEscape)
      const wasTop = isTop()
      const index = openDialogs.lastIndexOf(dialog)
      if (index >= 0) openDialogs.splice(index, 1)
      // Back to the opener, unless focus has already moved somewhere on purpose.
      const current = document.activeElement
      const lost = !current || current === document.body || dialog.contains(current) || !current.isConnected
      if (wasTop && lost && opener && opener !== document.body && opener.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true })
    }
  }, [active, initialFocus])
}

// While a staff map is full screen: Escape closes it (unless a dialog is open
// on top), and the page behind stops scrolling.
export function useFullscreenMap(isFullscreen, onExit) {
  const onExitRef = useRef(onExit)
  onExitRef.current = onExit
  useEffect(() => {
    if (!isFullscreen) return undefined
    // Caught first and stopped, so Escape only closes the map (the admin menu
    // also closes on Escape).
    const onKey = (event) => {
      if (event.key !== 'Escape' || document.querySelector('.alert-modal-backdrop, .profile-backdrop')) return
      event.stopPropagation()
      onExitRef.current()
    }
    document.body.classList.add('has-fullscreen-map')
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.body.classList.remove('has-fullscreen-map')
      window.removeEventListener('keydown', onKey, true)
    }
  }, [isFullscreen])
}

// The button that opens a map full screen, and closes it with a clear label.
export function MapFullscreenButton({ isFullscreen, onToggle, lang = 'en' }) {
  return <button
    type="button"
    class={`map-fullscreen-btn${isFullscreen ? ' is-active' : ''}`}
    onClick={onToggle}
    aria-label={translate(lang, isFullscreen ? 'fullscreenExit' : 'fullscreenOpen')}
    title={translate(lang, isFullscreen ? 'fullscreenExitEsc' : 'fullscreenOpen')}
  >
    <span class="map-fullscreen-icon" aria-hidden="true"><Icon name={isFullscreen ? 'collapse' : 'expand'} size={18} /></span>
    {isFullscreen && <span class="map-fullscreen-label">{translate(lang, 'fullscreenExitShort')}</span>}
  </button>
}

// Phones pause apps in the background, and the live connection with them, so
// alerts and reports changed meanwhile would be missed. This reloads a screen's
// data when LIGTAS comes back to the front (after a few seconds away), when it
// is restored from the recent-apps list, and when the connection returns.
// `onRecovered` (optional): subscribes to "live updates came back after a
// drop" (onRealtimeRecovered in lib/supabase.js); changes made in between were
// never sent, so everything is read again then too.
export function useRefreshOnReturn(reload, onRecovered = null) {
  const reloadRef = useRef(reload)
  reloadRef.current = reload
  useEffect(() => {
    let hiddenAt = document.hidden ? Date.now() : 0
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now()
        return
      }
      if (hiddenAt && Date.now() - hiddenAt > 3000) reloadRef.current()
      hiddenAt = 0
    }
    const onPageShow = (event) => { if (event.persisted) reloadRef.current() }
    const onOnline = () => reloadRef.current()
    const stopWatchingHealth = onRecovered ? onRecovered(() => reloadRef.current()) : () => {}
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pageshow', onPageShow)
    window.addEventListener('online', onOnline)
    return () => {
      stopWatchingHealth()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pageshow', onPageShow)
      window.removeEventListener('online', onOnline)
    }
  }, [])
}

// Live changes often come in bursts (a rescuer's location every few seconds,
// several fields of one report changed in a row). A coalesced reload runs at
// once, then at most once more per `wait` ms however often it is asked for;
// the last request is never dropped, and two loads never overlap, so an older
// answer cannot replace a newer one. `.now()` skips the wait (a new SOS call):
// it runs at once, or as soon as a load already under way has finished.
export function coalesce(fn, wait = 600) {
  let running = false
  let pending = false
  let urgent = false
  let timer = null
  let lastStart = 0
  const run = () => {
    clearTimeout(timer)
    timer = null
    pending = false
    urgent = false
    running = true
    lastStart = Date.now()
    Promise.resolve().then(fn).catch(() => {}).finally(() => {
      running = false
      if (pending) schedule()
    })
  }
  const schedule = () => {
    if (running) return
    const delay = urgent ? 0 : Math.max(0, lastStart + wait - Date.now())
    if (delay === 0) run()
    else if (!timer) timer = setTimeout(run, delay)
  }
  const request = () => {
    pending = true
    schedule()
  }
  request.now = () => {
    pending = true
    urgent = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    schedule()
  }
  request.cancel = () => {
    clearTimeout(timer)
    timer = null
    pending = false
    urgent = false
  }
  return request
}

// coalesce() for a component: the same reload for its whole life, always
// calling the latest `load`, and stopped when the component goes away.
export function useCoalesced(load, wait = 600) {
  const loadRef = useRef(load)
  loadRef.current = load
  const [request] = useState(() => coalesce(() => loadRef.current(), wait))
  useEffect(() => () => request.cancel(), [])
  return request
}

// The ids of items that are new or have changed since the list was first
// shown, each for `ms` after the change, so a row can be briefly highlighted.
// Nothing is marked until `ready` (the first load), so a list never lights up
// just by opening it. `signature(item)` says what counts as a change.
export function useFreshIds(items, signature, { ready = true, ms = 6000 } = {}) {
  const seenRef = useRef(null)
  const [fresh, setFresh] = useState(() => new Map())
  useEffect(() => {
    if (!ready || !items) return
    const next = new Map(items.map((item) => [item.id, signature(item)]))
    const seen = seenRef.current
    seenRef.current = next
    if (!seen) return
    const changed = [...next].filter(([id, value]) => seen.get(id) !== value).map(([id]) => id)
    if (!changed.length) return
    const now = Date.now()
    setFresh((current) => {
      const marked = new Map(current)
      changed.forEach((id) => marked.set(id, now))
      return marked
    })
  }, [items, ready])
  useEffect(() => {
    if (!fresh.size) return undefined
    const soonest = Math.min(...fresh.values()) + ms - Date.now()
    const timer = setTimeout(() => setFresh((current) => new Map([...current].filter(([, at]) => Date.now() - at < ms))), Math.max(0, soonest) + 50)
    return () => clearTimeout(timer)
  }, [fresh])
  return fresh
}

let audioContext = null

// Short two-tone chime (and a vibration on phones) for urgent events.
export function playAlertChime(urgent = false) {
  try {
    navigator.vibrate?.(urgent ? [300, 120, 300, 120, 300] : [200])
    audioContext ??= new (window.AudioContext || window.webkitAudioContext)()
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {})
    const notes = urgent ? [880, 660, 880, 660] : [660, 880]
    notes.forEach((frequency, index) => {
      const oscillator = audioContext.createOscillator()
      const gain = audioContext.createGain()
      const start = audioContext.currentTime + index * 0.18
      oscillator.frequency.value = frequency
      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16)
      oscillator.connect(gain).connect(audioContext.destination)
      oscillator.start(start)
      oscillator.stop(start + 0.17)
    })
  } catch {
    // Sound is a nice-to-have; browsers may block it until the user interacts.
  }
}

export function useToasts() {
  const [toasts, setToasts] = useState([])
  const push = (message, tone = 'info') => {
    const id = Math.random().toString(36).slice(2)
    setToasts((current) => [...current.slice(-2), { id, message, tone }])
    setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 6000)
  }
  const dismiss = (id) => setToasts((current) => current.filter((toast) => toast.id !== id))
  return [toasts, push, dismiss]
}

export function ToastStack({ toasts, onDismiss, lang = 'en' }) {
  return <div class="toast-stack" aria-live="assertive">
    {toasts.map((toast) => <div class={`toast toast--${toast.tone}`} key={toast.id} role="status">
      <Icon name={toast.tone === 'urgent' ? 'alert' : toast.tone === 'success' ? 'check' : 'bell'} size={18} />
      <span>{toast.message}</span>
      <button type="button" onClick={() => onDismiss(toast.id)} aria-label={translate(lang, 'dismissNotification')}><Icon name="x" size={16} /></button>
    </div>)}
  </div>
}

export function downloadCsv(filename, rows) {
  const escape = (value) => {
    let text = value == null ? '' : String(value)
    // Report notes come from the public. Excel runs a cell starting with = + - @
    // as a formula, so those are prefixed with ' to keep them as plain text.
    // Plain numbers such as +639171234567 are safe and left as they are.
    if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text) && !/^[+-]?\d[\d .]*$/.test(text)) text = `'${text}`
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const csv = rows.map((row) => row.map(escape).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: filename })
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
