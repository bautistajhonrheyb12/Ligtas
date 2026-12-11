// "Find an evacuation center": the open center nearest to the person (by the
// straight-line distance between their coordinates and the center's pin) that
// has a road route avoiding verified closures and high-risk zones. If the
// nearest one cannot be reached safely, the next nearest is tried.
import { centerLoad, hasPin } from './centers.js'
import { assessRoute, avoidAreas, containsPoint } from './hazards.js'
import { distanceM } from './navigation.js'
import { requestRoutes, requestTravelTimes } from './routing.js'

// At most this many centers are checked by road, nearest first; each check is
// one request to the route planner.
const MAX_CANDIDATES = 8

// Whether a center may be recommended: 0 (yes), 1 (yes, after the 0s) or null
// (no). Closed, full or unpinned centers are left out, and so is one whose
// recorded headcount leaves too little room for the household. A capacity or
// headcount nobody has recorded does not rule a center out: the route screen
// says it is not known. With wheelchair access needed, centers recorded as
// accessible come first and ones recorded as having limited access are left out.
export function centerSuitability(center, { householdSize = 1, needsAccessible = false } = {}) {
  if (!center.is_open || !hasPin(center)) return null
  const load = centerLoad(center)
  if (load.availability === 'full') return null
  if (load.occupancyRecorded && load.spaceHigh != null && load.spaceHigh < householdSize) return null
  if (!needsAccessible) return 0
  if (center.accessibility_status === 'limited') return null
  return center.accessibility_status === 'wheelchair_accessible' ? 0 : 1
}

// The centers that may be recommended, nearest first (accessible ones first
// when that is needed), leaving out any inside a closure or high-risk zone.
// Each has distanceM: metres in a straight line from origin.
export function nearestCenters(origin, centers, zones = [], needs = {}) {
  return centers
    .map((center) => ({ center, tier: centerSuitability(center, needs) }))
    .filter(({ center, tier }) => tier != null
      && !zones.some((zone) => zone.kind !== 'caution' && containsPoint(zone, [center.latitude, center.longitude])))
    .map(({ center, tier }) => ({ ...center, tier, distanceM: distanceM(origin, [center.latitude, center.longitude]) }))
    .sort((a, b) => a.tier - b.tier || a.distanceM - b.distanceM)
}

// Road travel times to the nearest centers, for the directory (not needed to
// choose one). Map of center id → { distanceM, timeS } or null.
export async function travelTimesToCenters({ origin, centers, zones, mode = 'auto', needs, signal }) {
  const candidates = nearestCenters(origin, centers, zones, needs).slice(0, 12)
  if (!candidates.length) return new Map()
  // Only zones around the person are left out, so they can always leave; a
  // hazard around a center makes that center unreachable.
  const areas = avoidAreas(zones, origin, origin)
  const times = await requestTravelTimes({ origin, targets: candidates.map((center) => [center.latitude, center.longitude]), mode, avoid: areas.polygons, signal })
  return new Map(candidates.map((center, index) => [center.id, times[index]]))
}

// The nearest center with a safe road route: { center, route } (route has
// distanceM and timeS by road), or null when none of the nearest has one.
// Route planner problems other than "no road route" are thrown, so the screen
// can say the planner could not be reached rather than "no center".
export async function findReachableCenter({ origin, centers, zones, needs, signal }) {
  for (const center of nearestCenters(origin, centers, zones, needs).slice(0, MAX_CANDIDATES)) {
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
