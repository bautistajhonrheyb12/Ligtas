import { useState } from 'preact/hooks'
import { Icon, LoadingCards, timeAgo } from '../../lib/ui.jsx'
import { PRIORITY_CATEGORIES, PRIORITY_ICONS, STAFF_LABELS, countCategories } from '../../lib/priority.js'
import { rankHouseholds } from '../../lib/householdRanking.js'
import { BARANGAYS } from '../../lib/centers.js'
import { priorityLabel, responseStepLabel } from '../../lib/rescue.js'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { translate } from '../../lib/i18n.js'

// The automatic priority rescue list (lib/householdRanking.js explains the
// order): every household that listed its members, with counts, categories,
// hazard exposure, the open call and who has it, and the admin's adjustment.
// Opening this list is recorded (public.household_access_log).

const STATUS_FILTERS = ['priority', 'all', 'call', 'unverified', 'adjusted']
const HAZARD_FILTERS = ['any', 'exposed', 'area', 'alert']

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

function HouseholdCard({ household, rank, lang, onAdjust }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [isAdjusting, setIsAdjusting] = useState(false)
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
      {household.unverified > 0 && <span class="hh-flag is-unverified" title={t('priorityPendingTitle')}><Icon name="info" size={13} /> {t('adHhUnverified', { n: household.unverified })}</span>}
      {household.adjustment_level && household.adjustment_level !== 'normal' && <span class={`hh-flag is-${household.adjustment_level}`}><Icon name={household.adjustment_level === 'raised' ? 'raise' : 'lower'} size={13} /> {levels[household.adjustment_level]}</span>}
    </div>
    <details class="hh-admin-more">
      <summary>{t('adHhDetails')}</summary>
      <ul class="hh-admin-members">
        {(household.members ?? []).map((member) => <li key={member.id}>
          <strong>{member.full_name}</strong>
          <small>{[member.relationship ? relationships[member.relationship] : '', member.age !== null && member.age !== undefined ? t('priorityAge', { age: member.age }) : '', member.status === 'verified' ? t('priorityStatusVerified') : member.categories?.length ? t('priorityUnverified') : ''].filter(Boolean).join(' · ')}</small>
          {member.categories?.length > 0 && <CategoryCounts categories={member.categories} lang={lang} />}
          {member.details && <p>{t('hhAssistanceShort')} {member.details}</p>}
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

export function HouseholdsPanel({ households, loading, error, stale, onRefresh, onAdjust, zones, alerts, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [status, setStatus] = useState('priority')
  const [barangay, setBarangay] = useState('')
  const [category, setCategory] = useState('')
  const [hazard, setHazard] = useState('any')
  const [search, setSearch] = useState('')
  const ranked = rankHouseholds(households ?? [], { zones, alerts })
  const query = search.trim().toLowerCase()
  const shown = ranked
    .filter((household) => status === 'all'
      || (status === 'priority' && household.priority_people > 0)
      || (status === 'call' && household.open_call)
      || (status === 'unverified' && household.unverified > 0)
      || (status === 'adjusted' && household.adjustment_level && household.adjustment_level !== 'normal'))
    .filter((household) => !barangay || household.barangay === barangay)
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
      <input type="search" value={search} placeholder={t('adHhSearch')} aria-label={t('adHhSearch')} onInput={(event) => setSearch(event.currentTarget.value)} />
    </div>
    <LoadError error={error} onRetry={onRefresh} text={t} />
    {loading && !households
      ? <LoadingCards label={t('adHhLoading')} count={2} />
      : <div class="hh-admin-list">
        {shown.map((household) => <HouseholdCard key={household.owner_id} household={household} rank={ranked.indexOf(household) + 1} lang={lang} onAdjust={onAdjust} />)}
        {shown.length === 0 && <EmptyState icon="users">{t('adHhNone')}</EmptyState>}
      </div>}
    <p class="admin-field-help">{t('adHhOrderHelp')}</p>
  </section>
}
