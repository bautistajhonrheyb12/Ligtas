import { useEffect } from 'preact/hooks'
import { acknowledgeReport } from './supabase.js'

// SOS tracking: tells the person who sent an SOS that a responder has seen it.
// An open SOS counts as seen once it has been on a rescuer's or admin's screen
// for 2 seconds while the app is in front, or when a rescuer opens it. The
// database records it once; this asks at most once per SOS per visit.
const SEEN_AFTER_MS = 2000
const asked = new Set()

const isOpenSos = (report) => report?.report_type === 'SOS' && report.status === 'Verified'

export function acknowledgeOnce(report) {
  if (!isOpenSos(report) || asked.has(report.id)) return
  asked.add(report.id)
  // Not recorded (for example offline): may be asked again next time it is seen.
  acknowledgeReport(report.id).catch(() => asked.delete(report.id))
}

// ref: the element showing the SOS (half of it on screen counts).
export function useAcknowledgeOnView(ref, report, { enabled = true } = {}) {
  const watch = enabled && isOpenSos(report)
  useEffect(() => {
    const element = ref.current
    if (!watch || !element || asked.has(report.id) || typeof IntersectionObserver === 'undefined') return undefined
    let timer = null
    let inView = false
    const update = () => {
      const counting = inView && document.visibilityState === 'visible'
      if (counting && !timer) timer = setTimeout(() => { timer = null; acknowledgeOnce(report) }, SEEN_AFTER_MS)
      if (!counting && timer) { clearTimeout(timer); timer = null }
    }
    const observer = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; update() }, { threshold: 0.5 })
    observer.observe(element)
    document.addEventListener('visibilitychange', update)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', update)
      if (timer) clearTimeout(timer)
    }
  }, [watch, report?.id])
}
