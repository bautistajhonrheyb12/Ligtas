// Whole days in Santa Maria (Asia/Manila, UTC+8 all year), the same on every
// phone whatever its own time zone. Used by the date filters in admin
// Analytics and the rescuer's Rescue history (components/DateRangeForm.jsx).

export const DAY_MS = 86400000
export const MANILA_OFFSET_MS = 8 * 3600000
export const TIME_ZONE = 'Asia/Manila'
// The earliest date a custom range may start.
export const MIN_DATE = '2020-01-01'

// The moment the Manila day containing `ms` starts.
export const manilaDayStart = (ms) => Math.floor((ms + MANILA_OFFSET_MS) / DAY_MS) * DAY_MS - MANILA_OFFSET_MS

// "2026-11-27" (a Manila date, as a date field holds it) <-> the moment that day starts.
export const dateInputValue = (ms) => new Date(ms + MANILA_OFFSET_MS).toISOString().slice(0, 10)
export function parseDateInput(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '')
  if (!match) return null
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) - MANILA_OFFSET_MS
  return dateInputValue(ms) === value ? ms : null
}

// A chosen { from, to } as [start, end): both whole days included.
export function customPeriod(custom) {
  return { start: parseDateInput(custom.from), end: parseDateInput(custom.to) + DAY_MS }
}

// What is wrong with a chosen range, as a key in lib/i18n.js, or '' when it
// can be applied: both dates needed, start on or before end, nothing after
// today, nothing before MIN_DATE.
export function dateRangeProblem({ from, to }, now = Date.now()) {
  const start = parseDateInput(from)
  const end = parseDateInput(to)
  if (start == null || end == null) return 'datesBoth'
  if (start > end) return 'datesOrder'
  if (end > manilaDayStart(now)) return 'datesFuture'
  if (start < parseDateInput(MIN_DATE)) return 'datesTooEarly'
  return ''
}
