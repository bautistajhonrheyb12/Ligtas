import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { getMySosTeams, getRescuerAvatarUrl, getSosMessages, getTrackedRescuerPositions, isSosAcknowledged, onRealtimeRecovered, sendSosMessage, shareSosLocation, subscribeToTable } from './supabase.js'
import { currentLanguage, translate } from './i18n.js'
import { inServiceArea } from './santaMaria.js'
import { getCurrentPosition, useOnlineStatus } from './ui.jsx'
import { requestRoutes } from './routing.js'
import { distanceM } from './navigation.js'
import { OFF_ROUTE_M, SOS_FALLBACK_MS, citizenPoint, isOpenSos, isValidTrackedPoint, mergeTrackedPositions, positionFreshness, resolvedSosToShow, routeAhead, routeDue, sosTimeline, trackedSos, trackingStatus } from './sosTracking.js'

// Redraws the freshness ("Last seen 3 min ago") while nothing else changes.
const TICK_MS = 15000
// While waiting for the assigned rescuer's first valid GPS fix, check more
// frequently so the citizen never waits 20 s if an initial broadcast raced
// with assignment or channel setup.
const INITIAL_LOCATION_POLL_MS = 4000

const teamsEqual = (a, b) => a.length === b.length && a.every((item, i) => (
  item.rescuerId === b[i].rescuerId
  && item.name === b[i].name
  && item.photoUrl === b[i].photoUrl
  && item.avatarPath === b[i].avatarPath
  && item.role === b[i].role
  && item.stage === b[i].stage
))

// A backup team's own stage, as a step of the SOS timeline (for its label).
const BACKUP_STEP = { Assigned: 'assigned', 'En route': 'enRoute', 'On scene': 'arrived' }

// Everything the citizen's SOS panel and map need about their own open SOS:
// mode ('waiting' | 'tracking' | 'resolved' | null), the report, its timeline,
// the main team coming (the lead, or a backup team while there is no lead:
// name, photo), its position and how fresh it is, any other teams coming
// (otherTeams), the citizen's point, the route (or straight-line distance),
// whether the initial rescuer location fetch is still loading, and whether
// the phone is offline.
export function useSosTracking({ reports, selectedId = null }) {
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
  // True once the initial position lookup for the current primary rescuer completes.
  const [positionLoadedFor, setPositionLoadedFor] = useState(null)
  const [route, setRoute] = useState(null)
  const lastRouteRef = useRef(null)
  const routeRequestRef = useRef(0)
  const routeAbortRef = useRef(null)
  const trackedIdsRef = useRef([])
  const rescuerIdRef = useRef(null)
  const loadPositionsRef = useRef(() => Promise.resolve())
  const loadTeamsRef = useRef(() => Promise.resolve())

  const now = Date.now()
  const open = (selectedId ? reports.find((r) => r.id === selectedId && isOpenSos(r)) : null) ?? trackedSos(reports)
  const report = open ?? resolvedSosToShow(reports, now, closedIds)
  const openId = open?.id ?? null
  const rescuerId = open?.assigned_to ?? null
  rescuerIdRef.current = rescuerId
  const mode = !report ? null : !open ? 'resolved' : rescuerId || teams.length ? 'tracking' : 'waiting'

  useEffect(() => {
    if (!report) return undefined
    const timer = setInterval(() => setTick((count) => count + 1), TICK_MS)
    return () => clearInterval(timer)
  }, [Boolean(report)])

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

  // Single lifecycle for the open SOS: one report_events channel (covering
  // both acknowledgements and backup team changes) and one persistent
  // rescuer_locations channel that is NOT torn down when a rescuer is assigned
  // or reassigned, preventing duplicate subscriptions and missed broadcasts.
  useEffect(() => {
    setAcknowledged(false)
    setTeams([])
    setPositions({})
    setPositionLoadedFor(null)
    setRoute(null)
    lastRouteRef.current = null
    trackedIdsRef.current = rescuerIdRef.current ? [rescuerIdRef.current] : []
    if (!openId) return undefined
    let alive = true

    const hydratePhotos = (list) => {
      list.forEach((team) => {
        if (!team.avatarPath || team.photoUrl) return
        getRescuerAvatarUrl(team.avatarPath).then((url) => {
          if (!alive || !url) return
          setTeams((current) => {
            const next = current.map((item) => (item.rescuerId === team.rescuerId && item.avatarPath === team.avatarPath ? { ...item, photoUrl: url } : item))
            return teamsEqual(current, next) ? current : next
          })
        }, () => {})
      })
    }

    const loadAcknowledged = () => isSosAcknowledged(openId).then((yes) => { if (alive && yes) setAcknowledged(true) }, () => {})

    const loadPositions = (explicitIds = null) => {
      const ids = [...new Set(explicitIds ?? trackedIdsRef.current)].filter(Boolean)
      if (!ids.length) return Promise.resolve()
      return getTrackedRescuerPositions(ids).then((found) => {
        if (!alive) return
        setPositions((current) => mergeTrackedPositions(current, found))
        const activeLead = rescuerIdRef.current ?? ids[0] ?? null
        if (activeLead && ids.includes(activeLead)) setPositionLoadedFor(activeLead)
      }, () => {
        const activeLead = rescuerIdRef.current ?? ids[0] ?? null
        if (alive && activeLead && ids.includes(activeLead)) setPositionLoadedFor((prev) => prev ?? activeLead)
      })
    }

    const loadTeams = () => getMySosTeams(openId).then((found) => {
      if (!alive) return
      setTeams((current) => (teamsEqual(current, found) ? current : found))
      const mergedIds = [...new Set([...(rescuerIdRef.current ? [rescuerIdRef.current] : []), ...found.map((team) => team.rescuerId)])]
      trackedIdsRef.current = mergedIds
      if (mergedIds.length) loadPositions(mergedIds)
      hydratePhotos(found)
    }, () => {})

    loadPositionsRef.current = loadPositions
    loadTeamsRef.current = loadTeams

    loadAcknowledged()
    if (trackedIdsRef.current.length) loadPositions(trackedIdsRef.current)
    loadTeams()

    // One persistent rescuer_locations channel for the entire open SOS.
    // RLS guarantees the citizen only receives rows for teams on their open SOS,
    // so accepting valid rows immediately avoids losing updates that arrive
    // moments before incident_reports finishes syncing.
    const stopLocations = subscribeToTable('rescuer_locations', (change) => {
      if (change.eventType === 'DELETE') {
        const gone = change.old?.rescuer_id
        if (gone) setPositions((current) => {
          if (!(gone in current)) return current
          const next = { ...current }
          delete next[gone]
          return next
        })
        return
      }
      const row = change.new
      if (!row?.rescuer_id) return
      const incoming = { latitude: row.latitude, longitude: row.longitude, accuracy_m: row.accuracy_m, updated_at: row.updated_at }
      if (!isValidTrackedPoint(incoming)) return
      setPositions((current) => mergeTrackedPositions(current, { [row.rescuer_id]: incoming }))
      if (row.rescuer_id === rescuerIdRef.current) setPositionLoadedFor(row.rescuer_id)
      if (!trackedIdsRef.current.includes(row.rescuer_id)) {
        trackedIdsRef.current = [...trackedIdsRef.current, row.rescuer_id]
        loadTeams()
      }
    }, {
      onSubscribed: () => {
        if (!alive) return
        if (trackedIdsRef.current.length) loadPositions(trackedIdsRef.current)
      },
    })

    // Single report_events subscription for both acknowledgement and backup updates.
    const stopEvents = subscribeToTable('report_events', (change) => {
      if (change.new?.report_id !== openId) return
      const action = change.new?.action ?? ''
      if (action === 'Acknowledged') setAcknowledged(true)
      if (/^Backup /.test(action)) loadTeams()
    })

    const stopRecovered = onRealtimeRecovered(() => {
      loadAcknowledged()
      loadTeams()
      if (trackedIdsRef.current.length) loadPositions(trackedIdsRef.current)
    })

    const ackPoll = setInterval(() => {
      if (document.visibilityState === 'visible') loadAcknowledged()
    }, SOS_FALLBACK_MS)

    return () => {
      alive = false
      loadPositionsRef.current = () => Promise.resolve()
      loadTeamsRef.current = () => Promise.resolve()
      stopLocations()
      stopEvents()
      stopRecovered()
      clearInterval(ackPoll)
    }
  }, [openId])

  // Fetch the latest valid rescuer location immediately when a rescuer is
  // assigned or reassigned, without tearing down realtime channels or dropping
  // valid positions already received for active teams.
  useEffect(() => {
    if (!openId || !rescuerId) return
    if (!trackedIdsRef.current.includes(rescuerId)) {
      trackedIdsRef.current = [rescuerId, ...trackedIdsRef.current]
    }
    loadPositionsRef.current([rescuerId])
    loadTeamsRef.current()
  }, [openId, rescuerId])

  // The main team: the lead, or the first backup team while there is no lead.
  // Kept the same between renders while nothing changes (the map redraws on change).
  const responder = useMemo(() => teams.find((team) => team.role === 'lead' && team.rescuerId === rescuerId)
    ?? (rescuerId ? { rescuerId, name: null, photoUrl: null, role: 'lead' } : teams[0] ?? null), [teams, rescuerId])
  const primaryId = responder?.rescuerId ?? null
  const position = primaryId ? positions[primaryId] ?? null : null
  const otherTeams = useMemo(() => teams
    .filter((team) => team.rescuerId !== primaryId)
    .map((team) => ({ ...team, step: BACKUP_STEP[team.stage] ?? 'assigned', position: positions[team.rescuerId] ?? null, freshness: positionFreshness(positions[team.rescuerId]?.updated_at, Date.now()) })), [teams, positions, primaryId, tick])

  // Responsive fallback polling: poll rapidly (every 4 s) while awaiting the
  // assigned rescuer's first location fix, then settle to SOS_FALLBACK_MS (20 s)
  // once live updates are flowing.
  const waitingForFirstPosition = mode === 'tracking' && Boolean(primaryId) && !position
  useEffect(() => {
    if (!openId || mode !== 'tracking') return undefined
    const interval = waitingForFirstPosition ? INITIAL_LOCATION_POLL_MS : SOS_FALLBACK_MS
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        loadPositionsRef.current()
      }
    }, interval)
    return () => clearInterval(poll)
  }, [openId, mode, waitingForFirstPosition])

  const citizen = open ? citizenPoint(open, now) : null
  const freshness = positionFreshness(position?.updated_at, now)
  const usable = mode === 'tracking' && isValidTrackedPoint(position) && isValidTrackedPoint(citizen) && (freshness.state === 'live' || freshness.state === 'stale')
  const locationLoading = mode === 'tracking' && Boolean(primaryId) && !position && positionLoadedFor !== primaryId

  // A road route belongs to one team coming: cancel any in-flight route request
  // and start afresh only when the open SOS or primary responder changes.
  useEffect(() => {
    routeAbortRef.current?.abort()
    routeAbortRef.current = new AbortController()
    setRoute(null)
    lastRouteRef.current = null
    return () => {
      routeAbortRef.current?.abort()
    }
  }, [openId, primaryId])

  // What is left of the road route from where the rescuer is now.
  const ahead = usable && route?.coords && route.rescuerId === primaryId ? routeAhead(route, position) : null
  const offRoute = Boolean(ahead && ahead.offRouteM > OFF_ROUTE_M)

  // The route, asked for no more often than routeDue allows (sooner when the
  // rescuer leaves it or the person moves). Only the newest answer counts, and
  // only leaving the SOS or changing responder cancels a request on its way.
  // When the service fails, the last road route stays: it never disappears.
  useEffect(() => {
    if (!usable || !isOnline || !primaryId) return
    if (!routeDue(lastRouteRef.current, position, Date.now(), { offRouteM: ahead?.offRouteM ?? 0, citizen })) return
    lastRouteRef.current = { at: Date.now(), latitude: position.latitude, longitude: position.longitude, toLatitude: citizen.latitude, toLongitude: citizen.longitude }
    const request = ++routeRequestRef.current
    const signal = routeAbortRef.current?.signal
    const forId = primaryId
    requestRoutes({ origin: [position.latitude, position.longitude], destination: [citizen.latitude, citizen.longitude], alternatives: 0, signal })
      .then((routes) => {
        if (request !== routeRequestRef.current || signal?.aborted) return
        const best = routes[0]
        if (!best?.coords?.length || best.coords.some((point) => !Number.isFinite(point[0]) || !Number.isFinite(point[1]))) throw new Error('No usable route')
        setRoute({ distanceM: best.distanceM, durationS: best.timeS, coords: best.coords, cumulative: best.cumulative, rescuerId: forId })
      })
      .catch(() => {
        if (request !== routeRequestRef.current || signal?.aborted) return
        setRoute((current) => (current?.coords && current.rescuerId === forId ? current : { failed: true, rescuerId: forId }))
      })
  }, [usable, isOnline, primaryId, position?.latitude, position?.longitude, position?.updated_at, citizen?.latitude, citizen?.longitude, offRoute, tick])

  // What is shown: the road route from where the rescuer is now, with the
  // distance and time left on it; the straight-line distance (labelled as
  // such, no time) until the service answers or when it cannot; and, while the
  // rescuer's position is old or missing, the last road route kept on the map
  // (drawn faded, with no numbers: they would be guesses).
  const isLiveFix = freshness.state === 'live' && isOnline
  const straightLine = usable && { distanceM: distanceM([position.latitude, position.longitude], [citizen.latitude, citizen.longitude]), durationS: null, coords: null, straight: true, lastKnown: !isLiveFix }
  const keptRoute = route?.coords && route.rescuerId === primaryId ? route : null
  const shownRoute = mode !== 'tracking' ? null
    : ahead ? { distanceM: ahead.remainingM + (offRoute ? ahead.offRouteM : 0), durationS: isLiveFix ? ahead.remainingS : null, coords: ahead.coords, straight: false, old: false, lastKnown: !isLiveFix }
      : usable ? straightLine
        : keptRoute ? { distanceM: null, durationS: null, coords: keptRoute.coords, straight: false, old: true, lastKnown: true }
          : null
  const status = mode === 'resolved' ? 'completed' : open ? trackingStatus(open, usable && isLiveFix ? shownRoute?.distanceM ?? null : null, teams) : null

  return {
    mode,
    report,
    timeline: report ? sosTimeline(report, { acknowledged, teams }) : [],
    responder: mode === 'tracking' ? responder : null,
    position: mode === 'tracking' ? position : null,
    locationLoading,
    otherTeams: mode === 'tracking' ? otherTeams : [],
    // Every team's name by rescuer id (for the conversation).
    teamName: (id) => (id ? teams.find((team) => team.rescuerId === id)?.name ?? null : null),
    freshness,
    // assigned, onTheWay, nearby, arrived or completed (lib/sosTracking.js).
    status,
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
      if (!openId) throw new Error(translate(currentLanguage(), 'sosUpdateClosed'))
      const here = await getCurrentPosition()
      if (!inServiceArea(here.latitude, here.longitude)) throw new Error(translate(currentLanguage(), 'hhHomeOutside'))
      await shareSosLocation({ sosId: openId, latitude: here.latitude, longitude: here.longitude, accuracy: here.accuracy })
      return true
    },
    close: () => report && setClosedIds((ids) => [...ids, report.id]),
  }
}
