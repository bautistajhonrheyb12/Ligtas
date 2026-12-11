import assert from 'node:assert/strict'
import test from 'node:test'
import { canNavigateToCenter, centerAvailabilityKey, centerLoad } from '../src/lib/centers.js'
import { centerSuitability, findReachableCenter, nearestCenters, travelTimesToCenters } from '../src/lib/evacuation.js'
import { assessRoute, avoidAreas, hazardZones } from '../src/lib/hazards.js'

const now = Date.parse('2026-12-10T08:00:00.000Z')
const headcount = new Date(now).toISOString()
const makeCenter = (id, extra = {}) => ({
  id, latitude: 14.85, longitude: 120.99, is_open: true, capacity_status: 'documented',
  capacity: 100, occupants: 20, occupancy_updated_at: headcount, ...extra,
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
