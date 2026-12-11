import assert from 'node:assert/strict'
import test from 'node:test'
import { canNavigateToCenter, centerAvailabilityKey, centerLoad, hasPin, isConfirmedCenter } from '../src/lib/centers.js'
import {
  NEARBY_ARRIVAL_M,
  SEARCH_RADII_M,
  centerSuitability,
  findEvacuationRoute,
  findReachableCenter,
  nearestCenters,
  progressiveSearchRings,
  travelTimesToCenters,
} from '../src/lib/evacuation.js'
import { assessRoute, avoidAreas, hazardZones } from '../src/lib/hazards.js'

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
  const origin = [14.848, 120.99]
  const nearest = makeCenter('nearest', { latitude: 14.851 })
  const next = makeCenter('next', { latitude: 14.856, occupancy_updated_at: null })
  const asked = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = JSON.parse(options.body)
    asked.push(request.locations.map((point) => [point.lat, point.lon]))
    const [, end] = request.locations
    if (end.lat === nearest.latitude) return Response.json({ error_code: 442, error: 'No path could be found' }, { status: 400 })
    return Response.json({ trip: { legs: [{ shape: encodeShape([origin, [end.lat, end.lon]]), maneuvers: [] }], summary: { time: 300, length: 1.2 } } })
  })
  const found = await findReachableCenter({ origin, centers: [next, nearest], zones: [], needs: {} })
  assert.equal(found.center.id, 'next')
  assert.deepEqual(asked, [[origin, [nearest.latitude, nearest.longitude]], [origin, [next.latitude, next.longitude]]])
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

test('progressive proximity search expands rings in order (100 m → 10 km) and stops once a nearby center is found', async (t) => {
  const origin = [14.82, 120.96]
  // ~80 m, ~350 m, ~2.2 km, ~7 km, ~14 km north of origin (1 deg lat ≈ 111.2 km)
  const at80m = makeCenter('c-80m', { latitude: 14.82072, longitude: 120.96 })
  const at350m = makeCenter('c-350m', { latitude: 14.82315, longitude: 120.96 })
  const at2200m = makeCenter('c-2200m', { latitude: 14.8398, longitude: 120.96 })
  const at7000m = makeCenter('c-7000m', { latitude: 14.883, longitude: 120.96 })
  const at14000m = makeCenter('c-14000m', { latitude: 14.946, longitude: 120.96 })

  const { rings, outOfRange } = progressiveSearchRings(origin, [at14000m, at7000m, at2200m, at350m, at80m])
  assert.deepEqual(rings.map((r) => r.radiusM), SEARCH_RADII_M)
  assert.deepEqual(rings.find((r) => r.radiusM === 100).candidates.map((c) => c.id), ['c-80m'])
  assert.deepEqual(rings.find((r) => r.radiusM === 500).candidates.map((c) => c.id), ['c-350m'])
  assert.deepEqual(rings.find((r) => r.radiusM === 5000).candidates.map((c) => c.id), ['c-2200m'])
  assert.deepEqual(rings.find((r) => r.radiusM === 10000).candidates.map((c) => c.id), ['c-7000m'])
  assert.deepEqual(outOfRange.map((c) => c.id), ['c-14000m'])

  // Stops at the 100 m ring when a center is reachable there (single routing call).
  const asked = []
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const request = JSON.parse(options.body)
    const [, end] = request.locations
    asked.push([end.lat, end.lon])
    return Response.json({ trip: { legs: [{ shape: encodeShape([origin, [end.lat, end.lon]]), maneuvers: [] }], summary: { time: 20, length: 0.08 } } })
  })
  const found = await findEvacuationRoute({ origin, centers: [at7000m, at2200m, at350m, at80m], zones: [] })
  assert.equal(found.status, 'found')
  assert.equal(found.center.id, 'c-80m')
  assert.equal(found.searchRadiusM, 100)
  assert.deepEqual(found.route.destination, [at80m.latitude, at80m.longitude])
  assert.equal(asked.length, 1)
})

test('user already within immediate proximity (<= 50 m) is recognized without distant routing', async (t) => {
  const origin = [14.82, 120.96]
  // ~25 m away
  const rightHere = makeCenter('right-here', { latitude: 14.82022, longitude: 120.96 })
  const farther = makeCenter('farther', { latitude: 14.83, longitude: 120.96 })
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Should not call routing API when already at center')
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

test('edge cases: 250-500 m pedestrian fallback, 1-5 km expansion, out-of-range (>10 km), invalid GPS, and routing API failure', async (t) => {
  const origin = [14.82, 120.96]

  // Invalid / unavailable GPS coordinates.
  const invalidGps = await findEvacuationRoute({ origin: null, centers: [makeCenter('a')], zones: [] })
  assert.equal(invalidGps.status, 'invalid-location')
  const zeroGps = await findEvacuationRoute({ origin: [0, 0], centers: [makeCenter('a')], zones: [] })
  assert.equal(zeroGps.status, 'invalid-location')

  // No confirmed center within max search radius (10 km) -> zero API calls + fallbackCenter.
  const veryFar = makeCenter('very-far', { latitude: 14.95, longitude: 120.96 })
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls += 1
    const request = JSON.parse(options.body)
    const [, end] = request.locations
    if (end.lat === 14.8218 && request.costing === 'auto') {
      return Response.json({ error_code: 171, error: 'No suitable edges near location' }, { status: 400 })
    }
    if (end.lat === 14.84) {
      return Response.json({ error: 'Service unavailable' }, { status: 503 })
    }
    return Response.json({ trip: { legs: [{ shape: encodeShape([origin, [end.lat, end.lon]]), maneuvers: [] }], summary: { time: 180, length: 0.25 } } })
  })

  const outOfRange = await findEvacuationRoute({ origin, centers: [veryFar], zones: [] })
  assert.equal(outOfRange.status, 'out-of-range')
  assert.equal(outOfRange.fallbackCenter.id, 'very-far')
  assert.equal(calls, 0)

  // Center at ~200 m where auto returns no-road (171) -> pedestrian fallback succeeds inside 250 m ring.
  const walkable = makeCenter('walkable', { latitude: 14.8218, longitude: 120.96 })
  const walkResult = await findEvacuationRoute({ origin, centers: [walkable], zones: [] })
  assert.equal(walkResult.status, 'found')
  assert.equal(walkResult.center.id, 'walkable')
  assert.equal(walkResult.mode, 'pedestrian')
  assert.equal(walkResult.searchRadiusM, 250)

  // Center at ~2.2 km where routing service fails (503) -> returns routing-error with nearest confirmed fallback.
  const failing = makeCenter('failing', { latitude: 14.84, longitude: 120.96 })
  const failResult = await findEvacuationRoute({ origin, centers: [failing], zones: [] })
  assert.equal(failResult.status, 'routing-error')
  assert.equal(failResult.fallbackCenter.id, 'failing')
  assert.equal(failResult.error.kind, 'service')
})

test('user location change aborts stale routing request and selects the new nearest center', async (t) => {
  const origin1 = [14.81, 120.96]
  const origin2 = [14.85, 120.98]
  const southCenter = makeCenter('south', { latitude: 14.812, longitude: 120.96 })
  const northCenter = makeCenter('north', { latitude: 14.852, longitude: 120.98 })

  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const request = JSON.parse(options.body)
    const [start, end] = request.locations
    return Response.json({ trip: { legs: [{ shape: encodeShape([[start.lat, start.lon], [end.lat, end.lon]]), maneuvers: [] }], summary: { time: 90, length: 0.25 } } })
  })

  // Aborted stale request never resolves with stale data.
  await assert.rejects(
    findEvacuationRoute({ origin: origin1, centers: [southCenter, northCenter], zones: [], signal: AbortSignal.abort() }),
    { kind: 'cancelled' },
  )

  // New location routes to the new closest center.
  const first = await findEvacuationRoute({ origin: origin1, centers: [northCenter, southCenter], zones: [] })
  assert.equal(first.center.id, 'south')
  const second = await findEvacuationRoute({ origin: origin2, centers: [southCenter, northCenter], zones: [] })
  assert.equal(second.center.id, 'north')
})

test('multiple nearby centers in the same ring and 1-5 km / 5-10 km progressive expansion', async (t) => {
  const origin = [14.82, 120.96]
  // Two centers inside the 250 m ring (~150 m and ~210 m) plus one at ~800 m.
  const closeBlocked = makeCenter('close-blocked', { latitude: 14.82135, longitude: 120.96 })
  const closeValid = makeCenter('close-valid', { latitude: 14.8219, longitude: 120.96 })
  const farther = makeCenter('farther-800m', { latitude: 14.8272, longitude: 120.96 })
  // Centers for 1-5 km (~3 km) and 5-10 km (~7.5 km) expansion tests.
  const at3km = makeCenter('at-3km', { latitude: 14.847, longitude: 120.96 })
  const at7500m = makeCenter('at-7500m', { latitude: 14.8875, longitude: 120.96 })

  const asked = []
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const request = JSON.parse(options.body)
    const [, end] = request.locations
    asked.push(end.lat)
    if (end.lat === closeBlocked.latitude) {
      return Response.json({ error_code: 442, error: 'No path could be found' }, { status: 400 })
    }
    return Response.json({ trip: { legs: [{ shape: encodeShape([origin, [end.lat, end.lon]]), maneuvers: [] }], summary: { time: 120, length: 0.3 } } })
  })

  // Picks second center inside the 250 m ring without expanding to the 800 m center.
  const multi = await findEvacuationRoute({ origin, centers: [farther, closeValid, closeBlocked], zones: [] })
  assert.equal(multi.status, 'found')
  assert.equal(multi.center.id, 'close-valid')
  assert.equal(multi.searchRadiusM, 250)
  assert.deepEqual(asked, [closeBlocked.latitude, closeValid.latitude])

  // Expands progressively to 5 km ring when nearest center is ~3 km away (DB order reversed).
  const midRange = await findEvacuationRoute({ origin, centers: [at7500m, at3km], zones: [] })
  assert.equal(midRange.status, 'found')
  assert.equal(midRange.center.id, 'at-3km')
  assert.equal(midRange.searchRadiusM, 5000)

  // Expands all the way to 10 km ring when user is outside all smaller radii (~7.5 km).
  const outerRing = await findEvacuationRoute({ origin, centers: [at7500m], zones: [] })
  assert.equal(outerRing.status, 'found')
  assert.equal(outerRing.center.id, 'at-7500m')
  assert.equal(outerRing.searchRadiusM, 10000)
})
