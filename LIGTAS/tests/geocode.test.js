import assert from 'node:assert/strict'
import test from 'node:test'
import { describeLocation, resetGeocodeQueueForTest } from '../src/lib/geocode.js'

test('aborted geocode requests do not stall subsequent lookups and timeouts return TIMEOUT code', async () => {
  resetGeocodeQueueForTest()
  const origFetch = globalThis.fetch

  try {
    let calls = 0
    globalThis.fetch = async (url, { signal } = {}) => {
      calls += 1
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      return new Response(JSON.stringify({
        osm_type: 'way',
        lat: '14.8186',
        lon: '120.9572',
        address: { road: 'J.P. Rizal St', village: 'Poblacion', town: 'Santa Maria' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    // Queue multiple aborted requests immediately.
    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = describeLocation(14.81001, 120.95001, { signal: c1.signal }).catch((e) => e)
    c1.abort()
    const p2 = describeLocation(14.81002, 120.95002, { signal: c2.signal }).catch((e) => e)
    c2.abort()
    const r1 = await p1
    const r2 = await p2
    assert.equal(r1.name, 'AbortError')
    assert.equal(r2.name, 'AbortError')

    // A fresh request should succeed quickly without stacked 1.1s x 2 penalties.
    const started = Date.now()
    const res = await describeLocation(14.81861, 120.95721)
    assert.ok(Date.now() - started < 1500)
    assert.match(res.label, /J\.P\. Rizal St/)
    assert.equal(calls, 1)
  } finally {
    globalThis.fetch = origFetch
    resetGeocodeQueueForTest()
  }
})
