// SOS tracking: the rules behind the citizen's "help is on the way" panel.
// Pure functions (no browser or map), so they can be tested on their own.
// Thresholds come from docs/superpowers/specs/2026-12-02-live-rescuer-tracking-design.md.
import { bearing, cumulativeDistances, distanceM, projectOnRoute } from './navigation.js'

const SECOND = 1000
const MINUTE = 60 * SECOND
// The rescuer's position: "Live" up to a minute old, "Last seen" up to ten.
const LIVE_MS = MINUTE
const STALE_MS = 10 * MINUTE
// The citizen's own live position counts for two minutes.
const CITIZEN_LIVE_MS = 2 * MINUTE
// A new route after 150 m or 2 minutes, never more often than every 30 s.
const ROUTE_MOVE_M = 150
const ROUTE_EVERY_MS = 2 * MINUTE
const ROUTE_GAP_MS = 30 * SECOND
// While an SOS is open, its reports and the rescuer's position are also read
// every 20 s, in case the live connection dropped without notice.
export const SOS_FALLBACK_MS = 20 * SECOND
// A resolved SOS stays on the panel for at most ten minutes.
const RESOLVED_SHOWN_MS = 10 * MINUTE

const OPEN_STAGES = ['Assigned', 'En route', 'On scene', 'In progress']

export const SOS_STEPS = ['submitted', 'acknowledged', 'assigned', 'enRoute', 'arrived', 'inProgress', 'resolved']

// A guest SOS held for an admin's check (status Pending) is open too: the
// guest follows it, shares their position and can add updates.
export const isOpenSos = (report) => report?.report_type === 'SOS'
  && (report.status === 'Verified' || (report.status === 'Pending' && report.reporter_kind === 'guest'))
const newestFirst = (a, b) => new Date(b.created_at) - new Date(a.created_at)

const STAGE_RANK = { Assigned: 1, 'En route': 2, 'On scene': 3, 'In progress': 4 }

function effectiveStage(report, teams = []) {
  if (report.assigned_to) return { hasTeam: true, stage: report.response_stage }
  if (!teams.length) return { hasTeam: false, stage: null }
  const lead = teams.find((team) => team.role === 'lead')
  if (lead?.stage) return { hasTeam: true, stage: lead.stage }
  let best = teams[0]?.stage || 'Assigned'
  for (const team of teams) {
    if ((STAGE_RANK[team.stage] ?? 0) > (STAGE_RANK[best] ?? 0)) best = team.stage
  }
  return { hasTeam: true, stage: best || 'Assigned' }
}

// The seven steps for one SOS. Before a rescuer is assigned, "current" is the
// step being waited for; afterwards it is the step reached.
export function sosTimeline(report, { acknowledged = false, teams = [] } = {}) {
  const resolved = report.status === 'Resolved'
  const { hasTeam: assigned, stage } = effectiveStage(report, teams)
  const reached = {
    submitted: true,
    acknowledged: resolved || assigned || acknowledged,
    assigned: resolved || assigned,
    enRoute: resolved || ['En route', 'On scene', 'In progress'].includes(stage),
    arrived: resolved || ['On scene', 'In progress'].includes(stage),
    inProgress: resolved || stage === 'In progress',
    resolved,
  }
  const done = SOS_STEPS.filter((key) => reached[key])
  const current = assigned || resolved ? done[done.length - 1] : SOS_STEPS.find((key) => !reached[key])
  return SOS_STEPS.map((key) => ({ key, done: reached[key], current: key === current }))
}

// How old the rescuer's position is: live, stale (with minutes), lost or none.
export function positionFreshness(updatedAt, now = Date.now()) {
  if (!updatedAt) return { state: 'none', minutes: null }
  const age = Math.max(0, now - new Date(updatedAt).getTime())
  const minutes = Math.floor(age / MINUTE)
  if (age <= LIVE_MS) return { state: 'live', minutes: 0 }
  if (age <= STALE_MS) return { state: 'stale', minutes: Math.max(1, minutes) }
  return { state: 'lost', minutes }
}

// Where the person is: their live position while it is fresh, otherwise the
// corrected place of the emergency, otherwise where they sent the SOS from.
export function citizenPoint(report, now = Date.now()) {
  const liveAge = report.live_updated_at ? now - new Date(report.live_updated_at).getTime() : Infinity
  if (report.live_latitude != null && report.live_longitude != null && liveAge <= CITIZEN_LIVE_MS) {
    return { latitude: report.live_latitude, longitude: report.live_longitude, accuracy: report.live_accuracy ?? null, isLive: true }
  }
  if (report.corrected_latitude != null && report.corrected_longitude != null) {
    return { latitude: report.corrected_latitude, longitude: report.corrected_longitude, accuracy: null, isLive: false }
  }
  if (report.latitude != null && report.longitude != null) {
    return { latitude: report.latitude, longitude: report.longitude, accuracy: report.location_accuracy ?? null, isLive: false }
  }
  return null
}

// Whether to ask the route service again. last = { at, latitude, longitude } of
// the rescuer when the previous route was asked for (null before the first).
// Sooner (after 15 s) when the rescuer has left the drawn route, or the person
// has moved 150 m from where the route ends (citizen, when known).
export function routeDue(last, rescuer, now = Date.now(), { offRouteM = 0, citizen = null } = {}) {
  if (!last) return true
  const elapsed = now - last.at
  if (offRouteM > OFF_ROUTE_M && elapsed >= REROUTE_GAP_MS) return true
  if (elapsed < ROUTE_GAP_MS) return false
  if (elapsed >= ROUTE_EVERY_MS) return true
  if (citizen && last.toLatitude != null && distanceM([last.toLatitude, last.toLongitude], [citizen.latitude, citizen.longitude]) > ROUTE_MOVE_M) return true
  return distanceM([last.latitude, last.longitude], [rescuer.latitude, rescuer.longitude]) > ROUTE_MOVE_M
}

// A rescuer this far from the drawn road route has taken another way: the
// route is asked for again (after at least 15 s), and the old one stays drawn
// meanwhile.
export const OFF_ROUTE_M = 75
const REROUTE_GAP_MS = 15 * SECOND
// "Nearby" from this distance (by road when known, otherwise straight).
export const NEARBY_M = 300

// The part of a road route still ahead of the rescuer: the line from where they
// are now (on the road) to the person, how far that is, roughly how long it
// takes (the route service's time, scaled to what is left) and how far the
// rescuer is from the route. route = { coords, distanceM, durationS }.
export function routeAhead(route, rescuer) {
  if (!route?.coords?.length || !rescuer) return null
  const coords = route.coords
  if (coords.length < 2) return { coords, remainingM: route.distanceM ?? 0, remainingS: route.durationS ?? null, offRouteM: 0 }
  const cumulative = route.cumulative ?? cumulativeDistances(coords)
  const here = [rescuer.latitude, rescuer.longitude]
  const at = projectOnRoute(here, coords, cumulative, 0)
  const total = cumulative[cumulative.length - 1] || 1
  const leftM = Math.max(0, total - at.alongM)
  // The service's distance can differ a little from the drawn line's length.
  const scale = route.distanceM ? route.distanceM / total : 1
  const rest = coords.slice(at.index + 1)
  if (rest.length > 1 && distanceM(at.snapped, rest[0]) < 0.5) rest.shift()
  return {
    coords: [at.snapped, ...rest],
    remainingM: leftM * scale,
    remainingS: route.durationS != null ? route.durationS * (leftM / total) : null,
    offRouteM: at.offsetM,
  }
}

// What the person is told about the team coming, in one word:
// assigned, onTheWay, nearby, arrived or completed (null before anyone is on it).
export function trackingStatus(report, remainingM = null, teams = []) {
  if (!report) return null
  if (report.status === 'Resolved') return 'completed'
  const { hasTeam, stage: derived } = effectiveStage(report, teams)
  if (!hasTeam) return null
  const stage = derived ?? 'Assigned'
  if (stage === 'On scene' || stage === 'In progress') return 'arrived'
  if (remainingM != null && remainingM <= NEARBY_M) return 'nearby'
  return stage === 'En route' ? 'onTheWay' : 'assigned'
}

// Direction of travel between two real positions, in degrees (0 = north), or
// the previous direction when the rescuer moved less than 8 m (GPS jitter).
export function travelHeading(previous, next, previousHeading = null) {
  if (!previous || !next) return previousHeading
  const from = [previous.latitude, previous.longitude]
  const to = [next.latitude, next.longitude]
  return distanceM(from, to) < 8 ? previousHeading : Math.round(bearing(from, to))
}

// Only real, finite coordinates count as a rescuer or citizen position.
export function isValidTrackedPoint(point) {
  return Boolean(point)
    && Number.isFinite(point.latitude)
    && Number.isFinite(point.longitude)
    && Math.abs(point.latitude) <= 90
    && Math.abs(point.longitude) <= 180
    && !(point.latitude === 0 && point.longitude === 0)
}

const positionTimestamp = (value) => {
  const parsed = value ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? parsed : 0
}

// Monotonically merges incoming rescuer positions into state without letting a
// slower REST response overwrite a newer realtime fix, and keeps the same
// object reference when nothing changed to avoid redundant map redraws.
export function mergeTrackedPositions(current, incoming, allowedIds = null) {
  let changed = false
  const next = {}
  const allowed = allowedIds ? new Set(allowedIds) : null

  for (const [id, existing] of Object.entries(current ?? {})) {
    if (allowed && !allowed.has(id)) {
      changed = true
      continue
    }
    next[id] = existing
  }

  for (const [id, candidate] of Object.entries(incoming ?? {})) {
    if (allowed && !allowed.has(id)) continue
    if (!isValidTrackedPoint(candidate)) continue
    const existing = next[id]
    if (existing && positionTimestamp(candidate.updated_at) < positionTimestamp(existing.updated_at)) continue
    const updated = existing
      && existing.updated_at === candidate.updated_at
      && existing.latitude === candidate.latitude
      && existing.longitude === candidate.longitude
      ? existing
      : { ...candidate, heading: travelHeading(existing, candidate, existing?.heading ?? null) }
    if (updated !== existing) changed = true
    next[id] = updated
  }

  return changed ? next : current
}

// The SOS the panel follows: the newest open one. A person has one open SOS
// (pressing SOS again opens it); an older one still open, with or without a
// rescuer, never hides the newest.
// The person's own SOS comes before one they sent for someone else.
const ownFirst = (a, b) => (a.request_mode === 'other') - (b.request_mode === 'other')
export function trackedSos(reports) {
  return reports.filter(isOpenSos).sort((a, b) => ownFirst(a, b) || newestFirst(a, b))[0] ?? null
}

// A just-resolved SOS whose "Resolved" card is still shown: resolved within the
// last ten minutes and not closed by the person.
export function resolvedSosToShow(reports, now = Date.now(), closedIds = []) {
  return reports
    .filter((report) => report.report_type === 'SOS' && report.status === 'Resolved' && report.resolved_at && !closedIds.includes(report.id))
    .filter((report) => now - new Date(report.resolved_at).getTime() <= RESOLVED_SHOWN_MS)
    .sort((a, b) => new Date(b.resolved_at) - new Date(a.resolved_at))[0] ?? null
}

export const isTrackingStage = (stage) => OPEN_STAGES.includes(stage)
