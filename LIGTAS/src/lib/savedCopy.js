// Lists shown from the copy saved on this phone because LIGTAS's server could
// not be reached (withOfflineCache in lib/supabase.js): which ones, and since
// when. Screens show that time (SavedCopyNotice in components/States.jsx) so a
// saved copy is never taken for current information.
import { TIME_ZONE } from './dates.js'

// key → when that copy was saved (ISO text), or '' when the time is unknown.
const copies = new Map()
const listeners = new Set()

const announce = () => listeners.forEach((listener) => listener())

// savedAt: when the copy now on screen was saved; null once a fresh answer replaced it.
export function noteSavedCopy(key, savedAt) {
  const before = copies.get(key)
  if (savedAt === null) copies.delete(key)
  else copies.set(key, savedAt || '')
  if (before !== copies.get(key)) announce()
}

// Signing out clears the saved copies themselves too.
export function clearSavedCopies() {
  if (!copies.size) return
  copies.clear()
  announce()
}

export function onSavedCopies(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Among the lists whose key starts with one of `prefixes`: null when every one
// is fresh, otherwise { at } with the oldest saved time on screen (null at:
// saved, time unknown).
export function savedCopyOf(prefixes, entries = copies) {
  let found = false
  let oldest = null
  let unknown = false
  for (const [key, at] of entries) {
    if (!prefixes.some((prefix) => key.startsWith(prefix))) continue
    found = true
    const time = at ? new Date(at) : null
    if (!time || Number.isNaN(time.getTime())) unknown = true
    else if (!oldest || time < oldest) oldest = time
  }
  if (!found) return null
  return { at: unknown ? null : oldest }
}

// "3:41 PM" for today (Philippine time), "Dec 9, 3:41 PM" for an earlier day.
export function savedTimeLabel(at, lang, now = new Date()) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE })
  const sameDay = day.format(at) === day.format(now)
  const options = sameDay ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
  return new Intl.DateTimeFormat(lang === 'tl' ? 'fil-PH' : 'en-PH', { timeZone: TIME_ZONE, ...options }).format(at)
}
