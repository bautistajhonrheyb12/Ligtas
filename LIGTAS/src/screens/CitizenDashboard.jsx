import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import {
  currentUserId,
  getAlerts,
  getEvacuationCenters,
  getMapPoints,
  getMyCheckin,
  getMyFamily,
  getMyHousehold,
  getMyPriorityMembers,
  getMyProfile,
  getMyReports,
  getPublicIncidentHazards,
  getPublicMapData,
  endGuestSession,
  isNetworkError,
  isSessionEnded,
  markSafe as saveSafeCheckin,
  submitCitizenSos,
  submitIncidentReport,
  onRealtimeRecovered,
  subscribeToTable,
  withdrawIncidentReport,
} from '../lib/supabase.js'
import { useLanguage } from '../lib/i18n.js'
import { EmptyState, LoadError, SavedCopyNotice, useConnectionState, useSavedCopy } from '../components/States.jsx'
import { ConnectionChip } from '../components/OfflineNotice.jsx'
import { flushQueuedReports, getQueuedReports, queuedReportId, removeQueuedReport } from '../lib/offlineQueue.js'
import { onRequestHealth } from '../lib/connection.js'
import { inServiceArea } from '../lib/santaMaria.js'
import {
  CountUp,
  Icon,
  LoadingCards,
  Logo,
  REPORT_TYPE_LABELS,
  ToastStack,
  alertSymbol,
  alertTypeLabel,
  formatDistance,
  isCurrentAlert,
  playAlertChime,
  timeAgo,
  toAlertView,
  useLivePosition,
  useOnlineStatus,
  useCoalesced,
  useRefreshOnReturn,
  useTabIndicator,
  useAlertClock,
  useToasts,
} from '../lib/ui.jsx'
import { NavigationView } from '../components/NavigationView.jsx'
import { isRoughFix } from '../lib/map.js'
import { findEvacuationRoute, nearestCenters as rankNearestCenters } from '../lib/evacuation.js'
import { hazardZones } from '../lib/hazards.js'
import { distanceM, formatMeters, formatMinutes } from '../lib/navigation.js'
import { CitizenMap } from './citizen/CitizenMap.jsx'
import { CenterKindChip, CentersDirectory, capacityLine } from '../components/CentersDirectory.jsx'
import { OCCUPANT_LIMIT, addressParts, canNavigateToCenter, centerAvailabilityKey, centerLoad, centerTitle } from '../lib/centers.js'
import { MyReports } from './citizen/MyReports.jsx'
import { PreparePanel } from './citizen/PreparePanel.jsx'
import { PriorityQuestion } from './citizen/Priority.jsx'
import { useSosLiveShare } from '../lib/useSosLiveShare.js'
import { useSosTracking } from '../lib/useSosTracking.js'
import { SOS_FALLBACK_MS } from '../lib/sosTracking.js'
import { StandingBanner } from '../components/AccountStanding.jsx'
import { SosPeek, SosTracking } from './citizen/SosTracking.jsx'
import { ConfirmAction } from '../components/ConfirmDialog.jsx'
import { TermsGate } from '../components/TermsGate.jsx'
import { LEGAL_VERSION, needsTermsAcceptance } from '../lib/legal.js'
import { ReportDialog } from './citizen/ReportDialog.jsx'
import { reportLimitReached } from '../lib/limits.js'
import { SosDialog } from './citizen/SosDialog.jsx'
import { GuestSosDialog } from './citizen/GuestSosDialog.jsx'
import { rescueHotline } from '../lib/hotlines.js'
import { NotificationPrompt } from '../components/PhoneSetup.jsx'
import { EmergencyContactsPage } from './citizen/EmergencyContacts.jsx'
import { FamilyStatus } from './citizen/Family.jsx'
import { HouseholdPage, consentIsOld } from './citizen/Household.jsx'
import { Tour } from '../components/Tour.jsx'
import { ProfileButton, ProfilePage } from '../components/Profile.jsx'
import { TOURS, markTourDone, tourDone } from '../lib/tours.js'
import { syncPush } from '../lib/push.js'
import { AlertPhoto } from '../components/AlertFields.jsx'
import { AlertAttribution } from '../components/AlertAttribution.jsx'
import { barangayKey } from '../lib/barangays.js'
import { isDarkLook, useTheme } from '../lib/theme.js'

const severityKeys = { High: 'sevHigh', Moderate: 'sevModerate', Low: 'sevLow' }
const statusKeys = { Pending: 'statusPending', Paused: 'statusPaused', Verified: 'statusVerified', Resolved: 'statusResolved', Rejected: 'statusRejected', Cancelled: 'statusCancelled' }

function alertMatchesArea(alert, barangay) {
  if (!alert.barangays?.length) return true
  return Boolean(barangay) && alert.barangays.some((item) => barangayKey(item) === barangayKey(barangay))
}

// Guest mode (guest set): the same screen without an account. The map,
// evacuation centres, public alerts, hotlines and Prepare come from the public
// data (public_map_data); an SOS starts a temporary guest sign-in that follows
// that one rescue and ends after it. Everything tied to an account (reports,
// family, household, priority, notifications, profile) is left out here and
// refused by the database for guests.
//   guest: { hasSession, startTab, startSos, onLogin, onRegister, onLeave }
// How often the public map is read again in guest mode (no live updates there).
const GUEST_REFRESH_MS = 60000
// The saved lists (keys in lib/supabase.js) whose age the screen must say.
const SAVED_LISTS = ['alerts:', 'evacuation-centers', 'map-points', 'public-map', 'family:', 'my-reports:', 'my-checkin:']
const SAVED_HAZARD_LISTS = ['map-points', 'public-map']

export function CitizenDashboard({ onSignOut, notice = null, onNoticeShown, guest = null, startSos = false }) {
  const isGuest = Boolean(guest)
  const { lang, setLang, t } = useLanguage()
  // Realtime callbacks are created once; read translations through a ref so they follow language changes.
  const tRef = useRef(t)
  tRef.current = t
  const tr = (...args) => tRef.current(...args)
  const isOnline = useOnlineStatus()
  // Offline, can't reach the server, weak or reconnecting (header chip, SOS panel).
  const connection = useConnectionState()
  // Lists from the copy saved on this phone (the server could not be reached):
  // said on every tab, and route plans do not count such hazards as current.
  const savedCopy = useSavedCopy(SAVED_LISTS)
  const savedHazards = useSavedCopy(SAVED_HAZARD_LISTS)
  const [toasts, pushToast, dismissToast] = useToasts()
  // A message from the app shell, shown once (e.g. "Email confirmed" after
  // the confirmation link).
  useEffect(() => {
    if (!notice) return
    pushToast(tr(notice), 'success')
    onNoticeShown?.()
  }, [notice])
  const [activeTab, setActiveTab] = useState(() => guest?.startTab ?? 'home')
  // Guest mode: whether this phone has a guest sign-in (after an SOS), and
  // whether SOS without an account is turned on.
  const [guestSession, setGuestSession] = useState(Boolean(guest?.hasSession))
  // null until the public map data has loaded (the SOS form waits on it).
  const [guestSosEnabled, setGuestSosEnabled] = useState(null)
  // Light or dark (citizens choose in Profile; guests in the header).
  const [, setTheme] = useTheme()
  // The sheet on phones: 'collapsed' (SOS/Report bar and tabs), 'partial'
  // (about half the screen, the map still in view) or 'full'. It changes only
  // when the person moves it or picks a tab, never on a GPS or tracking update.
  const [sheetState, setSheetState] = useState(() => (guest?.startTab && guest.startTab !== 'home' ? 'full' : 'collapsed'))
  const isSheetExpanded = sheetState !== 'collapsed'
  const setIsSheetExpanded = (open) => setSheetState(open ? 'full' : 'collapsed')
  const [isMapFullscreen, setIsMapFullscreen] = useState(false)
  const citizenNavRef = useTabIndicator(activeTab)
  const sheetTouchStartRef = useRef(null)
  const sheetWasDraggedRef = useRef(false)

  const [profile, setProfile] = useState(null)
  const [allAlerts, setAlerts] = useState([])
  // Only alerts that have not ended; an alert disappears at its end time.
  const alertClock = useAlertClock(allAlerts)
  const alerts = allAlerts.filter((alert) => isCurrentAlert(alert, alertClock))
  const [alertsLoading, setAlertsLoading] = useState(true)
  const [alertsError, setAlertsError] = useState('')
  const [alertFilter, setAlertFilter] = useState('all')
  const [centers, setCenters] = useState([])
  // Centers that failed to load are not the same as no centers: say so, with Try again.
  const [centersLoadError, setCentersLoadError] = useState(null)
  const [centersLoading, setCentersLoading] = useState(true)
  const [points, setPoints] = useState([])
  // Danger zones and closed roads that failed to load: an empty map would look safe.
  const [pointsLoadError, setPointsLoadError] = useState(null)
  const [pointsLoading, setPointsLoading] = useState(true)
  const [myReports, setMyReports] = useState([])
  const [reportsLoading, setReportsLoading] = useState(true)
  const [reportsError, setReportsError] = useState('')
  const [myId, setMyId] = useState(null)
  const myIdRef = useRef(null)
  const [queuedReports, setQueuedReports] = useState([])
  const [checkin, setCheckin] = useState(null)
  const [isSavingCheckin, setIsSavingCheckin] = useState(false)
  // People in the household who need priority rescue, with their review status.
  const [priorityMembers, setPriorityMembers] = useState([])
  // The household's home pin and landmark (null until saved).
  const [household, setHousehold] = useState(null)
  const priorityMembersRef = useRef([])

  // Followed continuously so the person always sees themselves on the map.
  const livePosition = useLivePosition()
  const userPosition = livePosition.position
  const [wantsMyLocation, setWantsMyLocation] = useState(false)
  const isLocating = wantsMyLocation && !userPosition
  const isOutsideArea = Boolean(userPosition) && !inServiceArea(userPosition.latitude, userPosition.longitude)
  // After an SOS, the phone keeps sharing where the person is with rescuers.
  const sosLive = useSosLiveShare({ reports: myReports, position: userPosition, isOnline })
  // The rescuer coming to the person's open SOS (panel below and on the map).
  const sosTracking = useSosTracking({ reports: myReports })
  // One open SOS per person: pressing SOS again opens this one (SosDialog).
  const openSos = sosTracking.mode === 'waiting' || sosTracking.mode === 'tracking' ? sosTracking.report : null
  const openSosStep = openSos ? sosTracking.timeline.find((step) => step.current)?.key ?? null : null
  // A paused receipt stays visible without enabling team tracking or live location sharing.
  const latestSos = myReports.find((report) => report.report_type === 'SOS')
  const pausedSos = !openSos && latestSos?.status === 'Paused' && Date.now() - new Date(latestSos.created_at).getTime() < 60 * 60 * 1000
  // Keeps this phone's notifications (if turned on) linked to this sign-in and language.
  useEffect(() => { if (!isGuest) syncPush(lang) }, [lang])
  const [focusTarget, setFocusTarget] = useState(null)
  // The SOS form at once: #map/sos (public map), or "Send an SOS" on the
  // emergency screen (startSos). It still asks for confirmation.
  const [dialog, setDialog] = useState(() => (guest?.startSos || startSos ? 'sos' : null))
  // #map/sos opens the SOS form once; a refresh then reopens the map (and the
  // rescue being followed), not the form again.
  useEffect(() => { if (guest?.startSos && window.location.hash === '#map/sos') window.history.replaceState(window.history.state, '', '#map') }, [])
  // The profile page and the part of it shown first ('main', 'personal'...).
  const [profileView, setProfileView] = useState(null)
  // The evacuation center being navigated to, if any.
  const [navTarget, setNavTarget] = useState(null)
  const navigationOpen = Boolean(navTarget)
  // The center to open in the full list (from a map popup's Details).
  const [centersFocus, setCentersFocus] = useState(null)
  // Travel time by road to each open center (null: no safe road route),
  // worked out from where the person is, avoiding reported hazards.
  const [travelTimes, setTravelTimes] = useState(null)
  const [isFindingSafeCenter, setIsFindingSafeCenter] = useState(false)
  const [isAutoRouting, setIsAutoRouting] = useState(false)
  const [autoRoute, setAutoRoute] = useState(null)
  const [routingHazards, setRoutingHazards] = useState([])
  const [hazardDataCurrent, setHazardDataCurrent] = useState(false)
  const [evacuationSize, setEvacuationSize] = useState(null)
  const [accessibleCenter, setAccessibleCenter] = useState(null)
  const [evacuationMode, setEvacuationMode] = useState('auto')
  const routeRequestRef = useRef(null)
  const autoRouteAbortRef = useRef(null)
  const autoRoutePromiseRef = useRef(null)
  const autoRouteReqIdRef = useRef(0)
  const autoRouteMetaRef = useRef(null)

  // The guided tour: shown once, the first time someone reaches this screen
  // (after the terms and the priority question), and again from Prepare.
  const [isTourOpen, setIsTourOpen] = useState(false)
  const isReadyForTour = Boolean(profile) && !needsTermsAcceptance(profile) && profile.priority_answered_at !== null
  useEffect(() => {
    if (!isReadyForTour || dialog || navTarget || profileView || isTourOpen || tourDone('citizen')) return undefined
    const timer = setTimeout(() => setIsTourOpen(true), 900)
    return () => clearTimeout(timer)
  }, [isReadyForTour, dialog, navTarget, profileView])
  const tourPrepare = {
    map: () => { setIsMapFullscreen(false); setActiveTab('home'); setIsSheetExpanded(false) },
    home: () => { setIsMapFullscreen(false); setActiveTab('home'); setIsSheetExpanded(true) },
    prepare: () => { setIsMapFullscreen(false); setActiveTab('prepare'); setIsSheetExpanded(true) },
  }

  const loadAlerts = () => getAlerts()
    .then((data) => { setAlerts(data.map(toAlertView)); setAlertsError('') })
    .catch((error) => setAlertsError(error))
    .finally(() => setAlertsLoading(false))
  const loadCenters = () => getEvacuationCenters()
    .then((data) => { setCenters(data); setCentersLoadError(null) })
    .catch((error) => setCentersLoadError(error))
    .finally(() => setCentersLoading(false))
  const loadPoints = () => getMapPoints()
    .then((data) => { setPoints(data); setPointsLoadError(null) })
    .catch((error) => setPointsLoadError(error))
    .finally(() => setPointsLoading(false))
  // Guest mode: the map, centres and alerts in one public read.
  const loadPublic = () => getPublicMapData()
    .then((data) => {
      setAlerts(data.alerts.map(toAlertView))
      setCenters(data.centers)
      setPoints(data.points)
      setGuestSosEnabled(data.guestSos)
      setAlertsError('')
      setCentersLoadError(null)
      setPointsLoadError(null)
    })
    .catch((error) => {
      setAlertsError(error)
      setCentersLoadError(error)
      setPointsLoadError(error)
      // Never loaded: the SOS form offers the hotlines instead of waiting.
      setGuestSosEnabled((current) => current ?? false)
    })
    .finally(() => {
      setAlertsLoading(false)
      setCentersLoading(false)
      setPointsLoading(false)
    })
  const reloadPublic = useCoalesced(loadPublic)
  const updateRoutingHazards = (hazards) => {
    setRoutingHazards((previous) => previous.length === hazards.length && previous.every((item, i) =>
      item.id === hazards[i].id && item.updated_at === hazards[i].updated_at && item.expires_at === hazards[i].expires_at) ? previous : hazards)
    setHazardDataCurrent(true)
  }
  const reloadRoutingHazards = useCoalesced(() => getPublicIncidentHazards().then(updateRoutingHazards).catch(() => setHazardDataCurrent(false)))
  const retryPoints = () => { setPointsLoadError(null); if (isGuest) reloadPublic(); else loadPoints() }
  const loadMyReports = () => getMyReports()
    .then((data) => { setMyReports(data); setReportsError('') })
    .catch((error) => setReportsError(error))
    .finally(() => setReportsLoading(false))
  const retryAlerts = () => { setAlertsError(''); setAlertsLoading(true); if (isGuest) reloadPublic(); else loadAlerts() }
  const retryCenters = () => { setCentersLoadError(null); setCentersLoading(true); if (isGuest) reloadPublic(); else loadCenters() }
  const retryMyReports = () => { setReportsError(''); setReportsLoading(true); loadMyReports() }
  const loadPriority = () => {
    getMyHousehold().then(setHousehold).catch(() => {})
    return getMyPriorityMembers()
      .then((data) => { priorityMembersRef.current = data; setPriorityMembers(data) })
      .catch(() => {})
  }
  // Live changes come in bursts (centers filling up during an evacuation);
  // each list is read again at most about once a second. A new alert at once.
  const reloadAlerts = useCoalesced(loadAlerts)
  const reloadCenters = useCoalesced(loadCenters)
  const reloadPoints = useCoalesced(loadPoints)
  const reloadMyReports = useCoalesced(loadMyReports)
  const reloadPriority = useCoalesced(loadPriority)
  const updateProfile = (changes) => setProfile((current) => current && { ...current, ...changes })
  // Family safety: undefined while loading, null when not in a family.
  const [family, setFamily] = useState(undefined)
  const loadFamily = () => getMyFamily().then(setFamily).catch(() => {})
  // Catches up on anything missed while the phone had LIGTAS in the
  // background, was offline, or lost its live updates for a while.
  useRefreshOnReturn(() => {
    if (navigationOpen) freshEvacuationData().catch(() => {})
    else reloadRoutingHazards()
    if (isGuest) {
      reloadPublic()
      if (guestSessionRef.current) reloadMyReports()
      return
    }
    reloadAlerts()
    reloadCenters()
    reloadPoints()
    reloadMyReports()
    reloadPriority()
    loadFamily()
    getMyCheckin().then(setCheckin).catch(() => {})
  }, onRealtimeRecovered)
  useEffect(() => {
    if (!isOnline) {
      setHazardDataCurrent(false)
      setTravelTimes(null)
      setAutoRoute(null)
      setIsAutoRouting(false)
      autoRouteMetaRef.current = null
      autoRoutePromiseRef.current = null
      routeRequestRef.current?.abort()
      autoRouteAbortRef.current?.abort()
      return undefined
    }
    if (navigationOpen) return undefined
    reloadRoutingHazards()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) reloadRoutingHazards()
    }, GUEST_REFRESH_MS)
    return () => clearInterval(timer)
  }, [isOnline, navigationOpen])
  useEffect(() => () => {
    routeRequestRef.current?.abort()
    autoRouteAbortRef.current?.abort()
  }, [])
  // While an SOS is open or waiting on review its progress must not wait on the live connection: if
  // that drops without notice (phones do), the reports are read again every
  // 20 s while LIGTAS is on screen. Stops when the SOS closes.
  const openSosId = openSos?.id ?? null
  useEffect(() => {
    if (!openSosId && !pausedSos) return undefined
    const timer = setInterval(() => { if (document.visibilityState === 'visible' && navigator.onLine) reloadMyReports() }, SOS_FALLBACK_MS)
    return () => clearInterval(timer)
  }, [openSosId, pausedSos])
  // Family members' safety changes on their phones, so it is checked every
  // minute while LIGTAS is open (notifications cover the time it is closed).
  useEffect(() => {
    if (isGuest) return undefined
    loadFamily()
    const timer = setInterval(() => { if (document.visibilityState === 'visible' && navigator.onLine) loadFamily() }, 60000)
    return () => clearInterval(timer)
  }, [])

  // Guest mode: the public map is read again every minute (no live updates
  // without an account), and the guest's own SOS while there is a guest
  // sign-in. That sign-in ends some time after the rescue (the server ends
  // it); the screen then goes back to the public map.
  const guestSessionRef = useRef(guestSession)
  guestSessionRef.current = guestSession
  useEffect(() => { if (isGuest) guest.onSessionChange?.(guestSession) }, [guestSession])
  useEffect(() => {
    if (!isGuest) return undefined
    reloadPublic()
    const timer = setInterval(() => { if (document.visibilityState === 'visible' && navigator.onLine) reloadPublic() }, GUEST_REFRESH_MS)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!isGuest || !guestSession) return undefined
    reloadMyReports()
    const stop = subscribeToTable('incident_reports', () => reloadMyReports())
    const checkSession = async () => {
      if (document.visibilityState === 'hidden' || !navigator.onLine) return
      if (!(await isSessionEnded())) return
      await endGuestSession().catch(() => {})
      setGuestSession(false)
      setMyReports([])
      pushToast(tr('guestSessionEnded'), 'info')
    }
    const timer = setInterval(checkSession, 60000)
    return () => { stop(); clearInterval(timer) }
  }, [guestSession])
  // The family and the household live in the profile menu (My household).
  const openHousehold = () => setProfileView('household')

  // Saved reports go out when the connection returns, except old ones (more
  // than two hours): those wait in My reports for Send now or Delete.
  const heldToldRef = useRef(false)
  const flushQueue = async (only = null) => {
    const owner = myIdRef.current
    if (!owner || !navigator.onLine) return
    const submit = (report) => report.reportType === 'SOS'
      ? submitCitizenSos(report, owner)
      : submitIncidentReport({ ...report, expectedOwner: owner })
    const { sent, failed, held, storageFailed } = await flushQueuedReports(submit, owner, { only })
    if (myIdRef.current !== owner) return
    setQueuedReports(getQueuedReports(owner))
    if (sent > 0) {
      pushToast(tr('queuedSent', { count: sent }), 'success')
      loadMyReports()
      getMyCheckin().then(setCheckin).catch(() => {})
    } else if (only && !failed.length && !storageFailed) {
      pushToast(tr('queuedStillWaiting'), 'info')
    }
    if (storageFailed) pushToast(tr('queueStorageUpdateFailed'), 'urgent')
    if (held > 0 && !heldToldRef.current) {
      heldToldRef.current = true
      pushToast(tr('queuedHeld', { count: held }), 'info')
    }
    failed.forEach(({ message }) => pushToast(tr('queuedFailed', { message }), 'urgent'))
  }
  const deleteQueued = (report) => {
    try {
      removeQueuedReport(queuedReportId(report), myIdRef.current)
      setQueuedReports(getQueuedReports(myIdRef.current))
    } catch {
      pushToast(tr('queueStorageUpdateFailed'), 'urgent')
    }
  }

  useEffect(() => {
    if (isGuest) {
      setReportsLoading(false)
      return undefined
    }
    currentUserId()
      .then((id) => {
        myIdRef.current = id
        setMyId(id)
        setQueuedReports(getQueuedReports(id))
        flushQueue()
      })
      .catch(() => setQueuedReports(getQueuedReports(null)))
    getMyProfile().then(setProfile).catch(() => {})
    reloadPriority()
    getMyCheckin().then(setCheckin).catch(() => {})
    reloadAlerts()
    reloadCenters()
    reloadPoints()
    reloadMyReports()

    const unsubscribers = [
      subscribeToTable('alerts', (change) => {
        if (change.eventType === 'INSERT') {
          const urgent = change.new.severity === 'High'
          pushToast(tr('newAlertToast', { title: change.new.title }), urgent ? 'urgent' : 'info')
          playAlertChime(urgent)
          reloadAlerts.now()
        } else {
          reloadAlerts()
        }
      }),
      subscribeToTable('evacuation_centers', () => reloadCenters()),
      subscribeToTable('map_points', () => reloadPoints()),
      subscribeToTable('incident_reports', (change) => {
        if (change.eventType === 'UPDATE' && change.old?.status !== change.new.status && change.new.status && change.new.status !== 'Cancelled') {
          pushToast(tr('reportUpdatedToast', { type: tr('types')[change.new.report_type] ?? change.new.report_type, status: tr(statusKeys[change.new.status]) }), 'info')
        }
        reloadMyReports()
      }),
      // An admin verified or rejected a proof.
      subscribeToTable('priority_members', (change) => {
        const before = priorityMembersRef.current.find((member) => member.id === change.new?.id)
        if (change.eventType === 'UPDATE' && before && before.status !== change.new.status) {
          if (change.new.status === 'verified') pushToast(tr('priorityVerifiedToast', { name: change.new.full_name }), 'success')
          if (change.new.status === 'rejected') pushToast(tr('priorityRejectedToast', { name: change.new.full_name, reason: change.new.review_note ?? '' }), 'urgent')
        }
        reloadPriority()
      }),
    ]
    const flushOnReturn = () => flushQueue()
    const stopHealth = onRequestHealth((health) => { if (health === 'ok') flushOnReturn() })
    window.addEventListener('online', flushOnReturn)
    return () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe())
      stopHealth()
      window.removeEventListener('online', flushOnReturn)
    }
  }, [])

  // Guests have no barangay on file, so they see every public alert.
  const areaAlerts = isGuest ? alerts : alerts.filter((alert) => alertMatchesArea(alert, profile?.barangay))
  const warningAlerts = areaAlerts.filter((alert) => alert.severity !== 'Low Severity')
  const visibleAlerts = alertFilter === 'warnings' ? warningAlerts : areaAlerts
  // While the person's own SOS is open the home sheet keeps to the rescue: the
  // family list and the community numbers step aside until it is resolved.
  // Alerts are not on the sheet at all (the Alerts tab has its count).
  const sosActive = sosTracking.mode === 'waiting' || sosTracking.mode === 'tracking'
  // A guest's SOS that an admin closed (not resolved) in the last hour: the
  // guest is told, with the reason, instead of the card just disappearing.
  const guestClosedSos = isGuest && !sosActive
    ? myReports.filter((report) => report.report_type === 'SOS' && report.status === 'Rejected' && Date.now() - new Date(report.created_at).getTime() < 60 * 60 * 1000)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0] ?? null
    : null

  const openCenters = centers.filter((center) => center.is_open)
  const openLoads = openCenters.map(centerLoad).filter((load) => load.occupancyRecorded && load.spaceLow !== null)
  const stats = {
    openCenters: openCenters.length,
    slots: openLoads.length ? openLoads.reduce((sum, load) => sum + load.spaceLow, 0) : null,
    slotsEstimated: openLoads.some((load) => load.status === 'estimated'),
    sheltered: centers.reduce((sum, center) => sum + center.occupants, 0),
    danger: points.filter((point) => point.point_type === 'Danger zone').length,
  }
  const knownHouseholdSize = priorityMembers.reduce((count, member) => count + Number(member.relationship !== 'self'), 1)
  const householdSize = evacuationSize ?? knownHouseholdSize
  const needsAccessible = accessibleCenter ?? priorityMembers.some((member) => member.needs?.some((need) => ['bedridden', 'mobility'].includes(need)))
  const activeZones = useMemo(() => hazardZones({ points, reports: routingHazards }), [points, routingHazards])
  const autoRouteKey = useMemo(() => {
    const centerSig = centers
      .map((c) => `${c.id}:${c.is_open ? 1 : 0}:${c.location_status ?? ''}:${c.latitude ?? ''},${c.longitude ?? ''}:${c.occupants ?? 0}:${c.capacity ?? ''}:${c.accessibility_status ?? ''}`)
      .join('|')
    const zoneSig = activeZones
      .filter((z) => z.kind !== 'caution')
      .map((z) => `${z.id}:${z.kind}:${z.lat},${z.lng}:${z.radiusM}`)
      .join('|')
    return `${evacuationMode}:${householdSize}:${needsAccessible ? 1 : 0}#${centerSig}#${zoneSig}`
  }, [centers, activeZones, evacuationMode, householdSize, needsAccessible])

  // Only confirmed, open centers can be recommended. When GPS is available,
  // compare candidates by actual road-network distance when known (with
  // unreachable road targets pushed last), falling back to straight-line
  // Haversine distance while road metrics load.
  const nearestCenters = useMemo(() => {
    if (userPosition) {
      const origin = [userPosition.latitude, userPosition.longitude]
      const ranked = rankNearestCenters(origin, centers, activeZones, { householdSize, needsAccessible })
      const selectedId = (autoRoute?.status === 'found' || autoRoute?.status === 'nearby') ? autoRoute.center?.id : null
      return ranked
        .map((center) => ({
          ...center,
          distance: center.distanceM / 1000,
          road: travelTimes?.has(center.id) ? travelTimes.get(center.id) : undefined,
          available: center.occupancy_updated_at ? centerLoad(center).spaceLow ?? -1 : -1,
        }))
        .sort((a, b) => {
          if (a.tier !== b.tier) return a.tier - b.tier
          if (selectedId && a.id === selectedId) return -1
          if (selectedId && b.id === selectedId) return 1
          const aUnreachable = a.road === null ? 1 : 0
          const bUnreachable = b.road === null ? 1 : 0
          if (aUnreachable !== bUnreachable) return aUnreachable - bUnreachable
          if (a.road && b.road) {
            return a.road.distanceM - b.road.distanceM || a.road.timeS - b.road.timeS || a.distanceM - b.distanceM
          }
          if (a.road) return -1
          if (b.road) return 1
          return a.distanceM - b.distanceM
        })
        .slice(0, 3)
    }
    return openCenters
      .filter(canNavigateToCenter)
      .map((center) => ({
        ...center,
        distance: null,
        road: undefined,
        available: center.occupancy_updated_at ? centerLoad(center).spaceLow ?? -1 : -1,
      }))
      .sort((a, b) => b.available - a.available)
      .slice(0, 3)
  }, [userPosition, centers, openCenters, activeZones, householdSize, needsAccessible, travelTimes, autoRoute?.status, autoRoute?.center?.id])

  // Automatically locate the nearest confirmed evacuation center via progressive
  // geographical radius scanning (100 m → 10 km) and Valhalla road-network
  // distance comparison as soon as GPS and confirmed centers are ready.
  // Uses already-loaded center/hazard data (zero extra DB queries) and only
  // recalculates on significant movement (>= 30 m), accuracy refinement, travel
  // mode change, or center/hazard/needs changes. Stale responses are aborted.
  useEffect(() => {
    if (!userPosition || !isOnline || centersLoading || centersLoadError || !centers.length || sosActive || navigationOpen) {
      return undefined
    }
    const origin = [userPosition.latitude, userPosition.longitude]
    const prev = autoRouteMetaRef.current
    if (prev && prev.key === autoRouteKey) {
      const movedM = distanceM(prev.origin, origin)
      const accuracySharpened = (prev.accuracy ?? Infinity) > 150
        && (userPosition.accuracy ?? Infinity) <= 100
        && movedM >= 15
      if (movedM < 30 && !accuracySharpened) return undefined
    }

    autoRouteAbortRef.current?.abort()
    const controller = new AbortController()
    autoRouteAbortRef.current = controller
    const reqId = ++autoRouteReqIdRef.current
    autoRouteMetaRef.current = { origin, accuracy: userPosition.accuracy ?? null, key: autoRouteKey }
    setIsAutoRouting(true)

    const run = findEvacuationRoute({
      origin,
      centers,
      zones: activeZones,
      mode: evacuationMode,
      needs: { householdSize, needsAccessible },
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted || autoRouteReqIdRef.current !== reqId) return null
      const stamped = { ...result, origin }
      setAutoRoute(stamped)
      if (result.roadMetrics?.size) {
        setTravelTimes(new Map(result.roadMetrics))
      }
      return stamped
    }).catch((error) => {
      if (controller.signal.aborted || error?.kind === 'cancelled' || autoRouteReqIdRef.current !== reqId) return null
      const fallbackCenter = rankNearestCenters(origin, centers, activeZones, { householdSize, needsAccessible })[0] ?? null
      const stamped = { status: 'routing-error', center: null, route: null, fallbackCenter, searchRadiusM: null, alreadyNearby: false, mode: null, error, origin }
      setAutoRoute(stamped)
      return stamped
    }).finally(() => {
      if (autoRouteReqIdRef.current === reqId) {
        setIsAutoRouting(false)
        autoRoutePromiseRef.current = null
      }
    })
    autoRoutePromiseRef.current = run

    return () => {
      // Do not abort on unrelated re-renders; only abort when superseded above
      // or on unmount/offline cleanup.
    }
  }, [userPosition, isOnline, centersLoading, centersLoadError, centers.length, sosActive, navigationOpen, autoRouteKey, evacuationMode])

  const navCenter = centers.find((center) => center.id === navTarget?.id)

  const freshEvacuationData = async () => {
    try {
      const [data, reports] = await Promise.all([getPublicMapData({ fresh: true }), getPublicIncidentHazards()])
      setCenters(data.centers)
      setPoints((previous) => previous.length === data.points.length && previous.every((item, i) =>
        item.id === data.points[i].id && item.name === data.points[i].name && item.point_type === data.points[i].point_type
        && item.severity === data.points[i].severity && item.description === data.points[i].description
        && item.latitude === data.points[i].latitude && item.longitude === data.points[i].longitude) ? previous : data.points)
      setCentersLoadError(null)
      setPointsLoadError(null)
      updateRoutingHazards(reports)
      return { centers: data.centers, zones: hazardZones({ points: data.points, reports }) }
    } catch (error) {
      setHazardDataCurrent(false)
      throw error
    }
  }
  useEffect(() => {
    if (!navigationOpen || !isOnline) return undefined
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') freshEvacuationData().catch(() => {})
    }, GUEST_REFRESH_MS)
    return () => clearInterval(timer)
  }, [navigationOpen, isOnline])

  const navigateToCenter = async (center, precomputed = null) => {
    try {
      if (!isOnline) throw new Error(t('evacuateUnavailable', { rescueNumber: rescueHotline.display }))
      let current = center
      try {
        const data = await freshEvacuationData()
        current = data.centers.find((item) => item.id === center.id)
      } catch {
        // Keep verified center data already loaded if refresh briefly fails.
        if (!centers.length) throw new Error(t('evacuateUnavailable', { rescueNumber: rescueHotline.display }))
      }
      if (!current || !canNavigateToCenter(current)) {
        pushToast(t('evacuateCenterNowUnavailable'), 'urgent')
        return
      }
      const matchesAuto = !precomputed && autoRoute?.center?.id === current.id && autoRoute?.route && (autoRoute.mode ?? 'auto') === evacuationMode
      const initialRoute = precomputed?.route ?? (matchesAuto ? autoRoute.route : null)
      const defaultMode = precomputed?.mode ?? (matchesAuto ? autoRoute.mode : evacuationMode)
      setNavTarget({ ...current, notice: precomputed?.notice ?? t(centerAvailabilityKey(current)), initialRoute, defaultMode })
    } catch {
      pushToast(t('evacuateUnavailable', { rescueNumber: rescueHotline.display }), 'urgent')
    }
  }

  // Without a location yet, the search waits for the first fix and then
  // carries on by itself (no second tap); a refused location ends the wait.
  const pendingEvacuationRef = useRef(false)
  const goToNearestSafeCenter = async () => {
    if (routeRequestRef.current) return
    if (!userPosition) {
      pendingEvacuationRef.current = true
      pushToast(t('evacuateNeedsLocation'), 'info')
      locateMe()
      return
    }
    pendingEvacuationRef.current = false
    if (!isOnline) {
      pushToast(t('evacuateUnavailable', { rescueNumber: rescueHotline.display }), 'urgent')
      return
    }

    const origin = [userPosition.latitude, userPosition.longitude]
    const openFromResult = (result) => {
      if (result.status === 'out-of-range') {
        const nearest = result.fallbackCenter
        pushToast(nearest
          ? t('evacuateOutOfRange', { name: centerTitle(nearest), distance: formatDistance(nearest.distanceM / 1000) })
          : t('evacuateNone', { rescueNumber: rescueHotline.display }), 'info')
        return
      }
      if (result.status === 'routing-error') {
        const nearest = result.fallbackCenter
        pushToast(nearest
          ? t('evacuateRouteFailedFallback', { name: centerTitle(nearest), distance: formatDistance(nearest.distanceM / 1000) })
          : t('evacuateUnavailable', { rescueNumber: rescueHotline.display }), 'urgent')
        return
      }
      if (result.status !== 'found' && result.status !== 'nearby') {
        pushToast(t('evacuateNone', { rescueNumber: rescueHotline.display }), 'urgent')
        return
      }
      const { center, route, alreadyNearby, mode } = result
      const summary = alreadyNearby
        ? t('evacuateNearby', { name: centerTitle(center), distance: formatMeters(center.distanceM) })
        : t('evacuateChosen', { name: centerTitle(center), distance: formatMeters(route.distanceM), time: formatMinutes(route.timeS) })
      setNavTarget({ ...center, notice: [summary, t(centerAvailabilityKey(center))].join(' · '), initialRoute: route, defaultMode: mode || evacuationMode })
    }

    // If automatic routing already finished for this location and current
    // centers/hazards, open turn-by-turn navigation immediately without
    // issuing duplicate Valhalla requests.
    if (autoRoute && (autoRoute.status === 'found' || autoRoute.status === 'nearby')
      && autoRoute.center && autoRoute.route
      && autoRouteMetaRef.current?.key === autoRouteKey
      && distanceM(autoRoute.origin, origin) < 30
      && canNavigateToCenter(autoRoute.center)) {
      openFromResult(autoRoute)
      freshEvacuationData().catch(() => {})
      return
    }

    // If automatic routing is already in flight for this exact location and
    // inputs, await it instead of launching a competing Valhalla request.
    if (autoRoutePromiseRef.current
      && autoRouteMetaRef.current?.key === autoRouteKey
      && distanceM(autoRouteMetaRef.current.origin, origin) < 30) {
      const pendingRun = autoRoutePromiseRef.current
      routeRequestRef.current = autoRouteAbortRef.current
      setIsFindingSafeCenter(true)
      try {
        const settled = await pendingRun
        if (settled && (settled.status === 'found' || settled.status === 'nearby')) {
          openFromResult(settled)
          freshEvacuationData().catch(() => {})
          return
        }
        if (settled && settled.status !== 'routing-error') {
          openFromResult(settled)
          return
        }
      } finally {
        routeRequestRef.current = null
        setIsFindingSafeCenter(false)
      }
    }

    // Otherwise abort any stale background auto-route so only one Valhalla
    // search runs at a time.
    autoRouteAbortRef.current?.abort()
    autoRoutePromiseRef.current = null
    const controller = new AbortController()
    routeRequestRef.current = controller
    setIsFindingSafeCenter(true)
    try {
      let data
      try {
        data = await freshEvacuationData()
      } catch {
        if (!centers.length) throw new Error('no-data')
        data = { centers, zones: activeZones }
      }
      const search = { ...data, origin, mode: evacuationMode, needs: { householdSize, needsAccessible }, signal: controller.signal }
      const result = await findEvacuationRoute(search)
      if (controller.signal.aborted) return
      setAutoRoute({ ...result, origin })
      autoRouteMetaRef.current = { origin, accuracy: userPosition.accuracy ?? null, key: autoRouteKey }
      if (result.roadMetrics?.size) setTravelTimes(new Map(result.roadMetrics))
      openFromResult(result)
    } catch {
      if (!controller.signal.aborted) pushToast(t('evacuateUnavailable', { rescueNumber: rescueHotline.display }), 'urgent')
    } finally {
      routeRequestRef.current = null
      setIsFindingSafeCenter(false)
    }
  }

  // One-tap hazard report from the navigation screen, at the person's position.
  const quickReport = async (type, position) => {
    const where = `GPS ${position.latitude.toFixed(5)}, ${position.longitude.toFixed(5)}${position.roadName ? ` (${position.roadName})` : ''}`
    await submitIncidentReport({
      reportType: type,
      location: where,
      notes: `${REPORT_TYPE_LABELS[type] ?? type} reported while navigating${position.roadName ? ` on ${position.roadName}` : ''}.`,
      latitude: position.latitude,
      longitude: position.longitude,
      locationSource: 'gps',
    })
    loadMyReports()
  }

  // Centers the map on the person, waiting for the first location fix if needed.
  const locateMe = () => {
    if (livePosition.error) livePosition.retry()
    setWantsMyLocation(true)
  }

  useEffect(() => {
    if (!wantsMyLocation) return
    if (userPosition) {
      setWantsMyLocation(false)
      if (isOutsideArea) pushToast(t('outsideArea'), 'info')
      else {
        setFocusTarget({ ...userPosition })
        if (isRoughFix(userPosition.accuracy)) pushToast(t('locationRough', { distance: formatDistance(userPosition.accuracy / 1000) }), 'info')
      }
    } else if (livePosition.error) {
      setWantsMyLocation(false)
      pendingEvacuationRef.current = false
      pushToast(livePosition.error, 'urgent')
    }
  }, [wantsMyLocation, userPosition, livePosition.error])

  // "Find an evacuation center" tapped before the location was known: go on
  // once it is.
  useEffect(() => {
    if (pendingEvacuationRef.current && userPosition && !routeRequestRef.current) goToNearestSafeCenter()
  }, [userPosition])

  // The map only covers Santa Maria, so say why the "You" dot is missing.
  const toldOutsideRef = useRef(false)
  useEffect(() => {
    if (!isOutsideArea || toldOutsideRef.current) return
    toldOutsideRef.current = true
    pushToast(t('outsideArea'), 'info')
  }, [isOutsideArea])

  const markSafe = async () => {
    setIsSavingCheckin(true)
    try {
      // Success only once the database has it (lib/supabase.js markSafe).
      const saved = await saveSafeCheckin({ latitude: userPosition?.latitude ?? null, longitude: userPosition?.longitude ?? null })
      setCheckin({ status: 'Safe', updated_at: saved?.updated_at ?? new Date().toISOString() })
      pushToast(t(saved?.told_responders ? 'safeSavedSos' : 'safeSaved'), 'success')
      loadFamily()
    } catch (error) {
      pushToast(isNetworkError(error) ? t('safeOffline') : error.message, 'urgent')
    } finally {
      setIsSavingCheckin(false)
    }
  }

  const withdrawReport = async (report) => {
    try {
      await withdrawIncidentReport(report.id)
      setMyReports((current) => current.map((item) => item.id === report.id ? { ...item, status: 'Cancelled' } : item))
      pushToast(t('withdrawn'), 'success')
    } catch (error) {
      pushToast(error.message, 'urgent')
      loadMyReports()
    }
  }

  const selectTab = (tab) => {
    setActiveTab(tab)
    setIsSheetExpanded(tab !== 'home')
  }

  // From the SOS summary in the bar: Home, the sheet at least half open, and
  // the SOS card scrolled into view.
  const openSosCard = () => {
    setActiveTab('home')
    setSheetState((state) => (state === 'collapsed' ? 'partial' : state))
    requestAnimationFrame(() => document.querySelector('.citizen-sheet-scroll .sos-track')?.scrollIntoView({ block: 'nearest' }))
  }

  // Which SOS window is open, fixed when it opens: a guest's form stays on its
  // own "sent" message even though the SOS it sent is now open.
  const sosKindRef = useRef(null)
  // Opened from the tracking card's "Add update": the SOS followed there, even
  // one sent for someone else. The SOS button itself goes to the person's own.
  const sosUpdateRef = useRef(false)
  if (dialog !== 'sos') {
    sosKindRef.current = null
    sosUpdateRef.current = false
  }
  else if (!sosKindRef.current) sosKindRef.current = isGuest && !openSos ? 'guest' : 'account'
  const sosDialogKind = sosKindRef.current
  const dialogOpenSos = openSos && (openSos.request_mode !== 'other' || sosUpdateRef.current) ? openSos : null

  const tabs = isGuest
    ? [
      { id: 'home', icon: 'map', label: t('tabHome') },
      { id: 'alerts', icon: 'bell', label: t('tabAlerts'), count: warningAlerts.length },
      { id: 'hotlines', icon: 'phone', label: t('guestTabHotlines') },
      { id: 'prepare', icon: 'bag', label: t('tabPrepare') },
    ]
    : [
      { id: 'home', icon: 'map', label: t('tabHome') },
      { id: 'alerts', icon: 'bell', label: t('tabAlerts'), count: warningAlerts.length },
      { id: 'reports', icon: 'list', label: t('tabReports'), count: queuedReports.length },
      { id: 'prepare', icon: 'bag', label: t('tabPrepare') },
    ]

  return <main class={`citizen-ui${isGuest ? ' is-guest' : ''}`}>
    <header class={`ops-header citizen-header${isMapFullscreen ? ' is-map-fullscreen' : ''}`}>
      {isGuest
        ? <a class="ops-brand" href="#map" aria-label={t('guestBrandLabel')}><Logo small /><span>LIGTAS <i>/ {t('guestBrand')}</i></span></a>
        : <a class="ops-brand" href="#citizen-home" aria-label={t('citBrandLabel')}><Logo small /><span>LIGTAS <i>/ CITIZEN</i></span></a>}
      <div class="citizen-header-actions">
        <ConnectionChip state={connection} text={t} />
        <button type="button" class="lang-toggle" onClick={() => setLang(lang === 'en' ? 'tl' : 'en')} aria-label={t('langToggleLabel')}><Icon name="globe" size={16} /><span>{t('langToggle')}</span></button>
        {isGuest && <button type="button" class="citizen-map-fullscreen guest-theme" onClick={() => setTheme(isDarkLook() ? 'light' : 'dark')} aria-label={t('guestThemeLabel')} title={t('guestThemeLabel')}><Icon name="moon" size={17} /></button>}
        {/* Hides or shows the panel (at the side on wider screens, at the
            bottom on phones), so the icon shows that panel, not full screen. */}
        <button
          type="button"
          class="citizen-map-fullscreen citizen-panel-toggle"
          onClick={() => setIsMapFullscreen((value) => !value)}
          aria-label={isMapFullscreen ? t('panelShow') : t('panelHide')}
          title={isMapFullscreen ? t('panelShow') : t('panelHide')}
          aria-expanded={!isMapFullscreen}
          aria-controls="citizen-panel"
        >
          <span class="panel-icon-side"><Icon name={isMapFullscreen ? 'panelRightOpen' : 'panelRightClose'} size={18} /></span>
          <span class="panel-icon-bottom"><Icon name={isMapFullscreen ? 'panelBottomOpen' : 'panelBottomClose'} size={18} /></span>
        </button>
        {isGuest
          ? <>
            {!sosActive && <button type="button" class="guest-login" onClick={guest.onLogin}><Icon name="user" size={15} /><span>{t('navLogin')}</span></button>}
            {!sosActive && <button type="button" class="citizen-map-fullscreen guest-leave" onClick={guest.onLeave} aria-label={t('guestLeave')} title={t('guestLeave')}><Icon name="home" size={17} /></button>}
          </>
          : <ProfileButton role="citizen" lang={lang} name={profile?.display_name} photoPath={profile?.avatar_path} onClick={() => setProfileView('main')} />}
      </div>
    </header>
    <div class="map-section">
      <div class={`map-frame${isMapFullscreen ? ' is-fullscreen' : ''}`}>
        <CitizenMap points={points} centers={centers} publicIncidents={routingHazards} userPosition={isOutsideArea ? null : userPosition} focusTarget={focusTarget} locationError={livePosition.error} isLocating={isLocating} onLocate={locateMe} isFullscreen={isMapFullscreen} isSheetOpen={isSheetExpanded} t={t} lang={lang} onNavigateCenter={navigateToCenter} onCenterDetails={(center) => { setCentersFocus(center.id); setDialog('centers') }} tracking={sosTracking} evacuationRoute={autoRoute} />
      </div>
    </div>

    <section class={`citizen-sheet${isSheetExpanded ? ' is-expanded' : ''}${sheetState === 'partial' ? ' is-partial' : ''}${isMapFullscreen ? ' is-map-fullscreen' : ''}${activeTab === 'home' ? ' is-home' : ''}`} id="citizen-panel" aria-label={t('citPanelLabel')}>
      {/* Tap: closed → half → full → closed. Drag up or down: one step that way. */}
      <button
        type="button"
        class="citizen-sheet-handle"
        aria-label={sheetState === 'full' ? t('collapsePanel') : t('expandPanel')}
        aria-expanded={isSheetExpanded}
        aria-controls="citizen-panel-content"
        onPointerDown={(event) => {
          sheetTouchStartRef.current = event.clientY
          sheetWasDraggedRef.current = false
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerUp={(event) => {
          if (sheetTouchStartRef.current === null) return
          const distance = event.clientY - sheetTouchStartRef.current
          if (Math.abs(distance) > 36) {
            const steps = ['collapsed', 'partial', 'full']
            setSheetState((state) => steps[Math.max(0, Math.min(2, steps.indexOf(state) + (distance < 0 ? 1 : -1)))])
            sheetWasDraggedRef.current = true
          }
          sheetTouchStartRef.current = null
        }}
        onPointerCancel={() => { sheetTouchStartRef.current = null }}
        onClick={() => {
          if (sheetWasDraggedRef.current) {
            sheetWasDraggedRef.current = false
            return
          }
          setSheetState((state) => ({ collapsed: 'partial', partial: 'full', full: 'collapsed' })[state])
        }}
      >
        <span />
      </button>
      {/* On phones SOS and Report stay in view above the tabs whether the sheet
          is open or closed, on every tab (larger screens show them at the top
          of the panel instead). SOS opens the confirmation; nothing is sent by
          this tap alone. While an SOS is open the SOS button becomes its one-line
          summary (who is coming, how far, live or not); tapping it shows the
          full card on Home. */}
      <div class={`citizen-sheet-peek citizen-quick-actions${sosActive ? ' has-sos' : ''}`}>
        {sosActive
          ? <SosPeek tracking={sosTracking} t={t} onOpen={openSosCard} />
          : <button type="button" class="sos-quick" onClick={() => setDialog('sos')}>
            <span class="sos-quick-icon" aria-hidden="true"><Icon name="sos" size={22} /></span>
            <span><strong>{t('sosButton')}</strong><small>{t('sosHint')}</small></span>
          </button>}
        {isGuest
          ? <a class="report-quick guest-call-quick" href={`tel:${rescueHotline.number}`}>
            <Icon name="phone" size={20} />
            <span>{t('guestCallShort')}</span>
          </a>
          : <button type="button" class="report-quick" onClick={() => setDialog('report')}>
            <Icon name="flag" size={20} />
            <span>{t('reportIncident')}</span>
          </button>}
      </div>

      <div class="citizen-sheet-scroll" id="citizen-panel-content">
        <SavedCopyNotice copy={savedCopy} text={t} lang={lang} />

        {activeTab === 'home' && <>
          <SosTracking tracking={sosTracking} t={t} lang={lang} onUpdate={() => { sosUpdateRef.current = true; setDialog('sos') }} />
          {pausedSos && <div class="guest-closed" role="status">
            <Icon name="alert" size={16} />
            <span><strong>{t('sosPausedTitle')}</strong><small>{t('sosPausedText')} <a href={`tel:${rescueHotline.number}`}>{rescueHotline.display}</a></small></span>
          </div>}
          {sosLive.sharing && <div class="sos-live-banner" role="status">
            <span class="sos-live-dot" aria-hidden="true" />
            <span><strong>{t('sosLiveSharing')}</strong><small>{t('sosLiveDetail', { time: timeAgo(sosLive.savedAt, lang).toLowerCase() })}</small></span>
            {/* A quick check-in while the SOS is open (the full one is in Prepare). */}
            {!isGuest && <button type="button" class={`sos-live-safe${checkin?.status === 'Safe' ? ' is-marked' : ''}`} onClick={markSafe} disabled={isSavingCheckin} aria-label={checkin?.status === 'Safe' ? t('safeMarked', { time: timeAgo(checkin.updated_at, lang).toLowerCase() }) : t('safeButton')}>
              {isSavingCheckin ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name={checkin?.status === 'Safe' ? 'check' : 'heart'} size={14} />}
              {t('safeButton')}
            </button>}
            <ConfirmAction class="sos-live-stop" onConfirm={sosLive.stop} ask={{
              title: t('sosLiveStopTitle'),
              message: t('sosLiveStopText'),
              confirmLabel: t('sosLiveStopButton'),
              cancelLabel: t('cancel'),
              tone: 'warning',
              icon: 'locate',
            }}>{t('sosLiveStop')}</ConfirmAction>
          </div>}
          {!isGuest && <StandingBanner lang={lang} onOpen={() => setProfileView('standing')} />}
          {guestClosedSos && <div class="guest-closed" role="status">
            <Icon name="info" size={16} />
            <span><strong>{t('guestClosedTitle')}</strong><small>{guestClosedSos.resolution_note ? t('guestClosedReason', { reason: guestClosedSos.resolution_note }) : t('guestClosedText')}</small></span>
          </div>}
          <div class="safety-actions">
            <button type="button" class="sos-trigger" onClick={() => setDialog('sos')}>
              <span class="sos-trigger-icon"><Icon name="sos" size={26} /></span>
              <span><strong>{t('sosButton')}</strong><small>{isGuest && !sosActive ? t('guestSosHint') : t('sosHint')}</small></span>
            </button>
            {isGuest
              ? <a class="report-trigger guest-call-trigger" href={`tel:${rescueHotline.number}`}>
                <span class="report-trigger-icon"><Icon name="phone" size={22} /></span>
                <span><strong>{t('sosCall')}</strong><small>{rescueHotline.display}</small></span>
              </a>
              : <button type="button" class="report-trigger" onClick={() => setDialog('report')}>
                <span class="report-trigger-icon"><Icon name="flag" size={22} /></span>
                <span><strong>{t('reportIncident')}</strong><small>{t('reportHint')}</small></span>
              </button>}
          </div>
          {isGuest && !sosActive && <GuestBenefits t={t} onLogin={guest.onLogin} onRegister={guest.onRegister} />}
          {!isGuest && !sosActive && <FamilyStatus t={t} lang={lang} family={family} onlyUrgent onManage={openHousehold} />}
          {!isGuest && <NotificationPrompt role="citizen" lang={lang} />}

          {!isGuest && !sosActive && consentIsOld(profile) && priorityMembers.length > 0 && <button class="priority-attention is-review" type="button" onClick={openHousehold}>
            <Icon name="users" size={18} />
            <span><strong>{t('hhReviewTitle')}</strong><small>{t('hhReviewHint')}</small></span>
          </button>}

          <LoadError title={t('hazardsLoadFailed')} error={pointsLoadError} onRetry={retryPoints} text={t} />
          {!sosActive && <div class="citizen-stats-row" role="group" aria-label={t('citStatsLabel')}>
            <div class="citizen-sheet-stat stat-blue"><strong>{centersLoading || centersLoadError ? '–' : <CountUp value={stats.openCenters} />}</strong><span>{t('statOpenCenters')}</span></div>
            <div class="citizen-sheet-stat stat-green"><strong>{centersLoading || centersLoadError || stats.slots == null ? '–' : <>{stats.slotsEstimated ? '~' : ''}<CountUp value={stats.slots} /></>}</strong><span>{stats.slotsEstimated ? t('statSlotsEst') : t('statSlots')}</span></div>
            <div class="citizen-sheet-stat stat-orange"><strong>{centersLoading || centersLoadError ? '–' : <CountUp value={stats.sheltered} />}</strong><span>{t('statSheltered')}</span></div>
            <div class="citizen-sheet-stat stat-red"><strong>{pointsLoading || pointsLoadError ? '–' : <CountUp value={stats.danger} />}</strong><span>{t('statDanger')}</span></div>
          </div>}

          <button type="button" class="evacuate-now" onClick={goToNearestSafeCenter} disabled={isFindingSafeCenter}>
            {isFindingSafeCenter || isAutoRouting ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="navigate" size={20} />}
            <span>
              <strong>{isFindingSafeCenter ? t('evacuateFinding') : t('evacuateNow')}</strong>
              <small>{isAutoRouting && !autoRoute
                ? t('evacuateFinding')
                : autoRoute?.status === 'nearby' && autoRoute.center
                  ? t('evacuateAutoNearby', { name: centerTitle(autoRoute.center), distance: formatMeters(autoRoute.center.distanceM) })
                  : autoRoute?.status === 'found' && autoRoute.center && autoRoute.route
                    ? t('evacuateAutoReady', { name: centerTitle(autoRoute.center), distance: formatMeters(autoRoute.route.distanceM), time: formatMinutes(autoRoute.route.timeS) })
                    : autoRoute?.status === 'out-of-range' && autoRoute.fallbackCenter
                      ? t('evacuateOutOfRange', { name: centerTitle(autoRoute.fallbackCenter), distance: formatDistance(autoRoute.fallbackCenter.distanceM / 1000) })
                      : autoRoute?.status === 'routing-error' && autoRoute.fallbackCenter
                        ? t('evacuateRouteFailedFallback', { name: centerTitle(autoRoute.fallbackCenter), distance: formatDistance(autoRoute.fallbackCenter.distanceM / 1000) })
                        : t('evacuateHint')}</small>
            </span>
          </button>
          <details class="center-entry-details evac-criteria">
            <summary>{t('evacuationNeeds')}</summary>
            <label>{t('evacuationTravelMode')} <select value={evacuationMode} onChange={(event) => {
              setEvacuationMode(event.currentTarget.value === 'pedestrian' ? 'pedestrian' : 'auto')
              setTravelTimes(null)
            }}>
              <option value="auto">{t('evacuationDrive')}</option>
              <option value="pedestrian">{t('evacuationWalk')}</option>
            </select></label>
            <label>{t('evacuationGroupSize')} <input type="number" min="1" max={OCCUPANT_LIMIT} value={householdSize} onChange={(event) => {
              const count = event.currentTarget.valueAsNumber
              setEvacuationSize(Number.isInteger(count) && count >= 1 && count <= OCCUPANT_LIMIT ? count : null)
              setTravelTimes(null)
            }} /></label>
            <label class="check-row"><input type="checkbox" checked={needsAccessible} onChange={(event) => {
              setAccessibleCenter(event.currentTarget.checked)
              setTravelTimes(null)
            }} /> {t('evacuationAccessible')}</label>
          </details>

          <div class="citizen-sheet-section">
            <div class="citizen-sheet-section-heading">
              <span>{t('nearestTitle')}</span>
              <button type="button" class="locate-chip" onClick={locateMe} disabled={isLocating}>
                {isLocating ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="locate" size={14} />}
                {isLocating ? t('locating') : t('useMyLocation')}
              </button>
            </div>
            {!userPosition && openCenters.length > 0 && <p class="section-hint">{t('sortedBySpace')}</p>}
            {userPosition && isAutoRouting && !travelTimes && <p class="section-hint">{t('evacuateFinding')}</p>}
            {centersLoading && <LoadingCards label={t('loadingCenters')} count={2} />}
            <LoadError title={t('centersLoadFailed')} error={centersLoadError} onRetry={retryCenters} text={t} />
            {!centersLoading && !centersLoadError && centers.length === 0 && <EmptyState icon="home">{t('noCenters')}</EmptyState>}
            <div class="nearest-list">
              {nearestCenters.map((center) => {
                const load = centerLoad(center)
                const isUnknown = load.status === 'unverified'
                const travel = center.road
                  ? t('byRoadEstimate', { time: formatMinutes(center.road.timeS), distance: formatMeters(center.road.distanceM) })
                  : center.road === null
                    ? t('noSafeRoad')
                    : center.distance != null ? t('away', { distance: formatDistance(center.distance) }) : ''
                // A bar only when the capacity is known (or estimated) and someone is there.
                const showMeter = !isUnknown && load.percent != null && center.occupants > 0
                return <article class="citizen-evac-card" key={center.id}>
                  <div class="citizen-evac-heading">
                    <div class="citizen-evac-title">
                      <strong>{centerTitle(center)}</strong>
                      <span class="citizen-evac-address">{addressParts(center).text}</span>
                      {travel && <span class={`citizen-evac-travel${center.road === null ? ' is-warning' : ''}`}>{travel}</span>}
                    </div>
                    <div class="citizen-evac-chips">
                      <CenterKindChip center={center} t={t} />
                      <span class={`capacity-chip capacity-chip--${load.level}`}>{t(centerAvailabilityKey(center, load))}</span>
                    </div>
                  </div>
                  <div class={`evac-capacity${isUnknown ? ' is-unknown' : ''}`}>
                    <p class="evac-capacity-label">
                      {isUnknown && <Icon name="info" size={14} />}
                      <span>{isUnknown ? t('capUnknown') : capacityLine(center, t)}</span>
                    </p>
                    {isUnknown && center.occupants > 0 && <p class="evac-capacity-note">{t('capUnverifiedCount', { occupants: center.occupants })}</p>}
                    {showMeter && <div class="evac-meter" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow={load.percent} aria-label={capacityLine(center, t)}>
                      <i data-level={load.level} style={{ width: `${load.percent}%` }} />
                    </div>}
                  </div>
                  <div class="evac-actions">
                    <button type="button" class="evac-navigate" onClick={() => navigateToCenter(center)}><Icon name="navigate" size={16} /> {t('navigate')}</button>
                    <button type="button" class="evac-show" onClick={() => { setFocusTarget({ latitude: center.latitude, longitude: center.longitude }); setIsSheetExpanded(false) }}><Icon name="pin" size={16} /> {t('showOnMap')}</button>
                  </div>
                </article>
              })}
            </div>
            {centers.length > 0 && <button type="button" class="all-centers-button" onClick={() => setDialog('centers')}>
              <Icon name="list" size={16} /> {t('allCentersButton', { count: centers.length })}
            </button>}
          </div>
        </>}

        {activeTab === 'alerts' && <div class="alerts-panel">
          <div class="alerts-header-row"><h2>{t('alertsTitle')}</h2><span class="severity-button">{areaAlerts.length}</span></div>
          <div class="citizen-alert-filter" role="tablist" aria-label={t('alertFilterLabel')}>
            <button type="button" role="tab" aria-selected={alertFilter === 'all'} class={alertFilter === 'all' ? 'is-active' : ''} onClick={() => setAlertFilter('all')}>{t('filterAll')} <b>{areaAlerts.length}</b></button>
            <button type="button" role="tab" aria-selected={alertFilter === 'warnings'} class={alertFilter === 'warnings' ? 'is-active' : ''} onClick={() => setAlertFilter('warnings')}>{t('filterWarnings')} <b>{warningAlerts.length}</b></button>
          </div>
          <p class="section-hint">{isGuest
            ? <>{t('guestAlertsHint')} <button type="button" class="inline-link" onClick={guest.onRegister}>{t('guestRegister')}</button></>
            : profile?.barangay
              ? t('alertsForArea', { barangay: profile.barangay })
              : <>{t('setBarangayHint')} <button type="button" class="inline-link" onClick={() => setProfileView('personal')}>{t('setBarangay')}</button></>}</p>
          <LoadError error={alertsError} onRetry={retryAlerts} text={t} />
          {alertsLoading && <LoadingCards label={t('loadingAlerts')} />}
          <div class="alerts-list">
            {!alertsLoading && visibleAlerts.map((item) => <div class={`alert-item alert-item--${item.accent}`} key={item.id}>
              <div class="alert-item__icon">{alertSymbol(item)}</div>
              <div class="alert-item__content">
                <span class="alert-item-type">{alertTypeLabel(item, lang)}</span>
                <div class="alert-item__topline"><h3>{item.title}</h3><span class="alert-tag">{t(severityKeys[item.severity.replace(' Severity', '')])}</span></div>
                <p>{item.description}</p>
                <AlertAttribution alert={item} lang={lang} />
                {item.photoPath && <AlertPhoto path={item.photoPath} title={item.title} lang={lang} />}
                <small>{item.location}{item.expiresAt ? ` · ${t('expires', { time: new Date(item.expiresAt).toLocaleString(lang === 'tl' ? 'fil-PH' : [], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) })}` : ''}</small>
              </div>
              <div class="alert-item__time">{timeAgo(item.createdAt, lang)}</div>
            </div>)}
            {!alertsLoading && !alertsError && visibleAlerts.length === 0 && <EmptyState icon="bell">{alertFilter === 'warnings' ? t('noWarnings') : t('noAlerts')}</EmptyState>}
          </div>
        </div>}

        {isGuest && activeTab === 'hotlines' && <PreparePanel t={t} lang={lang} part="hotlines" />}

        {!isGuest && activeTab === 'reports' && <MyReports t={t} lang={lang} reports={myReports} queued={queuedReports} loading={reportsLoading} error={reportsError} onRetry={retryMyReports} onWithdraw={withdrawReport} onSendQueued={(report) => flushQueue(queuedReportId(report))} onDeleteQueued={deleteQueued} />}

        {activeTab === 'prepare' && (isGuest
          ? <PreparePanel t={t} lang={lang} part="guides" />
          : <PreparePanel
            t={t}
            lang={lang}
            checkin={{ status: checkin, saving: isSavingCheckin, onMarkSafe: markSafe }}
            household={{ members: priorityMembers, onOpen: openHousehold }}
          />)}
      </div>
      <nav class="footer-controls citizen-tabs" aria-label={t('citTabsLabel')} ref={citizenNavRef}>
        <span class="tab-pill" aria-hidden="true" />
        {tabs.map((tab) => <button type="button" key={tab.id} class={activeTab === tab.id ? 'active' : ''} aria-current={activeTab === tab.id ? 'page' : undefined} onClick={() => selectTab(tab.id)}>
          <span class="tab-icon"><Icon name={tab.icon} size={18} /></span>
          {tab.label}
          {tab.count > 0 && <b class="tab-badge">{tab.count}</b>}
        </button>)}
      </nav>
    </section>

    {!isGuest && needsTermsAcceptance(profile) && <TermsGate
      lang={lang}
      onToggleLang={() => setLang(lang === 'en' ? 'tl' : 'en')}
      isUpdate={Boolean(profile.terms_version)}
      onSos={() => setDialog('sos')}
      onAccepted={() => updateProfile({ terms_version: LEGAL_VERSION })}
      onSignOut={onSignOut}
    />}
    {!isGuest && !needsTermsAcceptance(profile) && profile?.priority_answered_at === null && <PriorityQuestion
      t={t}
      lang={lang}
      setLang={setLang}
      profile={profile}
      members={priorityMembers}
      onReload={loadPriority}
      onConsented={() => updateProfile({ priority_consent_at: new Date().toISOString() })}
      onAnswered={() => { updateProfile({ priority_answered_at: new Date().toISOString() }); loadPriority() }}
      onSos={() => setDialog('sos')}
      onSignOut={onSignOut}
      onToast={pushToast}
    />}
    {dialog === 'centers' && <CentersDirectory
      centers={centers}
      userPosition={isOutsideArea ? null : userPosition}
      homeBarangay={profile?.barangay}
      focusId={centersFocus}
      t={t}
      lang={lang}
      onClose={() => { setDialog(null); setCentersFocus(null) }}
      onNavigate={(center) => { setDialog(null); setCentersFocus(null); navigateToCenter(center) }}
      onShowOnMap={(center) => { setDialog(null); setFocusTarget({ latitude: center.latitude, longitude: center.longitude }); setIsSheetExpanded(false) }}
    />}
    {dialog === 'report' && <ReportDialog t={t} ownerId={myId} limit={reportLimitReached(myReports, queuedReports)} onSos={() => setDialog('sos')} hasPhone={Boolean(profile?.phone)} onAddPhone={() => { setDialog(null); setProfileView('personal') }} onClose={() => setDialog(null)} onDone={(result) => {
      setDialog(null)
      setQueuedReports(getQueuedReports(myId))
      pushToast(t(result === 'queued' ? 'reportQueued' : result === 'paused' ? 'reportPaused' : 'reportSent'), result === 'sent' ? 'success' : 'info')
      if (result !== 'queued') loadMyReports()
    }} />}
    {navTarget && <NavigationView
      destination={navCenter && canNavigateToCenter(navCenter) ? navCenter : navTarget}
      points={points}
      publicReports={routingHazards}
      requireHazardAvoidance
      hazardDataCurrent={hazardDataCurrent && isOnline && !pointsLoadError && !centersLoadError && !savedHazards}
      destinationUnavailable={!navCenter || !canNavigateToCenter(navCenter)}
      initialPosition={userPosition}
      initialRoute={navTarget.initialRoute ?? null}
      defaultMode={navTarget.defaultMode ?? 'auto'}
      lang={lang}
      notice={navTarget.notice ?? ''}
      onQuickReport={isGuest ? null : quickReport}
      onClose={() => setNavTarget(null)}
    />}
    {/* A guest without an open SOS gets the guest form; with one, the same
        "add an update" view as a citizen. */}
    {sosDialogKind === 'guest' && <GuestSosDialog
      t={t}
      lang={lang}
      enabled={guestSosEnabled}
      livePosition={userPosition}
      onClose={() => setDialog(null)}
      onLogin={guest.onLogin}
      onRegister={guest.onRegister}
      onSent={(report) => {
        setGuestSession(true)
        if (report?.id) setMyReports((current) => [{ ...report, report_type: 'SOS', reporter_kind: 'guest', created_at: new Date().toISOString() }, ...current.filter((item) => item.id !== report.id)])
        reloadMyReports()
      }}
    />}
    {sosDialogKind === 'account' && <SosDialog t={t} lang={lang} livePosition={userPosition} openSos={dialogOpenSos} openStep={dialogOpenSos ? openSosStep : null} ownerId={myId} onClose={() => setDialog(null)} onSaved={() => setQueuedReports(getQueuedReports(myId))} onSent={(result, requestKey) => {
      const queued = getQueuedReports(myId).find((report) => report.requestKey === requestKey)
      if (queued) deleteQueued(queued)
      if (result.mode === 'self') getMyCheckin().then(setCheckin).catch(() => {})
      loadMyReports()
      loadFamily()
    }} />}
    {profileView && <ProfilePage
      role="citizen"
      lang={lang}
      setLang={setLang}
      profile={profile}
      initialView={profileView}
      extraViews={[{
        key: 'household',
        group: t('hhGroup'),
        icon: 'users',
        title: t('hhTitle'),
        hint: t('hhMenuHint'),
        render: () => <HouseholdPage
          t={t}
          lang={lang}
          profile={profile}
          members={priorityMembers}
          household={household}
          family={{ family, onChanged: loadFamily, onToast: pushToast }}
          onReload={loadPriority}
          onHouseholdSaved={setHousehold}
          onConsented={() => updateProfile({ priority_consent_at: new Date().toISOString() })}
          onWithdrawn={() => { updateProfile({ priority_consent_at: null }); setHousehold(null); loadPriority() }}
          onToast={pushToast}
        />,
      }, {
        key: 'contacts',
        group: t('hhGroup'),
        icon: 'phone',
        title: t('ecTitle'),
        hint: t('ecMenuHint'),
        render: () => <EmergencyContactsPage t={t} onToast={pushToast} />,
      }]}
      onProfileSaved={updateProfile}
      onClose={() => setProfileView(null)}
      onSignOut={onSignOut}
      onStartTour={() => setIsTourOpen(true)}
    />}
    {isTourOpen && <Tour
      steps={TOURS.citizen}
      lang={lang}
      prepare={tourPrepare}
      onClose={() => {
        markTourDone('citizen')
        setIsTourOpen(false)
      }}
    />}
    <ToastStack toasts={toasts} onDismiss={dismissToast} lang={lang} />
  </main>
}

// What a free account adds, for guests (under SOS on Home). Help is the same
// either way; an account only makes it faster and adds the household's details.
function GuestBenefits({ t, onLogin, onRegister }) {
  return <section class="guest-benefits" aria-labelledby="guest-benefits-title">
    <h2 id="guest-benefits-title"><Icon name="userPlus" size={18} /> {t('guestBenefitsTitle')}</h2>
    <ul>
      {t('guestBenefits').map((item) => <li key={item}><Icon name="check" size={14} />{item}</li>)}
    </ul>
    <p class="guest-sub">{t('guestBenefitsNote')}</p>
    <div class="guest-benefits-actions">
      <button type="button" class="guest-register" onClick={onRegister}>{t('guestRegister')}</button>
      <button type="button" class="guest-login-link" onClick={onLogin}>{t('navLogin')}</button>
    </div>
  </section>
}
