import { isNetworkError } from './connection.js'

const QUEUE_KEY = 'ligtas-report-queue'
const activeFlushes = new Map()
const confirmedLocally = new Set()
const hasUuid = (value) => /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value ?? '')

function readQueue() {
  const queue = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]')
  if (!Array.isArray(queue)) throw new Error('The local report queue could not be read.')
  return queue
}

function saveQueue(queue) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue))
}

const belongsTo = (ownerId) => (report) => Boolean(ownerId) && report.ownerId === ownerId
export const queuedReportId = (report) => report.queueId ?? report.queuedAt

export const QUEUE_STALE_MS = 2 * 60 * 60 * 1000
export const isStaleQueued = (report, now = Date.now()) => now - new Date(report.queuedAt).getTime() > QUEUE_STALE_MS
export const requiresQueuedReview = (report) => report.reportType === 'SOS' || Boolean(report.needsReview) || isStaleQueued(report)

export function getQueuedReports(ownerId) {
  try {
    return readQueue().filter(belongsTo(ownerId))
  } catch {
    return []
  }
}

export function queueReport(report, ownerId) {
  if (!ownerId) throw new Error('The local report queue needs a signed-in owner.')
  const { photoFile: _photo, victimName: _name, victimPhone: _phone, ...rest } = report
  const locationSource = rest.locationSource === 'gps' ? 'saved' : rest.locationSource
  const queue = readQueue()
  if (rest.requestKey && queue.some((item) => item.ownerId === ownerId && item.requestKey === rest.requestKey)) return
  const queueId = crypto.randomUUID()
  const requestKey = rest.requestKey ?? (rest.reportType === 'SOS' ? null : queueId)
  saveQueue([...queue, { ...rest, requestKey, locationSource, queueId, ownerId, queuedAt: new Date().toISOString() }])
}

export function reportRetryable(error) {
  return isNetworkError(error) || [429, 502, 503, 504].includes(error?.status) || error?.code === 'PT429' || /several reports|\d+ reports (in the last|waiting for review)|SOS limit|already have 3 open SOS/i.test(error?.message ?? '')
}

function updateQueuedReport(id, ownerId, next) {
  const queue = readQueue()
  const index = queue.findIndex((report) => queuedReportId(report) === id && belongsTo(ownerId)(report))
  if (index === -1) return
  if (next) queue[index] = next
  else queue.splice(index, 1)
  saveQueue(queue)
}

async function deliverQueuedReports(submit, ownerId, only) {
  const mine = readQueue().filter(belongsTo(ownerId))
  const result = { sent: 0, failed: [], held: 0, storageFailed: false }
  for (const report of mine) {
    const id = queuedReportId(report)
    const confirmationKey = ownerId + ':' + id
    if (only ? id !== only : requiresQueuedReview(report)) {
      if (!only && isStaleQueued(report)) result.held += 1
      continue
    }
    // The queue can change while a previous report is sending.
    if (!readQueue().some((item) => queuedReportId(item) === id && belongsTo(ownerId)(item))) continue
    if (!confirmedLocally.has(confirmationKey)) {
      const { queuedAt: _time, queueId: _id, ownerId: _owner, needsReview: _review, ...payload } = report
      if (payload.reportType !== 'SOS' && !payload.requestKey) {
        // Older reports used a UUID for the local entry alone, or only a timestamp.
        payload.requestKey = hasUuid(id) ? id : crypto.randomUUID()
        if (payload.requestKey !== id) {
          try {
            updateQueuedReport(id, ownerId, { ...report, requestKey: payload.requestKey })
          } catch {
            result.storageFailed = true
            continue
          }
        }
      }
      try {
        await submit(payload)
        confirmedLocally.add(confirmationKey)
        result.sent += 1
      } catch (error) {
        if (!reportRetryable(error)) {
          result.failed.push({ report, message: error?.message ?? String(error) })
          try { updateQueuedReport(id, ownerId, { ...report, requestKey: payload.requestKey, needsReview: true }) } catch { result.storageFailed = true }
        }
        continue
      }
    }
    try {
      updateQueuedReport(id, ownerId, null)
      confirmedLocally.delete(confirmationKey)
    } catch {
      result.storageFailed = true
    }
  }
  return result
}

export async function flushQueuedReports(submit, ownerId, { only = null } = {}) {
  // Serialize open tabs where possible and re-read storage before mutating it,
  // so saves during an in-flight submission stay in the queue.
  const previous = activeFlushes.get(ownerId) ?? Promise.resolve()
  const flush = previous.catch(() => {}).then(() => {
    const send = () => deliverQueuedReports(submit, ownerId, only)
    return globalThis.navigator?.locks ? navigator.locks.request(QUEUE_KEY + ':' + ownerId, send) : send()
  })
  activeFlushes.set(ownerId, flush)
  try {
    return await flush
  } catch {
    return { sent: 0, failed: [], held: 0, storageFailed: true }
  } finally {
    if (activeFlushes.get(ownerId) === flush) activeFlushes.delete(ownerId)
  }
}

export function removeQueuedReport(id, ownerId) {
  updateQueuedReport(id, ownerId, null)
  confirmedLocally.delete(ownerId + ':' + id)
}
