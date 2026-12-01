import { useState } from 'preact/hooks'
import { RESCUE_OUTCOMES, outcomeLabel } from '../../lib/rescue.js'
import { Icon, reportTypeLabel, reportTypeStyle } from '../../lib/ui.jsx'
import { EmptyState } from '../../components/States.jsx'
import { DateRangeForm } from '../../components/DateRangeForm.jsx'
import { translate } from '../../lib/i18n.js'
import { DAY_MS, customPeriod } from '../../lib/dates.js'

const PERIODS = ['1', '7', '30', 'all', 'custom']
// Shown in Philippine time on every phone.
const when = (value, lang) => new Date(value).toLocaleString(lang === 'tl' ? 'fil-PH' : [], { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function duration(from, to, t) {
  const minutes = Math.max(0, Math.round((new Date(to) - new Date(from)) / 60000))
  if (minutes < 60) return t('rxDurMin', { m: minutes })
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? t('rxDurHr', { h: hours, m: minutes % 60 }) : t('rxDurDay', { d: Math.floor(hours / 24), h: hours % 24 })
}

// Since midnight in Santa Maria for "Today"; otherwise the last N days.
function periodStart(period) {
  if (period === 'all') return null
  const offset = 8 * 3600000
  const todayStart = Math.floor((Date.now() + offset) / DAY_MS) * DAY_MS - offset
  return todayStart - (Number(period) - 1) * DAY_MS
}

// The period as [start, end): end is null when it runs to now, and the whole
// period is null for "Custom" until dates are applied.
function periodRange(period, custom) {
  if (period !== 'custom') return { start: periodStart(period), end: null }
  return custom ? customPeriod(custom) : null
}

// Finished operations: when, where, how long, what came of it and the remarks.
export function RescueHistory({ calls, myId, staffName, notesFor, onLoadNotes, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [scope, setScope] = useState('mine')
  const [period, setPeriod] = useState('30')
  // The custom dates applied (DateRangeForm checks them first).
  const [custom, setCustom] = useState(null)
  const [outcome, setOutcome] = useState('')
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(null)

  const range = periodRange(period, custom)
  const inPeriod = (call) => {
    const time = new Date(call.resolved_at ?? call.created_at).getTime()
    return (range.start == null || time >= range.start) && (range.end == null || time < range.end)
  }
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  // Searches the English and the shown wording, so either language finds a call.
  const searchText = (call) => `${reportTypeLabel(call)} ${reportTypeLabel(call, lang)} ${call.location} ${call.resolution_note ?? ''} ${call.resolution_outcome ?? ''} ${call.resolution_outcome ? outcomeLabel(call.resolution_outcome, lang) : ''}`.toLowerCase()
  const visible = !range ? [] : calls
    .filter((call) => scope === 'all' || call.assigned_to === myId)
    .filter(inPeriod)
    .filter((call) => !outcome || (outcome === 'none' ? !call.resolution_outcome : call.resolution_outcome === outcome))
    .filter((call) => words.every((word) => searchText(call).includes(word)))
    .sort((a, b) => new Date(b.resolved_at ?? b.created_at) - new Date(a.resolved_at ?? a.created_at))

  const toggle = (call) => {
    const next = open === call.id ? null : call.id
    setOpen(next)
    if (next) onLoadNotes(call.id)
  }

  return <>
    <div class="rx-filters">
      <div class="rx-segment" role="tablist" aria-label={t('rxWhose')}>
        {[['mine', t('rxMine')], ['all', t('rxAllTeams')]].map(([id, label]) => <button type="button" role="tab" key={id} aria-selected={scope === id} class={scope === id ? 'is-active' : ''} onClick={() => setScope(id)}>{label}</button>)}
      </div>
      <div class="rx-filter-row">
        <label class="rx-search"><Icon name="search" size={15} /><input type="search" value={search} placeholder={t('rxSearchHistory')} aria-label={t('rxSearchHistoryLabel')} onInput={(event) => setSearch(event.currentTarget.value)} /></label>
        <select value={period} aria-label={t('rxPeriod')} onChange={(event) => setPeriod(event.currentTarget.value)}>
          {PERIODS.map((value) => <option value={value} key={value}>{t('rxPeriods')[value]}</option>)}
        </select>
        <select value={outcome} aria-label={t('rxOutcome')} onChange={(event) => setOutcome(event.currentTarget.value)}>
          <option value="">{t('rxAnyOutcome')}</option>
          {RESCUE_OUTCOMES.map((item) => <option value={item} key={item}>{outcomeLabel(item, lang)}</option>)}
          <option value="none">{t('rxNoOutcomeRecorded')}</option>
        </select>
      </div>
      {period === 'custom' && <DateRangeForm lang={lang} applied={custom} onApply={setCustom} />}
    </div>
    {range
      ? <p class="rx-list-count" role="status">{t(visible.length === 1 ? 'rxOperationOne' : 'rxOperationMany', { n: visible.length })}</p>
      : <EmptyState icon="calendar">{t('chooseDates')}</EmptyState>}
    <div class="rx-history-list">
      {visible.map((call) => {
        const type = reportTypeStyle(call.report_type)
        const notes = notesFor(call.id)
        const isOpen = open === call.id
        return <article class={`rx-history rx-tone--${type.tone}`} key={call.id}>
          <button type="button" class="rx-history-head" aria-expanded={isOpen} onClick={() => toggle(call)}>
            <span class="rx-type-icon"><Icon name={type.icon} size={18} /></span>
            <span class="rx-history-title">
              <strong>{reportTypeLabel(call, lang)}</strong>
              <small>{call.location}</small>
            </span>
            {call.resolution_outcome ? <b class="rx-outcome">{outcomeLabel(call.resolution_outcome, lang)}</b> : <b class="rx-outcome is-missing">{t('rxNoOutcome')}</b>}
            <Icon name="chevron" size={16} />
          </button>
          <dl class="rx-history-facts">
            <div><dt>{t('rxRequested')}</dt><dd>{when(call.created_at, lang)}</dd></div>
            {call.resolved_at && <div><dt>{t('rxResolvedAt')}</dt><dd>{when(call.resolved_at, lang)}</dd></div>}
            {call.resolved_at && <div><dt>{t('rxTook')}</dt><dd>{duration(call.created_at, call.resolved_at, t)}</dd></div>}
            <div><dt>{t('rxTeam')}</dt><dd>{call.assigned_to === myId ? t('you') : staffName(call.assigned_to)}</dd></div>
          </dl>
          {call.resolution_note && <p class="rx-history-remarks"><b>{t('rxRemarksLabel')}</b> {call.resolution_note}</p>}
          {isOpen && <div class="rx-history-notes">
            <h4><Icon name="file" size={14} /> {t('rxFieldNotes')}</h4>
            {notes === undefined
              ? <p class="rx-notes-empty"><span class="btn-spinner" aria-hidden="true" /> {t('rxLoading')}</p>
              : notes.length
                ? <ol class="rx-notes-list">{notes.map((note) => <li key={note.id}><p>{note.detail}</p><small>{note.actor_id === myId ? t('you') : staffName(note.actor_id)} · {when(note.created_at, lang)}</small></li>)}</ol>
                : <p class="rx-notes-empty">{t('rxNoFieldNotes')}</p>}
          </div>}
        </article>
      })}
      {range && visible.length === 0 && <EmptyState icon="history" title={calls.length ? t('rxNoOpsMatch') : t('rxNoOpsYet')}>
        {calls.length ? t('rxNoOpsMatchText') : t('rxNoOpsYetText')}
      </EmptyState>}
    </div>
  </>
}
