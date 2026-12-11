// "Find an evacuation center": progressively searches outward from the person's
// GPS location (100 m → 250 m → 500 m → 1 km → 2 km → 5 km → 10 km) over
// confirmed open evacuation centers already loaded in memory, sorted by actual
// Haversine distance (nearest first), and plans a road route avoiding verified
// closures and high-risk zones.
import { centerLoad, isConfirmedCenter } from './centers.js'
import { assessRoute, avoidAreas, containsPoint } from './hazards.js'
import { cumulativeDistances, distanceM } from './navigation.js'
import { requestRoutes, requestTravelTimes } from './routing.js'

// Progressive proximity search radii in metres (smallest first).
export const SEARCH_RADII_M = [100, 250, 500, 1000, 2000, 5000, 10000]
// Within this distance of a confirmed center, the user is already at/right by
// the facility rather than needing a distant driving route.
export const NEARBY_ARRIVAL_M = 50
// Within this distance, if auto routing reports no drivable road directly at
// the facility pin (Valhalla error 171), try pedestrian routing before skipping.
const PEDESTRIAN_FALLBACK_M = 250
// At most this many centers are checked against the route planner per search.
const MAX_CANDIDATES = 8

export function isValidPoint(point) {
  return Array.isArray(point) && point.length >= 2
    && Number.isFinite(point[0]) && Number.isFinite(point[1])
    && point[0] >= -90 && point[0] <= 90 && point[1] >= -180 && point[1] <= 180
    && !(point[0] === 0 && point[1] === 0)
}

// Whether a confirmed center may be recommended: 0 (yes), 1 (yes, after the 0s)
// or null (no). Closed, full, unconfirmed or invalidly pinned centers are left
// out, and so is one whose recorded headcount leaves too little room for the
// household. A capacity or headcount nobody has recorded does not rule a center
// out: the route screen says it is not known. With wheelchair access needed,
// centers recorded as accessible come first and limited-access ones are left out.
export function centerSuitability(center, { householdSize = 1, needsAccessible = false } = {}) {
  if (!center?.is_open || !isConfirmedCenter(center)) return null
  const load = centerLoad(center)
  if (load.availability === 'full') return null
  if (load.occupancyRecorded && load.spaceHigh != null && load.spaceHigh < householdSize) return null
  if (!needsAccessible) return 0
  if (center.accessibility_status === 'limited') return null
  return center.accessibility_status === 'wheelchair_accessible' ? 0 : 1
}

// Confirmed open centers that may be recommended, nearest first by Haversine
// distance (accessible ones first when needed), leaving out any inside a
// verified closure or high-risk hazard zone. Each has distanceM in metres.
export function nearestCenters(origin, centers, zones = [], needs = {}) {
  if (!isValidPoint(origin) || !Array.isArray(centers)) return []
  const maxRadiusM = Number.isFinite(needs.maxRadiusM) ? needs.maxRadiusM : Infinity
  return centers
    .map((center) => ({ center, tier: centerSuitability(center, needs) }))
    .filter(({ center, tier }) => tier != null
      && !zones.some((zone) => zone.kind !== 'caution' && containsPoint(zone, [Number(center.latitude), Number(center.longitude)])))
    .map(({ center, tier }) => {
      const latitude = Number(center.latitude)
      const longitude = Number(center.longitude)
      return { ...center, latitude, longitude, tier, distanceM: distanceM(origin, [latitude, longitude]) }
    })
    .filter((center) => center.distanceM <= maxRadiusM)
    .sort((a, b) => a.tier - b.tier || a.distanceM - b.distanceM)
}

// Groups all eligible confirmed centers in memory into progressive proximity
// rings (e.g. 100 m, 250 m, 500 m, 1 km, 2 km, 5 km, 10 km) without extra DB
// queries. Within each ring, centers stay sorted nearest-first.
export function progressiveSearchRings(origin, centers, zones = [], needs = {}, radii = SEARCH_RADII_M) {
  const orderedRadii = [...radii].filter((r) => Number.isFinite(r) && r > 0).sort((a, b) => a - b)
  const maxRadiusM = orderedRadii[orderedRadii.length - 1] ?? Infinity
  const all = nearestCenters(origin, centers, zones, { ...needs, maxRadiusM: Infinity })
  const rings = orderedRadii.map((radiusM) => ({ radiusM, candidates: [] }))
  const candidates = []
  const outOfRange = []

  for (const center of all) {
    if (center.distanceM > maxRadiusM) {
      outOfRange.push(center)
      continue
    }
    candidates.push(center)
    const ring = rings.find((item) => center.distanceM <= item.radiusM)
    if (ring) ring.candidates.push(center)
  }

  // Keep ring candidates sorted nearest-first (and by accessibility tier if active).
  for (const ring of rings) {
    ring.candidates.sort((a, b) => a.tier - b.tier || a.distanceM - b.distanceM)
  }
  return { rings, candidates, outOfRange, maxRadiusM }
}

function buildNearbyRoute(origin, destination, straightM, zones) {
  const coords = straightM > 0.5 ? [origin, destination] : [origin, destination]
  const base = {
    coords,
    cumulative: cumulativeDistances(coords),
    maneuvers: [],
    distanceM: straightM,
    timeS: Math.max(1, Math.round(straightM / 1.2)),
    via: null,
    nearby: true,
    destination,
  }
  return assessRoute(base, zones, origin, destination)
}

function pickSafestRoute(routes, zones, origin, destination) {
  return routes
    .map((item) => ({ ...assessRoute(item, zones, origin, destination), destination }))
    .filter((item) => item.safe)
    .sort((a, b) => a.cautions.length - b.cautions.length || a.distanceM - b.distanceM || a.timeS - b.timeS)[0] ?? null
}

// Road travel times to the nearest confirmed centers, for the directory (not
// needed to choose one). Map of center id → { distanceM, timeS } or null.
export async function travelTimesToCenters({ origin, centers, zones = [], mode = 'auto', needs = {}, signal }) {
  const candidates = nearestCenters(origin, centers, zones, needs).slice(0, 12)
  if (!candidates.length) return new Map()
  // Only zones around the person are left out, so they can always leave; a
  // hazard around a center makes that center unreachable.
  const areas = avoidAreas(zones, origin, origin)
  const times = await requestTravelTimes({ origin, targets: candidates.map((center) => [center.latitude, center.longitude]), mode, avoid: areas.polygons, signal })
  return new Map(candidates.map((center, index) => [center.id, times[index]]))
}

// Progressive proximity search + route generation for automatic and manual
// evacuation routing. Always checks the smallest radius ring first and stops
// expanding as soon as a valid nearby center is found.
export async function findEvacuationRoute({ origin, centers, zones = [], needs = {}, radii = SEARCH_RADII_M, signal }) {
  if (!isValidPoint(origin)) {
    return { status: 'invalid-location', center: null, route: null, fallbackCenter: null, searchRadiusM: null, alreadyNearby: false, mode: null, error: null }
  }

  const { rings, candidates, outOfRange, maxRadiusM } = progressiveSearchRings(origin, centers, zones, needs, radii)
  if (!candidates.length && !outOfRange.length) {
    return { status: 'no-centers', center: null, route: null, fallbackCenter: null, searchRadiusM: null, alreadyNearby: false, mode: null, error: null }
  }
  if (!candidates.length) {
    return { status: 'out-of-range', center: null, route: null, fallbackCenter: outOfRange[0], searchRadiusM: maxRadiusM, alreadyNearby: false, mode: null, error: null }
  }

  // When wheelchair access is required, tier-0 (accessible) centers should still
  // win over tier-1 (unknown accessibility) within the search, while preserving
  // progressive radius expansion for each tier.
  const tiers = needs?.needsAccessible ? [0, 1] : [0]
  let checkedApiCount = 0
  let lastRadiusM = null

  for (const tier of tiers) {
    for (const ring of rings) {
      const ringCandidates = ring.candidates.filter((center) => center.tier === tier)
      if (!ringCandidates.length) continue
      lastRadiusM = ring.radiusM

      for (const center of ringCandidates) {
        if (signal?.aborted) {
          const abortErr = new Error('Cancelled.')
          abortErr.kind = 'cancelled'
          throw abortErr
        }

        const destination = [center.latitude, center.longitude]

        // User is already right at / within immediate proximity of this center.
        if (center.distanceM <= NEARBY_ARRIVAL_M) {
          const nearbyRoute = buildNearbyRoute(origin, destination, center.distanceM, zones)
          if (nearbyRoute.safe) {
            return {
              status: 'nearby',
              center,
              route: nearbyRoute,
              fallbackCenter: center,
              searchRadiusM: ring.radiusM,
              alreadyNearby: true,
              mode: 'pedestrian',
              error: null,
            }
          }
        }

        if (checkedApiCount >= MAX_CANDIDATES) break
        checkedApiCount += 1

        const { polygons } = avoidAreas(zones, origin, destination)
        let mode = 'auto'
        while (mode) {
          try {
            const routes = await requestRoutes({ origin, destination, mode, avoid: polygons, alternatives: 1, signal })
            const route = pickSafestRoute(routes, zones, origin, destination)
            if (route) {
              return {
                status: 'found',
                center,
                route,
                fallbackCenter: center,
                searchRadiusM: ring.radiusM,
                alreadyNearby: false,
                mode,
                error: null,
              }
            }
            mode = null
          } catch (error) {
            if (error?.kind === 'cancelled' || signal?.aborted) throw error
            if (error?.kind === 'no-road' && mode === 'auto' && center.distanceM <= PEDESTRIAN_FALLBACK_M) {
              mode = 'pedestrian'
              continue
            }
            if (['no-route', 'no-road'].includes(error?.kind)) {
              mode = null
              continue
            }
            return {
              status: 'routing-error',
              center: null,
              route: null,
              fallbackCenter: candidates[0],
              searchRadiusM: ring.radiusM,
              alreadyNearby: false,
              mode: null,
              error,
            }
          }
        }
      }
      if (checkedApiCount >= MAX_CANDIDATES) break
    }
    if (checkedApiCount >= MAX_CANDIDATES) break
  }

  return {
    status: 'no-safe-route',
    center: null,
    route: null,
    fallbackCenter: candidates[0],
    searchRadiusM: lastRadiusM ?? maxRadiusM,
    alreadyNearby: false,
    mode: null,
    error: null,
  }
}

// The nearest confirmed center with a safe road route: { center, route,
// searchRadiusM, alreadyNearby, mode }, or null when none within range has one.
// Route planner problems other than "no road route" are thrown, so the screen
// can say the planner could not be reached rather than "no center".
export async function findReachableCenter(options) {
  const result = await findEvacuationRoute(options)
  if (result.status === 'routing-error') throw result.error
  if (result.status === 'found' || result.status === 'nearby') {
    return {
      center: result.center,
      route: result.route,
      searchRadiusM: result.searchRadiusM,
      alreadyNearby: result.alreadyNearby,
      mode: result.mode,
    }
  }
  return null
}
