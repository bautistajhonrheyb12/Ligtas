import { useRef, useState } from 'preact/hooks'
import { Icon, LoadingCards, timeAgo } from '../../lib/ui.jsx'
import { PRIORITY_CATEGORIES, PRIORITY_ICONS, STAFF_LABELS, countCategories } from '../../lib/priority.js'
import { householdRisk, rankHouseholds } from '../../lib/householdRanking.js'
import { BARANGAYS } from '../../lib/centers.js'
import { barangayKey } from '../../lib/barangays.js'
import { priorityLabel, responseStepLabel } from '../../lib/rescue.js'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { ReviewActions } from './PriorityPanel.jsx'
import { translate } from '../../lib/i18n.js'

// The automatic priority rescue list (lib/householdRanking.js explains the
// order): every household that listed its members, with counts, categories,
// hazard exposure, the open call and who has it, and the admin's adjustment.
// Opening this list is recorded (public.household_access_log).

const STATUS_FILTERS = ['priority', 'all', 'call', 'evacuation', 'unverified', 'adjusted']
const HAZARD_FILTERS = ['any', 'exposed', 'area', 'alert']
const riskText = {
  en: {
    label: 'Household risk',
    levels: { high: 'High', moderate: 'Moderate', low: 'Low', unknown: 'Insufficient information' },
    reasons: {
      hazardAndNeeds: 'Verified hazard at the home and a declared assistance need.',
      exposureAndNeeds: 'Recorded exposure and a declared assistance need.',
      exposure: 'Recorded hazard or active barangay alert.',
      assistance: 'Declared assistance need.',
      missingDetails: 'Home location or household roster is missing.',
      noRecordedFactors: 'No exposure or assistance need in the available records.',
    },
  },
  tl: {
    label: 'Panganib sa sambahayan',
    levels: { high: 'Mataas', moderate: 'Katamtaman', low: 'Mababa', unknown: 'Kulang ang impormasyon' },
    reasons: {
      hazardAndNeeds: 'May kumpirmadong panganib sa tahanan at nakatalang pangangailangan ng tulong.',
      exposureAndNeeds: 'May nakatalang panganib at pangangailangan ng tulong.',
      exposure: 'May nakatalang panganib o aktibong babala sa barangay.',
      assistance: 'May nakatalang pangangailangan ng tulong.',
      missingDetails: 'Kulang ang lokasyon o listahan ng mga kasambahay.',
      noRecordedFactors: 'Walang panganib o pangangailangan ng tulong sa kasalukuyang tala.',
    },
  },
}

const categoryLabel = (category, lang) => translate(lang, 'priorityNeeds')[category] ?? STAFF_LABELS[category]

function CategoryCounts({ categories, lang }) {
  return <span class="hh-chips">
    {countCategories(categories ?? []).map(([category, count]) => <span class={`hh-chip is-${category}`} key={category}>
      <Icon name={PRIORITY_ICONS[category]} size={13} /> {categoryLabel(category, lang)}{count > 1 ? ` ×${count}` : ''}
    </span>)}
  </span>
}

function AdjustForm({ household, lang, onAdjust, onDone }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [level, setLevel] = useState(household.adjustment_level === 'raised' ? 'lowered' : 'raised')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const save = async (event) => {
    event.preventDefault()
    if (reason.trim().length < 5) {
      setError(t('adHhReasonShort'))
      return
    }
    setIsSaving(true)
    setError('')
    try {
      await onAdjust(household, level, reason.trim())
      onDone()
    } catch (saveError) {
      setError(saveError.message)
      setIsSaving(false)
    }
  }
  const levels = t('adHhLevels')
  return <form class="hh-adjust" onSubmit={save} noValidate>
    <div class="rx-segment" role="radiogroup" aria-label={t('adHhAdjustLabel')}>
      {['raised', 'normal', 'lowered'].map((id) => <button type="button" role="radio" key={id} aria-checked={level === id} class={level === id ? 'is-active' : ''} onClick={() => setLevel(id)}>{levels[id]}</button>)}
    </div>
    <label>
      {t('adHhReasonLabel')}
      <textarea rows="2" maxLength="300" value={reason} placeholder={t('adHhReasonPlaceholder')} onInput={(event) => { setReason(event.currentTarget.value); setError('') }} />
    </label>
    {error && <p class="form-error" role="alert">{error}</p>}
    <div class="hh-adjust-actions">
      <button type="button" class="admin-chip-button" onClick={onDone} disabled={isSaving}>{t('cancel')}</button>
      <button type="submit" class="approve-button" disabled={isSaving}>
        {isSaving && <span class="btn-spinner" aria-hidden="true" />} {t('adHhSaveAdjust')}
      </button>
    </div>
  </form>
}

const EVACUATION_STAGES = ['not_evacuated', 'needs_assistance', 'assigned', 'in_progress', 'evacuated', 'safe', 'unknown']

// Evacuation help for one household: started and assigned by an admin, never
// automatically (public.start_household_evacuation, update_household_evacuation).
function EvacuationForm({ household, evacuation, rescuers, centers, lang, onStart, onUpdate, onDone }) {
  const t = (key, vars) => translate(lang, key, vars)
  const stages = t('evacStages')
  const [stage, setStage] = useState(evacuation?.stage ?? '')
  const [team, setTeam] = useState(evacuation?.assigned_to ?? '')
  const [center, setCenter] = useState(evacuation?.destination_center_id ?? '')
  const [destinationText, setDestinationText] = useState('')
  const [shareHome, setShareHome] = useState(Boolean(evacuation?.share_home))
  const [assistance, setAssistance] = useState('')
  const [outcome, setOutcome] = useState('')
  const [remarks, setRemarks] = useState('')
  const [error, setError] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const openCenters = centers.filter((item) => item.is_open || item.id === evacuation?.destination_center_id)
  const save = async (event) => {
    event.preventDefault()
    setIsSaving(true)
    setError('')
    try {
      if (evacuation) {
        await onUpdate(evacuation, {
          stage: stage && stage !== evacuation.stage ? stage : null,
          assign: team && team !== evacuation.assigned_to ? team : null,
          unassign: !team && Boolean(evacuation.assigned_to),
          destination: center && center !== evacuation.destination_center_id ? center : null,
          destinationText,
          shareHome: shareHome !== Boolean(evacuation.share_home) ? shareHome : null,
          assistance,
          outcome,
          remarks,
        })
      } else {
        await onStart(household, { assign: team || null, destination: center || null, destinationText, shareHome, note: remarks })
      }
      onDone()
    } catch (saveError) {
      setError(saveError.message || t('evacFailed'))
      setIsSaving(false)
    }
  }
  return <form class="hh-adjust" onSubmit={save} noValidate>
    {evacuation && <label>{t('evacStep')}
      <select value={stage} onChange={(event) => setStage(event.currentTarget.value)}>
        {EVACUATION_STAGES.map((id) => <option value={id} key={id}>{stages[id]}</option>)}
      </select>
    </label>}
    <label>{t('adEvacTeam')}
      <select value={team} onChange={(event) => setTeam(event.currentTarget.value)}>
        <option value="">{evacuation?.assigned_to ? t('adEvacUnassign') : t('adEvacNoTeam')}</option>
        {rescuers.map((person) => <option value={person.id} key={person.id}>{person.display_name || t('adUnnamedRescuer')}</option>)}
      </select>
    </label>
    <label>{t('evacDestination')}
      <select value={center} onChange={(event) => setCenter(event.currentTarget.value)}>
        <option value="">{t('evacNoCenter')}</option>
        {openCenters.map((item) => <option value={item.id} key={item.id}>{item.name}{item.barangay ? ` · ${item.barangay}` : ''}</option>)}
      </select>
    </label>
    <label>{t('evacDestinationNote')}
      <input type="text" maxLength="200" value={destinationText} placeholder={evacuation?.destination_note ?? ''} onInput={(event) => setDestinationText(event.currentTarget.value)} />
    </label>
    <label class="hh-evac-share">
      <input type="checkbox" checked={shareHome} onChange={(event) => setShareHome(event.currentTarget.checked)} /> {t('adEvacShareHome')}
    </label>
    {evacuation && <>
      <label>{t('evacAssistance')}
        <textarea rows="2" maxLength="300" value={assistance} placeholder={evacuation.assistance ?? ''} onInput={(event) => setAssistance(event.currentTarget.value)} />
      </label>
      <label>{t('evacOutcome')}
        <textarea rows="2" maxLength="300" value={outcome} placeholder={evacuation.outcome ?? ''} onInput={(event) => setOutcome(event.currentTarget.value)} />
      </label>
    </>}
    <label>{evacuation ? t('evacRemarks') : t('adEvacNote')}
      <textarea rows="2" maxLength="500" value={remarks} placeholder={evacuation?.remarks ?? ''} onInput={(event) => setRemarks(event.currentTarget.value)} />
    </label>
    <p class="admin-field-help">{t('adEvacManual')} {t('evacSafeNote')}</p>
    {error && <p class="form-error" role="alert">{error}</p>}
    <div class="hh-adjust-actions">
      <button type="button" class="admin-chip-button" onClick={onDone} disabled={isSaving}>{t('cancel')}</button>
      <button type="submit" class="approve-button" disabled={isSaving}>
        {isSaving && <span class="btn-spinner" aria-hidden="true" />} {evacuation ? t('evacSave') : t('adEvacStart')}
      </button>
    </div>
  </form>
}

function EvacuationSection({ household, rescuers, centers, staffName, lang, onStart, onUpdate }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [isEditing, setIsEditing] = useState(false)
  const stages = t('evacStages')
  const evacuation = household.evacuation
  const open = evacuation && !evacuation.closed_at
  const centerName = (id) => centers.find((item) => item.id === id)?.name
  if (!onStart) return null
  return <div class="hh-evac">
    {open && <p class="admin-field-help"><strong>{t('evacHeading')}:</strong> {t('adEvacOpen', { stage: stages[evacuation.stage], team: evacuation.assigned_to ? staffName(evacuation.assigned_to) : t('adEvacNoTeam') })}
      {(evacuation.destination_center_id || evacuation.destination_note) && ` · ${centerName(evacuation.destination_center_id) ?? evacuation.destination_note}`}
      {` · ${timeAgo(evacuation.updated_at, lang)}`}</p>}
    {evacuation && !open && <p class="admin-field-help">{t('adEvacClosed', { stage: stages[evacuation.stage], time: timeAgo(evacuation.closed_at, lang) })}
      {evacuation.arrived_at && (evacuation.destination_center_id || evacuation.destination_note) && ` · ${centerName(evacuation.destination_center_id) ?? evacuation.destination_note}`}</p>}
    {isEditing
      ? <EvacuationForm household={household} evacuation={open ? evacuation : null} rescuers={rescuers} centers={centers} lang={lang} onStart={onStart} onUpdate={onUpdate} onDone={() => setIsEditing(false)} />
      : <button type="button" class="admin-chip-button" onClick={() => setIsEditing(true)}><Icon name="home" size={13} /> {open ? t('adEvacUpdate') : t('adEvacStart')}</button>}
  </div>
}

function HouseholdCard({ household, rank, lang, onAdjust, evacuationProps, review }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [isAdjusting, setIsAdjusting] = useState(false)
  const detailsRef = useRef(null)
  const statuses = t('adPriorityStatus')
  // The "unverified" badge opens the member list, where each person can be
  // approved or rejected.
  const openReview = () => {
    const details = detailsRef.current
    if (!details) return
    details.open = true
    details.querySelector('.hh-admin-members .approve-button, .hh-admin-members .reject-button')?.focus()
  }
  const relationships = t('hhRelationships')
  const call = household.open_call
  const { exposure } = household
  const levels = t('adHhLevels')
  return <article class={`hh-admin-card${call ? ' has-call' : ''}${household.adjustment_level && household.adjustment_level !== 'normal' ? ` is-${household.adjustment_level}` : ''}`}>
    <div class="hh-admin-head">
      <span class="hh-admin-rank" aria-label={t('adHhRank', { n: rank })}>{rank}</span>
      <div class="hh-admin-who">
        <strong>{household.display_name || t('adUnnamedAccount')}</strong>
        <small>{household.barangay || t('adHhNoBarangay')} · {t('adHhPeople', { people: household.people, priority: household.priority_people })}</small>
      </div>
      {household.phone && <a class="admin-chip-button" href={`tel:${household.phone}`}><Icon name="phone" size={13} /> {household.phone}</a>}
    </div>
    <CategoryCounts categories={household.categories} lang={lang} />
    <div class="hh-admin-flags">
      {call && <span class={`hh-flag is-call is-${(call.priority ?? 'Normal').toLowerCase()}`}>
        <Icon name={call.report_type === 'SOS' ? 'sos' : 'calls'} size={13} />
        {t('adHhOpenCall', { type: call.report_type === 'SOS' ? 'SOS' : call.report_type, priority: priorityLabel(call.priority, lang) })}
        {' · '}{call.assigned_to ? t('adHhAssigned', { name: call.assigned_name || t('adUnnamedAccount'), stage: responseStepLabel(call, lang) }) : t('adHhNotAssigned')}
      </span>}
      {exposure.areas.length > 0 && <span class={`hh-flag is-${exposure.level === 2 ? 'hazard' : 'caution'}`}><Icon name="alert" size={13} /> {t('adHhInArea', { area: exposure.areas[0].label })}</span>}
      {exposure.alerts.length > 0 && <span class="hh-flag is-alert"><Icon name="bell" size={13} /> {t('adHhUnderAlert', { title: exposure.alerts[0].title })}</span>}
      {household.unverified > 0 && (review
        ? <button type="button" class="hh-flag is-unverified" title={t('priorityPendingTitle')} onClick={openReview}><Icon name="info" size={13} /> {t('adHhUnverified', { n: household.unverified })} · {t('adHhReview')}</button>
        : <span class="hh-flag is-unverified" title={t('priorityPendingTitle')}><Icon name="info" size={13} /> {t('adHhUnverified', { n: household.unverified })}</span>)}
      {household.adjustment_level && household.adjustment_level !== 'normal' && <span class={`hh-flag is-${household.adjustment_level}`}><Icon name={household.adjustment_level === 'raised' ? 'raise' : 'lower'} size={13} /> {levels[household.adjustment_level]}</span>}
    </div>
    <p class="admin-field-help"><strong>{riskText[lang].label} · {riskText[lang].levels[household.risk.level]}</strong> {riskText[lang].reasons[household.risk.reason]}</p>
    {evacuationProps && <EvacuationSection household={household} lang={lang} {...evacuationProps} />}
    <details class="hh-admin-more" ref={detailsRef}>
      <summary>{t('adHhDetails')}</summary>
      <ul class="hh-admin-members">
        {(household.members ?? []).map((member) => <li key={member.id}>
          <strong>{member.full_name}</strong>
          <small>{[member.relationship ? relationships[member.relationship] : '', member.age !== null && member.age !== undefined ? t('priorityAge', { age: member.age }) : '', member.categories?.length ? statuses[member.status] ?? t('priorityUnverified') : ''].filter(Boolean).join(' · ')}</small>
          {member.categories?.length > 0 && <CategoryCounts categories={member.categories} lang={lang} />}
          {member.details && <p>{t('hhAssistanceShort')} {member.details}</p>}
          {member.status === 'rejected' && member.review_note && <p>{t('adReasonGiven')}: {member.review_note}</p>}
          {review && member.categories?.length > 0 && <ReviewActions member={{ ...member, ...(review.members?.get(member.id) ?? {}) }} busy={review.busyId === member.id} onReview={review.onReview} lang={lang} compact />}
        </li>)}
      </ul>
      <p class="hh-admin-home"><Icon name="home" size={14} /> {household.home_latitude != null
        ? t('adHhHome', { lat: household.home_latitude.toFixed(5), lng: household.home_longitude.toFixed(5) }) + (household.home_landmark ? ` · ${household.home_landmark}` : '')
        : t('adHhNoHome')}</p>
      {household.adjustment_level && <p class="hh-admin-adjusted">{t('adHhAdjustedBy', { level: levels[household.adjustment_level], name: household.adjusted_by_name || t('adUnnamedAccount'), time: timeAgo(household.adjusted_at, lang), reason: household.adjustment_reason })}</p>}
      <p class="hh-admin-updated">{t('adHhUpdated', { time: timeAgo(household.updated_at, lang) })}</p>
      {isAdjusting
        ? <AdjustForm household={household} lang={lang} onAdjust={onAdjust} onDone={() => setIsAdjusting(false)} />
        : <button type="button" class="admin-chip-button" onClick={() => setIsAdjusting(true)}><Icon name="edit" size={13} /> {t('adHhAdjust')}</button>}
    </details>
  </article>
}

export function HouseholdsPanel({ households, loading, error, stale, onRefresh, onAdjust, zones, alerts, evacuations = null, rescuers = [], centers = [], staffName = () => '', onStartEvacuation, onUpdateEvacuation, reviewMembers = null, reviewingId = null, onReview = null, lang = 'en' }) {
  // Approve / Reject on each listed person (the same review as the panel below).
  const review = onReview ? { members: reviewMembers, busyId: reviewingId, onReview } : null
  const t = (key, vars) => translate(lang, key, vars)
  const [status, setStatus] = useState('priority')
  const [barangay, setBarangay] = useState('')
  const [category, setCategory] = useState('')
  const [hazard, setHazard] = useState('any')
  const [risk, setRisk] = useState('')
  const [search, setSearch] = useState('')
  // The latest evacuation help per household (newest first from the database;
  // a household has at most one open at a time). null before the migration.
  const latestEvacuation = new Map()
  for (const item of evacuations ?? []) if (!latestEvacuation.has(item.owner_id)) latestEvacuation.set(item.owner_id, item)
  const withEvacuation = (households ?? []).map((household) => ({ ...household, evacuation: latestEvacuation.get(household.owner_id) ?? null }))
  const evacuationProps = evacuations && onStartEvacuation ? { rescuers, centers, staffName, onStart: onStartEvacuation, onUpdate: onUpdateEvacuation } : null
  const ranked = rankHouseholds(withEvacuation, { zones, alerts }).map((household) => ({
    ...household, risk: householdRisk(household, household.exposure),
  }))
  const query = search.trim().toLowerCase()
  const shown = ranked
    .filter((household) => status === 'all'
      || (status === 'priority' && household.priority_people > 0)
      || (status === 'call' && household.open_call)
      || (status === 'evacuation' && household.evacuation && !household.evacuation.closed_at)
      || (status === 'unverified' && household.unverified > 0)
      || (status === 'adjusted' && household.adjustment_level && household.adjustment_level !== 'normal'))
    .filter((household) => !barangay || barangayKey(household.barangay) === barangayKey(barangay))
    .filter((household) => !risk || household.risk.level === risk)
    .filter((household) => !category || household.categories?.includes(category))
    .filter((household) => hazard === 'any'
      || (hazard === 'exposed' && household.exposure.level > 0)
      || (hazard === 'area' && household.exposure.areas.length > 0)
      || (hazard === 'alert' && household.exposure.alerts.length > 0))
    .filter((household) => !query || `${household.display_name ?? ''} ${household.barangay ?? ''} ${(household.members ?? []).map((member) => member.full_name).join(' ')}`.toLowerCase().includes(query))
  const totals = {
    households: ranked.filter((household) => household.priority_people > 0).length,
    people: ranked.reduce((sum, household) => sum + (household.priority_people ?? 0), 0),
    exposed: ranked.filter((household) => household.priority_people > 0 && household.exposure.level > 0).length,
    calls: ranked.filter((household) => household.open_call).length,
    evacuations: ranked.filter((household) => household.evacuation && !household.evacuation.closed_at).length,
  }
  const statusLabels = t('adHhStatusFilters')
  const hazardLabels = t('adHhHazardFilters')

  return <section class="admin-centers-panel hh-admin-panel">
    <div class="queue-heading">
      <div><span class="ops-eyebrow">{t('adHhEyebrow')}</span><h2>{t('adHhTitle')}</h2></div>
      <button type="button" class="admin-chip-button" onClick={onRefresh} disabled={loading}>
        {loading ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="refresh" size={14} />} {t('adHhRefresh')}
      </button>
    </div>
    <div class="admin-security-checks">
      <p><Icon name="shield" size={15} /><span><b>{t('adPrivacyTitle')}</b> {t('adHhPrivacy')}</span></p>
    </div>
    {stale && !loading && <p class="hh-admin-stale" role="status"><Icon name="info" size={14} /> {t('adHhStale')} <button type="button" onClick={onRefresh}>{t('adHhRefresh')}</button></p>}
    <div class="priority-review-stats">
      <span><b>{totals.households}</b> {t('adHhStatHouseholds')}</span>
      <span><b>{totals.people}</b> {t('adHhStatPeople')}</span>
      <span><b>{totals.exposed}</b> {t('adHhStatExposed')}</span>
      <span><b>{totals.calls}</b> {t('adHhStatCalls')}</span>
      {evacuationProps && <span><b>{totals.evacuations}</b> {t('adEvacStatOpen')}</span>}
    </div>
    <div class="hh-admin-filters">
      <label>{t('adHhFilterStatus')}
        <select value={status} onChange={(event) => setStatus(event.currentTarget.value)}>
          {STATUS_FILTERS.map((id) => <option value={id} key={id}>{statusLabels[id]}</option>)}
        </select>
      </label>
      <label>{t('adHhFilterBarangay')}
        <select value={barangay} onChange={(event) => setBarangay(event.currentTarget.value)}>
          <option value="">{t('adHhAll')}</option>
          {BARANGAYS.map((name) => <option value={name} key={name}>{name}</option>)}
        </select>
      </label>
      <label>{t('adHhFilterCategory')}
        <select value={category} onChange={(event) => setCategory(event.currentTarget.value)}>
          <option value="">{t('adHhAll')}</option>
          {PRIORITY_CATEGORIES.map((id) => <option value={id} key={id}>{categoryLabel(id, lang)}</option>)}
        </select>
      </label>
      <label>{t('adHhFilterHazard')}
        <select value={hazard} onChange={(event) => setHazard(event.currentTarget.value)}>
          {HAZARD_FILTERS.map((id) => <option value={id} key={id}>{hazardLabels[id]}</option>)}
        </select>
      </label>
      <label>{riskText[lang].label}
        <select value={risk} onChange={(event) => setRisk(event.currentTarget.value)}>
          <option value="">{t('adHhAll')}</option>
          {Object.entries(riskText[lang].levels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
      </label>
      <input type="search" value={search} placeholder={t('adHhSearch')} aria-label={t('adHhSearch')} onInput={(event) => setSearch(event.currentTarget.value)} />
    </div>
    <LoadError error={error} onRetry={onRefresh} text={t} />
    {loading && !households
      ? <LoadingCards label={t('adHhLoading')} count={2} />
      : <div class="hh-admin-list">
        {shown.map((household) => <HouseholdCard key={household.owner_id} household={household} rank={ranked.indexOf(household) + 1} lang={lang} onAdjust={onAdjust} evacuationProps={evacuationProps} review={review} />)}
        {shown.length === 0 && <EmptyState icon="users">{t('adHhNone')}</EmptyState>}
      </div>}
    <p class="admin-field-help">{t('adHhOrderHelp')}</p>
  </section>
}
