import assert from 'node:assert/strict'
import { test } from 'node:test'
import { flushQueuedReports, getQueuedReports, queueReport } from '../src/lib/offlineQueue.js'

function mockStorage(t) {
  const entries = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
  } })
}

test('ordinary report retries reuse the original request ID and remove one queued entry after confirmation', async (t) => {
  mockStorage(t)
  const report = { reportType: 'Flooding', requestKey: crypto.randomUUID(), locationSource: 'gps' }
  queueReport(report, 'resident-a')
  queueReport(report, 'resident-a')
  assert.equal(getQueuedReports('resident-a').length, 1)
  assert.equal(getQueuedReports('resident-b').length, 0)

  const calls = []
  const submit = async ({ requestKey, locationSource }) => {
    calls.push([requestKey, locationSource])
    if (calls.length === 1) throw Object.assign(new Error('Gateway timeout'), { status: 504 })
  }
  const first = await flushQueuedReports(submit, 'resident-a')
  assert.equal(first.sent, 0)
  assert.deepEqual(first.failed, [])
  assert.equal(getQueuedReports('resident-a').length, 1)
  assert.equal((await flushQueuedReports(submit, 'resident-a')).sent, 1)
  assert.deepEqual(calls, [[report.requestKey, 'saved'], [report.requestKey, 'saved']])
  assert.deepEqual(getQueuedReports('resident-a'), [])
})

test('a legacy queued report with a timestamp gets a persistent request ID before delivery', async (t) => {
  mockStorage(t)
  localStorage.setItem('ligtas-report-queue', JSON.stringify([{
    ownerId: 'resident-a', reportType: 'Flooding', queuedAt: new Date().toISOString(),
  }]))
  let sentKey
  const submit = async ({ requestKey }) => {
    sentKey = requestKey
    throw new TypeError('Failed to fetch')
  }
  await flushQueuedReports(submit, 'resident-a')
  assert.match(sentKey, /^[\da-f-]{36}$/)
  assert.equal(getQueuedReports('resident-a')[0].requestKey, sentKey)
  assert.equal((await flushQueuedReports(async (report) => assert.equal(report.requestKey, sentKey), 'resident-a')).sent, 1)
})
