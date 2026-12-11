import { Fragment } from 'preact'
import { useState } from 'preact/hooks'
import { createRescuerAccount, deleteEvacuationCenter, publishAlert, recordEvacuationCenterHeadcount, updateEvacuationCenterStatus } from '../../lib/supabase.js'
import { AlertAttribution } from '../../components/AlertAttribution.jsx'
import { BARANGAYS } from '../../lib/centers.js'
import { Icon, LoadingCards, PasswordChecklist, alertEndText, alertIcon, alertTypeLabel, passwordProblem, reportTypeLabel, reportTypeStyle, timeAgo, useFreshIds, useMinuteClock } from '../../lib/ui.jsx'
import {
  MDRRMO_GUIDANCE,
  OCCUPANT_LIMIT,
  addressParts,
  centerAvailabilityKey,
  centerCapacity,
  centerLoad,
  centerSummary,
  centerTitle,
  classificationOf,
  contactNumbers,
  facilityTypeLabel,
  formatRange,
  googleMapsUrl,
  hasPin,
  locationStatusOf,
} from '../../lib/centers.js'
import { AlertPhoto, AlertPhotoField, AlertTypeField, ExpiryField, alertTypeProblem, expiryFor } from '../../components/AlertFields.jsx'
import { availabilityLabel, availabilityOf, responseStepLabel } from '../../lib/rescue.js'
import { TEAM_STATUSES, teamStatus } from '../../lib/teamStatus.js'
import { ConfirmAction, useConfirm } from '../../components/ConfirmDialog.jsx'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { translate } from '../../lib/i18n.js'

// A button for something hard to undo: it asks in a confirmation box first.
// `ask` is { title, message, confirmLabel, tone }.
export function ConfirmButton({ class: className, label, ask, onConfirm, disabled, children }) {
  return <ConfirmAction class={className} label={label} ask={ask} onConfirm={onConfirm} disabled={disabled}>{children}</ConfirmAction>
}

// A sentence with {name} slots filled by text or elements, so a bold name can
// sit wherever each language puts it.
function fillSlots(template, slots) {
  return template.split(/(\{\w+\})/).filter(Boolean).map((part, index) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1]
    return name && name in slots ? <Fragment key={index}>{slots[name]}</Fragment> : part
  })
}

// ---------------------------------------------------------------------------
// Evacuation centers
// ---------------------------------------------------------------------------

// The wording for each pin state and capacity level (shared with residents).
const LOCATION_KEYS = { confirmed: 'locConfirmed', unconfirmed: 'locUnconfirmed', unknown: 'adLocUnknown' }

function capacityText(center, t) {
  const load = centerLoad(center)
  if (load.status === 'documented') return { main: `${center.occupants} / ${center.capacity}`, sub: t('adCapDocumented', { percent: load.percent, left: load.spaceLow }) }
  if (load.status === 'estimated') return { main: `${center.occupants} / ${formatRange(center.capacity, center.capacity_max)}`, sub: t('adCapEstimated', { source: center.capacity_source || MDRRMO_GUIDANCE, range: formatRange(load.spaceLow, load.spaceHigh) }) }
  return { main: t('adHereCount', { n: center.occupants }), sub: t('adCapUnknownSub') }
}

function CenterCard({ center, onEdit, onNotice, onChanged, lang, isFresh = false }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [isSaving, setIsSaving] = useState(false)
  const [headcount, setHeadcount] = useState(null)
  const [confirm, confirmDialog] = useConfirm()
  const load = centerLoad(center)
  const kind = classificationOf(center)
  const location = locationStatusOf(center)
  const capacity = capacityText(center, t)
  const title = centerTitle(center)
  const address = addressParts(center)
  const mapsUrl = googleMapsUrl(center)

  const saveChange = async (run) => {
    setIsSaving(true)
    try {
      await run()
      onChanged()
      return true
    } catch (error) {
      onNotice(error.message, true)
      onChanged()
      return false
    } finally {
      setIsSaving(false)
    }
  }

  const save = (changes) => saveChange(() => updateEvacuationCenterStatus(center.id, changes))
  const adjust = (delta) => saveChange(() => recordEvacuationCenterHeadcount(center.id, { delta }))
  const submitHeadcount = async (event) => {
    event.preventDefault()
    await saveChange(() => recordEvacuationCenterHeadcount(center.id, { count: Number(headcount.count), version: headcount.version }))
    setHeadcount(null)
  }

  // Closing hides the center from citizens' "nearest center" and directions,
  // so it is confirmed; opening is not.
  const toggleOpen = async () => {
    if (center.is_open) {
      const sure = await confirm({
        title: t('adCloseCenterTitle', { name: title }),
        message: t('adCloseCenterText'),
        confirmLabel: t('adCloseCenter'),
        cancelLabel: t('cancel'),
        tone: 'warning',
        icon: 'home',
      })
      if (!sure) return
    }
    save({ isOpen: !center.is_open })
  }

  // Confirming a pin is a claim people will rely on, so it is asked first.
  const confirmPin = async () => {
    const sure = await confirm({
      title: t('adConfirmPinTitle', { name: title }),
      message: t('adConfirmPinText'),
      confirmLabel: t('adMarkChecked'),
      cancelLabel: t('cancel'),
      tone: 'warning',
      icon: 'check',
    })
    if (sure) save({ locationStatus: 'confirmed' })
  }

  const remove = async () => {
    const sure = await confirm({
      title: t('adRemoveCenterTitle', { name: title }),
      message: t('adRemoveCenterText'),
      confirmLabel: t('adRemoveCenter'),
      cancelLabel: t('cancel'),
      icon: 'trash',
    })
    if (!sure) return
    setIsSaving(true)
    try {
      await deleteEvacuationCenter(center.id)
      onNotice(t('adCenterRemoved', { name: title }))
    } catch (error) {
      onNotice(error.message, true)
      setIsSaving(false)
    }
  }

  return <article class={`admin-center-card admin-center-card--rich${center.is_open ? '' : ' is-closed'}${kind ? ` is-${kind}` : ''}${isFresh ? ' is-fresh' : ''}`}>
    <div class="admin-center-info">
      <div class="admin-center-chips center-kind-row">
        {kind ? <span class={`center-kind is-${kind}`}>{kind === 'official' ? t('centerOfficialLong') : t('centerTemporaryLong')}</span> : <span class="center-kind is-missing">{t('adNotClassified')}</span>}
        {center.facility_type && <span class="center-type-chip">{facilityTypeLabel(center.facility_type, lang)}</span>}
      </div>
      <h3>{title}</h3>
      <p>{address.text}{address.plusCode && <span class="center-plus-chip">{address.plusCode}</span>}</p>
      <ul class="center-facts">
        <li class={`is-${location}`}><Icon name="pin" size={13} /> {t(LOCATION_KEYS[location])}</li>
        {mapsUrl && <li><a href={mapsUrl} target="_blank" rel="noreferrer"><Icon name="external" size={13} /> {t('adCheckGoogleMaps')}</a></li>}
        {contactNumbers(center).length > 0 && <li><Icon name="phone" size={13} /> {center.contact_numbers}</li>}
        {center.source && <li><Icon name="file" size={13} /> {center.source}</li>}
      </ul>
      {center.verification_notes && <details class="center-notes"><summary>{t('adStillChecking')}</summary><p>{center.verification_notes}</p></details>}
      {location === 'unconfirmed' && <button type="button" class="center-confirm-pin" disabled={isSaving} onClick={confirmPin}><Icon name="check" size={14} /> {t('adMarkPinChecked')}</button>}
      <div class="admin-center-chips">
        <span class={`capacity-chip capacity-chip--${load.level}`}>{t(centerAvailabilityKey(center, load))}</span>
        <small>{t('adUpdatedAgo', { time: timeAgo(center.updated_at, lang).toLowerCase() })}</small>
      </div>
    </div>
    <div class="admin-center-capacity">
      <strong>{capacity.main}</strong>
      <span>{capacity.sub}</span>
      <small>{center.occupancy_updated_at ? t('headcountUpdated', { time: timeAgo(center.occupancy_updated_at, lang) }) : t('headcountTimeUnknown')}</small>
      {load.percent != null && <div><i data-level={load.level} style={{ width: `${load.percent}%` }} /></div>}
      <div class="admin-occupancy-controls" aria-label={t('adAdjustOccupants', { name: title })}>
        <button type="button" disabled={isSaving || center.occupants === 0} onClick={() => adjust(-10)}>−10</button>
        <button type="button" disabled={isSaving || center.occupants === 0} onClick={() => adjust(-1)}>−1</button>
        <button type="button" disabled={isSaving || center.occupants >= OCCUPANT_LIMIT} onClick={() => adjust(1)}>+1</button>
        <button type="button" disabled={isSaving || center.occupants >= OCCUPANT_LIMIT} onClick={() => adjust(10)}>+10</button>
      </div>
      {headcount ? <form class="center-compose-grid" onSubmit={submitHeadcount}>
        <label class="is-wide">{t('adPeopleHereNow')}<input type="number" min="0" max={OCCUPANT_LIMIT} required value={headcount.count} onInput={(event) => setHeadcount({ ...headcount, count: event.currentTarget.value })} /></label>
        <button class="secondary-action" type="submit" disabled={isSaving}>{t('adSaveHeadcount')}</button>
        <button class="inline-link" type="button" disabled={isSaving} onClick={() => setHeadcount(null)}>{t('cancel')}</button>
      </form> : <button type="button" class="inline-link" disabled={isSaving} onClick={() => setHeadcount({ count: center.occupants, version: center.occupancy_version })}>{t('adRecordHeadcount')}</button>}
    </div>
    <div class="admin-center-actions">
      <button type="button" class={`admin-toggle${center.is_open ? ' is-on' : ''}`} role="switch" aria-checked={center.is_open} disabled={isSaving} onClick={toggleOpen}>
        <i aria-hidden="true" /> {center.is_open ? t('adOpen') : t('closed')}
      </button>
      <button type="button" class="admin-icon-button" onClick={() => onEdit(center)} aria-label={t('adEditName', { name: title })}><Icon name="edit" size={16} /></button>
      <button type="button" class="admin-icon-button is-danger" disabled={isSaving} onClick={remove} aria-label={t('adRemoveName', { name: title })}>
        <Icon name="trash" size={16} />
      </button>
    </div>
    {confirmDialog}
  </article>
}

function ProgressRow({ label, done, total, ofWord }) {
  const percent = total ? Math.round((done / total) * 100) : 0
  return <div class="center-progress-row">
    <span>{label}</span>
    <div class="center-progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax={total} aria-valuenow={done} aria-label={label}><i style={{ width: `${percent}%` }} /></div>
    <small><b>{done}</b> {ofWord} {total}</small>
  </div>
}

// The filters; their wording is in adCenterFilters.
const CENTER_FILTERS = [
  ['all', () => true],
  ['official', (center) => classificationOf(center) === 'official'],
  ['temporary', (center) => classificationOf(center) === 'temporary'],
  ['location', (center) => !hasPin(center)],
  ['pin', (center) => locationStatusOf(center) === 'unconfirmed'],
  ['capacity', (center) => centerCapacity(center).status === 'unverified'],
]

// How centers can be ordered; the wording is in adCenterSorts. Unknown
// capacity sorts last when ordering by how full or how much space.
const byKindThenPlace = (a, b) => (classificationOf(a) === 'official' ? 0 : 1) - (classificationOf(b) === 'official' ? 0 : 1)
  || (a.barangay ?? '').localeCompare(b.barangay ?? '') || a.name.localeCompare(b.name)
const CENTER_SORTS = {
  kind: byKindThenPlace,
  full: (a, b) => (centerLoad(b).percent ?? -1) - (centerLoad(a).percent ?? -1) || byKindThenPlace(a, b),
  space: (a, b) => (centerLoad(b).spaceLow ?? -1) - (centerLoad(a).spaceLow ?? -1) || byKindThenPlace(a, b),
  name: (a, b) => a.name.localeCompare(b.name) || (a.barangay ?? '').localeCompare(b.barangay ?? ''),
}
const centerSignature = (center) => [center.occupancy_version, center.occupants, center.is_open, center.capacity, center.capacity_max, center.location_status, center.name].join('|')

export function CentersPanel({ centers, loading, loadError, onRetry, onAdd, onEdit, onNotice, onChanged, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const filterLabels = t('adCenterFilters')
  const sortLabels = t('adCenterSorts')
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('kind')
  const fresh = useFreshIds(centers, centerSignature, { ready: !loading })
  const summary = centerSummary(centers)
  const open = centers.filter((center) => center.is_open)
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matches = (center) => words.every((word) => `${center.name} ${center.barangay ?? ''} ${center.location}`.toLowerCase().includes(word))
  const visible = centers
    .filter(CENTER_FILTERS.find(([key]) => key === filter)[1])
    .filter(matches)
    .sort(CENTER_SORTS[sort])

  return <section class="admin-centers-panel">
    <div class="queue-heading">
      <div><span class="ops-eyebrow">{t('adShelterCapacity')}</span><h2>{t('adEvacCenters')}</h2></div>
      <button type="button" class="add-alert-button" onClick={onAdd}><Icon name="plus" size={16} /> {t('adAddCenter')}</button>
    </div>
    {centers.length > 0 && <div class="center-summary">
      <div><strong>{summary.total}</strong><span>{t('adSummaryKinds', { official: summary.official, temporary: summary.temporary })}{summary.unclassified ? ` · ${t('adSummaryUnclassified', { n: summary.unclassified })}` : ''}</span></div>
      <div><strong>{open.length}</strong><span>{t('adSummaryOpen', { n: summary.sheltered.toLocaleString() })}</span></div>
      <section class="center-progress" aria-label={t('adVerificationProgress')}>
        <h3>{t('adVerification')}</h3>
        <ProgressRow label={t('adOnTheMap')} done={summary.onMap} total={summary.total} ofWord={t('adOf')} />
        <ProgressRow label={t('adPinsChecked')} done={summary.pinConfirmed} total={summary.onMap} ofWord={t('adOf')} />
        <div class="center-progress-row">
          <span>{t('adCapacity')}</span>
          <div class="center-progress-bar is-stacked" role="img" aria-label={t('adCapacityAria', { documented: summary.documented.count, estimated: summary.estimated.count, unverified: summary.unverified })}>
            <i class="is-documented" style={{ width: `${(summary.documented.count / summary.total) * 100}%` }} />
            <i class="is-estimated" style={{ width: `${(summary.estimated.count / summary.total) * 100}%` }} />
          </div>
          <small>
            <b class="dot is-documented" /> {summary.documented.count ? t('adCapOfficialPeople', { n: summary.documented.count, people: summary.documented.capacity.toLocaleString() }) : t('adCapOfficialCount', { n: summary.documented.count })}
            <b class="dot is-estimated" /> {summary.estimated.count ? t('adCapEstimatedRange', { n: summary.estimated.count, range: formatRange(summary.estimated.low, summary.estimated.high) }) : t('adCapEstimatedCount', { n: summary.estimated.count })}
            <b class="dot" /> {t('adCapNotConfirmed', { n: summary.unverified })}
          </small>
        </div>
      </section>
    </div>}
    {centers.length > 0 && <div class="center-filters">
      <div class="center-filter-chips" role="group" aria-label={t('adShow')}>
        {CENTER_FILTERS.map(([key, test]) => <button type="button" key={key} class={filter === key ? 'is-active' : ''} aria-pressed={filter === key} onClick={() => setFilter(key)}>{filterLabels[key]} <b>{centers.filter(test).length}</b></button>)}
      </div>
      <input type="search" value={search} onInput={(event) => setSearch(event.currentTarget.value)} placeholder={t('adSearchCenters')} aria-label={t('adSearchCentersLabel')} />
      <select class="admin-report-category admin-list-sort" aria-label={t('adSortLabel')} value={sort} onChange={(event) => setSort(event.currentTarget.value)}>
        {Object.keys(CENTER_SORTS).map((key) => <option value={key} key={key}>{sortLabels[key]}</option>)}
      </select>
    </div>}
    {loading && <LoadingCards label={t('adLoadingCenters')} />}
    <LoadError error={loadError} onRetry={onRetry} text={t} />
    {visible.map((center) => <CenterCard center={center} key={center.id} onEdit={onEdit} onNotice={onNotice} onChanged={onChanged} lang={lang} isFresh={fresh.has(center.id)} />)}
    {!loading && centers.length > 0 && visible.length === 0 && <EmptyState icon="search">{t('adNoCentersMatch')}</EmptyState>}
    {!loading && !loadError && centers.length === 0 && <EmptyState icon="home">{t('adNoCentersYet')}</EmptyState>}
  </section>
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------

export function TeamsPanel({ staff, locations, statuses = [], reports, backups = [], events = [], onCreated, onNotice, onDeactivate, onEndSessions, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [isFormOpen, setIsFormOpen] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [sort, setSort] = useState('name')
  const filterLabels = t('adTeamFilters')
  const sortLabels = t('adTeamSorts')
  // Everything each card shows, worked out once for filtering, sorting and the highlight.
  const rescuers = staff.filter((person) => person.role === 'rescuer').map((person) => {
    const location = locations.find((item) => item.rescuer_id === person.id)
    const status = availabilityOf(statuses, person.id)
    // Active calls: those it leads, and any SOS it is backup on (with its own stage).
    const backupOn = backups.filter((row) => row.rescuer_id === person.id)
    const active = [
      ...reports.filter((report) => report.assigned_to === person.id && report.status === 'Verified'),
      ...backupOn.map((row) => reports.find((report) => report.id === row.report_id && report.status === 'Verified') && { ...reports.find((report) => report.id === row.report_id), response_stage: row.stage }).filter(Boolean),
    ]
    const resolved = reports.filter((report) => report.assigned_to === person.id && report.status === 'Resolved').length
    const isLive = Boolean(location && Date.now() - new Date(location.updated_at).getTime() < 10 * 60000)
    // Available, Assigned, En route, Responding, Unavailable or Offline (lib/teamStatus.js).
    const team = teamStatus({ availability: status?.availability, seenAt: status?.seen_at, lastPositionAt: location?.updated_at, activeCalls: active })
    // What this rescuer did lately (the activity log), newest first.
    const actions = events.filter((event) => event.actor_id === person.id).slice(0, 8)
    return { id: person.id, person, location, status, active, resolved, isLive, team, actions, availability: status?.availability ?? 'unset' }
  })
  const fresh = useFreshIds(rescuers, (row) => [row.team, row.isLive, row.active.length, row.resolved].join('|'), { ready: staff.length > 0 })
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const filterTests = Object.fromEntries([['all', () => true], ...TEAM_STATUSES.map((key) => [key, (row) => row.team === key])])
  const byName = (a, b) => (a.person.display_name || '').localeCompare(b.person.display_name || '')
  const teamSorts = {
    name: byName,
    active: (a, b) => b.active.length - a.active.length || byName(a, b),
    seen: (a, b) => (b.location ? new Date(b.location.updated_at).getTime() : 0) - (a.location ? new Date(a.location.updated_at).getTime() : 0) || byName(a, b),
  }
  const visibleRescuers = rescuers
    .filter(filterTests[filter])
    .filter((row) => words.every((word) => (row.person.display_name || '').toLowerCase().includes(word)))
    .sort(teamSorts[sort])

  const submit = async (event) => {
    event.preventDefault()
    // Kept because event.currentTarget is cleared once the request is awaited.
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    const problem = passwordProblem(form.get('password'), lang)
    if (problem) {
      setError(problem)
      return
    }
    setIsSaving(true)
    setError('')
    try {
      await createRescuerAccount({
        email: form.get('email').trim(),
        password: form.get('password'),
        displayName: form.get('displayName').trim(),
      })
      formElement.reset()
      setNewPassword('')
      setIsFormOpen(false)
      onNotice(t('adRescuerCreated', { name: form.get('displayName').trim() }))
      onCreated()
    } catch (createError) {
      setError(createError.message)
    } finally {
      setIsSaving(false)
    }
  }

  return <section class="admin-centers-panel admin-teams-panel">
    <div class="queue-heading">
      <div><span class="ops-eyebrow">{t('adPageTitles').teams}</span><h2>{t('adRescuers')}</h2></div>
      <button type="button" class="add-alert-button" onClick={() => setIsFormOpen((open) => !open)}><Icon name="userPlus" size={16} /> {isFormOpen ? t('close') : t('adAddRescuer')}</button>
    </div>
    {isFormOpen && <form class="alert-form admin-team-form" onSubmit={submit}>
      <label>{t('adTeamName')}<input name="displayName" required minLength="2" maxLength="80" placeholder={t('adTeamNameExample')} /></label>
      <div class="admin-form-row">
        <label>{t('adEmail')}<input name="email" type="email" required autoComplete="off" placeholder="rescuer@example.com" /></label>
        <label>{t('adTempPassword')}<input name="password" type="password" required minLength="8" maxLength="72" autoComplete="new-password" placeholder={t('adTempPasswordHint')} value={newPassword} onInput={(event) => setNewPassword(event.currentTarget.value)} /></label>
      </div>
      <PasswordChecklist password={newPassword} lang={lang} />
      {error && <p class="form-error" role="alert" key={error}>{error}</p>}
      <div class="alert-form-actions"><button type="submit" class="add-alert-button" disabled={isSaving}>{isSaving && <span class="btn-spinner" aria-hidden="true" />}{t('adCreateRescuer')}</button></div>
    </form>}
    {rescuers.length > 0 && <div class="center-filters admin-team-filters">
      <div class="center-filter-chips" role="group" aria-label={t('adShow')}>
        {Object.keys(filterTests).map((key) => <button type="button" key={key} class={filter === key ? 'is-active' : ''} aria-pressed={filter === key} onClick={() => setFilter(key)}>{filterLabels[key]} <b>{rescuers.filter(filterTests[key]).length}</b></button>)}
      </div>
      <input type="search" value={search} onInput={(event) => setSearch(event.currentTarget.value)} placeholder={t('adSearchRescuers')} aria-label={t('adSearchRescuersLabel')} />
      <select class="admin-report-category admin-list-sort" aria-label={t('adSortLabel')} value={sort} onChange={(event) => setSort(event.currentTarget.value)}>
        {Object.keys(teamSorts).map((key) => <option value={key} key={key}>{sortLabels[key]}</option>)}
      </select>
    </div>}
    <div class="admin-team-list">
      {visibleRescuers.map(({ person, location, isLive, active, resolved, status, team, actions }) => {
        const labelName = person.display_name || t('adRescuerFallback')
        const titleName = person.display_name || t('adThisRescuer')
        return <article class={`admin-team-card${fresh.has(person.id) ? ' is-fresh' : ''}`} key={person.id}>
          <span class="admin-team-avatar">{(person.display_name || 'R').split(/\s+/).map((word) => word[0]).join('').slice(0, 2).toUpperCase()}</span>
          <div class="admin-team-info">
            <strong>{person.display_name || t('adUnnamedRescuer')}</strong>
            <small class={isLive ? 'is-live' : ''}><i /> {location ? `${isLive ? t('adSharingLocation') : t('adLastSeen')} · ${timeAgo(location.updated_at, lang).toLowerCase()}` : t('adLocationNotShared')}</small>
            <span class={`admin-availability admin-team-status is-${team}`} title={status ? `${availabilityLabel(status.availability, lang)} · ${t('adSetAgo', { time: timeAgo(status.updated_at, lang).toLowerCase() })}` : t('adNoAvailabilityTitle')}>
              <i aria-hidden="true" /> {t('adTeamStatuses')[team]}{status?.seen_at && team !== 'offline' ? null : status?.seen_at ? <small> · {t('adSeenAgo', { time: timeAgo(status.seen_at, lang).toLowerCase() })}</small> : null}
            </span>
          </div>
          <div class="admin-team-stats">
            <span><b>{active.length}</b> {t('adActiveWord')}</span>
            <span><b>{resolved}</b> {t('adResolvedWord')}</span>
          </div>
          {active.map((call) => <p class="admin-team-current" key={call.id}><Icon name="navigate" size={13} /> {reportTypeLabel(call, lang)} · {call.location} · {responseStepLabel(call, lang)}</p>)}
          {actions.length > 0 && <details class="admin-team-actions-log">
            <summary>{t('adRecentActions', { n: actions.length })}</summary>
            <ol>{actions.map((event) => {
              const call = reports.find((item) => item.id === event.report_id)
              const reason = (event.action === 'Unassigned' || event.action === 'Backup team left') && event.detail && !/^[0-9a-f-]{36}$/.test(event.detail) ? event.detail : null
              return <li key={event.id}><b>{t('adActionNames')[event.action] ?? event.action}</b> {call ? `${reportTypeLabel(call, lang)} · ${call.location}` : ''}{reason && <q>{reason}</q>} <small>{timeAgo(event.created_at, lang)}</small></li>
            })}</ol>
          </details>}
          <div class="admin-team-actions">
            <ConfirmButton class="admin-team-signout" label={t('adSignOutEverywhereLabel', { name: labelName })} onConfirm={() => onEndSessions(person)} ask={{
              title: t('adSignOutEverywhereTitle', { name: titleName }),
              message: t('adSignOutEverywhereText'),
              confirmLabel: t('adSignOutEverywhere'),
              cancelLabel: t('cancel'),
              tone: 'warning',
              icon: 'logout',
            }}>
              <Icon name="logout" size={13} /> {t('adSignOutEverywhere')}
            </ConfirmButton>
            <ConfirmButton class="admin-team-deactivate" label={t('adDeactivateLabel', { name: labelName })} onConfirm={() => onDeactivate(person)} ask={{
              title: t('adDeactivateTitle', { name: titleName }),
              message: `${t('adDeactivateText')}${active.length ? ` ${t(active.length === 1 ? 'adDeactivateCallOne' : 'adDeactivateCallsMany', { n: active.length })}` : ''}`,
              confirmLabel: t('adDeactivate'),
              cancelLabel: t('cancel'),
              icon: 'x',
            }}>
              <Icon name="x" size={13} /> {t('adDeactivate')}
            </ConfirmButton>
          </div>
        </article>
      })}
      {rescuers.length === 0 && <EmptyState icon="users">{t('adNoRescuers')}</EmptyState>}
      {rescuers.length > 0 && visibleRescuers.length === 0 && <EmptyState icon="search">{t('adNoRescuersMatch')}</EmptyState>}
      {rescuers.length > 0 && <p class="admin-field-help admin-team-note">{t('adTeamNote')}</p>}
    </div>
  </section>
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

// Stored levels; their wording is sevLow/sevModerate/sevHigh and adSevHints.
const SEVERITIES = ['Low', 'Moderate', 'High']
const SEVERITY_KEYS = { Low: 'sevLow', Moderate: 'sevModerate', High: 'sevHigh' }
// Audience choices; their wording is in adAudience.
const AUDIENCES = ['All users', 'Citizens', 'Rescuers']

// Who an alert was sent to, in words.
function audienceText(roles, lang) {
  const text = translate(lang, 'adAudienceText')
  if (roles.includes('admin')) return text.everyone
  if (roles.includes('citizen') && roles.includes('rescuer')) return text.both
  return roles.includes('rescuer') ? text.rescuers : text.citizens
}

// Who issued the information and where it came from. Optional on a new alert,
// required on a correction or all-clear. Never filled in for the admin, so no
// source is ever made up.
const sourceFields = (form) => ({
  authority: String(form.get('authority') ?? '').trim(),
  source: String(form.get('source') ?? '').trim(),
  url: String(form.get('sourceUrl') ?? '').trim(),
})
function sourceProblem({ authority, source, url }, required, t) {
  if (required && (authority.length < 2 || source.length < 2)) return t('adAlertSourceNeeded')
  if (authority.length === 1 || source.length === 1) return t('adAlertSourceShort')
  if (url && !/^https:\/\/\S+$/i.test(url)) return t('adAlertSourceUrlBad')
  return ''
}
function SourceFields({ alert = null, required = false, lang }) {
  const t = (key) => translate(lang, key)
  return <>
    <div class="alert-compose-grid">
      <label>{t('adAlertAuthority')}<small class="admin-field-help">{t(required ? 'adAlertAuthorityHelpNeeded' : 'adAlertAuthorityHelp')}</small><input name="authority" maxLength="120" required={required} defaultValue={alert?.authority ?? ''} placeholder={t('adAlertAuthorityExample')} /></label>
      <label>{t('adAlertSource')}<small class="admin-field-help">{t('adAlertSourceHelp')}</small><input name="source" maxLength="120" required={required} defaultValue={alert?.sourceName ?? ''} placeholder={t('adAlertSourceExample')} /></label>
    </div>
    <label>{t('adAlertSourceUrl')}<input name="sourceUrl" type="url" maxLength="500" defaultValue={alert?.sourceUrl ?? ''} placeholder="https://" /></label>
  </>
}

// A correction or an all-clear for an alert that was sent (revise_local_alert).
function AlertRevision({ alert, kind, onCancel, onRevise, lang }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event) => {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const source = sourceFields(form)
    const problem = sourceProblem(source, true, t)
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    setError('')
    try {
      await onRevise({ alertId: alert.id, kind, title: String(form.get('title')).trim(), message: String(form.get('message')).trim(), ...source })
    } catch (failure) {
      setError(failure.messageKey ? t(failure.messageKey) : failure.message)
      setBusy(false)
    }
  }
  return <form class="admin-create-alert alert-compose alert-revision" onSubmit={submit}><section class="alert-compose-section">
    <h3>{t(kind === 'all_clear' ? 'adAllClearTitle' : 'adCorrectTitle')}</h3>
    <p class="admin-field-help">{t(kind === 'all_clear' ? 'adAllClearHelp' : 'adCorrectHelp')}</p>
    <p class="alert-scope-status" role="note">{t('adRevisionSameScope')} {alert.barangays?.length > 0 ? t('adNotifies', { list: alert.barangays.join(', ') }) : t('adNotifiesAll')}</p>
    <label>{t('adAlertTitle')}<input name="title" required minLength="2" maxLength="68" defaultValue={kind === 'correction' ? alert.title.replace(/^(Correction|All-clear): /, '').slice(0, 68) : ''} /></label>
    <label>{t('adAlertMessage')}<textarea name="message" required maxLength="1000" rows="3" defaultValue={kind === 'correction' ? alert.description : ''} /></label>
    <SourceFields alert={alert} required lang={lang} />
    {error && <p class="form-error" role="alert">{error}</p>}
    <div class="alert-compose-actions">
      <button type="button" class="alert-cancel-button" onClick={onCancel} disabled={busy}>{t('cancel')}</button>
      <button class="admin-publish-button" type="submit" disabled={busy}>{busy && <span class="btn-spinner" aria-hidden="true" />}{t(kind === 'all_clear' ? 'adSendAllClear' : 'adSendCorrection')}</button>
    </div>
  </section></form>
}

export function AlertForm({ onCancel, onPublished, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const severityHints = t('adSevHints')
  const audienceLabels = t('adAudience')
  const now = useMinuteClock()
  const [type, setType] = useState('Flood')
  const [typeOther, setTypeOther] = useState('')
  const [severity, setSeverity] = useState('High')
  const [audience, setAudience] = useState(['Citizens', 'Rescuers'])
  // Where: '' (not chosen yet), 'all' (the whole town: sent with no barangay
  // list, which also reaches residents who have not set a barangay) or 'some'
  // (only the barangays chosen from the 24-barangay inventory).
  const [scope, setScope] = useState('')
  const [barangays, setBarangays] = useState([])
  const [confirm, confirmDialog] = useConfirm()
  const [expiryChoice, setExpiryChoice] = useState('')
  const [customEnd, setCustomEnd] = useState('')
  // An optional photo, ready to send (components/AlertFields.jsx).
  const [photo, setPhoto] = useState(null)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')

  const toggleAudience = (value) => setAudience((current) => current.includes(value) ? current.filter((item) => item !== value) : [...current, value])
  const toggleBarangay = (name) => {
    const next = barangays.includes(name) ? barangays.filter((item) => item !== name) : [...barangays, name]
    setBarangays(next)
    setScope(next.length ? 'some' : '')
    setError('')
  }
  const chooseWholeTown = () => {
    setScope((current) => (current === 'all' ? '' : 'all'))
    setBarangays([])
    setError('')
  }

  const submit = async (event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const targetRoles = audience.includes('All users')
      ? ['citizen', 'rescuer', 'admin']
      : [...(audience.includes('Citizens') ? ['citizen'] : []), ...(audience.includes('Rescuers') ? ['rescuer'] : [])]
    const typeProblem = alertTypeProblem(type, typeOther, lang)
    // Worked out again at the moment of sending, so a time chosen a while ago
    // is checked against the current time.
    const expiry = expiryFor(expiryChoice, customEnd, Date.now(), lang)
    const source = sourceFields(form)
    const problem = typeProblem || expiry.error || (!scope ? t('adChooseWhere') : '') || (!targetRoles.length ? t('adChooseAudience') : '') || sourceProblem(source, false, t)
    if (problem) {
      setError(problem)
      return
    }
    if (scope === 'all') {
      const sure = await confirm({
        title: t('adWholeTownConfirmTitle'),
        message: t('adWholeTownConfirmText', { total: BARANGAYS.length, audience: audienceText(targetRoles, lang) }),
        confirmLabel: t('adWholeTownConfirm'),
        cancelLabel: t('cancel'),
        tone: 'warning',
        icon: 'bell',
      })
      if (!sure) return
    }
    setIsSaving(true)
    setError('')
    try {
      await publishAlert({
        alertType: type,
        alertTypeOther: type === 'Other' ? typeOther.trim() : null,
        severity,
        title: form.get('title').trim(),
        message: form.get('message').trim(),
        location: form.get('location').trim(),
        targetRoles,
        barangays: scope === 'all' ? null : barangays,
        expiresAt: expiry.expiresAt,
        photo,
        authority: source.authority,
        sourceName: source.source,
        sourceUrl: source.url,
      })
      onPublished()
    } catch (publishError) {
      setError(publishError.messageKey ? t(publishError.messageKey) : publishError.message)
    } finally {
      setIsSaving(false)
    }
  }

  return <>
    <div class="queue-heading"><div><span class="ops-eyebrow">{t('adSituationUpdate')}</span><h2>{t('adCreateAlert')}</h2></div><button type="button" class="admin-back-button" onClick={onCancel}>{t('adBack')}</button></div>
    <form class="admin-create-alert alert-compose" onSubmit={submit}>
      <section class="alert-compose-section" aria-labelledby="alert-step-what">
        <h3 id="alert-step-what"><span aria-hidden="true">1</span> {t('adStepWhat')}</h3>
        <AlertTypeField type={type} onTypeChange={(value) => { setType(value); setError('') }} other={typeOther} onOtherChange={(value) => { setTypeOther(value); setError('') }} lang={lang} />
        <fieldset class="alert-severity-field">
          <legend>{t('adSeverity')}</legend>
          <div class="admin-severity-options">
            {SEVERITIES.map((value) => <button type="button" class={`admin-severity admin-severity--${value.toLowerCase()}${severity === value ? ' is-selected' : ''}`} aria-pressed={severity === value} onClick={() => setSeverity(value)} key={value}>
              <strong>{t(SEVERITY_KEYS[value])}</strong><small>{severityHints[value]}</small>
            </button>)}
          </div>
        </fieldset>
      </section>

      <section class="alert-compose-section" aria-labelledby="alert-step-message">
        <h3 id="alert-step-message"><span aria-hidden="true">2</span> {t('adStepMessage')}</h3>
        <label>{t('adAlertTitle')}<input name="title" required minLength="2" maxLength="80" placeholder={t('adAlertTitleExample')} /></label>
        <label>{t('adAlertMessage')}<textarea name="message" required maxLength="1000" rows="3" placeholder={t('adAlertMessageHint')} /></label>
        <AlertPhotoField file={photo} onChange={(value) => { setPhoto(value); setError('') }} disabled={isSaving} lang={lang} />
        <SourceFields lang={lang} />
      </section>

      <section class="alert-compose-section" aria-labelledby="alert-step-where">
        <h3 id="alert-step-where"><span aria-hidden="true">3</span> {t('adStepWhere')}</h3>
        <label>{t('adAffectedArea')}<small class="admin-field-help">{t('adAffectedAreaHelp')}</small><input name="location" required minLength="2" maxLength="160" placeholder={t('adAffectedAreaExample')} /></label>
        <fieldset class="admin-audience">
          <legend>{t('adNotifyBarangays')}</legend>
          <small class="admin-field-help">{t('adNotifyBarangaysPick')}</small>
          <div class="alert-audience-chips alert-scope-all">
            <label class={`alert-audience-chip${scope === 'all' ? ' is-checked' : ''}`}>
              <input type="checkbox" name="whole_town" checked={scope === 'all'} onChange={chooseWholeTown} />
              {scope === 'all' && <Icon name="check" size={14} />}
              {t('adAllBarangays')}
            </label>
          </div>
          <p class={`alert-scope-status${scope ? '' : ' is-empty'}`} role="status">{scope === 'all'
            ? t('adScopeAll', { total: BARANGAYS.length })
            : scope === 'some' ? t('adScopeSome', { count: barangays.length, total: BARANGAYS.length }) : t('adScopeNone')}</p>
          <div class="alert-audience-chips">
            {BARANGAYS.map((name) => <label class={`alert-audience-chip${barangays.includes(name) ? ' is-checked' : ''}`} key={name}>
              <input type="checkbox" name="barangays" value={name} checked={barangays.includes(name)} onChange={() => toggleBarangay(name)} />
              {barangays.includes(name) && <Icon name="check" size={14} />}
              {name}
            </label>)}
          </div>
        </fieldset>
      </section>

      <section class="alert-compose-section" aria-labelledby="alert-step-who">
        <h3 id="alert-step-who"><span aria-hidden="true">4</span> {t('adStepWho')}</h3>
        <div class="alert-compose-grid">
          <fieldset class="admin-audience">
            <legend>{t('adSendTo')}</legend>
            <div class="alert-audience-chips">
              {AUDIENCES.map((value) => <label class={`alert-audience-chip${audience.includes(value) ? ' is-checked' : ''}`} key={value}>
                <input type="checkbox" name="audience" value={value} checked={audience.includes(value)} onChange={() => toggleAudience(value)} />
                {audience.includes(value) && <Icon name="check" size={14} />}
                {audienceLabels[value]}
              </label>)}
            </div>
            <small class="admin-field-help">{t('adEveryoneHelp')}</small>
          </fieldset>
          <ExpiryField choice={expiryChoice} onChoiceChange={(value) => { setExpiryChoice(value); setError('') }} custom={customEnd} onCustomChange={(value) => { setCustomEnd(value); setError('') }} now={now} lang={lang} />
        </div>
      </section>

      {error && <p class="form-error" role="alert" key={error}>{error}</p>}
      <div class="alert-compose-actions">
        <button type="button" class="alert-cancel-button" onClick={onCancel}>{t('cancel')}</button>
        <button class="admin-publish-button" type="submit" disabled={isSaving}>{isSaving && <span class="btn-spinner" aria-hidden="true" />}{isSaving ? t('adSending') : t('adSendAlert')}</button>
      </div>
    </form>
    {confirmDialog}
  </>
}

export function AlertList({ alerts, loading, error, onEnd, onDelete, onRevise, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  // { id, kind } while a correction or all-clear is being written.
  const [revising, setRevising] = useState(null)
  const now = useMinuteClock()
  const fresh = useFreshIds(alerts, (alert) => [alert.title, alert.expiresAt].join('|'), { ready: !loading })
  return <div class="ops-alert-list">
    {alerts.map((alert) => {
      const level = alert.severity.replace(' Severity', '')
      return <article class={`ops-alert-item ops-alert-item--${alert.accent} alert-card${fresh.has(alert.id) ? ' is-fresh' : ''}`} key={alert.id}>
        <span class="ops-alert-symbol"><Icon name={alertIcon(alert)} size={18} /></span>
        <div class="alert-card-body">
          <div class="alert-card-chips">
            <span class="alert-type-chip">{alertTypeLabel(alert, lang)}</span>
            <span class={`alert-severity-chip is-${level.toLowerCase()}`}>{SEVERITY_KEYS[level] ? t(SEVERITY_KEYS[level]) : level}</span>
            <span class={`alert-status-chip${alert.expiresAt ? ' is-timed' : ''}`}><Icon name="clock" size={12} /> {alert.expiresAt ? t('adEnds', { when: alertEndText(alert.expiresAt, now, lang) }) : t('adNoEndTime')}</span>
          </div>
          <h3>{alert.title}</h3>
          <p>{alert.description}</p>
          <AlertAttribution alert={alert} lang={lang} />
          {alert.photoPath && <AlertPhoto path={alert.photoPath} title={alert.title} lang={lang} />}
          <ul class="alert-card-facts">
            <li><Icon name="pin" size={13} /> {alert.location}</li>
            <li><Icon name="home" size={13} /> {alert.barangays?.length > 0 ? t('adNotifies', { list: alert.barangays.join(', ') }) : t('adNotifiesAll')}</li>
            <li><Icon name="users" size={13} /> {audienceText(alert.targetRoles, lang)}</li>
            <li><Icon name="send" size={13} /> {t('adSentAgo', { time: timeAgo(alert.createdAt, lang).toLowerCase() })}</li>
          </ul>
        </div>
        {revising?.id === alert.id && <AlertRevision alert={alert} kind={revising.kind} lang={lang} onCancel={() => setRevising(null)} onRevise={async (changes) => { await onRevise(changes); setRevising(null) }} />}
        {(onEnd || onDelete || onRevise) && revising?.id !== alert.id && <div class="admin-alert-actions">
          {onRevise && <button type="button" class="admin-alert-end" onClick={() => setRevising({ id: alert.id, kind: 'correction' })}><Icon name="edit" size={13} /> {t('adCorrectAlert')}</button>}
          {onRevise && alert.kind !== 'all_clear' && <button type="button" class="admin-alert-end" onClick={() => setRevising({ id: alert.id, kind: 'all_clear' })}><Icon name="check" size={13} /> {t('adAllClearAlert')}</button>}
          {onEnd && <ConfirmButton class="admin-alert-end" label={t('adEndLabel', { title: alert.title })} onConfirm={() => onEnd(alert)} ask={{
            title: t('adEndTitle', { title: alert.title }),
            message: t('adEndText'),
            confirmLabel: t('adEndAlert'),
            cancelLabel: t('cancel'),
            tone: 'warning',
            icon: 'bell',
          }}><Icon name="check" size={13} /> {t('adEndAlert')}</ConfirmButton>}
          {onDelete && <ConfirmButton class="admin-icon-button is-danger" label={t('adDeleteLabel', { title: alert.title })} onConfirm={() => onDelete(alert)} ask={{
            title: t('adDeleteTitle', { title: alert.title }),
            message: t('adDeleteText'),
            confirmLabel: t('adDeleteAlert'),
            cancelLabel: t('cancel'),
            icon: 'trash',
          }}><Icon name="trash" size={14} /></ConfirmButton>}
        </div>}
      </article>
    })}
    {!loading && !error && alerts.length === 0 && <EmptyState icon="bell">{t('adNoAlerts')}</EmptyState>}
    {loading && <LoadingCards label={t('adLoadingAlerts')} count={2} />}
  </div>
}

// ---------------------------------------------------------------------------
// Activity log
// ---------------------------------------------------------------------------

const actionTone = { 'SOS sent': 'red', 'SOS update': 'red', Rejected: 'red', Verified: 'blue', Assigned: 'amber', 'En route': 'amber', 'On scene': 'amber', 'In progress': 'amber', Acknowledged: 'blue', Resolved: 'green', Submitted: 'violet', Cancelled: 'violet', Unassigned: 'amber', 'Backup team added': 'amber', 'Backup team removed': 'amber', 'Backup team left': 'amber', 'Backup en route': 'amber', 'Backup on scene': 'amber' }
const citizenActions = ['Submitted', 'SOS sent', 'Cancelled', 'SOS update']

// One line per event. The actions are stored in English; each language has a
// sentence for each, with slots for the person, the report and the team.
export function ActivityFeed({ events, reports, staff, loading, loadError, onRetry, limit = 8, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const sentences = t('adActions')
  const fresh = useFreshIds(events, () => '', { ready: !loading })
  const staffById = new Map(staff.map((item) => [item.id, item]))
  const reportsById = new Map(reports.map((item) => [item.id, item]))
  const person = (id) => staffById.get(id)
  const name = (id) => person(id)?.display_name
  return <ol class="activity-feed">
    {loading && <li><LoadingCards label={t('adLoadingActivity')} count={2} /></li>}
    {!loading && events.slice(0, limit).map((event) => {
      const report = reportsById.get(event.report_id)
      const type = reportTypeStyle(report?.report_type)
      const actor = <b>{name(event.actor_id) || (citizenActions.includes(event.action) ? t('adActCitizen') : t('adActStaff'))}</b>
      const handedBack = event.action === 'Unassigned' && person(event.actor_id)?.role === 'rescuer'
      const assignee = event.action === 'Assigned' ? name(event.detail) : null
      // The backup team an admin sent or took off (its id is the detail).
      const backupTeam = event.action === 'Backup team added' || event.action === 'Backup team removed' ? name(event.detail) : null
      const target = report
        ? fillSlots(t('adActTarget'), { type: <b>{report.report_type === 'SOS' ? 'SOS' : reportTypeLabel(report, lang).toLowerCase()}</b>, place: report.location })
        : t('adActTargetNone')
      const sentence = event.action === 'SOS sent'
        ? fillSlots(report ? sentences.sos : sentences.sosNoPlace, { actor, sos: <b>SOS</b>, place: report?.location })
        : event.action === 'Assigned'
          ? (event.detail === event.actor_id
            ? fillSlots(sentences.took, { actor, target })
            : fillSlots(sentences.assigned, { actor, team: assignee ?? t('adActATeam'), target }))
          : handedBack
            ? fillSlots(sentences.handedBack, { actor, target })
            : fillSlots(sentences[event.action] ?? sentences.other, { actor, action: event.action.toLowerCase(), target, team: <b>{backupTeam ?? t('adActATeam')}</b> })
      return <li class={`activity-item rx-tone--${actionTone[event.action] ?? 'blue'}${fresh.has(event.id) ? ' is-fresh' : ''}`} key={event.id}>
        <span class="activity-dot"><Icon name={type.icon} size={13} /></span>
        <div>
          <p>{sentence}</p>
          {(event.action === 'Field note' || event.action === 'SOS update' || event.action === 'Message to reporter' || event.action === 'SOS escalated' || event.action === 'Backup team left' || (handedBack && event.detail && !/^[0-9a-f-]{36}$/.test(event.detail))) && event.detail && <blockquote class="activity-note">{event.detail}</blockquote>}
          <small>{timeAgo(event.created_at, lang)}</small>
        </div>
      </li>
    })}
    {loadError && <li><LoadError error={loadError} onRetry={onRetry} text={t} /></li>}
    {!loading && !loadError && events.length === 0 && <EmptyState as="li" icon="history">{t('adNoActivity')}</EmptyState>}
  </ol>
}
