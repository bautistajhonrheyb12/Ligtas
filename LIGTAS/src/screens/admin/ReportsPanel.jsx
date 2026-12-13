import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { exportIncidentReportSummary, getReportPhotoUrl } from '../../lib/supabase.js'
import { PublishHazard } from './PublishHazard.jsx'
import { LinkDuplicate } from './LinkDuplicate.jsx'
import { SosOutcomeControls } from '../../components/SosOutcomeControls.jsx'
import { Icon, LoadingCards, REPORT_CATEGORIES, downloadCsv, reportTypeLabel, reportTypeStyle, timeAgo, useFreshIds } from '../../lib/ui.jsx'
import { PriorityTags } from '../../components/PriorityTags.jsx'
import { useConfirm } from '../../components/ConfirmDialog.jsx'
import { assignQuestion, rejectQuestion, statusQuestion } from './reportDecisions.js'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { translate } from '../../lib/i18n.js'
import { availabilityLabel, availabilityOf, backupStageLabel, outcomeLabel, priorityLabel, responseStepLabel } from '../../lib/rescue.js'
import { useAcknowledgeOnView } from '../../lib/useAcknowledgeOnView.js'
import { ContentFlagsNote, PhotoSourceNote } from '../../components/ReportChecks.jsx'
import { ConfirmFalseReport } from './StandingPanel.jsx'
import { SafeNote, SosConversation } from '../../components/SosConversation.jsx'
import { SosKindBadge } from '../../components/SosKind.jsx'
import { SosPlaceCorrection } from '../../components/SosPlaceCorrection.jsx'
import { callLocation, currentPlace } from '../../lib/callLocation.js'
import { VERIFICATION_LABELS, verificationLabel } from '../../lib/verification.js'
import { SUGGEST_URGENT_AT, corroboration, incidentGroups } from '../../lib/clusters.js'

// Placed in an open SOS card: once the card has been on screen for 2 s, the
// person who sent the SOS is told a responder has seen it (SOS tracking).
function SeenOnScreen({ report }) {
  const ref = useRef(null)
  useAcknowledgeOnView(ref, report)
  return <span ref={ref} class="seen-probe" aria-hidden="true" />
}

const FILTERS = ['All', 'Pending', 'Paused', 'Verified', 'Resolved', 'Rejected', 'Cancelled', 'SOS']
const PAGE_SIZE = 30
// Each status has its own icon as well as its colour and word.
export const STATUS_ICONS = { Pending: 'clock', Paused: 'alert', Verified: 'check', Resolved: 'flag', Rejected: 'x', Cancelled: 'back' }
const URGENCY = { Critical: 0, Urgent: 1, Normal: 2 }
const time = (report) => new Date(report.created_at).getTime()
const SORTS = {
  newest: (a, b) => time(b) - time(a),
  oldest: (a, b) => time(a) - time(b),
  urgent: (a, b) => (URGENCY[a.priority] ?? 3) - (URGENCY[b.priority] ?? 3) || time(b) - time(a),
}
// Open SOS calls and critical reports stay at the top whatever the order:
// SOS first, then those still without a team.
export const isPinnedReport = (report) => (report.status === 'Pending' || report.status === 'Verified') && (report.report_type === 'SOS' || report.priority === 'Critical')
const pinnedFirst = (a, b) => (a.report_type === 'SOS' ? 0 : 1) - (b.report_type === 'SOS' ? 0 : 1) || (a.assigned_to ? 1 : 0) - (b.assigned_to ? 1 : 0)
// What counts as a change worth a highlight (not an SOS's moving position).
export const reportSignature = (report) => [report.status, report.priority, report.assigned_to, report.response_stage, report.resolution_outcome, report.resolution_note].join('|')

function ReportPhotoLink({ path, lang }) {
  const [state, setState] = useState('idle')
  const open = async () => {
    setState('loading')
    try {
      window.open(await getReportPhotoUrl(path), '_blank', 'noopener')
      setState('idle')
    } catch {
      setState('failed')
    }
  }
  return <button type="button" class="admin-chip-button" onClick={open} disabled={state === 'loading'}>
    <Icon name="camera" size={14} /> {translate(lang, state === 'failed' ? 'adPhotoUnavailable' : 'adPhoto')}
  </button>
}

// Several teams on one SOS: up to 3 backup teams an admin sends besides the
// lead team. Each is listed with its own stage and can be taken off (after a
// confirmation); the menu adds one. The database checks and logs every change.
export const MAX_BACKUP_TEAMS = 3
function BackupTeams({ report, rows, rescuers, teamLabel, staffName, confirm, onAdd, onRemove, lang }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action) => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (actionError) {
      setError(actionError.message)
    } finally {
      setBusy(false)
    }
  }
  const add = (select) => {
    const rescuerId = select.value
    select.value = ''
    if (rescuerId) run(() => onAdd(report.id, rescuerId))
  }
  const remove = async (row) => {
    const name = staffName(row.rescuer_id)
    const sure = await confirm({ title: t('adBackupRemoveTitle', { name }), message: t('adBackupRemoveText'), confirmLabel: t('adBackupRemoveConfirm'), cancelLabel: t('cancel'), tone: 'warning', icon: 'users' })
    if (sure) run(() => onRemove(report.id, row.rescuer_id))
  }
  const choices = rescuers.filter((person) => person.id !== report.assigned_to && !rows.some((row) => row.rescuer_id === person.id))
  return <div class="admin-backups">
    <span class="admin-backups-title">{t('adBackupTeams')}</span>
    {rows.length > 0 && <ul>
      {rows.map((row) => <li key={row.rescuer_id}>
        <span><b>{staffName(row.rescuer_id)}</b> <small>{backupStageLabel(row.stage, lang)}</small></span>
        <button type="button" class="admin-backup-remove" disabled={busy} onClick={() => remove(row)} aria-label={t('adBackupRemoveLabel', { name: staffName(row.rescuer_id) })} title={t('adBackupRemoveLabel', { name: staffName(row.rescuer_id) })}><Icon name="x" size={14} /></button>
      </li>)}
    </ul>}
    {rows.length < MAX_BACKUP_TEAMS && choices.length > 0 && <select class="admin-backup-add" disabled={busy} value="" aria-label={t('adBackupAdd')} onChange={(event) => add(event.currentTarget)}>
      <option value="">{busy ? t('adBackupSaving') : t('adBackupAdd')}</option>
      {choices.map((person) => <option value={person.id} key={person.id}>{teamLabel(person)}</option>)}
    </select>}
    {rows.length >= MAX_BACKUP_TEAMS && <small>{t('adBackupMax', { n: MAX_BACKUP_TEAMS })}</small>}
    {error && <p class="admin-backup-error" role="alert">{error}</p>}
  </div>
}

// Where the top of the page content starts: below the header while it shows.
const contentTop = () => Math.max(0, document.querySelector('.ops-header')?.getBoundingClientRect().bottom ?? 0)

export function ReportsPanel({ reports, integrity = {}, loading, loadError, onRetry, onRefresh = null, staff, statuses = [], updatingReportIds, onUpdate, initialFilter = 'All', falseReportIds = new Set(), onConfirmFalse = async () => {}, standingReviewsById, onOpenStandingReview, conversationFor = () => null, backups = [], onAddBackup = async () => {}, onRemoveBackup = async () => {}, lang = 'en' }) {
  // Reports of the same incident by different people (lib/clusters.js).
  const groups = incidentGroups(reports.filter((report) => report.status !== 'Paused'))
  // One verification label per report (lib/verification.js).
  const labelOf = (report) => verificationLabel(report, { isFalse: falseReportIds.has(report.id), isTampered: integrity[report.id] === 'tampered' })
  // The same person's other reports in the last 30 days (null when none).
  const historyOf = (report) => {
    if (!report.reporter_id) return null
    const since = Date.now() - 30 * 86400000
    const others = reports.filter((item) => item.reporter_id === report.reporter_id && item.id !== report.id && new Date(item.created_at).getTime() > since)
    if (!others.length) return null
    return { total: others.length, rejected: others.filter((item) => item.status === 'Rejected').length, false: others.filter((item) => falseReportIds.has(item.id)).length }
  }
  const [labelFilter, setLabelFilter] = useState('all')
  const t = (key, vars) => translate(lang, key, vars)
  const filterLabels = t('adReportFilters')
  const sortLabels = t('adReportSorts')
  const [confirm, confirmDialog] = useConfirm()
  const [filter, setFilter] = useState(initialFilter)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('newest')
  // A report category, or '' for every category.
  const [category, setCategory] = useState('')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const rescuers = staff.filter((person) => person.role === 'rescuer')
  const activeCountsByRescuer = useMemo(() => {
    const counts = new Map()
    const openVerifiedIds = new Set()
    for (const item of reports) {
      if (item.status !== 'Verified') continue
      openVerifiedIds.add(item.id)
      if (item.assigned_to) counts.set(item.assigned_to, (counts.get(item.assigned_to) ?? 0) + 1)
    }
    for (const row of backups ?? []) {
      if (openVerifiedIds.has(row.report_id)) {
        counts.set(row.rescuer_id, (counts.get(row.rescuer_id) ?? 0) + 1)
      }
    }
    return counts
  }, [reports, backups])
  const staffName = (id) => staff.find((person) => person.id === id)?.display_name || t('adUnnamedRescuer')
  const fresh = useFreshIds(reports, reportSignature, { ready: !loading })

  // Decisions that are hard to undo are confirmed first. A dropdown snaps
  // back to its current value until the change is confirmed and saved.
  const reject = async (report) => {
    const reason = await confirm(rejectQuestion(report, lang))
    if (reason) onUpdate(report.id, { status: 'Rejected', resolution_note: reason }, report.status === 'Paused' ? 'Paused' : undefined)
  }
  const verifyPaused = async (report) => {
    if (await confirm({
      title: t('adPausedVerifyTitle'),
      message: t(report.report_type === 'SOS' ? 'adPausedVerifySos' : 'adPausedVerifyReport'),
      confirmLabel: t('adVerifyPaused'),
      cancelLabel: t('cancel'),
      tone: 'primary',
      icon: 'check',
    })) onUpdate(report.id, { status: 'Verified' }, 'Paused')
  }
  const changeStatus = async (report, select) => {
    const status = select.value
    select.value = report.status
    if (status === report.status) return
    const { ask, changes } = statusQuestion(report, status, lang)
    const answer = await confirm(ask)
    if (answer) onUpdate(report.id, changes(answer))
  }
  const changeTeam = async (report, select) => {
    const teamId = select.value || null
    select.value = report.assigned_to ?? ''
    if (teamId === (report.assigned_to ?? null)) return
    const ask = assignQuestion(report, teamId, staffName, lang)
    if (ask && !(await confirm(ask))) return
    onUpdate(report.id, { assigned_to: teamId, response_stage: teamId ? 'Assigned' : null })
  }

  const filtered = reports.filter((report) => {
    const matchesFilter = filter === 'All' || (filter === 'SOS' ? report.report_type === 'SOS' : report.status === filter)
    const matchesCategory = !category || report.report_type === category
    const query = search.trim().toLowerCase()
    const matchesSearch = !query || `${reportTypeLabel(report)} ${reportTypeLabel(report, lang)} ${report.report_type} ${report.location} ${report.notes} ${report.contact_name ?? ''} ${report.contact_phone ?? ''} ${report.victim_name ?? ''} ${report.victim_phone ?? ''}`.toLowerCase().includes(query)
    const matchesLabel = labelFilter === 'all' || labelOf(report) === labelFilter
    return matchesFilter && matchesCategory && matchesSearch && matchesLabel
  })
  const pinned = filtered.filter(isPinnedReport).sort((a, b) => pinnedFirst(a, b) || SORTS[sort](a, b))
  const others = filtered.filter((report) => !isPinnedReport(report)).sort(SORTS[sort])
  const ordered = [...pinned, ...others]
  const shown = ordered.slice(0, visibleCount)

  // New reports that arrive while the start of the list is scrolled out of
  // view are not pushed in front of the person's eyes: the list stays where it
  // is (the browser keeps the visible rows in place) and a button says how
  // many came in above.
  const listRef = useRef(null)
  const knownIdsRef = useRef(null)
  const [newAbove, setNewAbove] = useState(0)
  useEffect(() => {
    if (loading) return
    const known = knownIdsRef.current
    knownIdsRef.current = new Set(reports.map((report) => report.id))
    if (!known || !listRef.current) return
    const added = filtered.filter((report) => !known.has(report.id)).length
    if (added && listRef.current.getBoundingClientRect().top < contentTop()) setNewAbove((count) => count + added)
  }, [reports, loading])
  useEffect(() => {
    if (!newAbove) return undefined
    const onScroll = () => { if (listRef.current && listRef.current.getBoundingClientRect().top >= contentTop()) setNewAbove(0) }
    document.addEventListener('scroll', onScroll, { passive: true, capture: true })
    return () => document.removeEventListener('scroll', onScroll, { capture: true })
  }, [newAbove])
  // The rows on screen stay where they are when live updates add or remove
  // reports above them (some browsers do this on their own; then there is
  // nothing left to correct). Only while the start of the list is out of view.
  // A row's place on screen leaves out the slide of its entrance animation, so
  // only real layout changes are corrected (and any the browser already made
  // itself show up as no change).
  const anchorRef = useRef(null)
  const restingTop = (row) => row.getBoundingClientRect().top - (parseFloat(getComputedStyle(row).translate.split(' ')[1]) || 0)
  const captureAnchor = () => {
    const list = listRef.current
    const top = contentTop()
    const row = list ? [...list.children].find((child) => child.getBoundingClientRect().bottom > top) : null
    anchorRef.current = row ? { row, top: restingTop(row) } : null
  }
  useEffect(() => {
    let frame = 0
    const onScroll = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(captureAnchor) }
    document.addEventListener('scroll', onScroll, { passive: true, capture: true })
    captureAnchor()
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [loading])
  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const list = listRef.current
    if (anchor && list && anchor.row.isConnected && list.getBoundingClientRect().top < contentTop()) {
      const moved = restingTop(anchor.row) - anchor.top
      if (Math.abs(moved) >= 1) window.scrollBy(0, moved)
    }
    captureAnchor()
  }, [reports])
  // Measured again after every other redraw too (a notice above the list, a
  // search), so the next live update is compared with what is on screen now.
  useLayoutEffect(() => { captureAnchor() }, [ordered.length, filter, category, labelFilter, sort, search, visibleCount])
  const showNewAbove = () => {
    setNewAbove(0)
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    window.scrollTo({ top: window.scrollY + listRef.current.getBoundingClientRect().top - contentTop() - 12, behavior: smooth ? 'smooth' : 'auto' })
  }

  // Today's categories, then any older ones that past reports still use.
  const categoryOptions = [...REPORT_CATEGORIES, ...new Set(reports.map((report) => report.report_type).filter((type) => type !== 'SOS' && !REPORT_CATEGORIES.includes(type)))]

  const exportCsv = async () => {
    if (exporting || !ordered.length) return
    setExportError('')
    setExporting(true)
    try {
      const reports = await exportIncidentReportSummary(ordered.map((report) => report.id))
      const rows = [[
        'Submitted (UTC)', 'Type', 'Priority', 'Status', 'People affected', 'Vulnerable people',
        'SOS for', 'Response stage', 'Resolved at (UTC)', 'Outcome',
      ], ...reports.map((report) => [
        new Date(report.created_at).toISOString(),
        report.report_type,
        report.priority,
        report.status,
        report.people_affected,
        report.vulnerable_people ? 'Yes' : 'No',
        report.request_mode === 'other' ? 'Someone else' : report.request_mode === 'self' ? 'Self' : '',
        report.response_stage,
        report.resolved_at ? new Date(report.resolved_at).toISOString() : '',
        report.resolution_outcome,
      ])]
      downloadCsv(`ligtas-reports-${new Date().toISOString().slice(0, 10)}.csv`, rows)
    } catch (error) {
      setExportError(error.message || t('adReportExportFailed'))
    } finally {
      setExporting(false)
    }
  }

  const reportCard = (report) => {
    const type = reportTypeStyle(report.report_type)
    const typeName = reportTypeLabel(report, lang)
    const isBusy = updatingReportIds.has(report.id)
    const isPaused = report.status === 'Paused'
    // A team as the Assigned team menu names it: name, availability, active calls.
    const teamLabel = (person) => {
      const availability = availabilityOf(statuses, person.id)?.availability
      const busy = activeCountsByRescuer.get(person.id) ?? 0
      return `${person.display_name || t('adUnnamedRescuer')}${availability ? ` · ${availabilityLabel(availability, lang)}` : ''}${busy ? ` · ${t('adBusyActive', { n: busy })}` : ''}`
    }
    const assignedPerson = report.assigned_to ? rescuers.find((person) => person.id === report.assigned_to) : null
    return <article class={`admin-report-card admin-report-card--rich rx-tone--${type.tone}${fresh.has(report.id) ? ' is-fresh' : ''}`} key={report.id}>
      <div class="admin-report-main">
        {report.report_type === 'SOS' && report.status === 'Verified' && <SeenOnScreen report={report} />}
        <div class="admin-report-head">
          <span class="admin-review-icon"><Icon name={type.icon} size={18} /></span>
          <div>
            <h2>{typeName}{report.priority !== 'Normal' && <span class={`admin-priority admin-priority--${report.priority.toLowerCase()}`}>{priorityLabel(report.priority, lang)}</span>}{(() => { const label = labelOf(report); return <span class={`verify-label is-${label}`}>{t('verifyLabels')[label]}</span> })()} <SosKindBadge report={report} lang={lang} /></h2>
            <small>{timeAgo(report.created_at, lang)} · {new Date(report.created_at).toLocaleString(lang === 'tl' ? 'fil-PH' : [], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</small>
          </div>
        </div>
        <p class="admin-report-location"><Icon name="pin" size={14} /> {currentPlace(report)}
          {callLocation(report) && <a href={`https://www.google.com/maps?q=${callLocation(report).latitude},${callLocation(report).longitude}`} target="_blank" rel="noreferrer">{t('adOpenMap')}</a>}
        </p>
        {integrity[report.id] === 'tampered' && <p class="integrity-warning" role="alert">
          <Icon name="alert" size={14} /><span><b>{t('adTamperedTitle')}</b> {t('adTamperedText')}</span>
        </p>}
        {report.location_flag && <p class="location-warning" role="note">
          <Icon name="alert" size={14} /><span><b>{t('adLocationCheck')}</b> {report.location_flag}</span>
        </p>}
        <ContentFlagsNote report={report} lang={lang} />
        {isPaused && <p class="location-warning" role="note">
          <Icon name="alert" size={14} /><span><b>{t('adPausedReportTitle')}</b> {t('adPausedReportText')}</span>
        </p>}
        {(() => {
          // What this person has sent before (staff only).
          const history = historyOf(report)
          return history && <p class="reporter-history"><Icon name="history" size={13} /> {t('adReporterHistory', { n: history.total, rejected: history.rejected, false: history.false })}</p>
        })()}
        {(() => {
          const conversation = conversationFor(report)
          return conversation && <><SafeNote messages={conversation.messages} lang={lang} /><SosConversation viewer="staff" messages={conversation.messages} canSend={conversation.canSend} myId={conversation.myId} nameOf={(id) => staffName(id)} onSend={conversation.onSend} toReporter={report.request_mode === 'other'} lang={lang} /></>
        })()}
        {(() => {
          const { people } = corroboration(report, groups)
          if (people < 2) return null
          const isOpen = report.status === 'Pending' || report.status === 'Verified'
          return <p class="corroboration-note"><Icon name="users" size={14} /><span>{t('adReportedBy', { n: people })}</span>
            {isOpen && people >= SUGGEST_URGENT_AT && report.priority === 'Normal' && <button type="button" class="corroboration-urgent" disabled={isBusy} onClick={() => onUpdate(report.id, { priority: 'Urgent' })}>{t('adMarkUrgent')}</button>}
          </p>
        })()}
        {report.report_type === 'SOS' && report.status === 'Pending' && <p class="location-warning guest-held-note" role="alert">
          <Icon name="alert" size={14} /><span><b>{t('adGuestHeldTitle')}</b> {t('adGuestHeldText')}</span>
        </p>}
        {report.repeat_of && report.status !== 'Resolved' && <p class="rx-sos-repeat" role="note">
          <Icon name="alert" size={14} /><span><b>{t('adRepeatSos')}</b> {t('adRepeatSosText')}</span>
        </p>}
        <p>{report.notes}</p>
        {report.request_mode === 'other' && <p class="admin-report-contact admin-report-victim">
          <Icon name="heart" size={13} /> <b>{t('victimLabel')}:</b> {report.victim_name || t('victimNoName')}
          {report.victim_phone && <a href={`tel:${report.victim_phone.replace(/[^+\d]/g, '')}`}><Icon name="phone" size={13} /> {report.victim_phone}</a>}
        </p>}
        {(report.contact_name || report.contact_phone) && <p class="admin-report-contact">
          <Icon name="user" size={13} /> {report.request_mode === 'other' && <b>{t('reportedByLabel')}:</b>} {report.contact_name || t('reporter')}
          {report.contact_phone && <a href={`tel:${report.contact_phone.replace(/[^+\d]/g, '')}`}><Icon name="phone" size={13} /> {report.contact_phone}</a>}
        </p>}
        <div class="admin-report-tags">
          {report.people_affected > 0 && <span><Icon name="users" size={13} /> {t('adAffected', { n: report.people_affected })}</span>}
          <PriorityTags report={report} lang={lang} />
          {report.vulnerable_people && !report.priority_needs?.length && <span class="is-vulnerable"><Icon name="heart" size={13} /> {t('adVulnerable')}</span>}
          {report.photo_path && <ReportPhotoLink path={report.photo_path} lang={lang} />}
          <PhotoSourceNote report={report} lang={lang} />
          {integrity[report.id] === 'valid' && <span class="is-signed" title={t('adSignedTitle')}><Icon name="shield" size={13} /> {t('adSigned')}</span>}
          {integrity[report.id] === 'unsigned' && <span class="is-unsigned" title={t('adUnsignedTitle')}>{t('adNotSigned')}</span>}
        </div>
        {(report.resolution_note || report.resolution_outcome) && <p class="admin-report-resolution"><b>{report.status === 'Rejected' ? t('adRejectedLabel') : t('adResolutionLabel')}</b> {report.resolution_outcome && <span class="admin-outcome">{outcomeLabel(report.resolution_outcome, lang)}</span>} {report.resolution_note}</p>}
      </div>
      <div class="admin-report-meta">
        <span class={`admin-report-status admin-report-status--${report.status.toLowerCase()}`}><span>{STATUS_ICONS[report.status] && <Icon name={STATUS_ICONS[report.status]} size={12} />}{filterLabels[report.status] ?? report.status}</span></span>
        {report.status === 'Pending' && <div class="admin-report-actions">
          <button type="button" class="approve-button" disabled={isBusy} onClick={() => onUpdate(report.id, { status: 'Verified' })}><Icon name="check" size={14} /> {t('adApprove')}</button>
          <button type="button" class="reject-button" disabled={isBusy} onClick={() => reject(report)}><Icon name="x" size={14} /> {t('adReject')}</button>
        </div>}
        {isPaused && <div class="admin-report-actions">
          <button type="button" class="approve-button" disabled={isBusy} onClick={() => verifyPaused(report)}><Icon name="check" size={14} /> {t('adVerifyPaused')}</button>
          <button type="button" class="reject-button" disabled={isBusy} onClick={() => reject(report)}><Icon name="x" size={14} /> {t('adReject')}</button>
        </div>}
        {(report.status === 'Pending' || report.status === 'Verified') && report.report_type !== 'SOS' && <label class="admin-status-override admin-priority-select">
          <span>{t('adPriority')}</span>
          <select aria-label={t('adChangePriority', { type: typeName })} title={priorityLabel(report.priority, lang)} value={report.priority} disabled={isBusy} onChange={(event) => onUpdate(report.id, { priority: event.currentTarget.value })}>
            {['Normal', 'Urgent', 'Critical'].map((level) => <option value={level} key={level}>{priorityLabel(level, lang)}</option>)}
          </select>
        </label>}
        {report.status === 'Verified' && <label class="admin-assign">
          <span>{t('adAssignedTeam')}</span>
          {/* The title shows the whole name when the box cuts it short. */}
          <select disabled={isBusy} value={report.assigned_to ?? ''} title={assignedPerson ? teamLabel(assignedPerson) : t('adUnassigned')} onChange={(event) => changeTeam(report, event.currentTarget)}>
            <option value="">{t('adUnassigned')}</option>
            {rescuers.map((person) => <option value={person.id} key={person.id}>{teamLabel(person)}</option>)}
          </select>
          {report.assigned_to && <small>{responseStepLabel(report, lang)}{report.assigned_at ? ` · ${timeAgo(report.assigned_at, lang)}` : ''}</small>}
        </label>}
        {/* Backup teams: only on an open SOS that has a lead team (null before the migration). */}
        {backups && report.report_type === 'SOS' && report.status === 'Verified' && report.assigned_to && <BackupTeams report={report} rows={backups.filter((row) => row.report_id === report.id)} rescuers={rescuers} teamLabel={teamLabel} staffName={staffName} confirm={confirm} onAdd={onAddBackup} onRemove={onRemoveBackup} lang={lang} />}
        <ConfirmFalseReport report={report} isConfirmed={falseReportIds.has(report.id)} onConfirm={onConfirmFalse} review={standingReviewsById?.get(report.id)} onOpenReview={onOpenStandingReview} lang={lang} />
        <PublishHazard key={report.id} report={report} integrity={integrity[report.id]} lang={lang} />
        <LinkDuplicate key={`duplicate:${report.id}`} report={report} reports={reports} lang={lang} />
        {report.report_type === 'SOS' && <SosOutcomeControls key={`outcome:${report.id}`} report={report} lang={lang} viewer="admin" onChanged={onRefresh ?? onRetry} />}
        {report.report_type === 'SOS' && <SosPlaceCorrection key={`place:${report.id}`} report={report} lang={lang} onChanged={onRefresh ?? onRetry} />}
        {report.status === 'Resolved' && report.assigned_to && <small class="admin-report-by">{t('adByName', { name: staffName(report.assigned_to) })}{report.resolved_at ? ` · ${timeAgo(report.resolved_at, lang)}` : ''}</small>}
        {!isPaused && report.status !== 'Pending' && report.status !== 'Cancelled' && <label class="admin-status-override">
          <span>{t('adChangeStatus')}</span>
          <select aria-label={t('adChangeStatusLabel', { type: typeName })} title={filterLabels[report.status] ?? report.status} value={report.status} disabled={isBusy} onChange={(event) => changeStatus(report, event.currentTarget)}>
            {['Pending', 'Verified', 'Resolved', 'Rejected'].map((status) => <option value={status} key={status}>{filterLabels[status]}</option>)}
          </select>
        </label>}
      </div>
    </article>
  }

  // The pinned group and the rest, each with a small heading when both show.
  const shownPinned = shown.filter(isPinnedReport)
  const shownOthers = shown.filter((report) => !isPinnedReport(report))
  const grouped = shownPinned.length > 0 && others.length > 0

  return <section class="admin-reports-panel">
    <div class="admin-report-tools">
      <div class="admin-report-toolbar">
        <label class="admin-report-search"><span>⌕</span><input aria-label={t('adSearchReportsLabel')} placeholder={t('adSearchReports')} value={search} onInput={(event) => { setSearch(event.currentTarget.value); setVisibleCount(PAGE_SIZE) }} /></label>
        <select class="admin-report-category" aria-label={t('adReportCategory')} value={category} onChange={(event) => { setCategory(event.currentTarget.value); setVisibleCount(PAGE_SIZE) }}>
          <option value="">{t('adAllCategories')}</option>
          {categoryOptions.map((type) => <option value={type} key={type}>{reportTypeLabel(type, lang)} ({reports.filter((report) => report.report_type === type).length})</option>)}
        </select>
        <select class="admin-report-category admin-report-label" aria-label={t('adLabelFilter')} value={labelFilter} onChange={(event) => { setLabelFilter(event.currentTarget.value); setVisibleCount(PAGE_SIZE) }}>
          <option value="all">{t('adAllLabels')}</option>
          {VERIFICATION_LABELS.map((label) => <option value={label} key={label}>{t('verifyLabels')[label]} ({reports.filter((report) => labelOf(report) === label).length})</option>)}
        </select>
        <select class="admin-report-category" aria-label={t('adSortLabel')} value={sort} onChange={(event) => { setSort(event.currentTarget.value); setVisibleCount(PAGE_SIZE) }}>
          {Object.keys(SORTS).map((key) => <option value={key} key={key}>{sortLabels[key]}</option>)}
        </select>
        <button type="button" class="admin-export-button" onClick={exportCsv} disabled={!filtered.length || exporting}><Icon name="download" size={16} /> {t(exporting ? 'adReportExporting' : 'adExportCsv')}</button>
      </div>
      <div class="admin-report-filters">
        {FILTERS.map((item) => {
          const count = item === 'All' ? reports.length : item === 'SOS' ? reports.filter((report) => report.report_type === 'SOS').length : reports.filter((report) => report.status === item).length
          return <button type="button" class={filter === item ? 'active' : ''} aria-pressed={filter === item} onClick={() => {
            if (item === 'Paused' && filter !== item) {
              setSearch('')
              setCategory('')
              setLabelFilter('all')
            }
            setFilter(item)
            setVisibleCount(PAGE_SIZE)
          }} key={item}>{filterLabels[item]} <b>{count}</b></button>
        })}
      </div>
    </div>
    {exportError && <p class="admin-backup-error" role="alert">{exportError}</p>}
    <LoadError error={loadError} onRetry={onRetry} text={t} />
    {/* Outside the list and of no height, so showing it moves nothing. */}
    {!loading && newAbove > 0 && <div class="admin-new-above">
      <button type="button" onClick={showNewAbove}><Icon name="arrow" size={14} /> {t(newAbove === 1 ? 'adNewAboveOne' : 'adNewAboveMany', { n: newAbove })}</button>
    </div>}
    {loading ? <LoadingCards label={t('adLoadingReports')} /> : <div class="admin-report-list" ref={listRef}>
      {grouped && <p class="admin-list-divider is-pinned"><Icon name="sos" size={14} /> {t('adPinnedGroup')} <b>{pinned.length}</b></p>}
      {shownPinned.map(reportCard)}
      {grouped && shownOthers.length > 0 && <p class="admin-list-divider">{t('adOtherGroup')} <b>{others.length}</b></p>}
      {shownOthers.map(reportCard)}
      {filtered.length > visibleCount && <button type="button" class="admin-show-more" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
        {t('adShowMore', { n: Math.min(PAGE_SIZE, filtered.length - visibleCount) })} <small>{t('adNotShown', { n: filtered.length - visibleCount })}</small>
      </button>}
      {!loadError && filtered.length === 0 && <EmptyState icon="search">{t('adNoReportsMatch')}</EmptyState>}
    </div>}
    {confirmDialog}
  </section>
}
