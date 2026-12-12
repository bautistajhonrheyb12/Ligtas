import { useState } from 'preact/hooks'
import { Icon, timeAgo } from '../../lib/ui.jsx'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { translate } from '../../lib/i18n.js'
import { outcomeLabel } from '../../lib/rescue.js'
import { WithReason } from './StandingPanel.jsx'

// Rescuer actions to review (Security page): SOS calls a rescuer handed back,
// or closed as a false alarm, not found or nothing needed, in the last 30
// days. An admin marks each one "Looks fine" or "Follow up" (with a note);
// every review is kept in the database.

const FILTERS = ['open', 'follow_up', 'all']
const filterTests = {
  open: (item) => !item.verdict,
  follow_up: (item) => item.verdict === 'follow_up',
  all: () => true,
}

function ActionCard({ item, onReview, lang }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [changing, setChanging] = useState(false)
  const markFine = async () => {
    setBusy(true)
    setError('')
    try {
      await onReview(item.event_id, 'ok', null)
      setChanging(false)
    } catch (reviewError) {
      setError(reviewError.message)
    } finally {
      setBusy(false)
    }
  }
  const title = item.kind === 'handed_back' ? t('adRescuerReviewHandedBack')
    : item.kind === 'left_backup' ? t('adRescuerReviewLeftBackup')
      : t('adRescuerReviewClosedAs', { outcome: outcomeLabel(item.outcome, lang) })
  const showActions = !item.verdict || changing
  return <article class={`standing-account review-item${item.verdict ? ` is-${item.verdict}` : ' is-open'}`} data-event={item.event_id}>
    <div class="standing-account-head">
      <div>
        <strong>{title}</strong>
        <small>{item.rescuer_name || t('adRescuerFallback')} · SOS · {item.report_location} · {timeAgo(item.happened_at, lang)}</small>
      </div>
      {item.verdict && <span class={`review-verdict is-${item.verdict}`}>{item.verdict === 'ok' ? t('adRescuerReviewFine') : t('adRescuerReviewFollowUp')}</span>}
    </div>
    <p class="review-reason">{item.reason ? <q>{item.reason}</q> : <em>{t('adRescuerReviewNoReason')}</em>}</p>
    {item.verdict && <p class="review-decided">
      {t('adRescuerReviewBy', { name: item.reviewer_name || t('adRescuerReviewAnAdmin'), time: timeAgo(item.reviewed_at, lang).toLowerCase() })}{item.verdict_note ? <>: <q>{item.verdict_note}</q></> : null}
    </p>}
    {showActions
      ? <div class="review-actions">
        <button type="button" class="standing-action is-good" disabled={busy} onClick={markFine}>{busy ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="check" size={13} />} {t('adRescuerReviewFine')}</button>
        <WithReason t={t} label={t('adRescuerReviewFollowUp')} confirmLabel={t('adRescuerReviewFollowUpGo')} placeholder={t('adRescuerReviewFollowUpPlaceholder')} onConfirm={async (note) => { await onReview(item.event_id, 'follow_up', note); setChanging(false) }}>
          <Icon name="flag" size={13} /> {t('adRescuerReviewFollowUp')}
        </WithReason>
        {changing && <button type="button" class="standing-action" onClick={() => setChanging(false)}>{t('cancel')}</button>}
      </div>
      : <button type="button" class="standing-action review-change" onClick={() => setChanging(true)}>{t('adRescuerReviewChange')}</button>}
    {error && <p class="admin-inline-error" role="alert">{error}</p>}
  </article>
}

export function RescuerReviewPanel({ actions, loading, error, onRetry, onReview, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [filter, setFilter] = useState('open')
  if (actions === null) return null
  const items = actions ?? []
  const labels = t('adRescuerReviewFilters')
  const visible = items.filter(filterTests[filter])
  const openCount = items.filter(filterTests.open).length
  return <section class="admin-centers-panel sec-panel review-panel">
    <div class="sec-panel-head">
      <div>
        <span class="ops-eyebrow">{t('adRescuerReviewEyebrow')}</span>
        <h2>
          {t('adRescuerReviewTitle')}
          {actions && <span class={`admin-count-chip${openCount > 0 ? ' is-warning' : ''}`}>{openCount}</span>}
        </h2>
      </div>
    </div>
    <p class="admin-field-help">{t('adRescuerReviewIntro')}</p>
    <LoadError error={error} onRetry={onRetry} text={t} />
    {loading && !actions ? <p class="admin-field-help"><span class="btn-spinner" aria-hidden="true" /> {t('adRescuerReviewLoading')}</p> : <>
      {items.length > 0 && <div class="center-filter-chips review-filters" role="group" aria-label={t('adShow')}>
        {FILTERS.map((key) => <button type="button" key={key} class={filter === key ? 'is-active' : ''} aria-pressed={filter === key} onClick={() => setFilter(key)}>{labels[key]} <b>{items.filter(filterTests[key]).length}</b></button>)}
      </div>}
      <div class="standing-accounts">
        {visible.map((item) => <ActionCard key={item.event_id} item={item} onReview={onReview} lang={lang} />)}
        {visible.length === 0 && <EmptyState icon="shield">{items.length === 0 ? t('adRescuerReviewNone') : t('adRescuerReviewNoneHere')}</EmptyState>}
      </div>
    </>}
  </section>
}
