import assert from 'node:assert/strict'
import test from 'node:test'
import { canNavigateToCenter, centerAvailabilityKey, centerLoad, hasPin, isConfirmedCenter } from '../src/lib/centers.js'
import {
  NEARBY_ARRIVAL_M,
  SEARCH_RADII_M,
  centerSuitability,
  clearEvacuationCache,
  findEvacuationRoute,
  findReachableCenter,
  nearestCenters,
  progressiveSearchRings,
  travelTimesToCenters,
} from '../src/lib/evacuation.js'
import { assessRoute, avoidAreas, hazardZones } from '../src/lib/hazards.js'
import { routeProgress } from '../src/lib/navigation.js'

const now = Date.parse('2026-12-10T08:00:00.000Z')
const headcount = new Date(now).toISOString()
const makeCenter = (id, extra = {}) => ({
  id, latitude: 14.85, longitude: 120.99, is_open: true, location_status: 'confirmed',
  capacity_status: 'documented', capacity: 100, occupants: 20, occupancy_updated_at: headcount, ...extra,
})

test('center availability distinguishes documented, estimated, unknown, full and closed', () => {
  assert.equal(centerAvailabilityKey(makeCenter('open')), 'capOpen')
  assert.equal(centerAvailabilityKey(makeCenter('near', { occupants: 85 })), 'capNearFull')
  const full = makeCenter('full', { occupants: 115 })
  assert.equal(centerAvailabilityKey(full), 'capFull')
  assert.equal(centerLoad(full).spaceHigh, 0)
  assert.equal(canNavigateToCenter(full), false)
  assert.equal(canNavigateToCenter(makeCenter('closed', { is_open: false })), false)
  assert.equal(centerAvailabilityKey(makeCenter('unknown', { capacity: null, capacity_status: 'unverified' })), 'capUnknown')
  assert.equal(centerAvailabilityKey(makeCenter('no-headcount', { occupancy_updated_at: null })), 'capOccupancyUnknown')
  assert.equal(centerAvailabilityKey(makeCenter('estimated', { capacity_status: 'estimated', capacity_max: 125 })), 'capAvailableEstimated')
})

test('a zero-capacity center is full without a fullness percentage', () => {
  const load = centerLoad(makeCenter('zero-capacity', { capacity: 0, occupants: 0 }))
  assert.equal(load.availability, 'full')
  assert.equal(load.percent, null)
})

test('the nearest open center comes first; an unknown capacity or headcount does not rule it out', () => {
  const origin = [14.85, 120.99]
  const far = makeCenter('far', { latitude: 14.86 })
  const near = makeCenter('near', { latitude: 14.852, capacity: null, capacity_status: 'unverified', occupancy_updated_at: null })
  const middle = makeCenter('middle', { latitude: 14.855, occupancy_updated_at: null })
  const full = makeCenter('full', { latitude: 14.8505, occupants: 101 })
  const closed = makeCenter('closed', { latitude: 14.8501, is_open: false })
  const unpinned = makeCenter('unpinned', { latitude: null, longitude: null })
  // The database order is not the order of distance.
  const ranked = nearestCenters(origin, [far, full, closed, unpinned, middle, near])
  assert.deepEqual(ranked.map((center) => center.id), ['near', 'middle', 'far'])
  assert.ok(ranked[0].distanceM > 200 && ranked[0].distanceM < 245, String(ranked[0].distanceM))
  assert.equal(centerSuitability(unpinned), null)
  assert.equal(centerSuitability(closed), null)
  assert.equal(centerSuitability(full), null)
})

test('a recorded headcount with too little room, limited access and hazard zones leave a center out', () => {
  const origin = [14.85, 120.99]
  const far = makeCenter('far', { latitude: 14.86 })
  const tight = makeCenter('tight', { latitude: 14.8502, occupants: 98 })
  assert.deepEqual(nearestCenters(origin, [tight, far], [], { householdSize: 3 }).map((center) => center.id), ['far'])
  assert.deepEqual(nearestCenters(origin, [tight, far], [], { householdSize: 2 }).map((center) => center.id), ['tight', 'far'])
  // Wheelchair access needed: recorded accessible first, unknown next, limited never.
  const unknown = makeCenter('unknown', { latitude: 14.852 })
  const accessible = makeCenter('accessible', { latitude: 14.86, accessibility_status: 'wheelchair_accessible' })
  const limited = makeCenter('limited', { latitude: 14.851, accessibility_status: 'limited' })
  assert.deepEqual(nearestCenters(origin, [unknown, limited, accessible], [], { needsAccessible: true }).map((center) => center.id), ['accessible', 'unknown'])
  assert.deepEqual(nearestCenters(origin, [unknown, limited, accessible]).map((center) => center.id), ['limited', 'unknown', 'accessible'])
  // A center inside a closure is not offered; a caution area does not matter.
  const zone = { id: 'z', kind: 'closure', lat: 14.852, lng: 120.99, radiusM: 50 }
  assert.deepEqual(nearestCenters(origin, [unknown, far], [zone]).map((center) => center.id), ['far'])
  assert.deepEqual(nearestCenters(origin, [unknown, far], [{ ...zone, kind: 'caution' }]).map((center) => center.id), ['unknown', 'far'])
})

test('the route goes from the person to the nearest center; one with no road route is skipped for the next', async (t) => {
  clearEvacuationCache()
  const origin = [14.848, 120.99]
  const nearest = makeCenter('nearest', { latitude: 14.851 })
  const next = makeCenter('next', { latitude: 14.856, occupancy_updated_at: null })
  const matrixAsked = []
  const routeAsked = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = JSON.parse(options.body)
    if (url.endsWith('/sources_to_targets')) {
      matrixAsked.push(request.targets.map((pt) => [pt.lat, pt.lon]))
      return Response.json({
        sources_to_targets: [request.targets.map((pt) => (
          pt.lat === nearest.latitude ? { time: null, distance: null } : { time: 300, distance: 1.2 }
        ))],
      })
    }
    routeAsked.push(request.locations.map((point) => [point.lat, point.lon]))
    const [, end] = request.locations
    if (end.lat === nearest.latitude) return Response.json({ error_code: 442, error: 'No path could be found' }, { status: 400 })
    return Response.json({ trip: { legs: [{ shape: encodeShape([origin, [end.lat, end.lon]]), maneuvers: [] }], summary: { time: 300, length: 1.2 } } })
  })
  const found = await findReachableCenter({ origin, centers: [next, nearest], zones: [], needs: {} })
  assert.equal(found.center.id, 'next')
  assert.deepEqual(matrixAsked, [[[nearest.latitude, nearest.longitude], [next.latitude, next.longitude]]])
  assert.deepEqual(routeAsked, [[origin, [next.latitude, next.longitude]]])
  assert.equal(found.route.distanceM, 1200)
  assert.equal(found.route.timeS, 300)
})

test('only current public road hazards add blocking zones and public cells receive a buffer', () => {
  const active = { id: 'road', latitude: 14.849, longitude: 120.99, report_type: 'Blocked road', status: 'Verified', expires_at: new Date(now + 60000).toISOString() }
  const reports = [
    active, { ...active, id: 'flood', report_type: 'Flooding', generalized: true },
    { ...active, id: 'expired', expires_at: headcount }, { ...active, id: 'resolved', status: 'Resolved' },
    { ...active, id: 'pending', status: 'Pending' }, { ...active, id: 'rejected', status: 'Rejected' },
    { ...active, id: 'missing', longitude: null }, { ...active, id: 'private', report_type: 'SOS' },
  ]
  const zones = hazardZones({ reports, now })
  assert.deepEqual(zones.map((zone) => [zone.id, zone.kind]), [['report-road', 'closure'], ['report-flood', 'hazard'], ['report-pending', 'caution']])
  assert.ok(zones[1].radiusM >= 280)
  assert.equal(avoidAreas(zones, [14.845, 120.99], [14.854, 120.99]).polygons.length, 2)
})

test('route checks reject closures, hazardous destinations and hazard re-entry but allow outward evacuation', () => {
  const origin = [14.85, 120.99]
  const destination = [14.855, 120.99]
  const flood = { id: 'flood', kind: 'hazard', lat: origin[0], lng: origin[1], radiusM: 100 }
  const lineOut = [origin, [14.852, 120.99], destination]
  assert.equal(assessRoute({ coords: lineOut }, [flood], origin, destination).safe, true)
  assert.equal(assessRoute({ coords: [origin, lineOut[1], origin, destination] }, [flood], origin, destination).safe, false)
  assert.equal(assessRoute({ coords: lineOut }, [{ ...flood, kind: 'closure' }], origin, destination).safe, false)
  assert.equal(assessRoute({ coords: lineOut }, [{ ...flood, lat: destination[0] }], origin, destination).safe, false)
})

function encodeShape(coords) {
  const previous = [0, 0]
  let shape = ''
  coords.forEach((point) => point.forEach((degrees, axis) => {
    const value = Math.round(degrees * 1e6)
    const delta = value - previous[axis]
    previous[axis] = value
    let bits = delta < 0 ? ~(delta << 1) : delta << 1
    while (bits >= 32) {
      shape += String.fromCharCode((bits & 31 | 32) + 63)
      bits >>= 5
    }
    shape += String.fromCharCode(bits + 63)
  }))
  return shape
}

test('a route service response crossing a known hazard cannot become a recommendation', async (t) => {
  const center = makeCenter('reachable', { latitude: 14.856 })
  const full = makeCenter('full', { occupants: 100 })
  const origin = [14.848, 120.99]
  const coords = [origin, [center.latitude, center.longitude]]
  const zones = [{ id: 'closure', kind: 'closure', lat: 14.852, lng: 120.99, radiusM: 60 }]
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = JSON.parse(options.body)
    assert.equal(request.exclude_polygons.length, 1)
    if (url.endsWith('/sources_to_targets')) {
      assert.equal(request.targets.length, 1)
      return Response.json({ sources_to_targets: [[{ time: 120, distance: 1 }]] })
    }
    return Response.json({ trip: { legs: [{ shape: encodeShape(coords), maneuvers: [] }], summary: { time: 120, length: 1 } } })
  })
  const input = { origin, centers: [center, full], zones }
  const travelTimes = await travelTimesToCenters(input)
  assert.deepEqual([...travelTimes.keys()], [center.id])
  assert.equal(await findReachableCenter(input), null)
})

test('invalid, missing and unconfirmed evacuation center coordinates are excluded', () => {
  const origin = [14.82, 120.96]
  const valid = makeCenter('valid', { latitude: 14.821, longitude: 120.96 })
  const unconfirmed = makeCenter('unconfirmed', { latitude: 14.8202, longitude: 120.96, location_status: 'unconfirmed' })
  const unknown = makeCenter('unknown', { latitude: 14.8201, longitude: 120.96, location_status: 'unknown' })
  const missing = makeCenter('missing', { latitude: null, longitude: null })
  const outOfRange = makeCenter('bad-lat', { latitude: 95, longitude: 120.96 })
  const zeroZero = makeCenter('zero', { latitude: 0, longitude: 0 })
  const nanCoord = makeCenter('nan', { latitude: Number.NaN, longitude: 120.96 })

  assert.equal(hasPin(valid), true)
  assert.equal(isConfirmedCenter(valid), true)
  assert.equal(isConfirmedCenter(unconfirmed), false)
  assert.equal(canNavigateToCenter(unconfirmed), false)
  assert.equal(hasPin(outOfRange), false)
  assert.equal(hasPin(zeroZero), false)
  assert.equal(hasPin(nanCoord), false)

  const ranked = nearestCenters(origin, [unconfirmed, unknown, missing, outOfRange, zeroZero, nanCoord, valid])
  assert.deepEqual(ranked.map((center) => center.id), ['valid'])
})

test('progressive proximity search expands rings in order (100 m → 10 km) and stops early when no farther center can beat road distance', async (t) => {
  clearEvacuationCache()
  const origin = [14.82, 120.96]
  // ~80 m, ~350 m, ~2.2 km, ~7 km, ~14 km north of origin
  const at80m = makeCenter('c-80m', { latitude: 14.82072, longitude: 120.96 })
  const at350m = makeCenter('c-350m', { latitude: 14.82315, longitude: 120.96 })
  const at2200m = makeCenter('c-2200m', { latitude: 14.8398, longitude: 120.96 })
  const at7000m = makeCenter('c-7000m', { latitude: 14.883, longitude: 120.96 })
  const at14000m = makeCenter('c-14000m', { latitude: 14.946, longitude: 120.96 })

  const { rings, outOfRange } = progressiveSearchRings(origin, [at14000m, at7000m, at2200m, at350m, at80m])
  assert.deepEqual(rings.map((r) => r.radiusM), SEARCH_RADII_M)
  assert.deepEqual(rings.find((r) => r.radiusM === 100).candidates.map((c) => c.id), ['c-80m'])
  assert.deepEqual(rings.find((r) => r.radiusM === 500).candidates.map((c) => c.id), ['c-350m'])
  assert.deepEqual(rings.find((r) => r.radiusM === 3000).candidates.map((c) => c.id), ['c-2200m'])
  assert.deepEqual(rings.find((r) => r.radiusM === 10000).candidates.map((c) => c.id), ['c-7000m'])
  assert.deepEqual(outOfRange.map((c) => c.id), ['c-14000m'])

  // 80 m straight-line with 95 m road route: next unchecked center is 350 m away (>= 95 m),
  // so progressive scanning stops at 100 m without querying farther rings.
  const matrixCalls = []
  const routeCalls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = JSON.parse(options.body)
    if (url.endsWith('/sources_to_targets')) {
      matrixCalls.push(request.targets.length)
      return Response.json({ sources_to_targets: [request.targets.map(() => ({ time: 20, distance: 0.095 }))] })
    }
    const [, end] = request.locations
    routeCalls.push([end.lat, end.lon])
    return Response.json({ trip: { legs: [{ shape: encodeShape([origin, [end.lat, end.lon]]), maneuvers: [] }], summary: { time: 20, length: 0.095 } } })
  })
  const found = await findEvacuationRoute({ origin, centers: [at7000m, at2200m, at350m, at80m], zones: [] })
  assert.equal(found.status, 'found')
  assert.equal(found.center.id, 'c-80m')
  assert.equal(found.searchRadiusM, 100)
  assert.deepEqual(found.route.destination, [at80m.latitude, at80m.longitude])
  assert.deepEqual(matrixCalls, [1])
  assert.equal(routeCalls.length, 1)
})

test('user already beside an evacuation center (<= 50 m) is recognized without routing API calls', async (t) => {
  clearEvacuationCache()
  const origin = [14.82, 120.96]
  const rightHere = makeCenter('right-here', { latitude: 14.82022, longitude: 120.96 })
  const farther = makeCenter('farther', { latitude: 14.83, longitude: 120.96 })
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Should not call routing API when already beside center')
  })
  const result = await findEvacuationRoute({ origin, centers: [farther, rightHere], zones: [] })
  assert.equal(result.status, 'nearby')
  assert.equal(result.alreadyNearby, true)
  assert.equal(result.center.id, 'right-here')
  assert.ok(result.center.distanceM <= NEARBY_ARRIVAL_M)
  assert.equal(result.searchRadiusM, 100)
  assert.deepEqual(result.route.coords, [origin, [rightHere.latitude, rightHere.longitude]])
  assert.equal(fetchMock.mock.callCount(), 0)
})

test('road-based selection beats straight-line detour (e.g. Catmon shorter road route vs Caybanban 7.7 km detour)', async (t) => {
  clearEvacuationCache()
  // User situated ~1.1 km straight-line from Caybanban (1.5 km ring), ~2.3 km from Catmon (3 km ring),
  // and ~3.3 km from Bulac (5 km ring).
  const origin = [14.814, 121.002]
  const caybanban = makeCenter('caybanban', { name: 'Caybanban Covered Court', latitude: 14.817121, longitude: 120.992232 })
  const catmon = makeCenter('catmon', { name: 'Catmon Multi-Purpose Covered Court (Central)', latitude: 14.833955, longitude: 121.007751 })
  const bulac = makeCenter('bulac', { name: 'Bulac Covered Court', latitude: 14.838420, longitude: 121.018908 })

  // Case A: Caybanban is geographically closer (~1.6 km) but requires a 7.7 km (33 min) road detour,
  // while Catmon (~2.3 km straight-line) is 2.8 km (8 min) by road.
  const roadByLat = new Map([
    [caybanban.latitude, { distance: 7.7, time: 1980 }],
    [catmon.latitude, { distance: 2.8, time: 480 }],
    [bulac.latitude, { distance: 4.5, time: 720 }],
  ])
  const matrixWaves = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = JSON.parse(options.body)
    if (url.endsWith('/sources_to_targets')) {
      matrixWaves.push(request.targets.map((pt) => pt.lat))
      return Response.json({
        sources_to_targets: [request.targets.map((pt) => roadByLat.get(pt.lat) ?? { time: null, distance: null })],
      })
    }
    const [, end] = request.locations
    const info = roadByLat.get(end.lat)
    return Response.json({
      trip: { legs: [{ shape: encodeShape([origin, [end.lat, end.lon]]), maneuvers: [] }], summary: { length: info.distance, time: info.time } },
    })
  })

  const chosen = await findEvacuationRoute({ origin, centers: [caybanban, bulac, catmon], zones: [] })
  assert.equal(chosen.status, 'found')
  assert.equal(chosen.center.id, 'catmon')
  assert.equal(chosen.route.distanceM, 2800)
  assert.equal(chosen.route.timeS, 480)
  // Because the first non-empty ring is beyond 250 m (1.5 km), Wave 1 batches progressive
  // rings into one single Valhalla matrix request so Catmon beats Caybanban immediately.
  assert.equal(matrixWaves.length, 1)
  assert.deepEqual(matrixWaves[0], [caybanban.latitude, catmon.latitude, bulac.latitude])
  assert.equal(chosen.roadMetrics.get('catmon').distanceM, 2800)
  assert.equal(chosen.roadMetrics.get('caybanban').distanceM, 7700)

  // Case B: No hardcoding — if Caybanban actually has the shorter road route (1.9 km vs Catmon 2.8 km),
  // Caybanban wins without needing to expand past it if farther centers cannot beat 1.9 km.
  clearEvacuationCache()
  roadByLat.set(caybanban.latitude, { distance: 1.9, time: 300 })
  const reverse = await findEvacuationRoute({ origin, centers: [catmon, caybanban], zones: [] })
  assert.equal(reverse.status, 'found')
  assert.equal(reverse.center.id, 'caybanban')
  assert.equal(reverse.route.distanceM, 1900)
})

test('close center (<= 250 m) with a long road detour expands to Wave 2 and picks shorter road center', async (t) => {
  clearEvacuationCache()
  const origin = [14.82, 120.96]
  // ~200 m straight-line, but separated by a river/barrier requiring a 4.5 km road detour
  const closeDetour = makeCenter('close-detour', { latitude: 14.8218, longitude: 120.96 })
  // ~900 m straight-line, direct road 1.1 km
  const direct = makeCenter('direct', { latitude: 14.8281, longitude: 120.96 })
  const matrixWaves = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = JSON.parse(options.body)
    if (url.endsWith('/sources_to_targets')) {
      matrixWaves.push(request.targets.map((pt) => pt.lat))
      return Response.json({
        sources_to_targets: [request.targets.map((pt) => (
          pt.lat === closeDetour.latitude ? { distance: 4.5, time: 900 } : { distance: 1.1, time: 180 }
        ))],
      })
    }
    const [, end] = request.locations
    const summary = end.lat === closeDetour.latitude ? { length: 4.5, time: 900 } : { length: 1.1, time: 180 }
    return Response.json({ trip: { legs: [{ shape: encodeShape([origin, [end.lat, end.lon]]), maneuvers: [] }], summary } })
  })
  const res = await findEvacuationRoute({ origin, centers: [direct, closeDetour], zones: [] })
  assert.equal(res.status, 'found')
  assert.equal(res.center.id, 'direct')
  assert.equal(res.route.distanceM, 1100)
  assert.deepEqual(matrixWaves, [[closeDetour.latitude], [direct.latitude]])
})

test('driving vs walking modes select different accessible evacuation centers', async (t) => {
  clearEvacuationCache()
  const origin = [14.82, 120.96]
  // Footpath-only center at ~200 m (unreachable by car, 220 m walking)
  const walkOnly = makeCenter('walk-only', { latitude: 14.8218, longitude: 120.96 })
  // Road-accessible center at ~600 m (850 m driving, 900 m walking)
  const drivable = makeCenter('drivable', { latitude: 14.8254, longitude: 120.96 })

  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = JSON.parse(options.body)
    const isWalk = request.costing === 'pedestrian'
    const lookup = (lat) => {
      if (lat === walkOnly.latitude) return isWalk ? { distance: 0.22, time: 180 } : null
      return isWalk ? { distance: 0.9, time: 720 } : { distance: 0.85, time: 150 }
    }
    if (url.endsWith('/sources_to_targets')) {
      return Response.json({
        sources_to_targets: [request.targets.map((pt) => lookup(pt.lat) ?? { time: null, distance: null })],
      })
    }
    const [, end] = request.locations
    const info = lookup(end.lat)
    if (!info) return Response.json({ error_code: 442, error: 'No path' }, { status: 400 })
    return Response.json({ trip: { legs: [{ shape: encodeShape([origin, [end.lat, end.lon]]), maneuvers: [] }], summary: { length: info.distance, time: info.time } } })
  })

  const byCar = await findEvacuationRoute({ origin, centers: [walkOnly, drivable], zones: [], mode: 'auto' })
  assert.equal(byCar.status, 'found')
  assert.equal(byCar.center.id, 'drivable')
  assert.equal(byCar.mode, 'auto')
  assert.equal(byCar.roadMetrics.get('walk-only'), null)

  const onFoot = await findEvacuationRoute({ origin, centers: [walkOnly, drivable], zones: [], mode: 'pedestrian' })
  assert.equal(onFoot.status, 'found')
  assert.equal(onFoot.center.id, 'walk-only')
  assert.equal(onFoot.mode, 'pedestrian')
})

test('hazards affecting the shortest route cause fallback to a safer alternative and similar road distances break ties by travel time', async (t) => {
  clearEvacuationCache()
  const origin = [14.82, 120.96]
  const hazardBlocked = makeCenter('blocked-road', { latitude: 14.824, longitude: 120.96 })
  const slowSafe = makeCenter('slow-safe', { latitude: 14.825, longitude: 120.96 })
  const fastSafe = makeCenter('fast-safe', { latitude: 14.8252, longitude: 120.96 })
  // Closure directly along the straight line to blocked-road (at 14.822).
  const zones = [{ id: 'c1', kind: 'closure', lat: 14.822, lng: 120.96, radiusM: 60 }]

  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = JSON.parse(options.body)
    if (url.endsWith('/sources_to_targets')) {
      return Response.json({
        sources_to_targets: [request.targets.map((pt) => {
          if (pt.lat === hazardBlocked.latitude) return { distance: 0.5, time: 60 }
          if (pt.lat === slowSafe.latitude) return { distance: 1.0, time: 300 }
          return { distance: 1.01, time: 180 }
        })],
      })
    }
    const [, end] = request.locations
    if (end.lat === hazardBlocked.latitude) {
      // Crosses closure at 14.822 -> assessRoute must reject it as unsafe!
      return Response.json({ trip: { legs: [{ shape: encodeShape([origin, [14.822, 120.96], [end.lat, end.lon]]), maneuvers: [] }], summary: { distance: 0.5, length: 0.5, time: 60 } } })
    }
    // Safe detour around the closure to the east (120.97).
    const summary = end.lat === slowSafe.latitude ? { length: 1.0, time: 300 } : { length: 1.01, time: 180 }
    return Response.json({ trip: { legs: [{ shape: encodeShape([origin, [14.822, 120.97], [end.lat, end.lon]]), maneuvers: [] }], summary } })
  })

  const result = await findEvacuationRoute({ origin, centers: [hazardBlocked, slowSafe, fastSafe], zones })
  assert.equal(result.status, 'found')
  // blocked-road rejected for crossing closure; slow-safe (1000 m, 300 s) vs fast-safe (1010 m, 180 s)
  // are within the 25 m tie band so faster travel time wins!
  assert.equal(result.center.id, 'fast-safe')
})

test('edge cases: invalid GPS, out-of-range (>10 km), routing API error fallback, aborting stale requests, and route caching', async (t) => {
  clearEvacuationCache()
  const origin = [14.82, 120.96]

  // Invalid / unavailable GPS coordinates -> 0 calls.
  assert.equal((await findEvacuationRoute({ origin: null, centers: [makeCenter('a')], zones: [] })).status, 'invalid-location')
  assert.equal((await findEvacuationRoute({ origin: [0, 0], centers: [makeCenter('a')], zones: [] })).status, 'invalid-location')

  // No confirmed center within max 10 km radius -> out-of-range, 0 calls.
  const veryFar = makeCenter('very-far', { latitude: 14.95, longitude: 120.96 })
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls += 1
    const request = JSON.parse(options.body)
    if (url.endsWith('/sources_to_targets')) {
      const firstLat = request.targets[0]?.lat
      if (firstLat === 14.84) return Response.json({ error: 'Too many requests' }, { status: 429 })
      return Response.json({ sources_to_targets: [request.targets.map(() => ({ distance: 0.3, time: 90 }))] })
    }
    const [start, end] = request.locations
    return Response.json({ trip: { legs: [{ shape: encodeShape([[start.lat, start.lon], [end.lat, end.lon]]), maneuvers: [] }], summary: { time: 90, length: 0.3 } } })
  })

  const outOfRange = await findEvacuationRoute({ origin, centers: [veryFar], zones: [] })
  assert.equal(outOfRange.status, 'out-of-range')
  assert.equal(outOfRange.fallbackCenter.id, 'very-far')
  assert.equal(calls, 0)

  // Routing API busy (429) -> routing-error with nearest confirmed fallback.
  const busyCenter = makeCenter('busy', { latitude: 14.84, longitude: 120.96 })
  const busyRes = await findEvacuationRoute({ origin, centers: [busyCenter], zones: [] })
  assert.equal(busyRes.status, 'routing-error')
  assert.equal(busyRes.fallbackCenter.id, 'busy')
  assert.equal(busyRes.error.kind, 'busy')

  // Aborted stale request rejects cleanly without returning stale data.
  const nearbyCenter = makeCenter('near', { latitude: 14.822, longitude: 120.96 })
  await assert.rejects(
    findEvacuationRoute({ origin, centers: [nearbyCenter], zones: [], signal: AbortSignal.abort() }),
    { kind: 'cancelled' },
  )

  // Caching: repeated call from same/tiny-jitter origin (< 25 m) reuses cached result (0 new calls);
  // moving significantly (>= 30 m) bypasses cache and issues fresh routing calls.
  calls = 0
  const first = await findEvacuationRoute({ origin, centers: [nearbyCenter], zones: [] })
  assert.equal(first.status, 'found')
  const callsAfterFirst = calls
  assert.ok(callsAfterFirst > 0)

  const cached = await findEvacuationRoute({ origin: [14.82005, 120.96], centers: [nearbyCenter], zones: [] })
  assert.equal(cached.center.id, 'near')
  assert.equal(calls, callsAfterFirst)

  const moved = await findEvacuationRoute({ origin: [14.8205, 120.96], centers: [nearbyCenter], zones: [] })
  assert.equal(moved.status, 'found')
  assert.ok(calls > callsAfterFirst)
})

test('Phase 4 remediation (AUD-04, AUD-15, AUD-23, AUD-26): nearby progress, generalized closure exit, polygon dedup & cache keys', async (t) => {
  clearEvacuationCache()
  const origin = [14.85, 120.99]

  // AUD-04: routeProgress never crashes on empty maneuvers and nearby routes include a valid arrive step.
  const emptyProgress = routeProgress({ coords: [origin, [14.8503, 120.99]], cumulative: [0, 33], maneuvers: [], timeS: 28 }, 10)
  assert.equal(emptyProgress.current.type, 4)
  assert.equal(emptyProgress.next, null)
  assert.ok(emptyProgress.remainingM > 20 && emptyProgress.remainingTimeS > 0)

  const nearbyCenter = makeCenter('nearby-40m', { latitude: 14.85036, longitude: 120.99 })
  const nearbyRes = await findEvacuationRoute({ origin, centers: [nearbyCenter], zones: [] })
  assert.equal(nearbyRes.status, 'nearby')
  assert.ok(nearbyRes.route.maneuvers.length >= 1)
  const nearbyHud = routeProgress(nearbyRes.route, 0)
  assert.equal(nearbyHud.current.instruction, 'Proceed to the evacuation center')

  // AUD-15: Generalized 195m road closure allows outward exit while non-generalized exact closure still blocks.
  const genZones = hazardZones({
    reports: [{ id: 'gen-cls', latitude: origin[0], longitude: origin[1], report_type: 'Blocked road', status: 'Verified', generalized: true, expires_at: new Date(now + 60000).toISOString() }],
    now,
  })
  assert.equal(genZones[0].generalized, true)
  const exitCoords = [origin, [14.855, 120.99]]
  assert.equal(assessRoute({ coords: exitCoords }, genZones, origin, [14.855, 120.99]).safe, true)
  assert.equal(assessRoute({ coords: [origin, [14.855, 120.99], origin, [14.856, 120.99]] }, genZones, origin, [14.856, 120.99]).safe, false)

  // AUD-23: Avoid duplicate/contained polygons so overlapping hazard pins do not exhaust polygon budget.
  const overlapping = [
    { id: 'big', kind: 'hazard', lat: 14.855, lng: 120.99, radiusM: 300 },
    { id: 'dup1', kind: 'hazard', lat: 14.85505, lng: 120.99, radiusM: 120 },
    { id: 'dup2', kind: 'hazard', lat: 14.85495, lng: 120.99005, radiusM: 150 },
    { id: 'corridor', kind: 'hazard', lat: 14.862, lng: 120.99, radiusM: 120 },
  ]
  const avoided = avoidAreas(overlapping, origin, [14.87, 120.99])
  assert.deepEqual(avoided.used.map((z) => z.id), ['big', 'corridor'])

  // AUD-26: cacheSignature busts when caution zones change or center occupancy changes.
  clearEvacuationCache()
  let fetchCalls = 0
  const centerA = makeCenter('cache-a', { latitude: 14.854, longitude: 120.99, occupants: 20, occupancy_version: 1 })
  t.mock.method(globalThis, 'fetch', async () => {
    fetchCalls += 1
    return Response.json({
      sources_to_targets: [[{ time: 180, distance: 0.6 }]],
      trip: { legs: [{ shape: encodeShape([origin, [centerA.latitude, centerA.longitude]]), maneuvers: [] }], summary: { time: 180, length: 0.6 } },
    })
  })
  await findEvacuationRoute({ origin, centers: [centerA], zones: [] })
  const calls1 = fetchCalls
  await findEvacuationRoute({ origin, centers: [centerA], zones: [{ id: 'c1', kind: 'caution', lat: 14.852, lng: 120.99, radiusM: 60 }] })
  const calls2 = fetchCalls
  assert.ok(calls2 > calls1)
  await findEvacuationRoute({ origin, centers: [{ ...centerA, occupants: 45, occupancy_version: 2 }], zones: [{ id: 'c1', kind: 'caution', lat: 14.852, lng: 120.99, radiusM: 60 }] })
  assert.ok(fetchCalls > calls2)
})
