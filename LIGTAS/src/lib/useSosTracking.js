import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { getMySosTeams, getSosMessages, getTrackedRescuerPositions, isSosAcknowledged, onRealtimeRecovered, sendSosMessage, shareSosLocation, subscribeToTable } from './supabase.js'
import { inServiceArea } from './santaMaria.js'
import { getCurrentPosition } from './ui.jsx'
import { requestRoutes } from './routing.js'
import { distanceM } from './navigation.js'
import { SOS_FALLBACK_MS, citizenPoint, positionFreshness, resolvedSosToShow, routeDue, sosTimeline, trackedSos } from './sosTracking.js'
import { useOnlineStatus } from './ui.jsx'

// Redraws the freshness ("Last seen 3 min ago") while nothing else changes.
const TICK_MS = 15000

// A backup team's own stage, as a step of the SOS timeline (for its label).
const BACKUP_STEP = { Assigned: 'assigned', 'En route': 'enRoute', 'On scene': 'arrived' }

// Everything the citizen's SOS panel and map need about their own open SOS:
// mode ('waiting' | 'tracking' | 'resolved' | null), the report, its timeline,
// the main team coming (the lead, or a backup team while there is no lead:
// name, photo), its position and how fresh it is, any other teams coming
// (otherTeams), the citizen's point, the route (or straight-line distance) and
// whether the phone is offline. Positions arrive through live updates, which
// the database only sends to the person whose open SOS those teams are on.
export function useSosTracking({ reports }) {
  const isOnline = useOnlineStatus()
  const [tick, setTick] = useState(0)
  const [closedIds, setClosedIds] = useState([])
  const [acknowledged, setAcknowledged] = useState(false)
  // The conversation on the open SOS; null before the messaging migration.
  const [messages, setMessages] = useState(null)
  // Every team on the SOS, lead first: [{ rescuerId, name, photoUrl, role, stage }].
  const [teams, setTeams] = useState([])
  // Their latest positions, by rescuer id.
  const [positions, setPositions] = useState({})
  const [route, setRoute] = useState(null)
  const lastRouteRef = useRef(null)
  const routeRequestRef = useRef(0)
  const routeAbortRef = useRef(null)

  const now = Date.now()
  const open = trackedSos(reports)
  const report = open ?? resolvedSosToShow(reports, now, closedIds)
  const openId = open?.id ?? null
  const rescuerId = open?.assigned_to ?? null
  const mode = !report ? null : !open ? 'resolved' : rescuerId || teams.length ? 'tracking' : 'waiting'

  useEffect(() => {
    if (!report) return undefined
    const timer = setInterval(() => setTick((count) => count + 1), TICK_MS)
    return () => clearInterval(timer)
  }, [Boolean(report)])

  // Whether a responder has had the SOS on screen.
  useEffect(() => {
    setAcknowledged(false)
    if (!openId) return undefined
    let alive = true
    const load = () => isSosAcknowledged(openId).then((yes) => { if (alive && yes) setAcknowledged(true) }, () => {})
    load()
    const stop = subscribeToTable('report_events', (change) => {
      if (change.new?.report_id === openId && change.new?.action === 'Acknowledged') setAcknowledged(true)
    })
    const stopRecovered = onRealtimeRecovered(load)
    // Fallback in case the live connection dropped without notice.
    const poll = setInterval(() => { if (document.visibilityState === 'visible') load() }, SOS_FALLBACK_MS)
    return () => { alive = false; stop(); stopRecovered(); clearInterval(poll) }
  }, [openId])

  // The conversation with responders, kept current (live, and every 20 s).
  const loadMessagesRef = useRef(() => {})
  useEffect(() => {
    setMessages(null)
    if (!openId) return undefined
    let alive = true
    const load = () => getSosMessages([openId]).then((all) => { if (alive) setMessages(all ? all[openId] ?? [] : null) }, () => {})
    loadMessagesRef.current = load
    load()
    const stop = subscribeToTable('sos_messages', (change) => { if (change.new?.report_id === openId) load() })
    const stopRecovered = onRealtimeRecovered(load)
    const poll = setInterval(() => { if (document.visibilityState === 'visible') load() }, SOS_FALLBACK_MS)
    return () => { alive = false; stop(); stopRecovered(); clearInterval(poll) }
  }, [openId])

  // The teams and their positions, while the SOS is open. The lead's position
  // is asked for at once; backup teams once the list of teams arrives, and
  // again whenever a team joins, leaves or moves on (activity log).
  useEffect(() => {
    setTeams([])
    setPositions({})
    setRoute(null)
    lastRouteRef.current = null
    if (!openId) return undefined
    let alive = true
    let ids = rescuerId ? [rescuerId] : []
    const abort = new AbortController()
    routeAbortRef.current = abort
    const loadPositions = () => getTrackedRescuerPositions(ids).then((found) => { if (alive) setPositions(found) }, () => {})
    const loadTeams = () => getMySosTeams(openId).then((found) => {
      if (!alive) return
      setTeams(found)
      ids = [...new Set([...(rescuerId ? [rescuerId] : []), ...found.map((team) => team.rescuerId)])]
      loadPositions()
    }, () => {})
    if (rescuerId) loadPositions()
    loadTeams()
    const stop = subscribeToTable('rescuer_locations', (change) => {
      if (change.eventType === 'DELETE') {
        const gone = change.old?.rescuer_id
        if (ids.includes(gone)) setPositions((current) => { const next = { ...current }; delete next[gone]; return next })
        return
      }
      const row = change.new
      if (ids.includes(row?.rescuer_id)) setPositions((current) => ({ ...current, [row.rescuer_id]: { latitude: row.latitude, longitude: row.longitude, accuracy_m: row.accuracy_m, updated_at: row.updated_at } }))
    })
    const stopEvents = subscribeToTable('report_events', (change) => {
      if (change.new?.report_id === openId && /^Backup /.test(change.new?.action ?? '')) loadTeams()
    })
    const stopRecovered = onRealtimeRecovered(loadTeams)
    // Fallback in case the live connection dropped without notice.
    const poll = setInterval(() => { if (document.visibilityState === 'visible') loadPositions() }, SOS_FALLBACK_MS)
    return () => { alive = false; abort.abort(); stop(); stopEvents(); stopRecovered(); clearInterval(poll) }
  }, [openId, rescuerId])

  // The main team: the lead, or the first backup team while there is no lead.
  // Kept the same between renders while nothing changes (the map redraws on change).
  const responder = useMemo(() => teams.find((team) => team.role === 'lead' && team.rescuerId === rescuerId)
    ?? (rescuerId ? { rescuerId, name: null, photoUrl: null, role: 'lead' } : teams[0] ?? null), [teams, rescuerId])
  const position = responder ? positions[responder.rescuerId] ?? null : null
  const otherTeams = useMemo(() => teams
    .filter((team) => team.rescuerId !== responder?.rescuerId)
    .map((team) => ({ ...team, step: BACKUP_STEP[team.stage] ?? 'assigned', position: positions[team.rescuerId] ?? null, freshness: positionFreshness(positions[team.rescuerId]?.updated_at, Date.now()) })), [teams, positions, responder, tick])

  const citizen = open ? citizenPoint(open, now) : null
  const freshness = positionFreshness(position?.updated_at, now)
  const usable = mode === 'tracking' && position && citizen && (freshness.state === 'live' || freshness.state === 'stale')

  // The route, asked for no more often than routeDue allows. A newer position
  // does not cancel a request already on its way; only leaving the SOS does.
  useEffect(() => {
    if (!usable || !isOnline || !routeDue(lastRouteRef.current, position, Date.now())) return
    lastRouteRef.current = { at: Date.now(), latitude: position.latitude, longitude: position.longitude }
    const request = ++routeRequestRef.current
    const signal = routeAbortRef.current?.signal
    requestRoutes({ origin: [position.latitude, position.longitude], destination: [citizen.latitude, citizen.longitude], alternatives: 0, signal })
      .then((routes) => {
        if (request !== routeRequestRef.current || signal?.aborted) return
        setRoute({ distanceM: routes[0].distanceM, durationS: routes[0].timeS, coords: routes[0].coords, straight: false })
      })
      .catch(() => {
        if (request !== routeRequestRef.current || signal?.aborted) return
        setRoute({ distanceM: null, durationS: null, coords: null, straight: true })
      })
  }, [usable, isOnline, position?.latitude, position?.longitude, position?.updated_at, citizen?.latitude, citizen?.longitude, tick])

  // The straight-line distance (labelled as such) is shown until the route
  // service answers, and instead of it when it cannot; it follows the rescuer
  // at once. A road route is only as new as its last request.
  const straightLine = usable && { distanceM: distanceM([position.latitude, position.longitude], [citizen.latitude, citizen.longitude]), durationS: null, coords: null, straight: true }
  const shownRoute = !usable ? null : !route || route.straight ? straightLine : route

  return {
    mode,
    report,
    timeline: report ? sosTimeline(report, { acknowledged }) : [],
    responder: mode === 'tracking' ? responder : null,
    position: mode === 'tracking' ? position : null,
    otherTeams: mode === 'tracking' ? otherTeams : [],
    // Every team's name by rescuer id (for the conversation).
    teamName: (id) => (id ? teams.find((team) => team.rescuerId === id)?.name ?? null : null),
    freshness,
    citizen,
    route: shownRoute,
    offline: !isOnline,
    messages: open ? messages : null,
    sendMessage: async (kind, body, photoFile) => {
      if (!openId) throw new Error('This SOS is closed.')
      await sendSosMessage(openId, kind, body, photoFile)
      loadMessagesRef.current()
    },
    // Asked for by a responder: send the phone's position now (if LIGTAS serves it).
    shareLocationNow: async () => {
      const here = await getCurrentPosition()
      if (openId && inServiceArea(here.latitude, here.longitude)) await shareSosLocation({ sosId: openId, latitude: here.latitude, longitude: here.longitude, accuracy: here.accuracy })
    },
    close: () => report && setClosedIds((ids) => [...ids, report.id]),
  }
}
