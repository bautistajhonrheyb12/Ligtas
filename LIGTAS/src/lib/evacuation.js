// "Find an evacuation center": progressively scans confirmed open evacuation
// centers outward from the person's GPS coordinates (100 m → 250 m → 500 m →
// 750 m → 1 km → 1.5 km → 2 km → 3 km → 5 km → 10 km), evaluates actual road
// accessibility and road-network distance via Valhalla (`sources_to_targets`
// matrix + full `/route` verification avoiding verified closures and high-risk
// zones), and selects the truly nearest accessible center by road distance.
import { centerLoad, isConfirmedCenter } from './centers.js'
import { assessRoute, avoidAreas, containsPoint } from './hazards.js'
import { cumulativeDistances, distanceM } from './navigation.js'
import { requestRoutes, requestTravelTimes } from './routing.js'

// Progressive geographical scanning thresholds in metres (smallest first).
// Straight-line distance filters candidates into rings; actual road-network
// distance determines the winning accessible destination.
export const SEARCH_RADII_M = [100, 250, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000]
// Within this distance of a confirmed center, the user is already right beside
// the facility rather than needing a distant driving route.
export const NEARBY_ARRIVAL_M = 50
// Maximum targets included in one Valhalla `sources_to_targets` matrix wave.
const MAX_MATRIX_TARGETS = 12
// Maximum full `/route` verification calls per search to stay polite to Valhalla.
const MAX_ROUTE_VERIFICATIONS = 8
// Short in-memory cache to avoid duplicate routing calls while stationary.
const CACHE_TTL_MS = 60000
const CACHE_ORIGIN_TOLERANCE_M = 25
const CACHE_MAX_ENTRIES = 16
const routeCache = new Map()

export function clearEvacuationCache() {
  routeCache.clear()
}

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

// Confirmed open centers that may be recommended, nearest first by straight-line
// Haversine distance (accessible ones first when needed), leaving out any inside
// a verified closure or high-risk hazard zone. Each has distanceM in metres.
// Used as the initial geographical filter before road-network comparison.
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

// Groups all eligible confirmed centers in memory into progressive geographical
// rings (100 m → 10 km) without extra DB queries. Within each ring, centers stay
// sorted nearest-first by Haversine distance.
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

  for (const ring of rings) {
    ring.candidates.sort((a, b) => a.tier - b.tier || a.distanceM - b.distanceM)
  }
  return { rings, candidates, outOfRange, maxRadiusM }
}

function buildNearbyRoute(origin, destination, straightM, zones) {
  const coords = [origin, destination]
  const timeS = Math.max(1, Math.round(straightM / 1.2))
  const base = {
    coords,
    cumulative: cumulativeDistances(coords),
    maneuvers: [{
      type: 4,
      instruction: 'Proceed to the evacuation center',
      verbal: 'Proceed to the evacuation center.',
      streets: [],
      beginIndex: 0,
      timeS,
    }],
    distanceM: straightM,
    timeS,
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

// Compares two verified safe route candidates by actual road distance first.
// When road distances are effectively tied (within 25 m), prefers fewer caution
// zones, then shorter travel time, then shorter straight-line distance.
function isBetterVerifiedCandidate(next, current) {
  if (!current) return true
  const diffM = next.route.distanceM - current.route.distanceM
  if (Math.abs(diffM) > 25) return diffM < 0
  if (next.route.cautions.length !== current.route.cautions.length) {
    return next.route.cautions.length < current.route.cautions.length
  }
  if (next.route.timeS !== current.route.timeS) return next.route.timeS < current.route.timeS
  return next.center.distanceM < current.center.distanceM
}

function cacheSignature({ mode, candidates, zones, needs, radii }) {
  const centerSig = candidates
    .map((c) => `${c.id}:${c.latitude},${c.longitude}:${c.tier}:${c.occupants ?? 0}:${c.occupancy_version ?? 0}:${c.status ?? ''}`)
    .join('|')
  const zoneSig = zones
    .map((z) => `${z.id}:${z.kind}:${z.lat},${z.lng}:${z.radiusM}:${z.generalized ? 1 : 0}`)
    .sort()
    .join('|')
  return `${mode}#${needs?.householdSize ?? 1}:${needs?.needsAccessible ? 1 : 0}#${radii.join(',')}#${centerSig}#${zoneSig}`
}

function readCachedRoute(sig, origin) {
  const entry = routeCache.get(sig)
  if (!entry) return null
  if (Date.now() - entry.at > CACHE_TTL_MS || distanceM(entry.origin, origin) >= CACHE_ORIGIN_TOLERANCE_M) {
    routeCache.delete(sig)
    return null
  }
  return entry.result
}

function writeCachedRoute(sig, origin, result) {
  if (routeCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = routeCache.keys().next().value
    if (oldestKey !== undefined) routeCache.delete(oldestKey)
  }
  routeCache.set(sig, { origin, at: Date.now(), result })
}

// Road travel times to the nearest confirmed centers, for the directory (not
// needed to choose one). Map of center id → { distanceM, timeS } or null.
export async function travelTimesToCenters({ origin, centers, zones = [], mode = 'auto', needs = {}, signal }) {
  const candidates = nearestCenters(origin, centers, zones, needs).slice(0, MAX_MATRIX_TARGETS)
  if (!candidates.length) return new Map()
  // Only zones around the person are left out, so they can always leave; a
  // hazard around a center makes that center unreachable.
  const areas = avoidAreas(zones, origin, origin)
  const times = await requestTravelTimes({ origin, targets: candidates.map((center) => [center.latitude, center.longitude]), mode, avoid: areas.polygons, signal })
  return new Map(candidates.map((center, index) => [center.id, times[index]]))
}

// Progressive geographical radius scanning + road-network accessibility
// comparison via Valhalla (`sources_to_targets` matrix + full `/route` hazard
// verification).
//
// Because road_distance(C) >= straight_line_distance(C) always holds:
// - Expanding rings stops as soon as the next ring's straight-line floor is
//   >= our shortest verified safe road distance (no farther center can beat it).
// - When a geographically nearby center requires a long detour (e.g. 7.7 km) or
//   has no usable connecting road, scanning continues into wider rings and
//   compares their actual road distances so a more accessible center wins.
export async function findEvacuationRoute({
  origin,
  centers,
  zones = [],
  mode = 'auto',
  needs = {},
  radii = SEARCH_RADII_M,
  signal,
  useCache = true,
}) {
  const travelMode = mode === 'pedestrian' ? 'pedestrian' : 'auto'
  const emptyMetrics = new Map()
  if (!isValidPoint(origin)) {
    return { status: 'invalid-location', center: null, route: null, fallbackCenter: null, searchRadiusM: null, alreadyNearby: false, mode: null, roadMetrics: emptyMetrics, error: null }
  }

  const { rings, candidates, outOfRange, maxRadiusM } = progressiveSearchRings(origin, centers, zones, needs, radii)
  if (!candidates.length && !outOfRange.length) {
    return { status: 'no-centers', center: null, route: null, fallbackCenter: null, searchRadiusM: null, alreadyNearby: false, mode: null, roadMetrics: emptyMetrics, error: null }
  }
  if (!candidates.length) {
    return { status: 'out-of-range', center: null, route: null, fallbackCenter: outOfRange[0], searchRadiusM: maxRadiusM, alreadyNearby: false, mode: null, roadMetrics: emptyMetrics, error: null }
  }

  const sig = useCache ? cacheSignature({ mode: travelMode, candidates, zones, needs, radii: rings.map((r) => r.radiusM) }) : null
  if (sig) {
    const cached = readCachedRoute(sig, origin)
    if (cached) return cached
  }

  const roadMetrics = new Map()
  const matrixAvoid = avoidAreas(zones, origin, origin).polygons
  // When wheelchair access is required, tier-0 (accessible) centers are checked
  // before tier-1 (unknown accessibility), keeping progressive scanning per tier.
  const tiers = needs?.needsAccessible ? [0, 1] : [0]

  for (const tier of tiers) {
    const tierRings = rings.map((ring) => ({
      radiusM: ring.radiusM,
      candidates: ring.candidates.filter((center) => center.tier === tier),
    }))
    if (!tierRings.some((ring) => ring.candidates.length > 0)) continue

    // Immediate proximity check (<= 50 m) inside the initial ring before any
    // network calls, ensuring the short path itself is hazard-free.
    for (const center of tierRings[0]?.candidates ?? []) {
      if (center.distanceM > NEARBY_ARRIVAL_M) break
      const destination = [center.latitude, center.longitude]
      const nearbyRoute = buildNearbyRoute(origin, destination, center.distanceM, zones)
      if (nearbyRoute.safe) {
        roadMetrics.set(center.id, { distanceM: nearbyRoute.distanceM, timeS: nearbyRoute.timeS })
        const result = {
          status: 'nearby',
          center,
          route: nearbyRoute,
          fallbackCenter: center,
          searchRadiusM: tierRings[0].radiusM,
          alreadyNearby: true,
          mode: travelMode,
          roadMetrics,
          error: null,
        }
        if (sig) writeCachedRoute(sig, origin, result)
        return result
      }
    }

    const scannedIds = new Set()
    const preVerifiedRoutes = new Map()
    const pending = [] // { center, matrix: { distanceM, timeS }, ringRadiusM }
    let ringIndex = 0
    let maxScannedRadiusM = null
    let bestVerified = null
    let routeChecks = 0

    const nextUncheckedCandidate = () => {
      while (ringIndex < tierRings.length) {
        const found = tierRings[ringIndex].candidates.find((c) => !scannedIds.has(c.id))
        if (found) return found
        ringIndex += 1
      }
      return null
    }

    const collectWaveBatch = (upperBoundM) => {
      const batch = []
      let idx = ringIndex
      while (idx < tierRings.length && batch.length < MAX_MATRIX_TARGETS) {
        const ring = tierRings[idx]
        for (const center of ring.candidates) {
          if (scannedIds.has(center.id)) continue
          if (center.distanceM >= upperBoundM) return batch
          batch.push({ center, ringRadiusM: ring.radiusM })
          if (batch.length >= MAX_MATRIX_TARGETS) return batch
        }
        // On Wave 1, if a candidate was already found very close (<= 250 m),
        // stop after that ring so close local centers avoid querying distant
        // rings. Beyond 250 m, batch progressive rings up to MAX_MATRIX_TARGETS
        // into one Valhalla matrix call so road detours are compared immediately
        // without waiting on extra rate-limited round trips.
        if (!Number.isFinite(upperBoundM) && batch.length > 0 && ring.radiusM <= 250) break
        idx += 1
      }
      return batch
    }

    while (true) {
      if (signal?.aborted) {
        const abortErr = new Error('Cancelled.')
        abortErr.kind = 'cancelled'
        throw abortErr
      }

      const nextUnchecked = nextUncheckedCandidate()
      pending.sort((a, b) => a.matrix.distanceM - b.matrix.distanceM
        || a.matrix.timeS - b.matrix.timeS
        || a.center.distanceM - b.center.distanceM)

      const bestVerifiedM = bestVerified ? bestVerified.route.distanceM : Infinity
      const bestPendingM = pending.length ? pending[0].matrix.distanceM : Infinity
      const currentBoundM = Math.min(bestVerifiedM, bestPendingM)

      // 1. Expand progressive radius wave whenever unchecked rings could still
      //    contain a center with a shorter actual road route than currentBoundM.
      if (nextUnchecked && nextUnchecked.distanceM < currentBoundM && routeChecks < MAX_ROUTE_VERIFICATIONS) {
        const batch = collectWaveBatch(currentBoundM)
        if (!batch.length) break

        let matrixCells = null
        try {
          matrixCells = await requestTravelTimes({
            origin,
            targets: batch.map(({ center }) => [center.latitude, center.longitude]),
            mode: travelMode,
            avoid: matrixAvoid,
            signal,
          })
        } catch (error) {
          if (error?.kind === 'cancelled' || signal?.aborted) throw error
          if (['offline', 'busy'].includes(error?.kind)) {
            return {
              status: 'routing-error',
              center: null,
              route: null,
              fallbackCenter: bestVerified?.center ?? candidates[0],
              searchRadiusM: maxScannedRadiusM,
              alreadyNearby: false,
              mode: null,
              roadMetrics,
              error,
            }
          }
          // Matrix endpoint unavailable/rejected for this batch: fall back to
          // direct `/route` checks for these candidates below.
          matrixCells = null
        }

        if (matrixCells) {
          batch.forEach(({ center, ringRadiusM }, idx) => {
            scannedIds.add(center.id)
            maxScannedRadiusM = Math.max(maxScannedRadiusM ?? 0, ringRadiusM)
            const cell = matrixCells[idx]
            roadMetrics.set(center.id, cell)
            if (cell) pending.push({ center, matrix: cell, ringRadiusM })
          })
        } else {
          // Direct `/route` fallback when matrix cannot evaluate this batch.
          // Only mark centers as scanned once actually checked so budget-capped
          // trailing batch entries do not inflate maxScannedRadiusM.
          for (const { center, ringRadiusM } of batch) {
            if (routeChecks >= MAX_ROUTE_VERIFICATIONS) break
            scannedIds.add(center.id)
            maxScannedRadiusM = Math.max(maxScannedRadiusM ?? 0, ringRadiusM)
            routeChecks += 1
            const destination = [center.latitude, center.longitude]
            const { polygons } = avoidAreas(zones, origin, destination)
            try {
              const routes = await requestRoutes({ origin, destination, mode: travelMode, avoid: polygons, alternatives: 1, signal })
              const route = pickSafestRoute(routes, zones, origin, destination)
              if (route) {
                const metric = { distanceM: route.distanceM, timeS: route.timeS }
                roadMetrics.set(center.id, metric)
                preVerifiedRoutes.set(center.id, route)
                pending.push({ center, matrix: metric, ringRadiusM })
              } else {
                roadMetrics.set(center.id, null)
              }
            } catch (error) {
              if (error?.kind === 'cancelled' || signal?.aborted) throw error
              if (['no-route', 'no-road'].includes(error?.kind)) {
                roadMetrics.set(center.id, null)
                continue
              }
              return {
                status: 'routing-error',
                center: null,
                route: null,
                fallbackCenter: bestVerified?.center ?? candidates[0],
                searchRadiusM: maxScannedRadiusM,
                alreadyNearby: false,
                mode: null,
                roadMetrics,
                error,
              }
            }
          }
        }
        continue
      }

      // 2. Verify the best road-distance candidate in `pending` with a full
      //    hazard-checked `/route` call, stopping once no pending candidate can
      //    beat `bestVerified`.
      const next = pending.shift()
      if (!next) break
      if (bestVerified && next.matrix.distanceM > bestVerified.route.distanceM + 25) {
        pending.length = 0
        break
      }

      const { center, ringRadiusM } = next
      const destination = [center.latitude, center.longitude]
      let verifiedRoute = preVerifiedRoutes.get(center.id) ?? null

      if (!verifiedRoute) {
        if (routeChecks >= MAX_ROUTE_VERIFICATIONS) {
          if (bestVerified) break
          break
        }
        routeChecks += 1
        const { polygons } = avoidAreas(zones, origin, destination)
        try {
          const routes = await requestRoutes({ origin, destination, mode: travelMode, avoid: polygons, alternatives: 1, signal })
          verifiedRoute = pickSafestRoute(routes, zones, origin, destination)
        } catch (error) {
          if (error?.kind === 'cancelled' || signal?.aborted) throw error
          if (['no-route', 'no-road'].includes(error?.kind)) {
            roadMetrics.set(center.id, null)
            continue
          }
          return {
            status: 'routing-error',
            center: null,
            route: null,
            fallbackCenter: bestVerified?.center ?? candidates[0],
            searchRadiusM: maxScannedRadiusM ?? ringRadiusM,
            alreadyNearby: false,
            mode: null,
            roadMetrics,
            error,
          }
        }
      }

      if (!verifiedRoute) {
        // Matrix thought a road existed, but full hazard assessment rejected it.
        roadMetrics.set(center.id, null)
        continue
      }

      roadMetrics.set(center.id, { distanceM: verifiedRoute.distanceM, timeS: verifiedRoute.timeS })
      const candidateResult = {
        center,
        route: verifiedRoute,
        searchRadiusM: maxScannedRadiusM ?? ringRadiusM,
        mode: travelMode,
      }
      if (isBetterVerifiedCandidate(candidateResult, bestVerified)) {
        bestVerified = candidateResult
      }
    }

    if (bestVerified) {
      const result = {
        status: 'found',
        center: bestVerified.center,
        route: bestVerified.route,
        fallbackCenter: bestVerified.center,
        searchRadiusM: bestVerified.searchRadiusM,
        alreadyNearby: false,
        mode: bestVerified.mode,
        roadMetrics,
        error: null,
      }
      if (sig) writeCachedRoute(sig, origin, result)
      return result
    }
  }

  return {
    status: 'no-safe-route',
    center: null,
    route: null,
    fallbackCenter: candidates[0],
    searchRadiusM: maxRadiusM,
    alreadyNearby: false,
    mode: null,
    roadMetrics,
    error: null,
  }
}

// The nearest confirmed center with a safe road route: { center, route,
// searchRadiusM, alreadyNearby, mode, roadMetrics }, or null when none within
// range has one. Route planner problems other than "no road route" are thrown,
// so the screen can say the planner could not be reached rather than "no center".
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
      roadMetrics: result.roadMetrics,
    }
  }
  return null
}
