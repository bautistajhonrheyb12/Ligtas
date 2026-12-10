// Finds the evacuation centers a person can reach soonest by road, avoiding
// verified closures and high-risk zones. A center that can only be reached
// through a hazard (or that sits inside one) gets no travel time.
import { centerLoad, hasPin } from './centers.js'
import { assessRoute, avoidAreas, containsPoint } from './hazards.js'
import { distanceM } from './navigation.js'
import { requestRoutes, requestTravelTimes } from './routing.js'

// Straight-line nearest candidates are checked by road; more would add little.
const MAX_CANDIDATES = 12

// Use documented headcounts first and use the low end of an estimated range.
// Unknown capacity, unknown headcount and unknown accessibility when required
// remain visible in the directory but do not qualify for a recommendation.
export function centerSuitability(center, { householdSize = 1, needsAccessible = false } = {}) {
  if (!center.is_open || !hasPin(center)) return null
  if (needsAccessible && center.accessibility_status !== 'wheelchair_accessible') return null
  const load = centerLoad(center)
  if (!load.occupancyRecorded || load.spaceLow == null || load.spaceLow < householdSize) return null
  return load.status === 'documented' ? 0 : 1
}

export async function travelTimesToCenters({ origin, centers, zones, mode = 'auto', needs, signal }) {
  const candidates = centers
    .filter((center) => centerSuitability(center, needs) != null)
    .filter((center) => !zones.some((zone) => zone.kind !== 'caution' && containsPoint(zone, [center.latitude, center.longitude])))
    .sort((a, b) => centerSuitability(a, needs) - centerSuitability(b, needs)
      || distanceM(origin, [a.latitude, a.longitude]) - distanceM(origin, [b.latitude, b.longitude]))
    .slice(0, MAX_CANDIDATES)
  if (!candidates.length) return new Map()
  // Only zones around the person are left out, so they can always leave; a
  // hazard around a center makes that center unreachable.
  const areas = avoidAreas(zones, origin, origin)
  const times = await requestTravelTimes({ origin, targets: candidates.map((center) => [center.latitude, center.longitude]), mode, avoid: areas.polygons, signal })
  return new Map(candidates.map((center, index) => [center.id, times[index]]))
}

export function rankReachableCenters(centers, travelTimes, needs) {
  return centers.filter((center) => centerSuitability(center, needs) != null && Number.isFinite(travelTimes.get(center.id)?.timeS))
    .sort((a, b) => centerSuitability(a, needs) - centerSuitability(b, needs)
      || travelTimes.get(a.id).timeS - travelTimes.get(b.id).timeS)
}

// The matrix orders candidates but contains no route geometry. Check the
// actual line against every current zone before recommending a destination.
export async function findReachableCenter({ origin, centers, zones, travelTimes, needs, signal }) {
  for (const center of rankReachableCenters(centers, travelTimes, needs)) {
    const destination = [center.latitude, center.longitude]
    const { polygons } = avoidAreas(zones, origin, destination)
    try {
      const routes = await requestRoutes({ origin, destination, avoid: polygons, alternatives: 1, signal })
      const route = routes.map((item) => assessRoute(item, zones, origin, destination)).find((item) => item.safe)
      if (route) return { center, route }
    } catch (error) {
      if (!['no-route', 'no-road'].includes(error.kind)) throw error
    }
  }
  return null
}
