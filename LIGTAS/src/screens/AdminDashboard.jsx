// The admin screens' own text, loaded with them (lib/i18n-admin.js).
import '../lib/i18n-admin.js'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import {
  clearSecurityFlags,
  confirmFalseReport,
  decideAppeal,
  getAccountStanding,
  getAccountStandingReviews,
  reviewAccountStandingCase,
  getRescuerActions,
  getBackupTeams,
  addBackupTeam,
  removeBackupTeam,
  reviewRescuerAction,
  getSosMessages,
  sendSosMessage,
  currentUserId,
  revokeViolation,
  setAccountRestriction,
  setGuestSos,
  deactivateRescuer,
  endUserSessions,
  deleteAlert,
  deleteMapPoint,
  endAlert,
  reviseAlert,
  getAlerts,
  getCheckins,
  getEvacuationCenters,
  getIncidentReports,
  getMapPoints,
  getMyProfile,
  getPriorityReviewQueue,
  getStaffHouseholdList,
  adjustHouseholdPriority,
  getHouseholdEvacuations,
  startHouseholdEvacuation,
  updateHouseholdEvacuation,
  getReportEvents,
  getRequestCountry,
  getRescuerLocations,
  getRescuerStatuses,
  getSecurityFlags,
  getStaffProfiles,
  reviewPriorityMember,
  onRealtimeRecovered,
  subscribeToTable,
  subscribeToTables,
  updateIncidentReport,
} from '../lib/supabase.js'
import {
  CountUp,
  Icon,
  LoadingCards,
  Logo,
  ToastStack,
  isCurrentAlert,
  playAlertChime,
  reportTypeLabel,
  reportTypeStyle,
  timeAgo,
  toAlertView,
  useAlertClock,
  useRefreshOnReturn,
  useCoalesced,
  useFreshIds,
  useToasts,
} from '../lib/ui.jsx'
import { ConnectionStatus, EmptyState, LoadError } from '../components/States.jsx'
import { translate, useLanguage } from '../lib/i18n.js'
import { markTampered, useReportIntegrity } from '../lib/integrity.js'
import { isInsideSantaMaria } from '../lib/santaMaria.js'
import { AdminOperationsMap } from './admin/AdminMap.jsx'
import { CenterForm, PointForm } from './admin/AdminForms.jsx'
import { BARANGAYS, centerLoad, centerTitle } from '../lib/centers.js'
import { barangayKey } from '../lib/barangays.js'
import { ActivityFeed, AlertForm, AlertList, CentersPanel, TeamsPanel } from './admin/AdminPanels.jsx'
import { memberCategories } from '../lib/priority.js'
import { hazardZones } from '../lib/hazards.js'
import { useConfirm } from '../components/ConfirmDialog.jsx'
import { rejectQuestion } from './admin/reportDecisions.js'
import { placeReport } from '../lib/callLocation.js'
import { ReportsPanel, reportSignature } from './admin/ReportsPanel.jsx'
import { SituationSummary } from './admin/SituationSummary.jsx'
import { NotificationPrompt } from '../components/PhoneSetup.jsx'
import { ProfileButton, ProfilePage } from '../components/Profile.jsx'
import { syncPush } from '../lib/push.js'
import { priorityLabel } from '../lib/rescue.js'
import { Tour } from '../components/Tour.jsx'
import { TOURS, markTourDone, tourDone } from '../lib/tours.js'

function lazyPanel(load) {
  let cached = null
  let pending = null
  return function LazyPanel(props) {
    const [Component, setComponent] = useState(() => cached)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
      if (Component) return undefined
      let alive = true
      setFailed(false)
      if (!pending) pending = load().then((mod) => { cached = mod; return mod })
      pending
        .then((mod) => { if (alive) setComponent(() => mod) })
        .catch(() => { pending = null; if (alive) setFailed(true) })
      return () => { alive = false }
    }, [Component])
    if (failed) return <p class="admin-field-help">{props.lang === 'tl' ? 'Hindi ma-load ang bahaging ito. Subukang lumipat muli ng tab.' : 'Could not load this section. Try switching tabs again.'}</p>
    if (!Component) return <LoadingCards />
    return <Component {...props} />
  }
}

const HistoricalHotspots = lazyPanel(() => import('./admin/HistoricalHotspots.jsx').then((m) => m.HistoricalHotspots))
const HazardHistoryManager = lazyPanel(() => import('./admin/HazardHistoryManager.jsx').then((m) => m.HazardHistoryManager))
const SafeList = lazyPanel(() => import('./admin/SafeList.jsx').then((m) => m.SafeList))
const AnalyticsPanel = lazyPanel(() => import('./admin/AnalyticsPanel.jsx').then((m) => m.AnalyticsPanel))
const PriorityPanel = lazyPanel(() => import('./admin/PriorityPanel.jsx').then((m) => m.PriorityPanel))
const HouseholdsPanel = lazyPanel(() => import('./admin/HouseholdsPanel.jsx').then((m) => m.HouseholdsPanel))
const SecurityWorkspace = lazyPanel(() => import('./admin/SecurityWorkspace.jsx').then((m) => m.SecurityWorkspace))

// Stored point types; their wording is in adPointTypes.
const POINT_TYPES = ['Evac. center', 'Danger zone', 'Closed road', 'Other info']
// Team locations older than this are treated as not in the field.
const TEAM_LIVE_MS = 30 * 60000
// Check-ins older than this no longer describe the current situation.
const CHECKIN_WINDOW_MS = 3 * 86400000

const mergeStandingHistory = (first, next) => {
  const seen = new Set(first.map((review) => review.report_id))
  return [...first, ...next.filter((review) => !seen.has(review.report_id))]
}

export function AdminDashboard({ onSignOut, canStartTour = true }) {
  // English or Filipino, switched in the profile and saved on this device.
  const { lang, setLang, t } = useLanguage()
  // Live-update handlers are set up once, so they read the current language here.
  const langRef = useRef(lang)
  langRef.current = lang
  const tr = (key, vars) => translate(langRef.current, key, vars)
  const [toasts, pushToast, dismissToast] = useToasts()
  const [activeTab, setActiveTab] = useState('dashboard')
  const activeTabRef = useRef(activeTab)
  activeTabRef.current = activeTab
  const [historyMap, setHistoryMap] = useState(false)
  const [historyCells, setHistoryCells] = useState([])
  // Documented hazard history in the map's history mode: the places, whether
  // an admin is placing a pin, and where they tapped.
  const [historySites, setHistorySites] = useState(null)
  const [historyPlacing, setHistoryPlacing] = useState(false)
  const [historyPicked, setHistoryPicked] = useState(null)
  const [centerBarangay, setCenterBarangay] = useState('')
  const [isAdminNavOpen, setIsAdminNavOpen] = useState(() => window.matchMedia('(min-width: 901px)').matches)
  const navToggleRef = useRef(null)
  const pageHeadingRef = useRef(null)
  const [isMapFullscreen, setIsMapFullscreen] = useState(false)
  // Keeps this device's notifications (if turned on) linked to this sign-in.
  useEffect(() => { syncPush(lang) }, [lang])
  // The profile (name, password, notifications, language, help, sign out).
  const [isProfileOpen, setIsProfileOpen] = useState(false)
  // The guided tour: shown once, after the terms are accepted, and again
  // from the profile's How to use LIGTAS.
  const [isTourOpen, setIsTourOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const [noticeIsError, setNoticeIsError] = useState(false)
  const showNotice = (message, isError = false) => { setNotice(message); setNoticeIsError(isError) }

  const [reports, setReports] = useState([])
  const [reportsLoading, setReportsLoading] = useState(true)
  // A list that could not be loaded: shown with Try again instead of as empty.
  const [reportsLoadError, setReportsLoadError] = useState(null)
  // When the reports last arrived from the server: the header says it while
  // offline or while the server is not answering.
  const [lastUpdated, setLastUpdated] = useState(null)
  const [reportFilter, setReportFilter] = useState('All')
  const [updatingReportIds, setUpdatingReportIds] = useState(() => new Set())
  const reportUpdates = useRef(new Set())
  const [allAlerts, setAlerts] = useState([])
  // Only alerts that have not ended; an alert disappears at its end time.
  const alertClock = useAlertClock(allAlerts)
  const alerts = allAlerts.filter((alert) => isCurrentAlert(alert, alertClock))
  const [alertsLoading, setAlertsLoading] = useState(true)
  const [alertsError, setAlertsError] = useState('')
  const [isAlertFormOpen, setIsAlertFormOpen] = useState(false)
  const [points, setPoints] = useState([])
  const [newPointIds, setNewPointIds] = useState(null)
  const [centers, setCenters] = useState([])
  const [centersLoading, setCentersLoading] = useState(true)
  const [centersLoadError, setCentersLoadError] = useState(null)
  const [staff, setStaff] = useState([])
  const [locations, setLocations] = useState(null)
  const [locationsError, setLocationsError] = useState(null)
  const [events, setEvents] = useState([])
  const [eventsLoading, setEventsLoading] = useState(true)
  const [eventsError, setEventsError] = useState(null)
  const [checkins, setCheckins] = useState(null)
  const [checkinsError, setCheckinsError] = useState(null)
  const [safeListOpen, setSafeListOpen] = useState(false)
  const [myName, setMyName] = useState('')
  const [avatarPath, setAvatarPath] = useState(null)
  const [security, setSecurity] = useState({ flags: [], people: [] })
  const [securityLoading, setSecurityLoading] = useState(true)
  const [securityError, setSecurityError] = useState('')
  // Account standing (trust migration): undefined while loading, null before the migration.
  const [standing, setStanding] = useState(undefined)
  const [standingError, setStandingError] = useState('')
  const [standingReviews, setStandingReviews] = useState(null)
  const [standingReviewError, setStandingReviewError] = useState(null)
  const [standingReviewFocus, setStandingReviewFocus] = useState(null)
  const standingReviewRevision = useRef(0)
  // Rescuer actions to review: undefined while loading, null before the migration.
  const [rescuerActions, setRescuerActions] = useState(undefined)
  const [rescuerActionsError, setRescuerActionsError] = useState('')
  // SOS messaging: the conversation on each open SOS (null before the migration).
  const [sosMessages, setSosMessages] = useState(null)
  // Several teams on one SOS: backup teams on the open SOS ({ report_id,
  // rescuer_id, stage }); null before the backup teams migration.
  const [backupRows, setBackupRows] = useState([])
  const openSosIdsRef = useRef('')
  const [adminId, setAdminId] = useState(null)
  const [networkCountry, setNetworkCountry] = useState(null)
  const [priority, setPriority] = useState({ members: [], loading: true, error: '' })
  const [reviewingId, setReviewingId] = useState(null)
  // The household list loads when the Priority tab opens or on Refresh (each
  // look is recorded), and is marked out of date when a household changes.
  const [households, setHouseholds] = useState({ list: null, loading: false, error: '', stale: false })
  const [evacuations, setEvacuations] = useState(null)
  const integrity = useReportIntegrity(reports)

  const [addingPoint, setAddingPoint] = useState('')
  const [pendingPoint, setPendingPoint] = useState(null)
  const [centerForm, setCenterForm] = useState(null)
  const [confirm, confirmDialog] = useConfirm()

  const quickReject = async (report) => {
    const reason = await confirm(rejectQuestion(report, lang))
    if (reason) updateReport(report.id, { status: 'Rejected', resolution_note: reason })
  }

  const loadReports = () => getIncidentReports()
    .then((data) => { setReports(data); setReportsLoadError(null); setLastUpdated(new Date()) })
    .catch((error) => setReportsLoadError(error))
    .finally(() => setReportsLoading(false))
  const loadAlerts = () => getAlerts()
    .then((data) => { setAlerts(data.map(toAlertView)); setAlertsError('') })
    .catch((error) => setAlertsError(error))
    .finally(() => setAlertsLoading(false))
  const loadPoints = () => getMapPoints().then(setPoints).catch((error) => showNotice(error.message, true))
  const loadCenters = () => getEvacuationCenters({ includeAdmin: true })
    .then((data) => { setCenters(data); setCentersLoadError(null) })
    .catch((error) => setCentersLoadError(error))
    .finally(() => setCentersLoading(false))
  const loadStaff = () => getStaffProfiles().then(setStaff).catch(() => {})
  const loadLocations = () => getRescuerLocations()
    .then((data) => { setLocations(data); setLocationsError(null) })
    .catch(setLocationsError)
  // Each rescuer's availability (Available, Responding, Unavailable), set on their phone.
  const [rescuerStatuses, setRescuerStatuses] = useState([])
  const loadRescuerStatuses = () => getRescuerStatuses().then(setRescuerStatuses).catch(() => {})
  const loadEvents = () => getReportEvents(200)
    .then((data) => { setEvents(data); setEventsError(null) })
    .catch(setEventsError)
    .finally(() => setEventsLoading(false))
  const loadCheckins = () => getCheckins()
    .then((data) => { setCheckins(data); setCheckinsError(null) })
    .catch(setCheckinsError)
  const loadSecurity = () => getSecurityFlags()
    .then((data) => { setSecurity(data); setSecurityError('') })
    .catch((error) => setSecurityError(error))
    .finally(() => setSecurityLoading(false))
  const loadPriority = () => getPriorityReviewQueue()
    .then((members) => setPriority({ members, loading: false, error: '' }))
    .catch((error) => setPriority((current) => ({ ...current, loading: false, error })))
  // Live changes come in bursts; each list is read again at most about once
  // a second (a new SOS at once). Rescuer locations change every few seconds.
  const reloadReports = useCoalesced(loadReports)
  const reloadAlerts = useCoalesced(loadAlerts)
  const reloadPoints = useCoalesced(loadPoints)
  const reloadCenters = useCoalesced(loadCenters)
  const reloadLocations = useCoalesced(loadLocations, 1500)
  const reloadStatuses = useCoalesced(loadRescuerStatuses)
  const reloadEvents = useCoalesced(loadEvents)
  const reloadCheckins = useCoalesced(loadCheckins, 1000)
  const reloadSecurity = useCoalesced(loadSecurity)
  const loadStanding = () => getAccountStanding()
    .then((data) => { setStanding(data); setStandingError('') })
    .catch((error) => setStandingError(error))
  const reloadStanding = useCoalesced(loadStanding)
  const loadStandingReviews = async () => {
    const revision = standingReviewRevision.current
    try {
      const data = await getAccountStandingReviews()
      if (revision !== standingReviewRevision.current) return
      setStandingReviews((current) => current?.loadedOlder ? {
        ...data,
        history: mergeStandingHistory(data.history, current.history),
        history_has_more: current.history_has_more,
        loadedOlder: true,
      } : data)
      setStandingReviewError(null)
    } catch (error) {
      if (revision === standingReviewRevision.current) setStandingReviewError(error)
    }
  }
  const reloadStandingReviews = useCoalesced(loadStandingReviews)
  const loadOlderStandingReviews = async () => {
    const before = standingReviews?.history.at(-1)
    if (!before) return
    const data = await getAccountStandingReviews(before)
    setStandingReviews((current) => ({
      ...current,
      history: mergeStandingHistory(current.history, data.history),
      history_has_more: data.history_has_more,
      loadedOlder: true,
    }))
  }
  useEffect(() => {
    if (activeTab !== 'security' && activeTab !== 'reports') return undefined
    reloadStandingReviews()
    const timer = setInterval(() => {
      if (!document.hidden) reloadStandingReviews()
    }, 60000)
    return () => clearInterval(timer)
  }, [activeTab])
  const loadRescuerActions = () => getRescuerActions()
    .then((data) => { setRescuerActions(data); setRescuerActionsError('') })
    .catch((error) => setRescuerActionsError(error))
  const reloadRescuerActions = useCoalesced(loadRescuerActions, 1500)
  const loadBackups = () => {
    const ids = openSosIdsRef.current ? openSosIdsRef.current.split(',') : []
    return getBackupTeams(ids).then(setBackupRows, () => {})
  }
  const reloadBackups = useCoalesced(loadBackups)
  const loadSosMessages = (ids) => {
    const wanted = [...new Set(ids)].filter(Boolean)
    if (!wanted.length) return Promise.resolve()
    return getSosMessages(wanted)
      .then((found) => setSosMessages((current) => (found === null ? null : { ...(current ?? {}), ...found })))
      .catch(() => {})
  }
  const reloadPriority = useCoalesced(loadPriority)
  const loadHouseholds = () => {
    setHouseholds((current) => ({ ...current, loading: true, error: '' }))
    // Evacuation help is loaded with the list so the order reflects it; null
    // (the panel hides it) before the household evacuation migration.
    getHouseholdEvacuations().then(setEvacuations).catch(() => {})
    return getStaffHouseholdList()
      .then((list) => setHouseholds({ list, loading: false, error: '', stale: false }))
      .catch((error) => setHouseholds((current) => ({ ...current, loading: false, error, stale: Boolean(current.list) })))
  }
  const reloadHouseholds = useCoalesced(loadHouseholds, 1800)
  // The household list feeds the priority list and the situation figures.
  const usesHouseholds = (tab) => tab === 'priority' || tab === 'analytics'
  useEffect(() => {
    if (!usesHouseholds(activeTab)) return
    reloadHouseholds()
    const timer = setInterval(() => {
      if (!document.hidden) reloadHouseholds()
    }, 60000)
    return () => clearInterval(timer)
  }, [activeTab])
  const retryReports = () => { setReportsLoadError(null); setReportsLoading(true); reloadReports.now() }
  const retryCenters = () => { setCentersLoadError(null); setCentersLoading(true); reloadCenters.now() }
  const retryAlerts = () => { setAlertsError(''); setAlertsLoading(true); reloadAlerts.now() }
  const retrySecurity = () => { setSecurityError(''); setSecurityLoading(true); reloadSecurity.now() }
  const retryPriority = () => { setPriority((current) => ({ ...current, loading: true, error: '' })); reloadPriority.now() }
  // Catches up on anything missed while the device had LIGTAS in the
  // background, was offline, or lost its live updates for a while.
  useRefreshOnReturn(() => {
    reloadReports()
    reloadAlerts()
    reloadPoints()
    reloadCenters()
    reloadLocations()
    reloadStatuses()
    reloadEvents()
    reloadCheckins()
    reloadSecurity()
    reloadStanding()
    reloadStandingReviews()
    reloadRescuerActions()
    reloadBackups()
    reloadPriority()
    if (usesHouseholds(activeTabRef.current)) reloadHouseholds()
  }, onRealtimeRecovered)

  useEffect(() => {
    getMyProfile().then((profile) => {
      setMyName(profile.display_name ?? '')
      setAvatarPath(profile.avatar_path ?? null)
    }).catch(() => {})
    reloadReports()
    reloadAlerts()
    reloadPoints()
    reloadCenters()
    loadStaff()
    reloadLocations()
    reloadStatuses()
    reloadEvents()
    reloadCheckins()
    reloadSecurity()
    reloadStanding()
    reloadStandingReviews()
    reloadRescuerActions()
    reloadPriority()
    currentUserId().then(setAdminId).catch(() => {})
    getRequestCountry().then(setNetworkCountry).catch(() => {})

    return subscribeToTables({
      incident_reports: (change) => {
        if (change.eventType === 'INSERT') {
          const isSos = change.new.report_type === 'SOS'
          if (change.new.status === 'Paused') {
            pushToast(tr('adToastPausedReport'), 'info')
          } else {
            pushToast(isSos ? tr('adToastSos', { place: change.new.location }) : tr('adToastNewReport', { type: reportTypeLabel(change.new, langRef.current).toLowerCase() }), isSos ? 'urgent' : 'info')
            playAlertChime(isSos)
          }
        }
        if (change.eventType === 'INSERT' && change.new.report_type === 'SOS') reloadReports.now()
        else reloadReports()
        if (change.new?.resolution_outcome === 'False alarm' || (change.eventType === 'INSERT' && change.new?.content_flags?.includes('prank'))) reloadStandingReviews()
        if (usesHouseholds(activeTabRef.current)) reloadHouseholds()
      },
      report_events: (change) => {
        reloadEvents()
        if (['Unassigned', 'Resolved', 'Backup team left'].includes(change.new?.action)) reloadRescuerActions()
      },
      safety_checkins: () => reloadCheckins(),
      alerts: () => reloadAlerts(),
      map_points: () => reloadPoints(),
      evacuation_centers: () => reloadCenters(),
      rescuer_locations: () => reloadLocations(),
      rescuer_status: () => reloadStatuses(),
      security_flags: () => reloadSecurity(),
      account_appeals: (change) => {
        if (change.eventType === 'INSERT') pushToast(tr('adToastAppeal'), 'info')
        reloadStanding()
      },
      account_restrictions: () => reloadStanding(),
      sos_messages: (change) => { if (change.new?.report_id) loadSosMessages([change.new.report_id]) },
      sos_backup_teams: () => reloadBackups(),
      priority_members: (change) => {
        if (change.eventType === 'INSERT') pushToast(tr('adToastPriority'), 'info')
        reloadPriority()
        if (usesHouseholds(activeTabRef.current)) reloadHouseholds()
      },
      // A home pin or an admin's adjustment changes the priority list too.
      households: () => { if (usesHouseholds(activeTabRef.current)) reloadHouseholds() },
      household_priority_adjustments: () => { if (usesHouseholds(activeTabRef.current)) reloadHouseholds() },
    })
  }, [])

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 901px)')
    const syncNavigation = (event) => setIsAdminNavOpen(event.matches)
    desktop.addEventListener('change', syncNavigation)
    return () => desktop.removeEventListener('change', syncNavigation)
  }, [])

  const closeAdminNav = () => {
    setIsAdminNavOpen(false)
    navToggleRef.current?.focus()
  }

  const updateReport = async (id, changes, expectedStatus) => {
    if (reportUpdates.current.has(id)) return
    reportUpdates.current.add(id)
    setUpdatingReportIds(new Set(reportUpdates.current))
    setNotice('')
    try {
      const updated = await updateIncidentReport(id, changes, expectedStatus)
      setReports((current) => current.map((report) => report.id === id ? { ...report, ...updated } : report))
      reloadReports.now()
      if (updated.resolution_outcome === 'False alarm') reloadStandingReviews()
      showNotice(changes.assigned_to !== undefined ? t('adNoticeTeam') : changes.priority ? t('adNoticePriority', { priority: priorityLabel(changes.priority, lang) }) : t('adNoticeStatus'))
    } catch (error) {
      showNotice(error.message, true)
      if (expectedStatus) reloadReports.now()
    } finally {
      reportUpdates.current.delete(id)
      setUpdatingReportIds(new Set(reportUpdates.current))
    }
  }

  const handleMapClick = (lat, lng) => {
    if (!isInsideSantaMaria(lat, lng)) {
      showNotice(t('adOutsideTown'), true)
      return
    }
    const position = { latitude: lat, longitude: lng }
    if (addingPoint === 'Evac. center') setCenterForm({ center: null, position })
    else setPendingPoint({ pointType: addingPoint, position })
    setAddingPoint('')
  }

  const pointTypeName = (type) => t('adPointTypes')[type] ?? type

  const removePoint = async (point) => {
    const avoided = point.point_type === 'Danger zone' || point.point_type === 'Closed road'
    const sure = await confirm({
      title: t('adRemovePointTitle', { name: point.name }),
      message: t(avoided ? 'adRemovePointTextAvoid' : 'adRemovePointText', { type: pointTypeName(point.point_type).toLowerCase() }),
      confirmLabel: t('adRemovePoint'),
      cancelLabel: t('cancel'),
      icon: 'trash',
    })
    if (!sure) return
    try {
      await deleteMapPoint(point.id)
      setPoints((current) => current.filter((item) => item.id !== point.id))
      showNotice(t('adPointRemoved', { name: point.name }))
    } catch (error) {
      showNotice(error.message, true)
    }
  }

  const handleEndAlert = async (alert) => {
    try {
      await endAlert(alert.id)
      setAlerts((current) => current.filter((item) => item.id !== alert.id))
      showNotice(t('adAlertEnded', { title: alert.title }))
    } catch (error) {
      showNotice(error.messageKey ? t(error.messageKey) : error.message, true)
      reloadAlerts()
    }
  }

  // A correction or all-clear replaces the alert for the same people; errors
  // are shown in the form, which stays open.
  const handleReviseAlert = async (changes) => {
    await reviseAlert(changes)
    showNotice(t(changes.kind === 'all_clear' ? 'adAllClearSent' : 'adCorrectionSent'))
    reloadAlerts()
  }

  const handleDeleteAlert = async (alert) => {
    try {
      await deleteAlert(alert.id, alert.photoPath)
      setAlerts((current) => current.filter((item) => item.id !== alert.id))
      showNotice(t('adAlertDeleted', { title: alert.title }))
    } catch (error) {
      showNotice(error.messageKey ? t(error.messageKey) : error.message, true)
      reloadAlerts()
    }
  }

  // Account standing: each action is checked and logged by the database.
  const standingAction = async (run, doneKey) => {
    await run()
    showNotice(t(doneKey))
    loadStanding()
  }
  const handleConfirmFalse = async (reportId, reason) => {
    try {
      await standingAction(() => confirmFalseReport(reportId, reason), 'adFalseConfirmedNotice')
    } finally {
      reloadStandingReviews()
    }
  }
  const handleStandingReview = async (reportId, decision, reason) => {
    try {
      await reviewAccountStandingCase(reportId, decision, reason)
      standingReviewRevision.current += 1
      setStandingReviews((current) => {
        const reviewed = current?.pending.find((review) => review.report_id === reportId)
        if (!reviewed) return current
        return {
          ...current,
          pending: current.pending.filter((review) => review.report_id !== reportId),
          history: [{ ...reviewed, decision, reason, reviewed_at: new Date().toISOString(), reviewer_name: myName }, ...current.history],
        }
      })
      showNotice(t('adStandingReviewSaved'))
      reloadStanding()
    } finally {
      reloadStandingReviews.now()
    }
  }
  const handleRevoke = (violationId, reason) => standingAction(() => revokeViolation(violationId, reason), 'adRevokedNotice')
  const handleRestrict = (userId, level, until, reason) => standingAction(() => setAccountRestriction(userId, level, until, reason), 'adRestrictionNotice')
  const handleDecide = (appealId, accept, reply) => standingAction(() => decideAppeal(appealId, accept, reply), accept ? 'adAppealAcceptedNotice' : 'adAppealDeclinedNotice')
  const handleGuestSos = (enabled) => standingAction(() => setGuestSos(enabled), enabled ? 'adGuestSosOnNotice' : 'adGuestSosOffNotice')
  const handleReviewAction = async (eventId, decision, note) => {
    await reviewRescuerAction(eventId, decision, note)
    showNotice(t('adRescuerReviewedNotice'))
    loadRescuerActions()
  }
  // Backup teams on an SOS (the database checks and logs each change).
  const handleAddBackup = async (reportId, rescuerId) => {
    await addBackupTeam(reportId, rescuerId)
    showNotice(t('adBackupAddedNotice', { name: staff.find((person) => person.id === rescuerId)?.display_name || t('adUnnamedRescuer') }))
    loadBackups()
  }
  const handleRemoveBackup = async (reportId, rescuerId) => {
    await removeBackupTeam(reportId, rescuerId)
    showNotice(t('adBackupRemovedNotice'))
    loadBackups()
  }
  // Open SOS calls: their conversations, kept current.
  const openSosIds = reports.filter((report) => report.report_type === 'SOS' && report.status === 'Verified').map((report) => report.id).join(',')
  openSosIdsRef.current = openSosIds
  useEffect(() => {
    reloadBackups()
    if (openSosIds) loadSosMessages(openSosIds.split(','))
  }, [openSosIds])
  const conversationFor = (report) => (sosMessages && report.report_type === 'SOS' && report.status === 'Verified' ? {
    messages: sosMessages[report.id] ?? [],
    canSend: true,
    myId: adminId,
    onSend: (kind, body) => sendSosMessage(report.id, kind, body).then(() => loadSosMessages([report.id])),
  } : null)
  const falseReportIds = new Set((standing?.violations ?? []).filter((violation) => !violation.revoked_at).map((violation) => violation.report_id))
  const standingReviewsById = new Map([...(standingReviews?.history ?? []), ...(standingReviews?.pending ?? [])].map((review) => [review.report_id, review]))
  const openAppeals = (standing?.appeals ?? []).filter((appeal) => appeal.status === 'open').length

  const handleClearFlags = async (userId) => {
    try {
      await clearSecurityFlags(userId)
      showNotice(t('adFlagsCleared'))
      loadSecurity()
    } catch (error) {
      showNotice(error.message, true)
    }
  }

  const handleEndSessions = async (person) => {
    const name = person.display_name || t('adTheRescuer')
    try {
      const ended = await endUserSessions(person.id)
      showNotice(ended ? t('adSessionsEnded', { name }) : t('adNoSessions', { name }))
    } catch (error) {
      showNotice(error.message, true)
    }
  }

  const handleDeactivate = async (person) => {
    try {
      await deactivateRescuer(person.id)
      showNotice(t('adDeactivated', { name: person.display_name || t('adTheRescuer') }))
      loadStaff()
      loadReports()
      loadLocations()
    } catch (error) {
      showNotice(error.message, true)
    }
  }

  const handleHouseholdAdjust = async (household, level, reason) => {
    await adjustHouseholdPriority(household.owner_id, level, reason)
    showNotice(t('adHhAdjusted', { name: household.display_name || t('adUnnamedAccount') }))
    reloadHouseholds()
  }

  // Evacuation help: started and assigned here, by a person (never automatic).
  const handleStartEvacuation = async (household, details) => {
    await startHouseholdEvacuation({ ownerId: household.owner_id, ...details })
    showNotice(t('evacSaved'))
    reloadHouseholds.now()
  }
  const handleUpdateEvacuation = async (evacuation, changes) => {
    await updateHouseholdEvacuation(evacuation.id, changes)
    showNotice(t('evacSaved'))
    reloadHouseholds.now()
  }
  // Live changes to evacuation help, once the table exists (evacuations is
  // null before the migration, so nothing subscribes to a missing table).
  const hasEvacuations = evacuations !== null
  useEffect(() => {
    if (!hasEvacuations) return undefined
    return subscribeToTable('household_evacuations', () => { if (usesHouseholds(activeTabRef.current)) reloadHouseholds() })
  }, [hasEvacuations])

  const handlePriorityReview = async (member, status, note = null) => {
    setReviewingId(member.id)
    setNotice('')
    try {
      const updated = await reviewPriorityMember(member.id, status, note)
      setPriority((current) => ({ ...current, members: current.members.map((item) => item.id === member.id ? { ...item, ...updated } : item) }))
      reloadHouseholds()
      showNotice(status === 'verified'
        ? t('adPriorityVerified', { name: member.full_name })
        : t(member.status === 'verified' ? 'adPriorityRevoked' : 'adPriorityRejected', { name: member.full_name }))
    } catch (error) {
      showNotice(error.message, true)
    } finally {
      setReviewingId(null)
    }
  }

  const selectAdminTab = (tab, focusHeading = true) => {
    setActiveTab(tab)
    if (tab !== 'security') setStandingReviewFocus(null)
    setNotice('')
    setAddingPoint('')
    if (window.matchMedia('(max-width: 900px)').matches) setIsAdminNavOpen(false)
    if (focusHeading) requestAnimationFrame(() => {
      pageHeadingRef.current?.focus({ preventScroll: true })
      window.scrollTo(0, 0)
    })
  }

  const openStandingReview = (reportId) => {
    setStandingReviewFocus(reportId)
    selectAdminTab('security', false)
  }

  useEffect(() => {
    if (!canStartTour || reportsLoading || isProfileOpen || isTourOpen || tourDone('admin')) return undefined
    const timer = setTimeout(() => setIsTourOpen(true), 900)
    return () => clearTimeout(timer)
  }, [canStartTour, reportsLoading, isProfileOpen])
  const tourPrepare = {
    menu: () => setIsAdminNavOpen(true),
    dashboard: () => selectAdminTab('dashboard', false),
  }

  // Waiting for review, most urgent first (then newest), as on the Reports page.
  const URGENCY = { Critical: 0, Urgent: 1, Normal: 2 }
  const pendingReports = reports.filter((report) => report.status === 'Pending')
    .sort((a, b) => (URGENCY[a.priority] ?? 3) - (URGENCY[b.priority] ?? 3) || new Date(b.created_at) - new Date(a.created_at))
  const freshReports = useFreshIds(reports, reportSignature, { ready: !reportsLoading })
  const sosReports = reports.filter((report) => report.report_type === 'SOS' && report.status === 'Verified' && !report.assigned_to)
  const activeReports = useMemo(
    () => reports.filter((report) => report.status === 'Verified' || report.status === 'Pending'),
    [reports],
  )
  const pausedCount = useMemo(
    () => reports.filter((report) => report.status === 'Paused').length,
    [reports],
  )
  // Open SOS calls are shown where the person is now (live location).
  const mapReports = useMemo(
    () => markTampered(activeReports, integrity).map(placeReport),
    [activeReports, integrity],
  )
  const teams = useMemo(() => {
    const staffById = new Map(staff.map((person) => [person.id, person]))
    return (locations ?? []).filter((location) => Date.now() - new Date(location.updated_at).getTime() < TEAM_LIVE_MS).map((location) => ({
      ...location,
      id: location.rescuer_id,
      name: staffById.get(location.rescuer_id)?.display_name || t('adRescueTeam'),
    }))
  }, [locations, staff, lang])
  const openCenters = centers.filter((center) => center.is_open)
  const recentCheckins = (checkins ?? []).filter((checkin) => Date.now() - new Date(checkin.updated_at).getTime() < CHECKIN_WINDOW_MS)
  const needHelp = recentCheckins.filter((checkin) => checkin.status === 'Need help').length
  const safeCount = recentCheckins.filter((checkin) => checkin.status === 'Safe').length

  const flaggedAccounts = new Set(security.flags.filter((flag) => !flag.cleared_at).map((flag) => flag.user_id)).size

  // Everyone who needs priority can be reviewed, with or without a proof
  // (proofs are optional). People with no priority need are left out.
  const reviewQueue = priority.members.filter((member) => member.proof_path || memberCategories(member).length > 0)
  const reviewById = new Map(priority.members.map((member) => [member.id, member]))
  const personName = (id) => staff.find((person) => person.id === id)?.display_name || t('adUnnamedAccount')
  const navLabels = t('adNav')
  const adminNavItems = [
    { id: 'dashboard', icon: 'grid' },
    { id: 'reports', icon: 'calls', count: pendingReports.length + pausedCount },
    { id: 'alerts', icon: 'bell', count: alerts.filter((alert) => alert.accent === 'red').length },
    { id: 'map', icon: 'map' },
    { id: 'centers', icon: 'home' },
    { id: 'teams', icon: 'users' },
    { id: 'priority', icon: 'accessible', count: reviewQueue.filter((member) => member.status === 'pending').length },
    { id: 'analytics', icon: 'chart' },
    { id: 'security', icon: 'shield', count: flaggedAccounts + openAppeals + (standingReviews?.pending.length ?? 0) },
  ]

  const noticeBanner = notice && <p class={`admin-notice${noticeIsError ? ' is-error' : ''}`} role={noticeIsError ? 'alert' : 'status'}>{notice}</p>

  return <main class={`rescuer-ui admin-ui${isAdminNavOpen ? ' admin-nav-open' : ''}`}>
    <header class="ops-header" onKeyDown={(event) => { if (event.key === 'Escape' && isAdminNavOpen) closeAdminNav() }}>
      <button
        type="button"
        class="admin-nav-toggle"
        ref={navToggleRef}
        onClick={() => setIsAdminNavOpen((open) => !open)}
        aria-label={isAdminNavOpen ? t('adNavHide') : t('adNavShow')}
        aria-expanded={isAdminNavOpen}
        aria-controls="admin-navigation"
      >
        <span />
        <span />
        <span />
      </button>
      <a class="ops-brand" href="#admin-home" onClick={(event) => { event.preventDefault(); selectAdminTab('dashboard') }} aria-label={t('adHomeLabel')}><Logo small /><span>LIGTAS <i>/</i> ADMIN</span></a>
      <div class="ops-user">
        <ProfileButton role="admin" lang={lang} name={myName} photoPath={avatarPath} showName onClick={() => setIsProfileOpen(true)} />
      </div>
    </header>
    {isProfileOpen && <ProfilePage
      role="admin"
      lang={lang}
      setLang={setLang}
      onProfileSaved={(changes) => {
        if ('display_name' in changes) setMyName(changes.display_name ?? '')
        if ('avatar_path' in changes) setAvatarPath(changes.avatar_path)
      }}
      onClose={() => setIsProfileOpen(false)}
      onSignOut={onSignOut}
      onStartTour={() => setIsTourOpen(true)}
    />}

    {isAdminNavOpen && <button type="button" class="admin-nav-backdrop" aria-label={t('adNavClose')} onClick={closeAdminNav} onKeyDown={(event) => { if (event.key === 'Escape') closeAdminNav() }} />}
    <aside class="admin-sidebar" id="admin-navigation" aria-label={t('adNavLabel')} aria-hidden={!isAdminNavOpen} onKeyDown={(event) => { if (event.key === 'Escape') closeAdminNav() }}>
      <div class="admin-sidebar-brand">
        <div><strong>LIGTAS</strong><span>{t('adCommunityOps')}</span></div>
      </div>
      <nav>
        {adminNavItems.map((item, index) => <button
          type="button"
          key={item.id}
          style={{ '--i': index }}
          class={activeTab === item.id ? 'active' : ''}
          aria-current={activeTab === item.id ? 'page' : undefined}
          tabIndex={isAdminNavOpen ? 0 : -1}
          onClick={() => selectAdminTab(item.id)}
        >
          <span class="admin-sidebar-icon" aria-hidden="true"><Icon name={item.icon} size={18} /></span>
          <span>{navLabels[item.id]}</span>
          {item.count > 0 && <span class="admin-sidebar-count">{item.count}</span>}
        </button>)}
      </nav>
      <div class="admin-sidebar-location" aria-label={t('adServiceArea')}>
        <span class="admin-sidebar-location-icon" aria-hidden="true"><Icon name="pin" size={16} /></span>
        <div><small>{t('adServiceArea')}</small><strong>Santa Maria, Bulacan</strong></div>
      </div>
    </aside>

    <section class="ops-heading admin-page-heading" id="admin-home">
      <div><span class="ops-eyebrow">{t('adCommunityOps')}</span><h1 ref={pageHeadingRef} tabIndex={-1}>{t('adPageTitles')[activeTab]}</h1><p>{t('adPageDescriptions')[activeTab]}</p></div>
      <div class="admin-heading-actions">
        <ConnectionStatus text={t} lastUpdated={lastUpdated} />
        {activeTab === 'dashboard' && <button type="button" class="admin-send-alert" onClick={() => { selectAdminTab('alerts'); setIsAlertFormOpen(true) }}><Icon name="plus" size={16} /> {t('adSendAlert')}</button>}
      </div>
    </section>

    {activeTab === 'dashboard' && <>
      {noticeBanner}
      {sosReports.length > 0 && <button class="ops-alert-banner admin-dashboard-alert admin-sos-banner" type="button" onClick={() => { setReportFilter('SOS'); selectAdminTab('reports') }}>
        <span class="ops-alert-icon"><Icon name="sos" size={20} /></span>
        <span class="ops-alert-copy"><strong>{t(sosReports.length === 1 ? 'adSosNoTeamOne' : 'adSosNoTeamMany', { n: sosReports.length })}</strong><small>{sosReports[0].location} · {timeAgo(sosReports[0].created_at, lang)} · {t('adAssignNow')}</small></span>
        <span class="ops-alert-meta"><b>{priorityLabel('Critical', lang)}</b><small>{t('adOpenReports')}</small></span>
      </button>}
      <NotificationPrompt role="admin" lang={lang} />
      <LoadError error={locationsError || checkinsError} onRetry={() => { reloadLocations.now(); reloadCheckins.now() }} text={t} />
      <section class="ops-stats admin-stats" aria-label={t('adOverview')}>
        <article class="ops-stat ops-stat--blue"><span class="ops-stat-icon"><Icon name="home" size={18} /></span><div><strong>{centersLoading || centersLoadError ? '–' : <CountUp value={openCenters.length} />}</strong><span>{t('adStatCenters')}{openCenters.length ? ` · ${t('adStatOfficial', { n: openCenters.filter((center) => center.classification === 'official').length })}` : ''}</span></div></article>
        <article class="ops-stat ops-stat--red"><span class="ops-stat-icon"><Icon name="alert" size={18} /></span><div><strong>{reportsLoading || reportsLoadError ? '–' : <CountUp value={activeReports.length} />}</strong><span>{t('adStatReports')}</span></div></article>
        <article class="ops-stat ops-stat--orange"><span class="ops-stat-icon"><Icon name="users" size={18} /></span><div><strong>{locations === null || locationsError ? '–' : <CountUp value={teams.length} />}</strong><span>{t('adStatTeams')}</span></div></article>
        {/* Opens who marked safe (lib/safeList.js, admin/SafeList.jsx). */}
        <button type="button" class="ops-stat ops-stat--green ops-stat--button" aria-haspopup="dialog" title={t('adSafeOpen')} onClick={() => setSafeListOpen(true)}><span class="ops-stat-icon"><Icon name="check" size={18} /></span><div><strong>{checkins === null || checkinsError ? '–' : <CountUp value={safeCount} />}</strong><span>{needHelp ? t('adStatSafeHelp', { n: needHelp }) : t('adStatSafe')}</span></div><Icon name="chevron" size={16} /></button>
      </section>
      {safeListOpen && <SafeList lang={lang} refreshKey={checkins} onClose={() => setSafeListOpen(false)} />}
      <div class="ops-content admin-overview-content">
        <div class="admin-overview-map">
          <AdminOperationsMap points={points} centers={centers} reports={mapReports} teams={teams} isFullscreen={isMapFullscreen} onToggleFullscreen={() => setIsMapFullscreen((value) => !value)} lang={lang} />
        </div>
        <div class="admin-dashboard-side">
          <section class="admin-recent-alerts admin-review-panel">
            <div class="admin-section-heading"><h2>{t('adNeedsReview')} <span class="admin-count-chip">{pendingReports.length}</span></h2><button type="button" onClick={() => { setReportFilter('Pending'); selectAdminTab('reports') }}>{t('adReviewAll')} <span>›</span></button></div>
            {reportsLoading && <LoadingCards label={t('adLoadingReports')} count={2} />}
            <LoadError error={reportsLoadError} onRetry={retryReports} text={t} />
            {!reportsLoading && pendingReports.slice(0, 3).map((report) => {
              const type = reportTypeStyle(report.report_type)
              const typeName = reportTypeLabel(report, lang)
              return <article class={`admin-review-item rx-tone--${type.tone}${freshReports.has(report.id) ? ' is-fresh' : ''}`} key={report.id}>
                <span class="admin-review-icon"><Icon name={type.icon} size={18} /></span>
                <div><strong>{typeName}{report.priority !== 'Normal' && <span class={`admin-priority admin-priority--${report.priority.toLowerCase()}`}>{priorityLabel(report.priority, lang)}</span>}</strong><small>{report.location}</small></div>
                <div class="admin-review-actions">
                  <button type="button" class="approve-button" disabled={updatingReportIds.has(report.id)} onClick={() => updateReport(report.id, { status: 'Verified' })} aria-label={t('adApproveLabel', { type: typeName })}><Icon name="check" size={16} /></button>
                  <button type="button" class="reject-button" disabled={updatingReportIds.has(report.id)} onClick={() => quickReject(report)} aria-label={t('adRejectLabel', { type: typeName })}><Icon name="x" size={16} /></button>
                </div>
              </article>
            })}
            {!reportsLoading && !reportsLoadError && pendingReports.length === 0 && pausedCount === 0 && <EmptyState icon="check">{t('adAllReviewed')}</EmptyState>}
            {pausedCount > 0 && <div class="admin-section-heading admin-paused-link">
              <span>{t('adPausedReportTitle')}</span>
              <button type="button" onClick={() => { setReportFilter('Paused'); selectAdminTab('reports') }}>{t('adReportFilters').Paused} <b>{pausedCount}</b> <span aria-hidden="true">›</span></button>
            </div>}
          </section>
          <section class="admin-recent-alerts admin-capacity-panel">
            <div class="admin-section-heading"><h2>{t('adShelterCapacity')}</h2><button type="button" onClick={() => selectAdminTab('centers')}>{t('adManage')} <span>›</span></button></div>
            {centersLoading && <LoadingCards label={t('adLoadingCenters')} count={2} />}
            <LoadError error={centersLoadError} onRetry={retryCenters} text={t} />
            {/* The busiest open centers. An estimate is measured against its low end
                and says so; a capacity nobody has confirmed shows a head count only. */}
            {[...openCenters].sort((a, b) => b.occupants - a.occupants || (centerLoad(b).percent ?? -1) - (centerLoad(a).percent ?? -1)).slice(0, 4).map((center) => {
              const load = centerLoad(center)
              return <div class="admin-capacity-row" key={center.id}>
                <div><strong>{centerTitle(center)}</strong><span>{load.percent == null ? t('adHereCount', { n: center.occupants }) : load.status === 'estimated' ? t('adPercentEst', { percent: load.percent }) : `${load.percent}%`}</span></div>
                {load.percent == null
                  ? <small class="admin-capacity-unknown">{t('capUnknown')}</small>
                  : <div class="admin-center-capacity"><div><i data-level={load.level} style={{ width: `${load.percent}%` }} /></div></div>}
              </div>
            })}
            {!centersLoading && !centersLoadError && openCenters.length === 0 && <EmptyState icon="home">{t('adNoOpenCenters')}</EmptyState>}
          </section>
          <section class="admin-recent-alerts admin-activity-panel">
            <div class="admin-section-heading"><h2>{t('adRecentActivity')}</h2><Icon name="history" size={16} /></div>
            {/* Scrolls inside the card; reachable by keyboard to scroll. */}
            <div class="admin-activity-scroll" tabIndex={0} role="region" aria-label={t('adRecentActivity')}>
              <ActivityFeed events={events} reports={reports} staff={staff} loading={eventsLoading} loadError={eventsError} onRetry={reloadEvents.now} limit={6} lang={lang} />
            </div>
          </section>
        </div>
      </div>
    </>}

    {/* Keyed by tab, so every tab's content enters the same way (without the
        key, tabs that share an element type reused it and did not animate). */}
    {activeTab !== 'dashboard' && <div class="ops-content admin-content" key={activeTab}>
      {activeTab === 'alerts' && <section class="ops-alerts-panel admin-alerts-panel">
        {noticeBanner}
        {!isAlertFormOpen && <LoadError error={alertsError} onRetry={retryAlerts} text={t} />}
        {isAlertFormOpen
          ? <AlertForm lang={lang} onCancel={() => setIsAlertFormOpen(false)} onPublished={() => { setIsAlertFormOpen(false); showNotice(t('adAlertPublished')); loadAlerts() }} />
          : <>
            <div class="queue-heading"><div><span class="ops-eyebrow">{t('adSituationUpdates')}</span><h2>{t('adActiveAlerts')}</h2></div><button type="button" class="add-alert-button" onClick={() => { setIsAlertFormOpen(true); setNotice('') }}><Icon name="plus" size={16} /> {t('adCreateAlert')}</button></div>
            <AlertList alerts={alerts} loading={alertsLoading} error={alertsError} onEnd={handleEndAlert} onDelete={handleDeleteAlert} onRevise={handleReviseAlert} lang={lang} />
          </>}
      </section>}

      {activeTab === 'map' && <div class="admin-map-layout">
        <AdminOperationsMap
          points={points}
          centers={centerBarangay ? centers.filter((center) => barangayKey(center.barangay) === centerBarangay) : centers}
          reports={mapReports}
          teams={teams}
          addingPoint={addingPoint}
          onMapClick={handleMapClick}
          newPointIds={newPointIds}
          historical={historyMap ? historyCells : null}
          documented={historyMap ? historySites : null}
          placingHistory={historyMap && historyPlacing}
          onPlaceHistory={(lat, lng) => setHistoryPicked({ lat, lng, at: Date.now() })}
          isFullscreen={isMapFullscreen}
          onToggleFullscreen={() => setIsMapFullscreen((value) => !value)}
          lang={lang}
        />
        <section class="admin-map-tools">
          <div class="queue-heading"><div><span class="ops-eyebrow">{t('adMapTools')}</span><h2>{t('adAddPoint')}</h2></div></div>
          <HistoricalHotspots active={historyMap} onToggle={() => { setAddingPoint(''); setHistoryCells([]); setHistoryMap((value) => !value) }} onCells={setHistoryCells} lang={lang} />
          {historyMap && <HazardHistoryManager onSites={setHistorySites} onPlacing={setHistoryPlacing} picked={historyPicked} lang={lang} />}
          {!historyMap && <>
          <label class="admin-status-override">{lang === 'tl' ? 'Barangay ng evacuation center' : 'Evacuation center barangay'}
            <select value={centerBarangay} onChange={(event) => setCenterBarangay(event.currentTarget.value)}>
              <option value="">{t('allBarangays')}</option>
              {BARANGAYS.map((name) => <option key={name} value={barangayKey(name)}>{name}</option>)}
            </select>
          </label>
          <p class="admin-field-help">{lang === 'tl' ? 'Ginagamit ng filter ang nakatalang barangay ng mga center. Wala pang mga hangganan ng barangay sa mapa.' : 'The filter uses each center’s recorded barangay. Barangay boundaries are unavailable on this map.'}</p>
          <p class="admin-field-help">{lang === 'tl' ? 'Mga operasyonal na marka ang nasa mapa.' : 'Map markers show operational hazards.'} <a href="https://hazardhunter.georisk.gov.ph/" target="_blank" rel="noreferrer">{lang === 'tl' ? 'Opisyal na impormasyon sa posibilidad ng pagbaha' : 'Official flood-susceptibility information'}</a></p>
          <p>{t('adMapToolsHelp')}</p>
          {noticeBanner}
          <div class="admin-point-options">
            {POINT_TYPES.map((type) => <button type="button" class={addingPoint === type ? 'active' : ''} onClick={() => setAddingPoint(addingPoint === type ? '' : type)} key={type}>{pointTypeName(type)}</button>)}
          </div>
          {addingPoint && <p class="admin-map-hint">{t('adTapToAdd', { type: pointTypeName(addingPoint).toLowerCase() })}</p>}
          <div class="admin-recent-points">
            <h3>{t('adMapPoints')} <span>{points.length}</span></h3>
            {points.map((point) => <div key={point.id}>
              <i class={`admin-point-dot admin-point-dot--${point.point_type.toLowerCase().replace(/[^a-z]+/g, '-')}`} />
              <span>{point.name}</span>
              <small title={point.point_type === 'Other info' && point.description ? point.description : undefined}>{point.point_type === 'Other info' && point.description ? t('adOtherPoint', { text: point.description }) : pointTypeName(point.point_type)}</small>
              <button type="button" class="admin-point-delete" onClick={() => removePoint(point)} aria-label={t('adRemoveName', { name: point.name })}>
                <Icon name="trash" size={14} />
              </button>
            </div>)}
            {points.length === 0 && <EmptyState icon="pin">{t('adNoPoints')}</EmptyState>}
          </div>
          </>}
        </section>
      </div>}

      {activeTab === 'reports' && <>
        {noticeBanner}
        <ReportsPanel key={reportFilter} reports={reports} integrity={integrity} loading={reportsLoading} loadError={reportsLoadError} onRetry={retryReports} onRefresh={() => reloadReports.now()} staff={staff} statuses={rescuerStatuses} updatingReportIds={updatingReportIds} onUpdate={updateReport} initialFilter={reportFilter} falseReportIds={falseReportIds} onConfirmFalse={handleConfirmFalse} standingReviewsById={standingReviewsById} onOpenStandingReview={openStandingReview} conversationFor={conversationFor} backups={backupRows} onAddBackup={handleAddBackup} onRemoveBackup={handleRemoveBackup} lang={lang} />
      </>}

      {activeTab === 'centers' && <>
        {noticeBanner}
        <CentersPanel centers={centers} loading={centersLoading} loadError={centersLoadError} onRetry={retryCenters} onAdd={() => setCenterForm({ center: null, position: null })} onEdit={(center) => setCenterForm({ center, position: null })} onNotice={(message, isError) => { showNotice(message, isError); loadCenters() }} onChanged={loadCenters} lang={lang} />
      </>}

      {activeTab === 'teams' && <div class="admin-teams-layout">
        <div>
          {noticeBanner}
          <LoadError error={locationsError} onRetry={reloadLocations.now} text={t} />
          <TeamsPanel staff={staff} locations={locations ?? []} statuses={rescuerStatuses} reports={reports} backups={backupRows ?? []} events={events} onCreated={loadStaff} onNotice={showNotice} onDeactivate={handleDeactivate} onEndSessions={handleEndSessions} lang={lang} />
        </div>
        <section class="admin-recent-alerts admin-activity-panel">
          <div class="admin-section-heading"><h2>{t('adActivityLog')}</h2><Icon name="history" size={16} /></div>
          <ActivityFeed events={events} reports={reports} staff={staff} loading={eventsLoading} loadError={eventsError} onRetry={reloadEvents.now} limit={25} lang={lang} />
        </section>
      </div>}

      {activeTab === 'analytics' && <>
        <SituationSummary households={households.list} householdsError={households.error} evacuations={evacuations} reports={reports} centers={centers} staff={staff} statuses={rescuerStatuses} locations={locations ?? []} backups={backupRows ?? []} points={points} alerts={alerts} lang={lang} />
        <AnalyticsPanel reports={reports} checkins={checkinsError ? null : checkins} checkinsError={checkinsError} onRetryCheckins={reloadCheckins.now} lang={lang} />
      </>}

      {activeTab === 'priority' && <>
        {noticeBanner}
        <HouseholdsPanel
          households={households.list}
          loading={households.loading}
          error={households.error}
          stale={households.stale}
          onRefresh={reloadHouseholds}
          onAdjust={handleHouseholdAdjust}
          zones={hazardZones({ points, reports })}
          alerts={alerts}
          evacuations={evacuations}
          rescuers={staff.filter((person) => person.role === 'rescuer')}
          centers={centers}
          staffName={(id) => staff.find((person) => person.id === id)?.display_name || t('adUnnamedRescuer')}
          onStartEvacuation={handleStartEvacuation}
          onUpdateEvacuation={handleUpdateEvacuation}
          reviewMembers={reviewById}
          reviewingId={reviewingId}
          onReview={handlePriorityReview}
          lang={lang}
        />
        <PriorityPanel members={reviewQueue} loading={priority.loading} error={priority.error} onRetry={retryPriority} busyId={reviewingId} onReview={handlePriorityReview} staffName={personName} lang={lang} />
      </>}

      {activeTab === 'security' && <>
        {noticeBanner}
        <SecurityWorkspace
          security={security}
          securityLoading={securityLoading}
          securityError={securityError}
          onRetrySecurity={retrySecurity}
          networkCountry={networkCountry}
          onClearFlags={handleClearFlags}
          standing={standing}
          reports={reports}
          standingError={standingError}
          onRetryStanding={() => { setStandingError(''); loadStanding() }}
          onRevoke={handleRevoke}
          onRestrict={handleRestrict}
          onDecide={handleDecide}
          onGuestSos={handleGuestSos}
          standingReviews={standingReviews}
          standingReviewError={standingReviewError}
          onReviewRetry={() => { setStandingReviewError(null); reloadStandingReviews.now() }}
          onStandingReview={handleStandingReview}
          onLoadOlderReviews={loadOlderStandingReviews}
          focusReportId={standingReviewFocus}
          rescuerActions={rescuerActions}
          rescuerActionsError={rescuerActionsError}
          onRetryRescuerActions={() => { setRescuerActionsError(''); loadRescuerActions() }}
          onReviewAction={handleReviewAction}
          lang={lang}
        />
      </>}
    </div>}

    {pendingPoint && <PointForm
      pointType={pendingPoint.pointType}
      position={pendingPoint.position}
      lang={lang}
      onClose={() => setPendingPoint(null)}
      onSaved={(point) => {
        setPendingPoint(null)
        setNewPointIds(new Set([point.id]))
        setPoints((current) => [point, ...current.filter((item) => item.id !== point.id)])
        showNotice(t('adPointAdded', { name: point.name }))
      }}
    />}
    {centerForm && <CenterForm
      center={centerForm.center}
      centers={centers}
      initialPosition={centerForm.position}
      lang={lang}
      onClose={() => setCenterForm(null)}
      onSaved={(center) => {
        setCenterForm(null)
        setCenters((current) => [...current.filter((item) => item.id !== center.id), center].sort((a, b) => a.name.localeCompare(b.name)))
        showNotice(t('adCenterSaved', { name: centerTitle(center) }))
      }}
    />}
    {confirmDialog}
    {isTourOpen && <Tour steps={TOURS.admin} lang={lang} prepare={tourPrepare} onClose={() => { markTourDone('admin'); setIsTourOpen(false) }} />}
    <ToastStack toasts={toasts} onDismiss={dismissToast} lang={lang} />
  </main>
}
