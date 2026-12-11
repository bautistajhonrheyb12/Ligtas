import assert from 'node:assert/strict'
import { test } from 'node:test'
import { requestNearbyRoads, requestRoutes } from '../src/lib/routing.js'

const origin = [14.85, 120.99]
const destination = [14.86, 120.99]

test('a cancelled road lookup makes no request', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  await assert.rejects(requestNearbyRoads({ latitude: origin[0], longitude: origin[1], signal: AbortSignal.abort() }), { kind: 'cancelled' })
  assert.equal(fetch.mock.callCount(), 0)
})

test('a cancelled route still aborts after response headers arrive', async (t) => {
  const controller = new AbortController()
  let startedReading
  const reading = new Promise((resolve) => { startedReading = resolve })
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => ({
    json: () => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      startedReading()
    }),
  }))
  const route = requestRoutes({ origin, destination, signal: controller.signal })
  await reading
  controller.abort()
  await assert.rejects(route, { kind: 'cancelled' })
})

test('a truncated shape from the planner is never returned as a route', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    trip: { legs: [{ shape: '???', maneuvers: [] }], summary: { length: 5, time: 300 } },
  }))
  await assert.rejects(requestRoutes({ origin, destination }), { kind: 'service' })
})
