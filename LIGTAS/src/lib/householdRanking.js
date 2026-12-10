// The automatic priority rescue list for administrators: one entry per
// household (the database groups members by account, so a household is never
// listed twice), in the order the rescue calls already use, with hazard
// exposure added. No points or weights: each rule only decides between
// households that are equal on every rule before it.
//
//   1. An open call first, by its urgency (Critical, Urgent, Normal), the same
//      first rule as the rescuers' call list (lib/rescue.js byUrgency).
//   2. A household whose latest evacuation help ended as Evacuated or Safe
//      goes after the rest: it has been reached, so it should not hold a
//      place above households that have not.
//   3. An administrator's adjustment (raised, automatic, lowered), always
//      recorded with a reason.
//   4. Hazard exposure: the home pin inside a hazard area on the map (official
//      danger zone or a hazard report), then a barangay named in a current
//      alert. Alerts for the whole town apply to everyone and do not reorder.
//   5. More priority people first (declared by the household, verified or
//      not: an unverified person is never left out or ranked lower).
//   6. Then the name, so the order is stable.
import { distanceM } from './navigation.js'
import { barangayKey } from './barangays.js'

const CALL_RANK = { Critical: 0, Urgent: 1, Normal: 2 }
const LEVEL_RANK = { raised: 0, normal: 1, lowered: 2 }

// Which hazards reach this household: map areas at its home pin, and current
// alerts that name its barangay.
export function householdExposure(household, { zones = [], alerts = [] } = {}) {
  const areas = !Number.isFinite(household.home_latitude) || !Number.isFinite(household.home_longitude)
    ? []
    : zones.filter((zone) => zone.kind !== 'closure' && distanceM([zone.lat, zone.lng], [household.home_latitude, household.home_longitude]) <= zone.radiusM)
  const named = household.barangay
    ? alerts.filter((alert) => alert.barangays?.length && alert.barangays.some((name) => barangayKey(name) === barangayKey(household.barangay)))
    : []
  return { areas, alerts: named, level: areas.some((zone) => zone.kind === 'hazard') ? 2 : areas.length || named.length ? 1 : 0 }
}

// Operational classification based on recorded exposure and assistance needs.
// Open emergency calls keep their own priority and never serve as risk scores.
export function householdRisk(household, exposure) {
  const areas = exposure.areas.filter((zone) => zone.sourceKind !== 'unverifiedReport')
  const needs = household.priority_people > 0
  const located = Number.isFinite(household.home_latitude) && Number.isFinite(household.home_longitude)
  if (areas.some((area) => area.kind === 'hazard') && needs) return { level: 'high', reason: 'hazardAndNeeds' }
  if (areas.length || exposure.alerts.length) return { level: 'moderate', reason: needs ? 'exposureAndNeeds' : 'exposure' }
  if (needs) return { level: 'moderate', reason: 'assistance' }
  if (!located || !(household.people > 0)) return { level: 'unknown', reason: 'missingDetails' }
  return { level: 'low', reason: 'noRecordedFactors' }
}

// Whether the household's latest evacuation help ended with it reached.
export function householdReached(household) {
  const evacuation = household.evacuation
  return Boolean(evacuation?.closed_at && (evacuation.stage === 'evacuated' || evacuation.stage === 'safe'))
}

export function rankHouseholds(households, context = {}) {
  return households
    .map((household) => ({ ...household, exposure: householdExposure(household, context) }))
    .sort((a, b) => (a.open_call ? CALL_RANK[a.open_call.priority] ?? 2 : 3) - (b.open_call ? CALL_RANK[b.open_call.priority] ?? 2 : 3)
      || Number(householdReached(a)) - Number(householdReached(b))
      || (LEVEL_RANK[a.adjustment_level] ?? 1) - (LEVEL_RANK[b.adjustment_level] ?? 1)
      || b.exposure.level - a.exposure.level
      || (b.priority_people ?? 0) - (a.priority_people ?? 0)
      || (a.display_name ?? '').localeCompare(b.display_name ?? ''))
}
