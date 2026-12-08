// The automatic priority rescue list for administrators: one entry per
// household (the database groups members by account, so a household is never
// listed twice), in the order the rescue calls already use, with hazard
// exposure added. No points or weights: each rule only decides between
// households that are equal on every rule before it.
//
//   1. An open call first, by its urgency (Critical, Urgent, Normal), the same
//      first rule as the rescuers' call list (lib/rescue.js byUrgency).
//   2. An administrator's adjustment (raised, automatic, lowered), always
//      recorded with a reason.
//   3. Hazard exposure: the home pin inside a hazard area on the map (official
//      danger zone or a hazard report), then a barangay named in a current
//      alert. Alerts for the whole town apply to everyone and do not reorder.
//   4. More priority people first (declared by the household, verified or
//      not: an unverified person is never left out or ranked lower).
//   5. Then the name, so the order is stable.
import { distanceM } from './navigation.js'

const CALL_RANK = { Critical: 0, Urgent: 1, Normal: 2 }
const LEVEL_RANK = { raised: 0, normal: 1, lowered: 2 }

const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase()

// Which hazards reach this household: map areas at its home pin, and current
// alerts that name its barangay.
export function householdExposure(household, { zones = [], alerts = [] } = {}) {
  const areas = household.home_latitude == null
    ? []
    : zones.filter((zone) => zone.kind !== 'closure' && distanceM([zone.lat, zone.lng], [household.home_latitude, household.home_longitude]) <= zone.radiusM)
  const named = household.barangay
    ? alerts.filter((alert) => alert.barangays?.length && alert.barangays.some((name) => sameName(name, household.barangay)))
    : []
  return { areas, alerts: named, level: areas.some((zone) => zone.kind === 'hazard') ? 2 : areas.length || named.length ? 1 : 0 }
}

export function rankHouseholds(households, context = {}) {
  return households
    .map((household) => ({ ...household, exposure: householdExposure(household, context) }))
    .sort((a, b) => (a.open_call ? CALL_RANK[a.open_call.priority] ?? 2 : 3) - (b.open_call ? CALL_RANK[b.open_call.priority] ?? 2 : 3)
      || (LEVEL_RANK[a.adjustment_level] ?? 1) - (LEVEL_RANK[b.adjustment_level] ?? 1)
      || b.exposure.level - a.exposure.level
      || (b.priority_people ?? 0) - (a.priority_people ?? 0)
      || (a.display_name ?? '').localeCompare(b.display_name ?? ''))
}
