// The rescuer screens' own text, loaded with them (lib/i18n-rescuer.js).
import '../lib/i18n-rescuer.js'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import L from 'leaflet'
import {
  addFieldNote,
  claimIncidentReport,
  currentUserId,
  getAlerts,
  getBackupTeams,
  leaveBackupTeam,
  setBackupStage,
  getEvacuationCenters,
  getFieldNotes,
  getSosUpdates,
  getSosMessages,
  sendSosMessage,
  getMapPoints,
  getMyProfile,
  getPublicIncidentHazards,
  getRescuerActivity,
  getRescuerIncidentReports,
  getRescuerStatuses,
  getStaffProfiles,
  publishAlert,
  releaseIncidentReport,
  touchRescuerPresence,
  resolveIncidentReport,
  setMyAvailability,
  shareRescuerLocation,
  stopSharingRescuerLocation,
  onRealtimeRecovered,
  subscribeToTables,
  updateIncidentReport,
} from '../lib/supabase.js'
import {
  CLUSTER_UNTIL_ZOOM,
  createLigtasMap,
  drawEvacuationCenters,
  drawFloodHistory,
  drawHazardHistory,
  staffCenterLabels,
  drawMapPoints,
  drawReports,
  drawUserPosition,
  fitToContent,
  removeLigtasMap,
  watchMapSize,
} from '../lib/map.js'
import { historyLegendGroup, usePublicHazardHistory } from '../components/HazardHistoryKey.jsx'
import {
  CountUp,
  Icon,
  LoadingCards,
  Logo,
  MapFullscreenButton,
  ToastStack,
  directionsUrl,
  getCurrentPosition,
  isCurrentAlert,
  playAlertChime,
  reportTypeLabel,
  timeAgo,
  toAlertView,
  alertIcon,
  alertTypeLabel,
  useFullscreenMap,
  useLivePosition,
  useAlertClock,
  useCoalesced,
  useRefreshOnReturn,
  useTabIndicator,
  useToasts,
  useDialogFocus,
  useWakeLock,
} from '../lib/ui.jsx'
import { ConnectionStatus, EmptyState, LoadError } from '../components/States.jsx'
import { translate, useLanguage } from '../lib/i18n.js'
import {
  DEFAULT_CALL_FILTERS,
  RESCUE_OUTCOMES,
  needsClosingReason,
  availabilityLabel,
  availabilityOf,
  outcomeLabel,
  priorityLabel,
  buildNotifications,
  byUrgency,
  filterCalls,
  readNotices,
  readNotificationIds,
  saveNotices,
  saveNotificationIds,
} from '../lib/rescue.js'
import { markTampered, useReportIntegrity } from '../lib/integrity.js'
import { NavigationView } from '../components/NavigationView.jsx'
import { useConfirm } from '../components/ConfirmDialog.jsx'
import { placeReport } from '../lib/callLocation.js'
import { CallSheet } from './rescuer/CallSheet.jsx'
import { CallCard } from './rescuer/CallCard.jsx'
import { EvacuationTasks } from './rescuer/EvacuationTasks.jsx'
import { SafeCounts } from './rescuer/SafeCounts.jsx'
import { ActiveOps } from './rescuer/ActiveOps.jsx'
import { RescueHistory } from './rescuer/RescueHistory.jsx'
import { NotificationBell } from './rescuer/Notifications.jsx'
import { AvailabilityPicker } from './rescuer/Availability.jsx'
import { NotificationPrompt } from '../components/PhoneSetup.jsx'
import { ProfileButton, ProfilePage } from '../components/Profile.jsx'
import { AlertPhoto, AlertPhotoField, AlertTypeField, ExpiryField, alertTypeProblem, expiryFor } from '../components/AlertFields.jsx'
import { AlertAttribution } from '../components/AlertAttribution.jsx'
import { syncPush } from '../lib/push.js'
import { Tour } from '../components/Tour.jsx'
import { TOURS, markTourDone, tourDone } from '../lib/tours.js'
import { corroboration, incidentGroups } from '../lib/clusters.js'
import { VERIFICATION_LABELS } from '../lib/verification.js'
import { BARANGAYS } from '../lib/centers.js'
import { MapLegend, staffLegend } from '../components/MapLegend.jsx'

const nextStage = { Assigned: 'En route', 'En route': 'On scene', 'On scene': 'In progress' }
const stageButton = { Assigned: ['rxOnTheWay', 'navigate'], 'En route': ['rxOnScene', 'pin'], 'On scene': ['rxRescueStarted', 'heart'] }
const stageDone = { 'En route': 'rxMarkedEnRoute', 'On scene': 'rxMarkedOnScene', 'In progress': 'rxMarkedInProgress' }
// SOS tracking: while sharing on an open SOS, a fresh position is sent at
// least every 30 seconds even when standing still (checked every 5 seconds).
const HEARTBEAT_MS = 25000
const HEARTBEAT_CHECK_MS = 5000
// How often a moving rescuer's position goes up: on an open SOS the person is
// watching them come, so every 5 s; otherwise every 20 s for battery and data.
const SOS_SHARE_MS = 5000
const SHARE_MS = 20000
// How often the app tells admins it is open (Teams: Offline after 15 minutes).
const PRESENCE_MS = 5 * 60 * 1000
const URGENCY_FILTERS = ['all', 'Critical', 'Urgent', 'Normal']
const SEVERITY_KEYS = { High: 'sevHigh', Moderate: 'sevModerate', Low: 'sevLow' }

function RescuerSituationMap({ reports, points, centers, myPosition, isFullscreen, onToggleFullscreen, selectedId, onSelect, children, t, lang }) {
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const mapRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const layerRef = useRef(null)
  // Centers on their own layer, regrouped as the zoom changes (lib/map.js).
  const centersLayerRef = useRef(null)
  const drawCentersRef = useRef(() => {})
  // Historical hazard hotspots (past floods), as on the residents' map; off
  // until switched on in the map key.
  const [shown, setShown] = useState({ hazards: true, centers: true, history: false })
  const pastHazards = usePublicHazardHistory(shown.history)
  const userLayerRef = useRef(null)
  const fittedCountRef = useRef(0)
  const userMovedRef = useRef(false)

  useEffect(() => {
    if (!mapRef.current) return undefined
    // Zoom buttons at the top left, clear of the call details card.
    const map = createLigtasMap(mapRef.current, null, 13, { zoomPosition: 'topleft' })
    mapInstanceRef.current = map
    layerRef.current = L.layerGroup().addTo(map)
    centersLayerRef.current = L.layerGroup().addTo(map)
    let lastZoom = map.getZoom()
    map.on('zoomend', () => {
      const nextZoom = map.getZoom()
      if (lastZoom >= CLUSTER_UNTIL_ZOOM && nextZoom >= CLUSTER_UNTIL_ZOOM) {
        lastZoom = nextZoom
        return
      }
      lastZoom = nextZoom
      drawCentersRef.current()
    })
    // Kept apart so frequent location updates don't redraw every marker.
    userLayerRef.current = L.layerGroup().addTo(map)
    // Keep auto-framing new data until the person pans the map themselves.
    map.on('dragstart', () => { userMovedRef.current = true })
    const stopWatching = watchMapSize(map, mapRef.current)
    return () => {
      stopWatching()
      layerRef.current = null
      centersLayerRef.current = null
      userLayerRef.current = null
      mapInstanceRef.current = null
      removeLigtasMap(map)
    }
  }, [])

  useEffect(() => {
    const map = mapInstanceRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    if (shown.history && pastHazards) {
      drawFloodHistory(layer, pastHazards.squares, { t })
      drawHazardHistory(layer, pastHazards.sites, { t, lang })
    }
    if (shown.hazards) drawMapPoints(layer, points, { lang })
    drawReports(layer, reports, { selectedId, onSelect: (report) => onSelectRef.current?.(report), lang })
    const located = reports.filter((report) => report.latitude != null).map((report) => [report.latitude, report.longitude])
    const frame = located.length ? located : points.map((point) => [point.latitude, point.longitude])
    if (!userMovedRef.current && frame.length > fittedCountRef.current) {
      fitToContent(map, frame)
      fittedCountRef.current = frame.length
    }
  }, [reports, points, selectedId, lang, shown.hazards, shown.history, pastHazards])

  useEffect(() => {
    drawCentersRef.current = () => {
      const centersLayer = centersLayerRef.current
      if (!centersLayer || !mapInstanceRef.current) return
      centersLayer.clearLayers()
      if (shown.centers) drawEvacuationCenters(centersLayer, centers, { labels: staffCenterLabels(lang), map: mapInstanceRef.current })
    }
    drawCentersRef.current()
  }, [centers, lang, shown.centers])

  // The selected call is brought into view where the call details do not
  // cover it: above them on phones, beside them on wider screens.
  const selected = reports.find((report) => report.id === selectedId)
  useEffect(() => {
    const map = mapInstanceRef.current
    if (!map || !selected || selected.latitude == null) return
    userMovedRef.current = true
    const zoom = Math.max(map.getZoom(), 16)
    const size = map.getSize()
    const offset = window.matchMedia('(min-width: 900px)').matches ? L.point(190, 0) : L.point(0, size.y * 0.27)
    const center = map.unproject(map.project([selected.latitude, selected.longitude], zoom).add(offset), zoom)
    map.flyTo(center, zoom, { duration: 0.6 })
  }, [selectedId, selected?.latitude, selected?.longitude])

  useEffect(() => {
    const layer = userLayerRef.current
    if (!layer) return
    layer.clearLayers()
    drawUserPosition(layer, myPosition)
  }, [myPosition])

  const unlocated = reports.filter((report) => report.latitude == null).length
  useFullscreenMap(isFullscreen, onToggleFullscreen)

  return <section class={`ops-map-frame${isFullscreen ? ' is-fullscreen' : ''}`}>
    <div class="map-toolbar">
      <div><strong>{t('rxMapTitle')}</strong><span>{t('rxMapCalls', { n: reports.length })}{unlocated ? ` · ${t('rxMapNoGps', { n: unlocated })}` : ''} · {t('rxMapTap')}</span></div>
      <MapFullscreenButton isFullscreen={isFullscreen} onToggle={onToggleFullscreen} lang={lang} />
    </div>
    <div class="real-map" ref={mapRef} />
    {children}
    <MapLegend
      text={{ title: t('legendTitle'), layers: t('legendLayers'), someHidden: t('legendSomeHidden') }}
      groups={[...staffLegend(t, { reports, myPosition, points, centers, rescuer: true }), shown.history && pastHazards && historyLegendGroup(t, pastHazards)].filter(Boolean)}
      layers={[
        { id: 'hazards', label: t('legendShowHazards'), on: shown.hazards, onToggle: (on) => setShown((current) => ({ ...current, hazards: on })) },
        { id: 'centers', label: t('legendShowCenters'), on: shown.centers, onToggle: (on) => setShown((current) => ({ ...current, centers: on })) },
        { id: 'history', label: t('historyTitle'), on: shown.history, onToggle: (on) => setShown((current) => ({ ...current, history: on })) },
      ]}
    />
  </section>
}

export function RescuerDashboard({ onSignOut, canStartTour = true }) {
  const { lang, setLang, t } = useLanguage()
  const langRef = useRef(lang)
  langRef.current = lang
  const tr = (key, vars) => translate(langRef.current, key, vars)
  const typeName = (report) => reportTypeLabel(report, langRef.current)
  const [toasts, pushToast, dismissToast] = useToasts()
  const [activeTab, setActiveTab] = useState('calls')
  const [myId, setMyId] = useState(null)
  const myIdRef = useRef(null)
  const [reports, setReports] = useState([])
  const [reportsLoading, setReportsLoading] = useState(true)
  const [reportsError, setReportsError] = useState('')
  // The call list could not be loaded (and nothing was saved on the phone).
  const [reportsLoadError, setReportsLoadError] = useState(null)
  const [staff, setStaff] = useState([])
  const [points, setPoints] = useState([])
  const [centers, setCenters] = useState([])
  const [updatingReportId, setUpdatingReportId] = useState(null)
  const [resolvingReport, setResolvingReport] = useState(null)
  const [resolutionNote, setResolutionNote] = useState('')
  const [resolutionOutcome, setResolutionOutcome] = useState('')
  const [resolveError, setResolveError] = useState('')
  const [confirm, confirmDialog] = useConfirm()
  // Filters for the open calls.
  const [filters, setFilters] = useState(DEFAULT_CALL_FILTERS)
  const setFilter = (key, value) => setFilters((current) => ({ ...current, [key]: value }))
  // On phones the status, distance and sort menus fold away under "Filters".
  const [showMoreFilters, setShowMoreFilters] = useState(false)
  // Availability of every rescuer (yours is set here, seen by operations).
  const [statuses, setStatuses] = useState([])
  const [availabilitySaving, setAvailabilitySaving] = useState('')
  const [availabilityError, setAvailabilityError] = useState('')
  // Field notes by call id (undefined: not loaded yet).
  const [notes, setNotes] = useState({})
  // The person's updates to their open SOS, by call id (one open SOS per person).
  const [sosUpdates, setSosUpdates] = useState({})
  // The conversation on each open SOS, by call id; null before the messaging migration.
  const [sosMessages, setSosMessages] = useState(null)
  // Several teams on one SOS: the backup teams on the open SOS on screen
  // ({ report_id, rescuer_id, stage }); [] before the backup teams migration.
  const [backupRows, setBackupRows] = useState([])
  const openSosIdsRef = useRef('')
  // The calls on screen, for the live handlers set up once.
  const reportsRef = useRef([])
  reportsRef.current = reports
  // Whether this rescuer is on an open SOS: positions then go up every 5 s.
  const onOpenSosRef = useRef(false)
  // Recent assignments, notes and priority changes, for notifications.
  const [activity, setActivity] = useState([])
  const [notices, setNotices] = useState([])
  const [readIds, setReadIds] = useState([])
  // Calls this person just took or returned: their own change is not news to
  // them. Marked for 20 seconds, long enough for the live update to arrive.
  const selfChangesRef = useRef(new Map())
  const markSelfChange = (id) => selfChangesRef.current.set(id, Date.now())
  const isSelfChange = (id) => Date.now() - (selfChangesRef.current.get(id) ?? 0) < 20000
  // The call being navigated to, if any.
  const [navTarget, setNavTarget] = useState(null)
  const [publicRoutingHazards, setPublicRoutingHazards] = useState([])
  const isRouting = Boolean(navTarget)
  useEffect(() => {
    if (!isRouting) return undefined
    let cancelled = false
    const reload = () => getPublicIncidentHazards().then((hazards) => {
      if (!cancelled) setPublicRoutingHazards(hazards)
    }).catch(() => {})
    reload()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) reload()
    }, 60000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [isRouting])
  // The call picked on the field map.
  const [selectedCallId, setSelectedCallId] = useState(null)
  const showOnMap = (report) => {
    setSelectedCallId(report.id)
    setActiveTab('map')
  }
  const [allAlerts, setAlerts] = useState([])
  // Only alerts that have not ended; an alert disappears at its end time.
  const alertClock = useAlertClock(allAlerts)
  const alerts = allAlerts.filter((alert) => isCurrentAlert(alert, alertClock))
  const [alertsLoading, setAlertsLoading] = useState(true)
  const [alertsError, setAlertsError] = useState('')
  const [alertsLoadError, setAlertsLoadError] = useState(null)
  const [alertFilter, setAlertFilter] = useState('all')
  const [isAlertFormOpen, setIsAlertFormOpen] = useState(false)
  const [isAlertSaving, setIsAlertSaving] = useState(false)
  const [newAlertSeverity, setNewAlertSeverity] = useState('High')
  const [newAlertType, setNewAlertType] = useState('Flood')
  const [newAlertTypeOther, setNewAlertTypeOther] = useState('')
  // An optional photo for the new alert, ready to send (components/AlertFields.jsx).
  const [newAlertPhoto, setNewAlertPhoto] = useState(null)
  // When the new alert ends: a rescuer's alert always ends (24 hours unless they choose).
  const [newAlertExpiry, setNewAlertExpiry] = useState('24')
  const [newAlertCustomEnd, setNewAlertCustomEnd] = useState('')
  const [newAlertScope, setNewAlertScope] = useState('')
  const [newAlertBarangays, setNewAlertBarangays] = useState([])
  const [isMapFullscreen, setIsMapFullscreen] = useState(false)
  const [lastUpdated, setLastUpdated] = useState(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isSharingLocation, setIsSharingLocation] = useState(false)
  const [sharedPosition, setSharedPosition] = useState(null)
  // Shown on the map at all times; uploading it to operations is separate (on duty).
  const livePosition = useLivePosition()
  const livePositionRef = useRef(null)
  livePositionRef.current = livePosition.position
  const sharedPositionRef = useRef(null)
  sharedPositionRef.current = sharedPosition
  const myPosition = (isSharingLocation && sharedPosition) || livePosition.position
  const integrity = useReportIntegrity(reports)
  const watchIdRef = useRef(null)
  const lastSharedRef = useRef(0)
  // Whether sharing was switched on automatically for an assigned SOS (not by
  // the rescuer): it stops by itself when they are no longer on an open SOS.
  const autoSharedRef = useRef(false)
  // SOS IDs for which automatic location sharing has already been initiated,
  // so a manual stop by the rescuer is respected while new assignments auto-share.
  const autoShareAttemptedRef = useRef(new Set())
  const rescuerNavRef = useTabIndicator(activeTab)
  useWakeLock(isSharingLocation)
  // Keeps this phone's notifications (if turned on) linked to this sign-in.
  useEffect(() => { syncPush(lang) }, [lang])
  // The profile (name, password, notifications, help, sign out).
  const [isProfileOpen, setIsProfileOpen] = useState(false)
  const [profileName, setProfileName] = useState('')
  const [avatarPath, setAvatarPath] = useState(null)
  useEffect(() => {
    getMyProfile().then((profile) => {
      setProfileName(profile.display_name ?? '')
      setAvatarPath(profile.avatar_path ?? null)
    }).catch(() => {})
  }, [])
  const profileSaved = (changes) => {
    if ('display_name' in changes) setProfileName(changes.display_name ?? '')
    if ('avatar_path' in changes) setAvatarPath(changes.avatar_path)
  }
  // The guided tour: shown once, after the terms are accepted and the calls
  // have loaded, and again from the profile's How to use LIGTAS.
  const [isTourOpen, setIsTourOpen] = useState(false)
  useEffect(() => {
    if (!canStartTour || reportsLoading || navTarget || isProfileOpen || isTourOpen || tourDone('rescuer')) return undefined
    const timer = setTimeout(() => setIsTourOpen(true), 900)
    return () => clearTimeout(timer)
  }, [canStartTour, reportsLoading, navTarget, isProfileOpen])
  const tourPrepare = {
    calls: () => { setActiveTab('calls'); setSelectedCallId(null) },
    active: () => { setActiveTab('active'); setSelectedCallId(null) },
  }

  const reportsLoadVersion = useRef(0)
  const loadReports = () => {
    const version = ++reportsLoadVersion.current
    return getRescuerIncidentReports()
      .then((data) => {
        if (version !== reportsLoadVersion.current) return
        setReports(data.map((report) => placeReport(report.dispatch_summary
          ? { ...report, location: tr(report.latitude == null ? 'rxDispatchAreaUnavailable' : 'rxDispatchApproximate') }
          : report)))
        setReportsError('')
        setReportsLoadError(null)
        setLastUpdated(new Date())
      })
      .catch((error) => { if (version === reportsLoadVersion.current) setReportsLoadError(error) })
      .finally(() => { if (version === reportsLoadVersion.current) setReportsLoading(false) })
  }
  const loadAlerts = () => getAlerts()
    .then((data) => { setAlerts(data.map(toAlertView)); setAlertsLoadError(null) })
    .catch((error) => setAlertsLoadError(error))
    .finally(() => setAlertsLoading(false))
  const retryReports = () => { setReportsLoadError(null); setReportsLoading(true); loadReports() }
  const retryAlerts = () => { setAlertsLoadError(null); setAlertsLoading(true); loadAlerts() }
  const loadStatuses = () => getRescuerStatuses().then(setStatuses).catch(() => {})
  const loadActivity = () => getRescuerActivity().then(setActivity).catch(() => {})
  const loadPoints = () => getMapPoints().then(setPoints).catch(() => {})
  const loadCenters = () => getEvacuationCenters().then(setCenters).catch(() => {})
  // Live changes come in bursts; each list is read again at most about once
  // a second. A new call, or a call given to you, is read at once.
  const reloadReports = useCoalesced(loadReports)
  const reloadAlerts = useCoalesced(loadAlerts)
  const reloadStatuses = useCoalesced(loadStatuses)
  const reloadActivity = useCoalesced(loadActivity)
  const reloadPoints = useCoalesced(loadPoints)
  const reloadCenters = useCoalesced(loadCenters)
  const loadNotes = (ids) => {
    const wanted = [...new Set(ids)].filter(Boolean)
    if (!wanted.length) return Promise.resolve()
    return getFieldNotes(wanted)
      .then((rows) => setNotes((current) => {
        const next = { ...current }
        wanted.forEach((id) => { next[id] = [] })
        rows.forEach((row) => { next[row.report_id].push(row) })
        return next
      }))
      .catch(() => setNotes((current) => {
        const next = { ...current }
        wanted.forEach((id) => { if (next[id] === undefined) next[id] = [] })
        return next
      }))
  }
  const loadSosMessages = (ids) => {
    const wanted = [...new Set(ids)].filter(Boolean)
    if (!wanted.length) return Promise.resolve()
    return getSosMessages(wanted)
      .then((found) => setSosMessages((current) => (found === null ? null : { ...(current ?? {}), ...found })))
      .catch(() => {})
  }
  const loadBackups = () => {
    const ids = openSosIdsRef.current ? openSosIdsRef.current.split(',') : []
    if (!ids.length) { setBackupRows([]); return Promise.resolve() }
    return getBackupTeams(ids).then((rows) => setBackupRows(rows ?? []), () => {})
  }
  const reloadBackups = useCoalesced(loadBackups)
  const loadSosUpdates = (ids) => {
    const wanted = [...new Set(ids)].filter(Boolean)
    if (!wanted.length) return Promise.resolve()
    return getSosUpdates(wanted)
      .then((rows) => setSosUpdates((current) => {
        const next = { ...current }
        wanted.forEach((id) => { next[id] = [] })
        rows.forEach((row) => { next[row.report_id]?.push(row) })
        return next
      }))
      .catch(() => {})
  }
  // Catches up on anything missed while the phone had LIGTAS in the
  // background, was offline, or lost its live updates for a while.
  useRefreshOnReturn(() => {
    reloadReports()
    reloadAlerts()
    reloadStatuses()
    reloadActivity()
    reloadPoints()
    reloadCenters()
    reloadBackups()
    // Messages on open SOS calls (an "I'm safe" sent while this phone was offline).
    if (openSosIdsRef.current) loadSosMessages(openSosIdsRef.current.split(','))
  }, onRealtimeRecovered)

  // A change to one of your calls that the data no longer shows afterwards.
  const addNotice = (notice) => setNotices((current) => {
    const next = [notice, ...current.filter((item) => item.id !== notice.id)].slice(0, 30)
    saveNotices(myIdRef.current, next)
    return next
  })

  useEffect(() => {
    currentUserId().then((id) => {
      myIdRef.current = id
      setMyId(id)
      setReadIds(readNotificationIds(id))
      setNotices(readNotices(id))
    }).catch(() => {})
    getStaffProfiles().then(setStaff).catch(() => {})
    reloadPoints()
    reloadCenters()
    reloadReports()
    reloadAlerts()
    reloadStatuses()
    reloadActivity()

    const unsubscribeTables = subscribeToTables({
      incident_reports: (change) => {
        // Full row changes are visible only to the assigned teams.
        if (change.new?.id) reloadReports()
      },
      rescuer_dispatch_queue: (change) => {
        const me = myIdRef.current
        const previous = reportsRef.current.find((report) => report.id === (change.new?.id ?? change.old?.id))
        const isNewCall = change.new?.status === 'Verified' && previous?.status !== 'Verified' && !change.new.assigned_to
        const area = tr(change.new?.latitude == null ? 'rxDispatchAreaUnavailable' : 'rxDispatchApproximate')
        if (isNewCall) {
          const critical = change.new.priority === 'Critical'
          pushToast(tr(critical ? 'rxToastCritical' : 'rxToastNew', { type: typeName(change.new), place: area }), critical ? 'urgent' : 'info')
          playAlertChime(critical)
        }
        if (me && change.new?.assigned_to === me && previous?.assigned_to !== me && !isSelfChange(change.new.id)) {
          pushToast(tr('rxToastAssigned', { type: typeName(change.new), place: area }), 'urgent')
          playAlertChime(true)
        }
        if (me && previous?.assigned_to === me && change.new?.assigned_to !== me && change.new?.status === 'Verified' && !isSelfChange(change.new.id)) {
          addNotice({
            id: `moved:${change.new.id}:${Date.now()}`,
            kind: 'update',
            // Worded when shown, in the language chosen then (lib/rescue.js).
            titleKey: 'rxNoticeTaken',
            detailKey: change.new.assigned_to ? 'rxNoticeGiven' : 'rxNoticeBack',
            report: { report_type: change.new.report_type, report_type_other: change.new.report_type_other },
            place: area,
            at: new Date().toISOString(),
            callId: change.new.id,
          })
          pushToast(tr('rxToastMoved', { type: typeName(change.new) }), 'info')
        }
        if (isNewCall || (me && change.new?.assigned_to === me && previous?.assigned_to !== me)) reloadReports.now()
        else reloadReports()
      },
      alerts: (change) => {
        if (change.eventType === 'INSERT' && change.new.severity === 'High') {
          pushToast(tr('rxToastAlert', { title: change.new.title }), 'urgent')
          playAlertChime(true)
          reloadAlerts.now()
        } else {
          reloadAlerts()
        }
      },
      map_points: () => reloadPoints(),
      evacuation_centers: () => reloadCenters(),
      rescuer_status: () => reloadStatuses(),
      // Field notes and assignments (rescuers can read the activity of the calls they see).
      // SOS messaging: a new message on a call on screen.
      // Backup teams: a toast when an admin sends you as backup on an SOS.
      sos_backup_teams: (change) => {
        const me = myIdRef.current
        if (me && change.eventType === 'INSERT' && change.new?.rescuer_id === me) {
          const call = reportsRef.current.find((report) => report.id === change.new.report_id)
          pushToast(tr('rxBackupAddedToast', { place: call?.location ?? '' }), 'urgent')
          playAlertChime(true)
          reloadBackups.now()
          reloadReports.now()
        } else {
          reloadBackups()
        }
      },
      sos_messages: (change) => { if (change.new?.report_id) loadSosMessages([change.new.report_id]) },
      report_events: (change) => {
        reloadActivity()
        if (change.new?.action === 'Field note' && change.new.report_id) loadNotes([change.new.report_id])
        if (/^Backup /.test(change.new?.action ?? '')) {
          reloadBackups()
          if (change.new.action === 'Backup team removed' && change.new.detail === myIdRef.current) pushToast(tr('rxBackupRemovedToast'), 'info')
        }
        // An update from the person on an SOS: on the card at once, and a toast
        // for the team on it (or everyone while nobody has taken it).
        if (change.new?.action === 'SOS update' && change.new.report_id) {
          loadSosUpdates([change.new.report_id])
          const call = reportsRef.current.find((report) => report.id === change.new.report_id)
          if (call && call.status === 'Verified' && (!call.assigned_to || call.assigned_to === myIdRef.current)) {
            pushToast(tr('rxSosUpdateToast', { text: (change.new.detail ?? '').slice(0, 120) }), 'urgent')
          }
        }
        // The person tapped "I'm safe" (safe-checkin-sync migration). The SOS stays open.
        if (change.new?.action === 'Marked safe' && change.new.report_id) {
          loadSosMessages([change.new.report_id])
          const call = reportsRef.current.find((report) => report.id === change.new.report_id)
          if (call && call.status === 'Verified' && (!call.assigned_to || call.assigned_to === myIdRef.current)) {
            pushToast(tr('rxSafeToast', { place: call.location }), 'info')
          }
        }
      },
    })
    // Safety net in case the realtime connection drops in the field.
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        reloadReports()
        reloadActivity()
      }
    }, 60000)
    return () => {
      unsubscribeTables()
      clearInterval(timer)
      if (watchIdRef.current != null) navigator.geolocation.clearWatch(watchIdRef.current)
    }
  }, [])

  const isValidCoords = (coords) => Boolean(coords)
    && Number.isFinite(coords.latitude)
    && Number.isFinite(coords.longitude)
    && Math.abs(coords.latitude) <= 90
    && Math.abs(coords.longitude) <= 180
    && !(coords.latitude === 0 && coords.longitude === 0)

  const recentLocalCoords = () => {
    const candidates = [sharedPositionRef.current, livePositionRef.current]
      .filter((item) => isValidCoords(item) && (!item.at || Date.now() - item.at < 2 * 60 * 1000))
    return candidates[0] ?? null
  }

  // Immediately upload the freshest valid position when assigned to an SOS so
  // the citizen sees the rescuer promptly instead of waiting for the next poll.
  const flushLocationNow = () => {
    const cached = recentLocalCoords()
    if (cached) {
      lastSharedRef.current = Date.now()
      shareRescuerLocation(cached).catch(() => {})
      return true
    }
    if (!navigator.geolocation) return false
    getCurrentPosition().then((coords) => {
      if (!isValidCoords(coords)) return
      setSharedPosition(coords)
      lastSharedRef.current = Date.now()
      shareRescuerLocation(coords).catch(() => {})
    }).catch(() => {})
    return false
  }

  // auto: switched on automatically when assigned to or heading to an SOS, so
  // the citizen sees live rescuer movement right away.
  const startSharing = ({ auto = false, forceUpload = false } = {}) => {
    if (!navigator.geolocation) {
      pushToast(tr(auto ? 'rxAutoShareFailed' : 'rxCannotShare'), 'urgent')
      return
    }
    if (watchIdRef.current != null) {
      navigator.geolocation.clearWatch(watchIdRef.current)
      watchIdRef.current = null
    }
    setIsSharingLocation(true)
    autoSharedRef.current = auto
    let announced = false
    let receivedWatchFix = false
    let highAccuracy = true

    const announceAuto = () => {
      if (auto && !announced) {
        announced = true
        pushToast(tr('rxAutoShareOn'), 'info')
      }
    }

    // Upload an already-available live GPS fix right away instead of waiting
    // for a cold watchPosition lock.
    const cached = recentLocalCoords()
    if (cached) {
      setSharedPosition(cached)
      announceAuto()
      lastSharedRef.current = Date.now()
      shareRescuerLocation(cached).catch((error) => pushToast(error.message, 'urgent'))
    } else if (forceUpload) {
      lastSharedRef.current = 0
    }

    const startWatch = () => {
      watchIdRef.current = navigator.geolocation.watchPosition(
        (position) => {
          const coords = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracy: position.coords.accuracy,
            at: Date.now(),
          }
          if (!isValidCoords(coords)) return
          const firstFix = !receivedWatchFix
          receivedWatchFix = true
          setSharedPosition(coords)
          announceAuto()
          // Upload the first fresh fix right away; thereafter at most every 5 s
          // while on an open SOS, or every 20 s otherwise.
          const minInterval = onOpenSosRef.current || auto ? SOS_SHARE_MS : SHARE_MS
          if ((firstFix && !cached) || Date.now() - lastSharedRef.current >= minInterval) {
            lastSharedRef.current = Date.now()
            shareRescuerLocation(coords).catch((error) => pushToast(error.message, 'urgent'))
          }
        },
        (error) => {
          if (error?.code === 1) {
            if (watchIdRef.current != null) navigator.geolocation.clearWatch(watchIdRef.current)
            watchIdRef.current = null
            pushToast(tr(auto ? 'rxAutoShareFailed' : 'rxNoLocation'), 'urgent')
            setIsSharingLocation(false)
            return
          }
          // High-accuracy GPS can time out indoors or on desktop: fall back to
          // network positioning once so sharing does not stall indefinitely.
          if (highAccuracy && !receivedWatchFix) {
            highAccuracy = false
            if (watchIdRef.current != null) navigator.geolocation.clearWatch(watchIdRef.current)
            watchIdRef.current = null
            startWatch()
          }
        },
        highAccuracy
          ? { enableHighAccuracy: true, maximumAge: 5000, timeout: 12000 }
          : { enableHighAccuracy: false, maximumAge: 15000, timeout: 15000 },
      )
    }

    startWatch()
  }

  const toggleLocationSharing = async () => {
    autoSharedRef.current = false
    if (isSharingLocation) {
      if (watchIdRef.current != null) navigator.geolocation.clearWatch(watchIdRef.current)
      watchIdRef.current = null
      setIsSharingLocation(false)
      stopSharingRescuerLocation().catch(() => {})
      pushToast(tr('rxSharingStopped'), 'info')
      return
    }
    startSharing({ forceUpload: true })
  }

  // Assigning or going to an SOS turns sharing on immediately (or flushes the
  // latest fix if already sharing), so the citizen sees help right away.
  const shareForSos = (report) => {
    if (report?.report_type !== 'SOS') return
    if (report.id) autoShareAttemptedRef.current.add(report.id)
    if (!isSharingLocation && watchIdRef.current == null) startSharing({ auto: true, forceUpload: true })
    else flushLocationNow()
  }

  // While sharing and on an open SOS: a fresh position at least every 30 s,
  // even standing still. A new fix is asked for, so an old one never looks live.
  const backupsOf = (reportId) => backupRows.filter((row) => row.report_id === reportId)
  const myBackupOn = (report) => (myId && report.report_type === 'SOS' && report.status === 'Verified' ? backupRows.find((row) => row.report_id === report.id && row.rescuer_id === myId) ?? null : null)
  const myOpenSosList = reports.filter((report) => report.report_type === 'SOS' && report.status === 'Verified' && myId && (report.assigned_to === myId || myBackupOn(report)))
  const myOpenSosKey = myOpenSosList.map((report) => report.id).sort().join(',')
  const onOpenSos = myOpenSosList.length > 0
  onOpenSosRef.current = onOpenSos

  // If useLivePosition acquires a fresh GPS fix while we are actively sharing
  // on an open SOS and watchPosition has not uploaded yet (or is due), upload
  // it immediately so the citizen does not wait on a cold watcher lock.
  useEffect(() => {
    const fix = livePosition.position
    if (!isSharingLocation || !onOpenSos || !isValidCoords(fix)) return
    if (Date.now() - lastSharedRef.current < SOS_SHARE_MS) return
    setSharedPosition(fix)
    lastSharedRef.current = Date.now()
    shareRescuerLocation(fix).catch(() => {})
  }, [isSharingLocation, onOpenSos, livePosition.position])

  // Automatically begin sharing as soon as this rescuer is assigned an open
  // SOS (whether self-claimed, dispatched by an admin, added as backup, or
  // restored after a reload), without fighting an explicit manual stop.
  useEffect(() => {
    const activeIds = myOpenSosKey ? myOpenSosKey.split(',') : []
    const activeSet = new Set(activeIds)
    for (const id of [...autoShareAttemptedRef.current]) {
      if (!activeSet.has(id)) autoShareAttemptedRef.current.delete(id)
    }
    const newlyAssigned = activeIds.filter((id) => !autoShareAttemptedRef.current.has(id))
    if (!newlyAssigned.length) return
    newlyAssigned.forEach((id) => autoShareAttemptedRef.current.add(id))
    if (!isSharingLocation && watchIdRef.current == null) startSharing({ auto: true, forceUpload: true })
    else flushLocationNow()
  }, [myOpenSosKey])
  // The SOS ended (resolved, cancelled, handed back or left): sharing that went
  // on for it stops, so the phone no longer sends its position. Sharing the
  // rescuer turned on themselves (on duty) keeps going.
  const wasOnOpenSosRef = useRef(false)
  useEffect(() => {
    const ended = wasOnOpenSosRef.current && !onOpenSos
    wasOnOpenSosRef.current = onOpenSos
    if (!ended || !autoSharedRef.current || !isSharingLocation) return
    if (watchIdRef.current != null) navigator.geolocation.clearWatch(watchIdRef.current)
    watchIdRef.current = null
    autoSharedRef.current = false
    setIsSharingLocation(false)
    stopSharingRescuerLocation().catch(() => {})
    pushToast(tr('rxAutoShareStopped'), 'info')
  }, [onOpenSos])
  // Reports of the same incident by different people (lib/clusters.js).
  const incidentGroupsNow = incidentGroups(reports)
  // "Still here" for admins, now and every 5 minutes while LIGTAS is on screen.
  useEffect(() => {
    const ping = () => { if (document.visibilityState === 'visible' && navigator.onLine) touchRescuerPresence().catch(() => {}) }
    ping()
    const timer = setInterval(ping, PRESENCE_MS)
    document.addEventListener('visibilitychange', ping)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', ping) }
  }, [])
  // The database only shares an SOS conversation with its assigned teams.
  const conversationFor = (report) => (sosMessages && !report.dispatch_summary && report.report_type === 'SOS' && report.status === 'Verified' ? {
    messages: sosMessages[report.id] ?? [],
    canSend: report.assigned_to === myId || Boolean(myBackupOn(report)),
    onSend: (kind, body) => sendSosMessage(report.id, kind, body).then(() => loadSosMessages([report.id])),
  } : null)
  // Backup summaries are tracked independently from private conversations.
  const openSosIds = reports.filter((report) => report.report_type === 'SOS' && report.status === 'Verified').map((report) => report.id).join(',')
  openSosIdsRef.current = openSosIds
  const privateSosIds = reports.filter((report) => !report.dispatch_summary && report.report_type === 'SOS' && report.status === 'Verified').map((report) => report.id).join(',')
  useEffect(() => {
    reloadBackups()
  }, [openSosIds])
  useEffect(() => {
    if (privateSosIds) {
      loadSosUpdates(privateSosIds.split(','))
      loadSosMessages(privateSosIds.split(','))
    }
  }, [privateSosIds])
  useEffect(() => {
    if (!isSharingLocation || !onOpenSos || !navigator.geolocation) return undefined
    let alive = true
    let inFlight = false
    const timer = setInterval(() => {
      if (inFlight || Date.now() - lastSharedRef.current < HEARTBEAT_MS) return
      const freshLive = [sharedPositionRef.current, livePositionRef.current]
        .find((item) => isValidCoords(item) && item.at && Date.now() - item.at < HEARTBEAT_MS)
      if (freshLive) {
        setSharedPosition(freshLive)
        lastSharedRef.current = Date.now()
        shareRescuerLocation(freshLive).catch(() => {})
        return
      }
      inFlight = true
      getCurrentPosition()
        .then((coords) => {
          if (!alive || !isValidCoords(coords)) return
          setSharedPosition(coords)
          lastSharedRef.current = Date.now()
          return shareRescuerLocation(coords)
        })
        .catch(() => {})
        .finally(() => { inFlight = false })
    }, HEARTBEAT_CHECK_MS)
    return () => { alive = false; clearInterval(timer) }
  }, [isSharingLocation, onOpenSos])

  // Stop sharing first so operations never sees a team that has signed off.
  const signOut = async () => {
    if (watchIdRef.current != null) navigator.geolocation.clearWatch(watchIdRef.current)
    watchIdRef.current = null
    if (isSharingLocation) await stopSharingRescuerLocation().catch(() => {})
    return onSignOut()
  }

  const refresh = async () => {
    setIsRefreshing(true)
    await Promise.all([loadReports(), loadAlerts(), loadStatuses(), loadActivity()])
    setIsRefreshing(false)
  }

  const staffName = (id) => staff.find((person) => person.id === id)?.display_name || t('anotherTeam')
  const activeReports = reports.filter((report) => report.status === 'Verified')
  const openReports = activeReports.filter((report) => report.assigned_to !== myId && !myBackupOn(report))
  const unclaimedCount = activeReports.filter((report) => !report.assigned_to).length
  const myReports = activeReports.filter((report) => myId && (report.assigned_to === myId || myBackupOn(report))).sort(byUrgency)
  const resolvedReports = reports.filter((report) => report.status === 'Resolved')
  const visibleCalls = filterCalls(openReports, filters, { myPosition })
  const filtersChanged = JSON.stringify({ ...filters, sort: 'urgency' }) !== JSON.stringify(DEFAULT_CALL_FILTERS)
  const moreFiltersSet = ['team', 'within', 'sort', 'check', 'since', 'barangay'].filter((key) => filters[key] !== DEFAULT_CALL_FILTERS[key]).length
  // Only open calls with a position can be shown on the field map.
  const selectedCall = activeReports.find((report) => report.id === selectedCallId && report.latitude != null) ?? null
  const urgentAlerts = alerts.filter((alert) => alert.accent === 'red')
  const visibleAlerts = alertFilter === 'urgent' ? alerts.filter((alert) => alert.severity !== 'Low Severity') : alerts
  const latestUrgentAlert = urgentAlerts[0]
  const hour = new Date().getHours()
  const greeting = t(hour < 12 ? 'rxGoodMorning' : hour < 18 ? 'rxGoodAfternoon' : 'rxGoodEvening')
  const myName = staff.find((person) => person.id === myId)?.display_name
  const myStatus = availabilityOf(statuses, myId)

  // Field notes for your active calls, kept current.
  const myCallIds = myReports.map((report) => report.id).join(',')
  useEffect(() => {
    if (myCallIds) loadNotes(myCallIds.split(','))
  }, [myCallIds])

  // ---------- Availability ----------
  const changeAvailability = async (availability, { quiet = false } = {}) => {
    setAvailabilitySaving(availability)
    setAvailabilityError('')
    try {
      const saved = await setMyAvailability(availability)
      setStatuses((current) => [...current.filter((status) => status.rescuer_id !== saved.rescuer_id), saved])
      if (!quiet) pushToast(tr('rxNowSeenAs', { status: availabilityLabel(availability, langRef.current).toLowerCase() }), 'success')
    } catch (error) {
      if (!quiet) setAvailabilityError(error.message)
    } finally {
      setAvailabilitySaving('')
    }
  }
  // Taking a call makes you Responding; finishing your last one makes you
  // Available again (unless you set yourself Unavailable meanwhile).
  const respondingNow = () => { if (myStatus?.availability !== 'Responding') changeAvailability('Responding', { quiet: true }) }
  const maybeAvailable = (finishedId) => {
    const others = myReports.filter((report) => report.id !== finishedId)
    if (!others.length && myStatus?.availability === 'Responding') changeAvailability('Available', { quiet: true })
  }

  // ---------- Notifications ----------
  const notifications = buildNotifications({ calls: reports, alerts, events: activity, notices, myId, staffName, typeLabel: typeName, lang })
  const markRead = (ids) => setReadIds((current) => {
    const next = [...new Set([...current, ...ids])]
    saveNotificationIds(myIdRef.current, next)
    return next
  })
  const openNotification = (item) => {
    markRead([item.id])
    if (item.kind === 'alert') {
      setActiveTab('alerts')
      return
    }
    const call = reports.find((report) => report.id === item.callId)
    if (!call || call.status !== 'Verified') {
      pushToast(tr('rxCallClosed'), 'info')
      return
    }
    const tab = call.assigned_to === myId || myBackupOn(call) ? 'active' : 'calls'
    if (tab === 'calls') setFilters({ ...DEFAULT_CALL_FILTERS, team: 'all' })
    setActiveTab(tab)
    setTimeout(() => document.querySelector(`[data-call-id="${call.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 120)
  }

  // ---------- Call actions ----------
  const applyUpdate = async (reportId, action, { privateAccessEnds = false } = {}) => {
    setUpdatingReportId(reportId)
    setReportsError('')
    try {
      const updated = await action()
      if (privateAccessEnds) {
        setReports((current) => current.filter((report) => report.id !== reportId))
        loadReports()
      } else {
        setReports((current) => current.map((report) => report.id === reportId ? placeReport({ ...report, ...updated }) : report))
      }
      return true
    } catch (error) {
      setReportsError(error.message)
      return false
    } finally {
      setUpdatingReportId(null)
    }
  }

  const claim = async (report) => {
    markSelfChange(report.id)
    setUpdatingReportId(report.id)
    try {
      const updated = await claimIncidentReport(report.id)
      setReports((current) => current.map((item) => item.id === report.id ? placeReport(updated) : item))
      reloadReports.now()
      markRead([`call:${report.id}`])
      pushToast(tr('rxTookCall', { type: typeName(report) }), 'success')
      respondingNow()
      if (report.report_type === 'SOS') shareForSos(report)
      setActiveTab('active')
    } catch (error) {
      selfChangesRef.current.delete(report.id)
      // Usually another team was faster: say so (a toast, so the refreshed
      // queue below does not wipe it), then show the queue as it is now.
      pushToast(error.messageKey ? tr(error.messageKey, error.messageVars) : error.message, 'urgent')
      loadReports()
    } finally {
      setUpdatingReportId(null)
    }
  }
  const release = async (report) => {
    const sure = await confirm({
      title: tr('rxReturnTitle', { type: report.report_type === 'SOS' ? 'SOS' : typeName(report).toLowerCase() }),
      message: tr('rxReturnText'),
      confirmLabel: tr('rxReturnConfirm'),
      cancelLabel: tr('cancel'),
      tone: 'warning',
      icon: 'refresh',
      // Accountability: why the call goes back (admins see it in the activity log).
      reasons: tr('rxReturnReasons'),
      reasonLabel: tr('rxReturnReasonLabel'),
      otherLabel: tr('rxReturnOther'),
      otherPlaceholder: tr('rxReturnOtherHint'),
    })
    if (!sure) return
    const reason = typeof sure === 'string' ? sure : null
    markSelfChange(report.id)
    const ok = await applyUpdate(report.id, () => releaseIncidentReport(report.id, reason), { privateAccessEnds: true })
    if (ok) {
      pushToast(tr('rxReturned', { type: typeName(report) }), 'info')
      maybeAvailable(report.id)
    }
  }
  // Navigating to your own call keeps its stage up to date for operations:
  // starting marks it "En route", and arrival offers "On scene".
  const isMyCall = (report) => report && myId && report.assigned_to === myId && report.status === 'Verified'
  const startedNavigation = (report) => {
    const backup = report && myBackupOn(report)
    if (backup?.stage === 'Assigned') advanceBackup(report, 'En route')
    if (isMyCall(report) && report.response_stage === 'Assigned') {
      applyUpdate(report.id, () => updateIncidentReport(report.id, { response_stage: 'En route' }))
        .then((ok) => {
          if (!ok) return
          pushToast(tr('rxMarkedEnRoute'), 'success')
          shareForSos(report)
        })
    }
  }
  const markOnScene = async (report) => {
    const ok = await applyUpdate(report.id, () => updateIncidentReport(report.id, { response_stage: 'On scene' }))
    if (!ok) throw new Error(tr('rxOnSceneFailed'))
    pushToast(tr('rxMarkedOnScene'), 'success')
  }
  // A backup team marks itself on the way / arrived (its own stage, which the
  // person sees); only the lead moves the SOS itself on or closes it.
  const advanceBackup = async (report, next) => {
    setUpdatingReportId(report.id)
    setReportsError('')
    try {
      await setBackupStage(report.id, next)
      setBackupRows((rows) => rows.map((row) => (row.report_id === report.id && row.rescuer_id === myId ? { ...row, stage: next } : row)))
      pushToast(tr(stageDone[next]), 'success')
      respondingNow()
      if (next === 'En route') shareForSos(report)
      return true
    } catch (error) {
      setReportsError(error.message)
      return false
    } finally {
      setUpdatingReportId(null)
    }
  }
  const leaveBackup = async (report) => {
    const reason = await confirm({
      title: tr('rxBackupLeaveTitle'),
      message: tr('rxBackupLeaveText'),
      confirmLabel: tr('rxBackupLeaveConfirm'),
      cancelLabel: tr('cancel'),
      tone: 'warning',
      icon: 'refresh',
      // Accountability: admins review why a backup team left.
      reasons: tr('rxReturnReasons'),
      reasonLabel: tr('rxReturnReasonLabel'),
      otherLabel: tr('rxReturnOther'),
      otherPlaceholder: tr('rxReturnOtherHint'),
    })
    if (typeof reason !== 'string') return
    setUpdatingReportId(report.id)
    setReportsError('')
    try {
      await leaveBackupTeam(report.id, reason)
      setBackupRows((rows) => rows.filter((row) => !(row.report_id === report.id && row.rescuer_id === myId)))
      setReports((current) => current.filter((item) => item.id !== report.id))
      reloadReports.now()
      pushToast(tr('rxBackupLeft'), 'info')
      maybeAvailable(report.id)
    } catch (error) {
      setReportsError(error.message)
    } finally {
      setUpdatingReportId(null)
    }
  }
  // The call being navigated to, with its latest stage.
  const navReport = navTarget && reports.find((report) => report.id === navTarget.id && !report.dispatch_summary)
  useEffect(() => {
    if (navTarget && !navReport) setNavTarget(null)
  }, [navTarget, navReport])
  const advance = (report) => {
    const next = nextStage[report.response_stage ?? 'Assigned']
    return applyUpdate(report.id, () => updateIncidentReport(report.id, { response_stage: next }))
      .then((ok) => {
        if (!ok) return
        pushToast(tr(stageDone[next]), 'success')
        if (next === 'En route') shareForSos(report)
      })
  }
  const openResolve = (report) => {
    setResolvingReport(report)
    setResolutionNote('')
    setResolutionOutcome('')
    setResolveError('')
  }
  const submitResolution = async (event) => {
    event.preventDefault()
    const report = resolvingReport
    if (!resolutionOutcome) {
      setResolveError(tr('rxChooseOutcome'))
      return
    }
    if (needsClosingReason(report, resolutionOutcome) && resolutionNote.trim().length < 3) {
      setResolveError(tr('rxReasonNeeded'))
      return
    }
    setResolveError('')
    const ok = await applyUpdate(report.id, () => resolveIncidentReport(report.id, resolutionNote, resolutionOutcome), { privateAccessEnds: true })
    if (ok) {
      setResolvingReport(null)
      setResolutionNote('')
      setResolutionOutcome('')
      pushToast(tr('rxResolvedToast'), 'success')
      maybeAvailable(report.id)
    }
  }
  const saveFieldNote = async (reportId, note) => {
    await addFieldNote(reportId, note)
    await loadNotes([reportId])
  }

  const toggleNewAlertBarangay = (name) => {
    const next = newAlertBarangays.includes(name) ? newAlertBarangays.filter((item) => item !== name) : [...newAlertBarangays, name]
    setNewAlertBarangays(next)
    setNewAlertScope(next.length ? 'some' : '')
    setAlertsError('')
  }
  const chooseNewAlertWholeTown = () => {
    setNewAlertScope((current) => (current === 'all' ? '' : 'all'))
    setNewAlertBarangays([])
    setAlertsError('')
  }

  const addAlert = async (event) => {
    event.preventDefault()
    const formData = new FormData(event.currentTarget)
    const severity = formData.get('severity')
    const typeProblem = alertTypeProblem(newAlertType, newAlertTypeOther, lang)
    // Checked against the time of sending, as on the admin form (24 h cap for rescuers).
    const expiry = expiryFor(newAlertExpiry, newAlertCustomEnd, Date.now(), lang, 24)
    const problem = typeProblem || expiry.error || (!newAlertScope ? t('rxChooseWhere') : '')
    if (problem) {
      setAlertsError(problem)
      return
    }
    if (newAlertScope === 'all' && severity === 'High') {
      const sure = await confirm({
        title: t('rxWholeTownConfirmTitle'),
        message: t('rxWholeTownConfirmText', { total: BARANGAYS.length }),
        confirmLabel: t('rxWholeTownConfirm'),
        cancelLabel: t('cancel'),
        tone: 'warning',
        icon: 'bell',
      })
      if (!sure) return
    }
    setIsAlertSaving(true)
    setAlertsError('')
    try {
      await publishAlert({
        alertType: newAlertType,
        alertTypeOther: newAlertType === 'Other' ? newAlertTypeOther.trim() : null,
        severity,
        title: formData.get('title').trim(),
        message: formData.get('description').trim(),
        location: formData.get('location').trim(),
        targetRoles: ['citizen', 'rescuer'],
        barangays: newAlertScope === 'all' ? null : newAlertBarangays,
        expiresAt: expiry.expiresAt,
        photo: newAlertPhoto,
      })
      setIsAlertFormOpen(false)
      setNewAlertType('Flood')
      setNewAlertTypeOther('')
      setNewAlertPhoto(null)
      setNewAlertExpiry('24')
      setNewAlertCustomEnd('')
      setNewAlertScope('')
      setNewAlertBarangays([])
      loadAlerts()
    } catch (error) {
      setAlertsError(error?.messageKey ? t(error.messageKey) : error instanceof Error ? error.message : tr('rxPublishFailed'))
    } finally {
      setIsAlertSaving(false)
    }
  }

  const tabs = [
    { id: 'calls', label: t('rxTabCalls'), icon: 'calls', count: unclaimedCount },
    { id: 'active', label: t('rxTabActive'), icon: 'navigate', count: myReports.length, tone: 'info' },
    { id: 'map', label: t('rxTabMap'), icon: 'map' },
    { id: 'history', label: t('rxTabHistory'), icon: 'history' },
    { id: 'alerts', label: t('rxTabAlerts'), icon: 'bell', count: urgentAlerts.length },
  ]

  const renderActions = (report) => {
    const isMine = myId && report.assigned_to === myId
    const isBusy = updatingReportId === report.id
    // In-app road navigation when the call has GPS; Google Maps by address otherwise.
    const navigate = report.latitude != null
      ? <button type="button" class="rx-btn rx-btn--ghost" onClick={() => setNavTarget(report)}><Icon name="navigate" size={18} /> {t('rxNavigate')}</button>
      : <a class="rx-btn rx-btn--ghost" href={directionsUrl(report)} target="_blank" rel="noreferrer"><Icon name="navigate" size={18} /> {t('rxNavigate')}</a>
    if (report.status === 'Resolved') return null
    const backup = myBackupOn(report)
    if (backup) {
      const next = { Assigned: 'En route', 'En route': 'On scene' }[backup.stage]
      return <div class={`rx-call-actions${next ? '' : ' rx-call-actions--single'}`}>
        {navigate}
        {next && <button type="button" class="rx-btn rx-btn--stage" disabled={isBusy} onClick={() => advanceBackup(report, next)}>
          {isBusy ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name={stageButton[backup.stage][1]} size={18} />}
          {t(stageButton[backup.stage][0])}
        </button>}
        <div class="rx-call-secondary">
          <span class="rx-backup-note">{t('rxBackupNote')}</span>
          <button type="button" class="rx-link-button rx-link-button--muted" disabled={isBusy} onClick={() => leaveBackup(report)}>{t('rxBackupLeave')}</button>
        </div>
      </div>
    }
    if (report.assigned_to && !isMine) {
      return null
    }
    if (!report.assigned_to) {
      return <div class="rx-call-actions rx-call-actions--single">
        <button type="button" class="rx-btn rx-btn--accent" disabled={isBusy} onClick={() => claim(report)}>
          {isBusy ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="check" size={18} />} {t('rxAccept')}
        </button>
      </div>
    }
    const stage = report.response_stage ?? 'Assigned'
    return <div class="rx-call-actions">
      {navigate}
      {nextStage[stage]
        ? <button type="button" class="rx-btn rx-btn--stage" disabled={isBusy} onClick={() => advance(report)}>
          {isBusy ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name={stageButton[stage][1]} size={18} />}
          {t(stageButton[stage][0])}
        </button>
        : <button type="button" class="rx-btn rx-btn--resolve" disabled={isBusy} onClick={() => openResolve(report)}>
          <Icon name="check" size={18} /> {t('rxMarkResolved')}
        </button>}
      <div class="rx-call-secondary">
        {stage !== 'In progress' && <button type="button" class="rx-link-button" onClick={() => openResolve(report)}>{t('rxResolveNow')}</button>}
        <button type="button" class="rx-link-button rx-link-button--muted" disabled={isBusy} onClick={() => release(report)}>
          {t('rxReturnCall')}
        </button>
      </div>
    </div>
  }

  const liveLine = <ConnectionStatus as="small" text={t} lastUpdated={lastUpdated} />
  const refreshButton = <button type="button" class={`rx-icon-btn${isRefreshing ? ' is-spinning' : ''}`} onClick={refresh} disabled={isRefreshing} aria-label={t('rxRefreshCalls')} title={t('rxRefresh')}><Icon name="refresh" size={18} /></button>

  const resolveDialogRef = useRef(null)
  useDialogFocus(resolveDialogRef, !!resolvingReport)
  const alertDialogRef = useRef(null)
  useDialogFocus(alertDialogRef, isAlertFormOpen)
  // Escape closes them like a tap outside does (not while saving, and not when
  // a confirmation is open on top).
  useEffect(() => {
    if (!resolvingReport && !isAlertFormOpen) return undefined
    const onKey = (event) => {
      if (event.key !== 'Escape' || document.querySelector('.confirm-backdrop')) return
      if (resolvingReport && !updatingReportId) setResolvingReport(null)
      else if (isAlertFormOpen && !isAlertSaving) setIsAlertFormOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [resolvingReport, isAlertFormOpen, updatingReportId, isAlertSaving])
  return <main class="rx-app">
    <header class="rx-header">
      <a class="rx-brand" href="#rescuer-home" aria-label={t('rxHomeLabel')}><Logo small /><span>LIGTAS <em>Rescue</em></span></a>
      <div class="rx-header-actions">
        <button type="button" class={`rx-duty${isSharingLocation ? ' is-sharing' : ''}`} aria-pressed={isSharingLocation} onClick={toggleLocationSharing} title={isSharingLocation ? t('rxDutyStopTitle') : t('rxDutyStartTitle')}>
          <i /> <span class="rx-duty-long">{isSharingLocation ? t('rxDutySharing') : t('rxDutyShare')}</span><span class="rx-duty-short">{isSharingLocation ? t('rxDutySharingShort') : t('rxDutyShareShort')}</span>
        </button>
        <NotificationBell items={notifications} readIds={readIds} onOpen={openNotification} onMarkAllRead={() => markRead(notifications.map((item) => item.id))} lang={lang} />
        <ProfileButton role="rescuer" lang={lang} name={profileName || myName} photoPath={avatarPath} onClick={() => setIsProfileOpen(true)} />
      </div>
    </header>
    {isProfileOpen && <ProfilePage
      role="rescuer"
      lang={lang}
      setLang={setLang}
      onProfileSaved={profileSaved}
      onClose={() => setIsProfileOpen(false)}
      onSignOut={signOut}
      onStartTour={() => setIsTourOpen(true)}
    />}

    <div class="rx-main" id="rescuer-home">
      {activeTab === 'calls' && <NotificationPrompt role="rescuer" lang={lang} />}

      {/* Never "All clear" when the calls simply could not be loaded. */}
      {activeTab === 'calls' && <section class={`rx-hero${unclaimedCount === 0 && !reportsLoading && !reportsLoadError ? ' is-clear' : ''}`}>
        <span class="rx-hero-greeting">{(profileName || myName) ? t('rxGreetingName', { greeting, name: profileName || myName }) : t('rxGreetingTeam', { greeting })}</span>
        <div class="rx-hero-count">
          <strong>{reportsLoading || reportsLoadError ? '–' : <CountUp value={unclaimedCount} />}</strong>
          <span aria-live="polite">{reportsLoading ? t('rxCheckingCalls') : reportsLoadError ? t('callsLoadFailed') : unclaimedCount === 0 ? t('rxAllClearHero') : unclaimedCount === 1 ? t('rxCallNeedsTeam') : t('rxCallsNeedTeam')}</span>
        </div>
        <div class="rx-hero-meta">
          <button type="button" onClick={() => setActiveTab('active')}><Icon name="navigate" size={14} /> {t('rxActiveForYou', { n: myReports.length })}</button>
          <button type="button" onClick={() => setActiveTab('history')}><Icon name="check" size={14} /> {t('rxResolvedByYou', { n: resolvedReports.filter((report) => report.assigned_to === myId).length })}</button>
          <button type="button" onClick={() => setActiveTab('alerts')}><Icon name="bell" size={14} /> {t(urgentAlerts.length === 1 ? 'rxUrgentAlert' : 'rxUrgentAlerts', { n: urgentAlerts.length })}</button>
        </div>
      </section>}

      {activeTab === 'calls' && <AvailabilityPicker status={myStatus} saving={availabilitySaving} error={availabilityError} onChange={(value) => changeAvailability(value)} lang={lang} />}

      {latestUrgentAlert && activeTab === 'calls' && <button type="button" class="rx-alert-strip" onClick={() => setActiveTab('alerts')}>
        <span class="rx-alert-strip-icon"><Icon name="alert" /></span>
        <span class="rx-alert-strip-copy"><strong>{latestUrgentAlert.title}</strong><small>{latestUrgentAlert.location} · {timeAgo(latestUrgentAlert.createdAt, lang)}</small></span>
        <Icon name="arrow" size={18} />
      </button>}

      {activeTab === 'calls' && <section class="rx-panel" aria-labelledby="rx-calls-title">
        <div class="rx-section-head">
          <div><h2 id="rx-calls-title">{t('rxIncomingCalls')}</h2>{liveLine}</div>
          {refreshButton}
        </div>
        <div class="rx-filters">
          <div class="rx-chip-row" role="group" aria-label={t('rxUrgency')}>
            {URGENCY_FILTERS.map((value) => <button type="button" key={value} class={`rx-filter-chip${value !== 'all' ? ` is-${value.toLowerCase()}` : ''}${filters.urgency === value ? ' is-active' : ''}`} aria-pressed={filters.urgency === value} onClick={() => setFilter('urgency', value)}>
              {value === 'all' ? t('filterAll') : priorityLabel(value, lang)} <b>{(value === 'all' ? openReports : openReports.filter((report) => report.priority === value)).filter((report) => filters.team === 'all' || (filters.team === 'waiting' ? !report.assigned_to : report.assigned_to)).length}</b>
            </button>)}
            <button type="button" class={`rx-filter-chip is-household${filters.vulnerable ? ' is-active' : ''}`} aria-pressed={filters.vulnerable} onClick={() => setFilter('vulnerable', !filters.vulnerable)}><Icon name="heart" size={13} /> {t('rxPriorityHouseholds')}</button>
          </div>
          <div class="rx-filter-row">
            <label class="rx-search"><Icon name="search" size={15} /><input type="search" value={filters.search} placeholder={t('rxSearchCalls')} aria-label={t('rxSearchCallsLabel')} onInput={(event) => setFilter('search', event.currentTarget.value)} /></label>
            <button type="button" class={`rx-filter-toggle${moreFiltersSet ? ' is-set' : ''}`} aria-expanded={showMoreFilters} aria-controls="rx-more-filters" onClick={() => setShowMoreFilters((open) => !open)}>
              <Icon name="list" size={15} /> {t('rxFilters')}{moreFiltersSet ? <b>{moreFiltersSet}</b> : null}
            </button>
          </div>
          <div id="rx-more-filters" class={`rx-filter-row rx-filter-more${showMoreFilters ? ' is-open' : ''}`}>
            <select value={filters.team} aria-label={t('rxStatusLabel')} onChange={(event) => setFilter('team', event.currentTarget.value)}>
              <option value="waiting">{t('rxWaitingTeam')}</option>
              <option value="taken">{t('rxTakenOthers')}</option>
              <option value="all">{t('rxAllOpen')}</option>
            </select>
            <select value={filters.within} aria-label={t('rxDistanceLabel')} disabled={!myPosition} title={myPosition ? undefined : t('rxDistanceNeedsLocation')} onChange={(event) => setFilter('within', event.currentTarget.value)}>
              <option value="any">{myPosition ? t('rxAnyDistance') : t('rxDistanceOff')}</option>
              <option value="1">{t('rxWithinKm', { n: 1 })}</option>
              <option value="3">{t('rxWithinKm', { n: 3 })}</option>
              <option value="5">{t('rxWithinKm', { n: 5 })}</option>
            </select>
            <select value={filters.sort} aria-label={t('rxSortLabel')} onChange={(event) => setFilter('sort', event.currentTarget.value)}>
              <option value="urgency">{t('rxMostUrgent')}</option>
              <option value="nearest" disabled={!myPosition}>{t('rxNearest')}</option>
            </select>
            <select value={filters.check} aria-label={t('rxCheckLabel')} onChange={(event) => setFilter('check', event.currentTarget.value)}>
              <option value="all">{t('rxAnyLabel')}</option>
              {VERIFICATION_LABELS.filter((label) => label !== 'false').map((label) => <option value={label} key={label}>{t('verifyLabels')[label]}</option>)}
            </select>
            <select value={filters.since} aria-label={t('rxSinceLabel')} onChange={(event) => setFilter('since', event.currentTarget.value)}>
              <option value="any">{t('rxAnyTime')}</option>
              <option value="1">{t('rxLastHour')}</option>
              <option value="6">{t('rxLastHours', { n: 6 })}</option>
              <option value="24">{t('rxLast24')}</option>
            </select>
            <select value={filters.barangay} aria-label={t('rxBarangayLabel')} onChange={(event) => setFilter('barangay', event.currentTarget.value)}>
              <option value="">{t('rxAnyBarangay')}</option>
              {BARANGAYS.map((name) => <option value={name} key={name}>{name}</option>)}
            </select>
          </div>
        </div>
        <LoadError error={reportsLoadError} onRetry={retryReports} text={t} />
        {reportsError && <p class="admin-notice" role="alert">{reportsError}</p>}
        {reportsLoading && <LoadingCards label={t('rxLoadingCalls')} />}
        {!reportsLoading && <p class="rx-list-count" role="status">
          {t(openReports.length === 1 ? 'rxCountOne' : 'rxCountMany', { shown: visibleCalls.length, total: openReports.length })}
          {filtersChanged && <button type="button" class="rx-link-button" onClick={() => setFilters(DEFAULT_CALL_FILTERS)}>{t('rxClearFilters')}</button>}
        </p>}
        <div class="rx-call-list">
          {!reportsLoading && visibleCalls.map((report) => <CallCard
            key={report.id}
            report={report}
            myId={myId}
            myPosition={myPosition}
            isTampered={integrity[report.id] === 'tampered'}
            staffName={staffName}
            onShowOnMap={showOnMap}
            actions={renderActions(report)}
            sosUpdates={sosUpdates[report.id]}
            corroboration={corroboration(report, incidentGroupsNow)}
            conversation={conversationFor(report)}
            backups={backupsOf(report.id)}
            lang={lang}
          />)}
          {!reportsLoading && !reportsLoadError && visibleCalls.length === 0 && <EmptyState icon="shield" title={openReports.length ? t('rxNoMatch') : t('rxAllClear')}>
            {openReports.length ? t('rxNoMatchText') : t('rxAllClearText')}
          </EmptyState>}
        </div>
      </section>}

      {activeTab === 'active' && <section class="rx-panel" aria-labelledby="rx-active-title">
        <div class="rx-section-head">
          <div><h2 id="rx-active-title">{t('rxActiveTitle')}</h2>{liveLine}</div>
          {refreshButton}
        </div>
        <LoadError error={reportsLoadError} onRetry={retryReports} text={t} />
        {reportsError && <p class="admin-notice" role="alert">{reportsError}</p>}
        {reportsLoading && <LoadingCards label={t('rxLoadingActive')} />}
        <EvacuationTasks centers={centers} lang={lang} />
        <ActiveOps
          calls={myReports}
          loading={reportsLoading || !!reportsLoadError}
          myId={myId}
          myPosition={myPosition}
          integrity={integrity}
          staffName={staffName}
          notesFor={(id) => notes[id]}
          sosUpdatesFor={(id) => sosUpdates[id]}
          corroborationFor={(call) => corroboration(call, incidentGroupsNow)}
          conversationFor={conversationFor}
          backupsFor={backupsOf}
          renderActions={renderActions}
          onAddNote={saveFieldNote}
          onShowOnMap={showOnMap}
          onGoToCalls={() => setActiveTab('calls')}
          lang={lang}
        />
      </section>}

      {activeTab === 'history' && <section class="rx-panel" aria-labelledby="rx-history-title">
        <div class="rx-section-head">
          <div><h2 id="rx-history-title">{t('rxHistoryTitle')}</h2><small>{t('rxHistorySub')}</small></div>
          {refreshButton}
        </div>
        <LoadError error={reportsLoadError} onRetry={retryReports} text={t} />
        {reportsError && <p class="admin-notice" role="alert">{reportsError}</p>}
        {reportsLoading || reportsLoadError
          ? reportsLoading && <LoadingCards label={t('rxLoadingHistory')} />
          : <RescueHistory calls={resolvedReports} myId={myId} staffName={staffName} notesFor={(id) => notes[id]} onLoadNotes={(id) => { if (notes[id] === undefined) loadNotes([id]) }} lang={lang} />}
      </section>}

      {activeTab === 'map' && <section class="rx-panel rx-map">
        <RescuerSituationMap
          reports={markTampered(activeReports, integrity)}
          points={points}
          centers={centers}
          myPosition={myPosition}
          isFullscreen={isMapFullscreen}
          onToggleFullscreen={() => setIsMapFullscreen((value) => !value)}
          selectedId={selectedCall?.id}
          onSelect={(report) => setSelectedCallId(report.id)}
          t={t}
          lang={lang}
        >
          {selectedCall && <CallSheet
            key={selectedCall.id}
            report={selectedCall}
            myPosition={myPosition}
            points={points}
            reports={reports}
            centers={centers}
            isTampered={integrity[selectedCall.id] === 'tampered'}
            isOnCall={Boolean(myId && (selectedCall.assigned_to === myId || myBackupOn(selectedCall)))}
            actions={renderActions(selectedCall)}
            onClose={() => setSelectedCallId(null)}
            lang={lang}
          />}
        </RescuerSituationMap>
      </section>}

      {activeTab === 'alerts' && <section class="rx-panel" aria-labelledby="rx-alerts-title">
        <div class="rx-section-head">
          <div><h2 id="rx-alerts-title">{t('rxAlertsTitle')}</h2><small>{t('rxActiveUpdates', { n: alerts.length })}</small></div>
          <button type="button" class="rx-btn rx-btn--accent" onClick={() => { setAlertsError(''); setNewAlertPhoto(null); setIsAlertFormOpen(true) }}><Icon name="plus" size={18} /> {t('rxNewAlert')}</button>
        </div>
        <div class="rx-segment" role="group" aria-label={t('rxAlertFilter')}>
          <button type="button" aria-pressed={alertFilter === 'all'} class={alertFilter === 'all' ? 'is-active' : ''} onClick={() => setAlertFilter('all')}>{t('filterAll')} <b>{alerts.length}</b></button>
          <button type="button" aria-pressed={alertFilter === 'urgent'} class={alertFilter === 'urgent' ? 'is-active' : ''} onClick={() => setAlertFilter('urgent')}>{t('filterWarnings')} <b>{alerts.filter((alert) => alert.severity !== 'Low Severity').length}</b></button>
        </div>
        <LoadError error={alertsLoadError} onRetry={retryAlerts} text={t} />
        {alertsError && !isAlertFormOpen && <p class="admin-notice" role="alert">{alertsError}</p>}
        {alertsLoading && <LoadingCards label={t('loadingAlerts')} />}
        <div class="rx-alert-list">
          {!alertsLoading && visibleAlerts.map((alert) => <article class={`rx-alert rx-alert--${alert.accent}`} key={alert.id}>
            <span class="rx-alert-icon"><Icon name={alertIcon(alert)} size={20} /></span>
            <div>
              <span class="alert-item-type">{alertTypeLabel(alert, lang)}</span>
              <div class="rx-alert-title"><h3>{alert.title}</h3><span>{t(SEVERITY_KEYS[alert.severity.replace(' Severity', '')] ?? alert.severity)}</span></div>
              <p>{alert.description}</p>
              {alert.photoPath && <AlertPhoto path={alert.photoPath} title={alert.title} lang={lang} />}
              <AlertAttribution alert={alert} lang={lang} />
              <small><Icon name="pin" size={13} /> {alert.location} · {timeAgo(alert.createdAt, lang)}</small>
            </div>
          </article>)}
          {!alertsLoading && !alertsLoadError && visibleAlerts.length === 0 && <EmptyState icon="bell" title={t('rxNoAlerts')}>{t('rxNoAlertsText')}</EmptyState>}
        </div>
        <SafeCounts lang={lang} />
      </section>}
    </div>

    {resolvingReport && <div class="alert-modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget && !updatingReportId) setResolvingReport(null) }}>
      <section ref={resolveDialogRef} class="alert-modal rx-resolve-dialog" role="dialog" aria-modal="true" aria-labelledby="resolve-title">
        <div class="alert-modal-heading"><div><span class="ops-eyebrow">{typeName(resolvingReport)} · {resolvingReport.location}</span><h2 id="resolve-title">{t('rxResolveTitle')}</h2></div><button type="button" class="alert-modal-close" aria-label={t('close')} disabled={Boolean(updatingReportId)} onClick={() => setResolvingReport(null)}>×</button></div>
        <form class="alert-form" onSubmit={submitResolution}>
          <fieldset class="rx-outcomes">
            <legend>{t('rxWhatCame')}</legend>
            <div>
              {RESCUE_OUTCOMES.map((outcome) => <label key={outcome} class={resolutionOutcome === outcome ? 'is-active' : ''}>
                <input type="radio" name="outcome" value={outcome} checked={resolutionOutcome === outcome} onChange={() => { setResolutionOutcome(outcome); setResolveError('') }} />
                <span class="rx-outcome-dot" aria-hidden="true" />
                <span>{outcomeLabel(outcome, lang)}</span>
              </label>)}
            </div>
          </fieldset>
          {needsClosingReason(resolvingReport, resolutionOutcome)
            ? <label>{t('rxReasonRequired')}<textarea rows="3" maxLength="500" aria-required="true" aria-describedby="resolve-reason-hint" value={resolutionNote} onInput={(event) => { setResolutionNote(event.currentTarget.value); setResolveError('') }} placeholder={t('rxReasonExample')} /><small id="resolve-reason-hint" class="rx-reason-hint">{t('rxReasonHint')}</small></label>
            : <label>{t('rxRemarks')}<textarea rows="3" maxLength="500" value={resolutionNote} onInput={(event) => setResolutionNote(event.currentTarget.value)} placeholder={t('rxRemarksExample')} /></label>}
          <div class="rx-quick-notes">
            {t('rxResolveQuick').map((text) => <button type="button" key={text} onClick={() => setResolutionNote((current) => (current ? `${current}. ${text}` : text).slice(0, 500))}>{text}</button>)}
          </div>
          {(resolveError || reportsError) && <p class="form-error" role="alert">{resolveError || reportsError}</p>}
          <div class="alert-form-actions"><button type="button" class="alert-cancel-button" disabled={Boolean(updatingReportId)} onClick={() => setResolvingReport(null)}>{t('cancel')}</button><button type="submit" class="add-alert-button" disabled={Boolean(updatingReportId)}>{updatingReportId && <span class="btn-spinner" aria-hidden="true" />}{t('rxMarkResolved')}</button></div>
        </form>
      </section>
    </div>}

    {isAlertFormOpen && <div class="alert-modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget && !isAlertSaving) setIsAlertFormOpen(false) }}>
      <section ref={alertDialogRef} class="alert-modal" role="dialog" aria-modal="true" aria-labelledby="alert-form-title">
        <div class="alert-modal-heading"><div><span class="ops-eyebrow">{t('rxSituationUpdate')}</span><h2 id="alert-form-title">{t('rxNewAlert')}</h2></div><button type="button" class="alert-modal-close" aria-label={t('rxCloseAlertForm')} disabled={isAlertSaving} onClick={() => setIsAlertFormOpen(false)}>×</button></div>
        <form class="alert-form" onSubmit={addAlert}>
          <AlertTypeField type={newAlertType} onTypeChange={(value) => { setNewAlertType(value); setAlertsError('') }} other={newAlertTypeOther} onOtherChange={(value) => { setNewAlertTypeOther(value); setAlertsError('') }} lang={lang} />
          <label>{t('rxAlertTitle')}<input name="title" required minLength="2" maxLength="80" placeholder={t('rxAlertTitleExample')} /></label>
          <label>{t('rxSeverity')}<select name="severity" required value={newAlertSeverity} onChange={(event) => setNewAlertSeverity(event.currentTarget.value)}><option value="Low">{t('sevLow')}</option><option value="Moderate">{t('sevModerate')}</option><option value="High">{t('sevHigh')}</option></select></label>
          <label>{t('rxLocation')}<input name="location" required minLength="2" maxLength="160" placeholder={t('rxLocationExample')} /></label>
          <fieldset class="admin-audience">
            <legend>{t('rxNotifyBarangays')}</legend>
            <small class="admin-field-help">{t('rxNotifyBarangaysPick')}</small>
            <div class="alert-audience-chips alert-scope-all">
              <label class={`alert-audience-chip${newAlertScope === 'all' ? ' is-checked' : ''}`}>
                <input type="checkbox" name="whole_town" checked={newAlertScope === 'all'} onChange={chooseNewAlertWholeTown} />
                {newAlertScope === 'all' && <Icon name="check" size={14} />}
                {t('rxAllBarangays')}
              </label>
            </div>
            <p class={`alert-scope-status${newAlertScope ? '' : ' is-empty'}`} role="status">{newAlertScope === 'all'
              ? t('rxScopeAll', { total: BARANGAYS.length })
              : newAlertScope === 'some' ? t('rxScopeSome', { count: newAlertBarangays.length, total: BARANGAYS.length }) : t('rxScopeNone')}</p>
            <div class="alert-audience-chips">
              {BARANGAYS.map((name) => <label class={`alert-audience-chip${newAlertBarangays.includes(name) ? ' is-checked' : ''}`} key={name}>
                <input type="checkbox" name="barangays" value={name} checked={newAlertBarangays.includes(name)} onChange={() => toggleNewAlertBarangay(name)} />
                {newAlertBarangays.includes(name) && <Icon name="check" size={14} />}
                {name}
              </label>)}
            </div>
          </fieldset>
          <ExpiryField choice={newAlertExpiry} onChoiceChange={(value) => { setNewAlertExpiry(value); setAlertsError('') }} custom={newAlertCustomEnd} onCustomChange={(value) => { setNewAlertCustomEnd(value); setAlertsError('') }} allowNoEnd={false} maxHours={24} lang={lang} />
          <label>{t('rxDetails')}<textarea name="description" required maxLength="1000" rows="4" placeholder={t('rxDetailsExample')} /></label>
          <AlertPhotoField file={newAlertPhoto} onChange={(value) => { setNewAlertPhoto(value); setAlertsError('') }} disabled={isAlertSaving} lang={lang} />
          {alertsError && <p class="form-error" role="alert">{alertsError}</p>}
          <div class="alert-form-actions"><button type="button" class="alert-cancel-button" disabled={isAlertSaving} onClick={() => setIsAlertFormOpen(false)}>{t('cancel')}</button><button type="submit" class="add-alert-button" disabled={isAlertSaving}>{isAlertSaving && <span class="btn-spinner" aria-hidden="true" />}{isAlertSaving ? t('rxPublishing') : t('rxPublish')}</button></div>
        </form>
      </section>
    </div>}

    <nav class="rx-tabbar" aria-label={t('rxSections')} ref={rescuerNavRef}>
      <span class="tab-pill" aria-hidden="true" />
      {tabs.map((tab) => <button type="button" key={tab.id} class={activeTab === tab.id ? 'active' : ''} aria-current={activeTab === tab.id ? 'page' : undefined} onClick={() => setActiveTab(tab.id)}>
        <span class="rx-tab-icon"><Icon name={tab.icon} size={22} /></span>
        {tab.label}
        {tab.count > 0 && <b class={`rx-tab-badge${tab.tone ? ` is-${tab.tone}` : ''}`}>{tab.count}</b>}
      </button>)}
    </nav>
    {navReport && <NavigationView
      destination={{ latitude: navReport.latitude, longitude: navReport.longitude, name: typeName(navReport), location: navReport.location }}
      points={points}
      reports={reports}
      publicReports={publicRoutingHazards}
      initialPosition={myPosition}
      onStart={() => startedNavigation(navReport)}
      lang={lang}
      arrivalAction={isMyCall(navReport) && !['On scene', 'In progress'].includes(navReport.response_stage)
        ? { label: t('rxMarkOnScene'), run: () => markOnScene(navReport) }
        : navReport && myBackupOn(navReport) && myBackupOn(navReport).stage !== 'On scene'
          ? { label: t('rxMarkOnScene'), run: async () => { if (!(await advanceBackup(navReport, 'On scene'))) throw new Error(tr('rxOnSceneFailed')) } }
          : null}
      onClose={() => setNavTarget(null)}
    />}
    {confirmDialog}
    {isTourOpen && <Tour steps={TOURS.rescuer} lang={lang} prepare={tourPrepare} onClose={() => { markTourDone('rescuer'); setIsTourOpen(false) }} />}
    <ToastStack toasts={toasts} onDismiss={dismissToast} lang={lang} />
  </main>
}
