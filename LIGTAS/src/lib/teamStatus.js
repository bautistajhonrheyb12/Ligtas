// A rescue team's status, for admins (Teams page):
//   responding  on scene, or the rescue has started, on one of its calls
//   en_route    on the way to a call
//   assigned    has taken a call, not yet on the way
//   unavailable set itself unavailable (and has no call)
//   offline     no sign of its app for 15 minutes (and no call)
//   available   app open, no call
// A call always wins: a team on a call is never shown Offline or Unavailable.
// "Sign of the app": rescuer_status.seen_at (the app says "still here" every
// few minutes while open) or a position it shared.

export const OFFLINE_AFTER_MS = 15 * 60 * 1000
export const TEAM_STATUSES = ['available', 'assigned', 'en_route', 'responding', 'unavailable', 'offline']

export function teamStatus({ availability = null, seenAt = null, lastPositionAt = null, activeCalls = [], now = Date.now() }) {
  const stages = activeCalls.map((call) => call.response_stage)
  if (stages.some((stage) => stage === 'On scene' || stage === 'In progress')) return 'responding'
  if (stages.includes('En route')) return 'en_route'
  if (activeCalls.length) return 'assigned'
  if (availability === 'Unavailable') return 'unavailable'
  const lastSign = Math.max(seenAt ? new Date(seenAt).getTime() : 0, lastPositionAt ? new Date(lastPositionAt).getTime() : 0)
  if (!lastSign || now - lastSign > OFFLINE_AFTER_MS) return 'offline'
  return 'available'
}
