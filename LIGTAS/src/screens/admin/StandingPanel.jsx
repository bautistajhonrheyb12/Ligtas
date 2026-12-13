import { useEffect, useRef, useState } from 'preact/hooks'
import { Icon, reportTypeLabel, timeAgo } from '../../lib/ui.jsx'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { translate } from '../../lib/i18n.js'
import { ConfirmAction } from '../../components/ConfirmDialog.jsx'

// Account standing & abuse prevention components under Admin Security:
// 1. StandingReviews: prank / false-alarm review queue and decision history.
// 2. AccountStandingRecords: suspensions, restrictions, violations and appeals.
// 3. GuestSosSwitch: public emergency SOS switch under Emergency controls.

const LEVELS = ['none', 'warning', 'reports_paused', 'review', 'suspended']
const SEVERITY = { suspended: 4, review: 3, reports_paused: 2, warning: 1 }
const ACCOUNT_FILTERS = ['all', 'suspended', 'appeals', 'other']
const day = (value, lang) => new Date(value).toLocaleDateString(lang === 'tl' ? 'fil-PH' : 'en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric' })

// A button that opens a reason box, then runs the action with that reason.
// Also used by the rescuer review list (RescuerReviewPanel.jsx).
export function WithReason({ label, confirmLabel, placeholder, onConfirm, tone = 'warning', t, children }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!open) return <button type="button" class={`standing-action is-${tone}`} onClick={() => setOpen(true)}>{children ?? label}</button>
  const run = async (event) => {
    event.preventDefault()
    if (reason.trim().length < 3) {
      setError(t('adReasonNeeded'))
      return
    }
    setBusy(true)
    setError('')
    try {
      await onConfirm(reason.trim())
      setOpen(false)
      setReason('')
    } catch (actionError) {
      setError(actionError.message)
    } finally {
      setBusy(false)
    }
  }
  return <form class="standing-reason" onSubmit={run}>
    <textarea rows="2" maxLength="300" aria-label={label} placeholder={placeholder} value={reason} onInput={(event) => setReason(event.currentTarget.value)} autoFocus />
    <div>
      <button type="submit" class={`standing-action is-${tone}`} disabled={busy}>{busy && <span class="btn-spinner" aria-hidden="true" />} {confirmLabel}</button>
      <button type="button" class="standing-action" disabled={busy} onClick={() => { setOpen(false); setError('') }}>{t('cancel')}</button>
    </div>
    {error && <p class="admin-inline-error" role="alert">{error}</p>}
  </form>
}

// Flagged reports go to Abuse prevention. An admin can also confirm deliberate
// misuse on an unflagged, rejected report directly from its report card.
export function ConfirmFalseReport({ report, isConfirmed, onConfirm, onOpenReview, review, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  if (isConfirmed || review?.decision === 'confirmed') return <p class="false-confirmed"><Icon name="alert" size={13} /> {t('adFalseConfirmed')}</p>
  if (review?.decision === 'dismissed') return <p class="admin-field-help">{t('adStandingDismissed')}</p>
  const isReviewCandidate = review || report.content_flags?.includes('prank') || (report.status === 'Resolved' && report.resolution_outcome === 'False alarm')
  if (isReviewCandidate && onOpenReview) return <button type="button" class="standing-action is-warning" onClick={() => onOpenReview(report.id)}>
    <Icon name="shield" size={14} /> {t('adStandingOpenReview')}
  </button>
  if (!report.reporter_id || report.status !== 'Rejected') return null
  return <div class="false-report">
    <WithReason t={t} label={t('adConfirmFalse')} confirmLabel={t('adConfirmFalseGo')} placeholder={t('adConfirmFalsePlaceholder')} onConfirm={(reason) => onConfirm(report.id, reason)}>
      <Icon name="alert" size={13} /> {t('adConfirmFalse')}
    </WithReason>
    <small>{t('adConfirmFalseHint')}</small>
  </div>
}

const MATCH_REASONS = { prank: 'adStandingReviewPrank', false_alarm: 'adStandingReviewFalseAlarm' }
const reviewReporterName = (review, t) => review.reporter_name || t(review.reporter_kind === 'guest' ? 'adStandingGuestReporter' : review.reporter_id ? 'adUnnamedAccount' : 'adStandingUnlinkedReporter')

function ReviewCard({ review, focusReport, onReview, lang }) {
  const t = (key, vars) => translate(lang, key, vars)
  const ref = useRef(null)
  const [decision, setDecision] = useState(null)
  const [reason, setReason] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const type = reportTypeLabel(review, lang)
  const action = (value) => t(value === 'confirmed' ? 'adStandingConfirmMisuse' : 'adStandingDismissMistake')
  useEffect(() => {
    if (!focusReport) return
    ref.current?.focus({ preventScroll: true })
    ref.current?.scrollIntoView({ block: 'nearest' })
  }, [focusReport])

  const choose = (value) => {
    setDecision(value)
    setReason('')
    setError('')
  }
  const submit = async (event) => {
    event.preventDefault()
    if (isSaving) return
    const note = reason.trim()
    if (note.length < 3) {
      setError(t('adReasonNeeded'))
      return
    }
    setError('')
    setIsSaving(true)
    try {
      await onReview(review.report_id, decision, note)
    } catch (reviewError) {
      setError(reviewError.message)
    } finally {
      setIsSaving(false)
    }
  }

  return <article class={`standing-account standing-review-card${focusReport ? ' is-focused' : ''}`} ref={ref} tabIndex="-1">
    <header class="standing-account-head">
      <div>
        <strong>{reviewReporterName(review, t)}</strong>
        <small>{[type, review.barangay, day(review.created_at, lang)].filter(Boolean).join(' · ')}</small>
      </div>
      <span class="standing-level">{t('adReportFilters')[review.status] ?? review.status}</span>
    </header>
    <ul class="standing-review-flags" aria-label={t('adStandingReviewEvidence')}>
      {(review.match_reasons ?? []).filter((match) => MATCH_REASONS[match]).map((match) => <li key={match}>
        <Icon name="alert" size={14} /> {t(MATCH_REASONS[match])}
      </li>)}
    </ul>
    <dl class="standing-review-text">
      <dt>{t('adStandingOriginalReport')}</dt>
      <dd>{review.notes || t('adStandingNoReportText')}</dd>
      {review.resolution_note && <>
        <dt>{t('adStandingClosureNote')}</dt>
        <dd>{review.resolution_note}</dd>
      </>}
    </dl>
    {decision ? <form class="standing-reason" onSubmit={submit}>
      <label>{t('adStandingReasonLabel')}
        <textarea rows="2" maxLength="300" minLength="3" required autoFocus value={reason}
          onInput={(event) => setReason(event.currentTarget.value)} />
      </label>
      <div>
        <button type="submit" class={`standing-action ${decision === 'confirmed' ? 'is-warning' : ''}`} disabled={isSaving}>
          {isSaving && <span class="btn-spinner" aria-hidden="true" />} {action(decision)}
        </button>
        <button type="button" class="standing-action" disabled={isSaving} onClick={() => choose(null)}>{t('cancel')}</button>
      </div>
      {error && <p class="admin-inline-error" role="alert">{error}</p>}
    </form> : <div class="standing-review-actions">
      <button type="button" class="standing-action" onClick={() => choose('dismissed')}>{action('dismissed')}</button>
      <button type="button" class="standing-action is-warning" onClick={() => choose('confirmed')}>{action('confirmed')}</button>
    </div>}
  </article>
}

export function StandingReviews({ reviews, reviewError, onReviewRetry, onReview, onLoadOlder, focusReportId, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const heading = useRef(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [olderError, setOlderError] = useState(null)
  const pending = reviews?.pending ?? []
  const history = reviews?.history ?? []
  const targetIsPending = pending.some((review) => review.report_id === focusReportId)
  useEffect(() => {
    if (!focusReportId || targetIsPending) return
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: 'nearest' })
  }, [focusReportId, targetIsPending])
  const loadOlder = async () => {
    setLoadingOlder(true)
    setOlderError(null)
    try {
      await onLoadOlder()
    } catch (error) {
      setOlderError(error)
    } finally {
      setLoadingOlder(false)
    }
  }
  return <section class="admin-centers-panel sec-panel standing-review-queue" aria-labelledby="standing-review-title">
    <div class="sec-panel-head">
      <div>
        <span class="ops-eyebrow">{t('adSecAbuseEyebrow')}</span>
        <h2 id="standing-review-title" ref={heading} tabIndex="-1">
          {t('adSecAbuseTitle')}
          {reviews && <span class={`admin-count-chip${pending.length > 0 ? ' is-warning' : ''}`}>{pending.length}</span>}
        </h2>
      </div>
    </div>
    <p class="admin-field-help">{t('adStandingReviewHelp')}</p>
    <LoadError error={reviewError} onRetry={onReviewRetry} text={t} />
    {!reviews && !reviewError && <p class="admin-field-help" role="status"><span class="btn-spinner" aria-hidden="true" /> {t('adStandingLoading')}</p>}
    <div class="standing-accounts">
      {pending.map((review) => <ReviewCard key={review.report_id} review={review} onReview={onReview} focusReport={review.report_id === focusReportId} lang={lang} />)}
      {reviews && !reviewError && pending.length === 0 && <EmptyState icon="shield">{t('adStandingReviewsNone')}</EmptyState>}
    </div>
    {history.length > 0 && <details class="standing-audit standing-review-history">
      <summary>{t('adStandingRecentDecisions', { n: history.length })}</summary>
      <ol>
        {history.map((review) => <li key={review.report_id}>
          <span class={`sec-badge ${review.decision === 'confirmed' ? 'is-warning' : 'is-neutral'}`}>
            {t(review.decision === 'confirmed' ? 'adStandingMisuseConfirmed' : 'adStandingDismissed')}
          </span>
          <span>{[reviewReporterName(review, t), reportTypeLabel(review, lang), day(review.reviewed_at, lang), review.reviewer_name].filter(Boolean).join(' · ')}</span>
          <span class="standing-history-reason">{review.reason}</span>
        </li>)}
      </ol>
      {reviews.history_has_more && <button type="button" class="standing-action" onClick={loadOlder} disabled={loadingOlder}>
        {loadingOlder && <span class="btn-spinner" aria-hidden="true" />} {t('adStandingOlderDecisions')}
      </button>}
      <LoadError error={olderError} text={t} />
    </details>}
  </section>
}

function AccountCard({ account, standing, reports, onRevoke, onRestrict, onDecide, lang }) {
  const t = (key, vars) => translate(lang, key, vars)
  const levels = t('adStandingLevels')
  const actions = t('adAuditActions')
  const { userId, person, restriction, violations, openAppeal, audit } = account
  const [level, setLevel] = useState(restriction?.level ?? 'none')
  const [until, setUntil] = useState(restriction?.until ? restriction.until.slice(0, 10) : '')
  const [reply, setReply] = useState('')
  const [appealError, setAppealError] = useState('')
  const [deciding, setDeciding] = useState(false)
  const todayManila = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  useEffect(() => {
    setLevel(restriction?.level ?? 'none')
    setUntil(restriction?.until ? restriction.until.slice(0, 10) : '')
  }, [restriction?.level, restriction?.until])
  // Other accounts that sent reports from a phone this account also used.
  const devices = new Set(reports.filter((report) => report.reporter_id === userId && report.device_id).map((report) => report.device_id))
  const sharing = [...new Set(reports.filter((report) => devices.has(report.device_id) && report.reporter_id !== userId).map((report) => report.reporter_id))]
  const nameOf = (id) => standing.people.find((item) => item.id === id)?.display_name || reports.find((report) => report.reporter_id === id)?.contact_name || t('adThisAccount')
  const reportOf = (id) => reports.find((report) => report.id === id)
  const activeViolations = violations.filter((v) => !v.revoked_at).length
  const isSuspended = restriction?.level === 'suspended'

  const decide = async (accept) => {
    if (deciding) return
    if (reply.trim().length < 3) {
      setAppealError(t('adReplyNeeded'))
      return
    }
    setDeciding(true)
    setAppealError('')
    try {
      await onDecide(openAppeal.id, accept, reply.trim())
      setReply('')
    } catch (error) {
      setAppealError(error.message)
    } finally {
      setDeciding(false)
    }
  }

  return <article class={`standing-account${isSuspended ? ' is-suspended' : openAppeal ? ' has-appeal' : restriction ? ' is-restricted' : ''}`} data-user={userId}>
    <div class="standing-account-head">
      <div>
        <strong>{person?.display_name || t('adUnnamedAccount')}</strong>
        <small>{person?.barangay ? `${person.barangay} · ` : ''}{t(activeViolations === 1 ? 'adViolationOne' : 'adViolationMany', { n: activeViolations })}</small>
      </div>
      <div class="standing-account-badges">
        {openAppeal && <span class="sec-badge is-info"><Icon name="clock" size={12} /> {t('adSecOpenAppealTag')}</span>}
        {restriction && <span class={`standing-level is-${restriction.level}`}>
          {isSuspended && <Icon name="blocked" size={12} />}
          {levels[restriction.level]}{restriction.level === 'reports_paused' && restriction.until ? ` · ${t('adUntil', { date: day(restriction.until, lang) })}` : ''}{restriction.manual ? ` · ${t('adByHand')}` : ''}
        </span>}
        {person?.phone && <a href={`tel:${person.phone}`}><Icon name="phone" size={13} /> {person.phone}</a>}
      </div>
    </div>

    {openAppeal && <div class="standing-appeal">
      <p><b>{t('adAppealFrom', { date: day(openAppeal.created_at, lang) })}</b> {openAppeal.message}</p>
      <textarea rows="2" maxLength="500" aria-label={t('adAppealReply')} placeholder={t('adAppealReply')} value={reply} onInput={(event) => { setReply(event.currentTarget.value); setAppealError('') }} />
      <div>
        <button type="button" class="standing-action is-good" disabled={deciding} onClick={() => decide(true)}><Icon name="check" size={13} /> {t('adAppealAccept')}</button>
        <button type="button" class="standing-action is-warning" disabled={deciding} onClick={() => decide(false)}><Icon name="x" size={13} /> {t('adAppealDecline')}</button>
      </div>
      {appealError && <p class="admin-inline-error" role="alert">{appealError}</p>}
    </div>}

    {violations.length > 0 && <div class="standing-card-section">
      <span class="sec-micro-label">{t('adSecViolationsHeading')}</span>
      <ul class="standing-violations">
        {violations.map((violation) => {
          const source = reportOf(violation.report_id)
          return <li key={violation.id} class={violation.revoked_at ? 'is-revoked' : ''}>
            <span><b>{day(violation.created_at, lang)}</b>{source ? ` · ${source.report_type} · ${source.location}` : ''}</span>
            <span>{violation.reason}</span>
            {violation.revoked_at
              ? <small>{t('adRevokedOn', { date: day(violation.revoked_at, lang), reason: violation.revoke_reason ?? '' })}</small>
              : <WithReason t={t} label={t('adRevoke')} confirmLabel={t('adRevokeGo')} placeholder={t('adRevokePlaceholder')} tone="good" onConfirm={(reason) => onRevoke(violation.id, reason)} />}
          </li>
        })}
      </ul>
    </div>}

    <div class="standing-card-section">
      <span class="sec-micro-label">{t('adSecRestrictionHeading')}</span>
      <div class="standing-restrict">
        <label>{t('adRestriction')}
          <select value={level} onChange={(event) => setLevel(event.currentTarget.value)}>
            {LEVELS.map((item) => <option value={item} key={item}>{levels[item]}</option>)}
          </select>
        </label>
        {level === 'reports_paused' && <label>{t('adPauseUntil')}<input type="date" min={todayManila} value={until} onInput={(event) => setUntil(event.currentTarget.value)} /></label>}
        <WithReason t={t} label={t('adApplyRestriction')} confirmLabel={t('adApplyRestrictionGo')} placeholder={t('adRestrictionPlaceholder')} tone={level === 'suspended' ? 'danger' : 'warning'} onConfirm={(reason) => onRestrict(userId, level, level === 'reports_paused' && until ? new Date(`${until}T23:59:00+08:00`).toISOString() : null, reason)} />
      </div>
      {level === 'suspended' && <p class="sec-suspend-hint" role="note"><Icon name="alert" size={14} /> <span>{t('adSecSuspendNotice')}</span></p>}
    </div>

    {sharing.length > 0 && <p class="standing-shared"><Icon name="users" size={13} /> {t('adSamePhone', { names: sharing.map(nameOf).join(', ') })}</p>}

    {audit.length > 0 && <details class="standing-audit">
      <summary>{t('adAuditLog', { n: audit.length })}</summary>
      <ol>{audit.slice(0, 20).map((entry) => <li key={entry.id}><b>{actions[entry.action] ?? entry.action}</b> {entry.detail} <small>{timeAgo(entry.created_at, lang)}</small></li>)}</ol>
    </details>}
  </article>
}

export function buildStandingAccounts(standing) {
  if (!standing) return []
  const ids = [...new Set([
    ...standing.restrictions.map((row) => row.user_id),
    ...standing.violations.filter((row) => !row.revoked_at).map((row) => row.user_id),
    ...standing.appeals.filter((row) => row.status === 'open').map((row) => row.user_id),
  ])]
  return ids.map((userId) => ({
    userId,
    person: standing.people.find((item) => item.id === userId),
    restriction: standing.restrictions.find((row) => row.user_id === userId) ?? null,
    violations: standing.violations.filter((row) => row.user_id === userId),
    openAppeal: standing.appeals.find((row) => row.user_id === userId && row.status === 'open') ?? null,
    audit: standing.audit.filter((row) => row.user_id === userId),
  })).sort((a, b) => Number(Boolean(b.openAppeal)) - Number(Boolean(a.openAppeal)) || (SEVERITY[b.restriction?.level] ?? 0) - (SEVERITY[a.restriction?.level] ?? 0))
}

export function AccountStandingRecords({ standing, reports = [], loading, error, onRetry, onRevoke, onRestrict, onDecide, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [filter, setFilter] = useState('all')
  if (standing === null) return <section class="admin-centers-panel sec-panel"><p class="admin-field-help">{t('adStandingUnavailable')}</p></section>
  const accounts = buildStandingAccounts(standing)
  const filterLabels = t('adSecAccountFilters')
  const predicates = {
    all: () => true,
    suspended: (account) => account.restriction?.level === 'suspended',
    appeals: (account) => Boolean(account.openAppeal),
    other: (account) => account.restriction?.level !== 'suspended' && (Boolean(account.restriction) || account.violations.some((v) => !v.revoked_at)),
  }
  const visible = accounts.filter(predicates[filter])

  return <section class="admin-centers-panel sec-panel" aria-labelledby="sec-accounts-title">
    <div class="sec-panel-head">
      <div>
        <span class="ops-eyebrow">{t('adSecAccountsEyebrow')}</span>
        <h2 id="sec-accounts-title">
          {t('adSecAccountsTitle')}
          {standing && <span class={`admin-count-chip${accounts.some((a) => a.restriction?.level === 'suspended') ? ' is-danger' : ''}`}>{accounts.length}</span>}
        </h2>
      </div>
    </div>
    <p class="admin-field-help">{t('adSecAccountsHelp')}</p>
    <LoadError error={error} onRetry={onRetry} text={t} />
    {loading && !standing ? <p class="admin-field-help"><span class="btn-spinner" aria-hidden="true" /> {t('adStandingLoading')}</p> : <>
      {accounts.length > 0 && <div class="center-filter-chips sec-filter-chips" role="group" aria-label={t('adShow')}>
        {ACCOUNT_FILTERS.map((key) => <button type="button" key={key} class={filter === key ? 'is-active' : ''} aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {filterLabels[key]} <b>{accounts.filter(predicates[key]).length}</b>
        </button>)}
      </div>}
      <div class="standing-accounts">
        {visible.map((account) => <AccountCard key={account.userId} account={account} standing={standing} reports={reports} onRevoke={onRevoke} onRestrict={onRestrict} onDecide={onDecide} lang={lang} />)}
        {visible.length === 0 && <EmptyState icon="shield">{accounts.length === 0 ? t('adStandingNone') : t('adSecAccountsNoneFilter')}</EmptyState>}
      </div>
    </>}
  </section>
}

// SOS without an account (guest mode): off until MDRRMO approves it and it has
// been tested in operation. Turning it on or off asks first and is logged.
export function GuestSosSwitch({ enabled, onChange, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [note, setNote] = useState(null)
  if (typeof enabled !== 'boolean') return null
  const change = async () => {
    setNote(null)
    try {
      await onChange(!enabled)
    } catch (changeError) {
      setNote(changeError.message)
    }
  }
  return <section class="admin-centers-panel sec-panel sec-control-card" aria-labelledby="guest-sos-switch-title">
    <div class="sec-panel-head">
      <div>
        <span class="ops-eyebrow">{t('adSecGuestEyebrow')}</span>
        <h2 id="guest-sos-switch-title">{t('adGuestSosTitle')}</h2>
      </div>
      <span class={`sec-badge ${enabled ? 'is-good' : 'is-neutral'}`}>
        <Icon name={enabled ? 'check' : 'x'} size={13} /> {enabled ? t('adSecStatusActive') : t('adSecStatusOff')}
      </span>
    </div>
    <p class={`guest-sos-state ${enabled ? 'is-on' : 'is-off'}`}><Icon name={enabled ? 'check' : 'x'} size={14} /> {t(enabled ? 'adGuestSosOn' : 'adGuestSosOff')}</p>
    <p class="admin-field-help">{t('adGuestSosHelp')}</p>
    <div class="sec-control-actions">
      <ConfirmAction class={`standing-action ${enabled ? 'is-warning' : 'is-good'}`} onConfirm={change} ask={{
        title: t(enabled ? 'adGuestSosOffAsk' : 'adGuestSosOnAsk'),
        message: t(enabled ? 'adGuestSosOffAskText' : 'adGuestSosOnAskText'),
        confirmLabel: t(enabled ? 'adGuestSosTurnOff' : 'adGuestSosTurnOn'),
        cancelLabel: t('cancel'),
        tone: enabled ? 'warning' : 'danger',
        icon: 'sos',
      }}>{t(enabled ? 'adGuestSosTurnOff' : 'adGuestSosTurnOn')}</ConfirmAction>
    </div>
    {note && <p class="admin-inline-error" role="alert">{note}</p>}
  </section>
}

export function StandingPanel({ standing, reports = [], loading, error, onRetry, onRevoke, onRestrict, onDecide, onGuestSos, reviews, reviewError, onReviewRetry, onReview, onLoadOlderReviews, focusReportId, lang = 'en' }) {
  return <div class="sec-stack">
    <StandingReviews reviews={reviews} reviewError={reviewError} onReviewRetry={onReviewRetry} onReview={onReview} onLoadOlder={onLoadOlderReviews} focusReportId={focusReportId} lang={lang} />
    <AccountStandingRecords standing={standing} reports={reports} loading={loading} error={error} onRetry={onRetry} onRevoke={onRevoke} onRestrict={onRestrict} onDecide={onDecide} lang={lang} />
    <GuestSosSwitch enabled={standing?.settings?.guest_sos_enabled} onChange={onGuestSos} lang={lang} />
  </div>
}
