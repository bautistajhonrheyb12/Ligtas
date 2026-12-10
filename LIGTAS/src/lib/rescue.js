// Rescue operations shared by the rescuer and admin screens: the steps of a
// call, rescue outcomes, rescuer availability, call filters and the rescuer's
// notifications. The database keeps its own stage names (Assigned, En route,
// On scene); people see them as the steps below.

import { distanceKm } from './ui.jsx'
import { translate } from './i18n.js'
import { DEFAULT_CHECK_FILTERS, matchesCheckFilters } from './verification.js'
import { priorityPeopleOf } from './priority.js'

// Pending (verified, no team yet) → Accepted → En route → On scene → Resolved.
// The label here is English; stepLabel() gives it in the person's language.
export const RESPONSE_STEPS = [
  { id: 'pending', label: 'Pending' },
  { id: 'accepted', label: 'Accepted' },
  { id: 'enroute', label: 'En route' },
  { id: 'onscene', label: 'On scene' },
  { id: 'inprogress', label: 'Rescuing' },
  { id: 'resolved', label: 'Resolved' },
]

const STAGE_STEP = { Assigned: 'accepted', 'En route': 'enroute', 'On scene': 'onscene', 'In progress': 'inprogress' }

export function responseStep(report) {
  if (report.status === 'Resolved') return 'resolved'
  if (!report.assigned_to) return 'pending'
  return STAGE_STEP[report.response_stage] ?? 'accepted'
}

export const stepLabel = (id, lang = 'en') => translate(lang, 'steps')[id] ?? id
export const responseStepLabel = (report, lang = 'en') => stepLabel(responseStep(report), lang)
// A backup team's own stage on an SOS (sos_backup_teams.stage).
export const backupStageLabel = (stage, lang = 'en') => stepLabel(STAGE_STEP[stage] ?? 'accepted', lang)

// The database keeps these values in English; people see them in their language.
export const outcomeLabel = (outcome, lang = 'en') => translate(lang, 'outcomes')[outcome] ?? outcome
export const availabilityLabel = (id, lang = 'en') => translate(lang, 'availability')[id] ?? id
export const availabilityHint = (id, lang = 'en') => translate(lang, 'availabilityHints')[id] ?? ''
export const priorityLabel = (priority, lang = 'en') => translate(lang, 'priorities')[priority] ?? priority

// What came of a call (incident_reports.resolution_outcome).
export const RESCUE_OUTCOMES = [
  'Rescued',
  'Evacuated',
  'Treated on site',
  'Taken to hospital',
  'Hazard cleared',
  'No action needed',
  'Could not locate',
  'False alarm',
]
// Closing an SOS with one of these needs a reason (the database checks it
// too), and admins review it on the Security page.
export const REASON_OUTCOMES = ['False alarm', 'Could not locate', 'No action needed']
export const needsClosingReason = (report, outcome) => report?.report_type === 'SOS' && REASON_OUTCOMES.includes(outcome)

// Rescuer availability (rescuer_status.availability).
export const AVAILABILITY = [
  { id: 'Available', tone: 'available', hint: 'Can take a call' },
  { id: 'Responding', tone: 'responding', hint: 'On a call' },
  { id: 'Unavailable', tone: 'unavailable', hint: 'Off duty or resting' },
]
export const availabilityOf = (statuses, rescuerId) => statuses.find((status) => status.rescuer_id === rescuerId) ?? null

// Most urgent first. Within the same priority: households with more priority
// people (bedridden, limited mobility, PWD, pregnant, infant, senior citizen,
// child; declared by the household, verified or not: help never waits for a
// proof), then any other vulnerable people, then the call waiting longest.
const priorityRank = { Critical: 0, Urgent: 1, Normal: 2 }
export function byUrgency(a, b) {
  return (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2)
    || priorityPeopleOf(b) - priorityPeopleOf(a)
    || Number(b.vulnerable_people) - Number(a.vulnerable_people)
    || new Date(a.created_at) - new Date(b.created_at)
}

export const isPriorityHousehold = (report) => Boolean(report.priority_needs?.length || report.priority_pending?.length || report.vulnerable_people)

// The open-call filters: urgency, who has it, how far, words, and (lib/verification.js)
// the label, when it was sent and the barangay.
export const DEFAULT_CALL_FILTERS = { urgency: 'all', team: 'waiting', within: 'any', vulnerable: false, search: '', sort: 'urgency', ...DEFAULT_CHECK_FILTERS }

export function filterCalls(calls, filters, { myPosition }) {
  const words = filters.search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const limitKm = filters.within === 'any' ? null : Number(filters.within)
  const list = calls
    .map((call) => ({ call, km: myPosition && call.latitude != null ? distanceKm(myPosition, call) : null }))
    .filter(({ call }) => filters.urgency === 'all' || call.priority === filters.urgency)
    .filter(({ call }) => filters.team === 'all' || (filters.team === 'waiting' ? !call.assigned_to : Boolean(call.assigned_to)))
    .filter(({ call }) => !filters.vulnerable || isPriorityHousehold(call))
    .filter(({ km }) => limitKm == null || (km != null && km <= limitKm))
    .filter(({ call }) => matchesCheckFilters(call, filters))
    .filter(({ call }) => words.every((word) => `${call.report_type} ${call.report_type_other ?? ''} ${call.location} ${call.notes ?? ''}`.toLowerCase().includes(word)))
  list.sort((a, b) => (filters.sort === 'nearest' ? (a.km ?? Infinity) - (b.km ?? Infinity) || byUrgency(a.call, b.call) : byUrgency(a.call, b.call)))
  return list.map(({ call }) => call)
}

// ---------------------------------------------------------------------------
// Notifications: built from the calls, alerts and activity the rescuer can
// already see, so nothing is invented. Which ones were read is kept on this
// phone.
// ---------------------------------------------------------------------------
const READ_LIMIT = 400
const readKey = (userId) => `ligtas-rescuer-read:${userId}`

export function readNotificationIds(userId) {
  if (!userId) return []
  try {
    return JSON.parse(localStorage.getItem(readKey(userId))) ?? []
  } catch {
    return []
  }
}

export function saveNotificationIds(userId, ids) {
  if (!userId) return
  try {
    localStorage.setItem(readKey(userId), JSON.stringify(ids.slice(-READ_LIMIT)))
  } catch {
    // Read marks then last only until the app closes.
  }
}

const noticesKey = (userId) => `ligtas-rescuer-notices:${userId}`
const DAY_MS = 24 * 3600000

export function readNotices(userId) {
  if (!userId) return []
  try {
    return (JSON.parse(localStorage.getItem(noticesKey(userId))) ?? []).filter((notice) => Date.now() - new Date(notice.at).getTime() < DAY_MS)
  } catch {
    return []
  }
}

export function saveNotices(userId, notices) {
  if (!userId) return
  try {
    localStorage.setItem(noticesKey(userId), JSON.stringify(notices.slice(0, 30)))
  } catch {
    // Kept only until the app closes.
  }
}

// kinds: 'sos' (new SOS), 'call' (new call), 'assigned' (a call given to you),
// 'update' (a change to one of your calls), 'alert' (a situation alert).
// `notices` are changes seen live that the data no longer shows (a call taken
// off you or given to another team), kept for a day. A notice carries text
// keys (titleKey, detailKey) and is worded when shown, in the current language;
// older ones saved with finished text show that text.
export function buildNotifications({ calls, alerts, events, notices = [], myId, staffName, typeLabel, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const items = notices.map((notice) => notice.titleKey
    ? { ...notice, title: t(notice.titleKey, { type: typeLabel(notice.report ?? {}) }), detail: t(notice.detailKey, { place: notice.place }) }
    : notice)
  const day = Date.now() - DAY_MS
  const severity = { High: 'sevHigh', Moderate: 'sevModerate', Low: 'sevLow' }
  for (const call of calls) {
    if (call.status === 'Verified' && !call.assigned_to) {
      items.push({
        id: `call:${call.id}`,
        kind: call.report_type === 'SOS' ? 'sos' : 'call',
        title: call.report_type === 'SOS' ? t('rxNotifSos') : t('rxNotifCall', { type: typeLabel(call) }),
        detail: `${call.location}${call.priority !== 'Normal' ? ` · ${priorityLabel(call.priority, lang)}` : ''}`,
        at: call.created_at,
        callId: call.id,
      })
    }
  }
  for (const event of events) {
    if (new Date(event.created_at).getTime() < day || event.actor_id === myId) continue
    const call = calls.find((item) => item.id === event.report_id)
    if (!call) continue
    if (event.action === 'Assigned' && event.detail === myId) {
      items.push({ id: `event:${event.id}`, kind: 'assigned', title: t('rxNotifAssigned', { type: typeLabel(call) }), detail: t('rxNotifBy', { place: call.location, name: staffName(event.actor_id) }), at: event.created_at, callId: call.id })
    } else if (event.action === 'Field note' && call.assigned_to === myId) {
      items.push({ id: `event:${event.id}`, kind: 'update', title: t('rxNotifNote', { name: staffName(event.actor_id) }), detail: event.detail ?? '', at: event.created_at, callId: call.id })
    } else if (event.action === 'SOS update' && call.status === 'Verified' && (!call.assigned_to || call.assigned_to === myId)) {
      // The person added an update to their open SOS (yours, or nobody's yet).
      items.push({ id: `event:${event.id}`, kind: 'sos', urgent: true, title: t('rxNotifSosUpdate'), detail: `${event.detail ?? ''} · ${call.location}`, at: event.created_at, callId: call.id })
    } else if (event.action === 'Marked safe' && call.status === 'Verified' && (!call.assigned_to || call.assigned_to === myId)) {
      // The person tapped "I'm safe"; the SOS stays open until the team closes it.
      items.push({ id: `event:${event.id}`, kind: 'sos', title: t('rxNotifSafe'), detail: call.location, at: event.created_at, callId: call.id })
    } else if (event.action === 'SOS location changed' && call.status === 'Verified' && call.assigned_to === myId) {
      // The reporter or an admin corrected where the emergency is.
      items.push({ id: `event:${event.id}`, kind: 'sos', urgent: true, title: t('rxNotifPlaceChanged'), detail: call.location, at: event.created_at, callId: call.id })
    } else if ((event.action === 'SOS cancellation requested' || event.action === 'Third-party safety reported') && call.status === 'Verified' && call.assigned_to === myId) {
      // The reporter asked to close the SOS; the lead team reviews it on the call card.
      items.push({ id: `event:${event.id}`, kind: 'sos', urgent: true, title: t(event.action === 'SOS cancellation requested' ? 'rxNotifCancelAsked' : 'rxNotifSafeAsked'), detail: call.location, at: event.created_at, callId: call.id })
    } else if (event.action === 'Priority changed' && call.assigned_to === myId) {
      items.push({ id: `event:${event.id}`, kind: 'update', title: t('rxNotifPriority', { type: typeLabel(call) }), detail: `${event.detail ?? ''} · ${call.location}`, at: event.created_at, callId: call.id })
    }
  }
  for (const alert of alerts) {
    const level = alert.severity.replace(' Severity', '')
    items.push({
      id: `alert:${alert.id}`,
      kind: 'alert',
      title: alert.title,
      detail: `${severity[level] ? t(severity[level]) : level} · ${alert.location}`,
      at: alert.createdAt,
      urgent: alert.accent === 'red',
    })
  }
  return items.sort((a, b) => new Date(b.at) - new Date(a.at))
}
