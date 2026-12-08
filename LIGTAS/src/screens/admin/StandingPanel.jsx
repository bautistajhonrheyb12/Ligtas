import { useState } from 'preact/hooks'
import { Icon, timeAgo } from '../../lib/ui.jsx'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { translate } from '../../lib/i18n.js'
import { ConfirmAction } from '../../components/ConfirmDialog.jsx'

// Account standing for admins (Security page): accounts with confirmed false
// reports, a restriction or an open appeal; their violations, appeals, the
// other accounts that used the same phone, and the audit log. Every action
// asks for a reason and is logged. An SOS is never blocked by any of this.

const LEVELS = ['none', 'warning', 'reports_paused', 'review', 'suspended']
const SEVERITY = { suspended: 4, review: 3, reports_paused: 2, warning: 1 }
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

// Confirm a rejected report (or one resolved as a false alarm) as false: the
// only way a violation is ever counted. Used on the admin report cards.
export function ConfirmFalseReport({ report, isConfirmed, onConfirm, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const eligible = report.reporter_id && (report.status === 'Rejected' || (report.status === 'Resolved' && report.resolution_outcome === 'False alarm'))
  if (!eligible) return null
  if (isConfirmed) return <p class="false-confirmed"><Icon name="alert" size={13} /> {t('adFalseConfirmed')}</p>
  return <div class="false-report">
    <WithReason t={t} label={t('adConfirmFalse')} confirmLabel={t('adConfirmFalseGo')} placeholder={t('adConfirmFalsePlaceholder')} onConfirm={(reason) => onConfirm(report.id, reason)}>
      <Icon name="alert" size={13} /> {t('adConfirmFalse')}
    </WithReason>
    <small>{t('adConfirmFalseHint')}</small>
  </div>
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
  // Other accounts that sent reports from a phone this account also used.
  const devices = new Set(reports.filter((report) => report.reporter_id === userId && report.device_id).map((report) => report.device_id))
  const sharing = [...new Set(reports.filter((report) => devices.has(report.device_id) && report.reporter_id !== userId).map((report) => report.reporter_id))]
  const nameOf = (id) => standing.people.find((item) => item.id === id)?.display_name || reports.find((report) => report.reporter_id === id)?.contact_name || t('adThisAccount')
  const reportOf = (id) => reports.find((report) => report.id === id)

  const decide = async (accept) => {
    if (reply.trim().length < 3) {
      setAppealError(t('adReplyNeeded'))
      return
    }
    setAppealError('')
    try {
      await onDecide(openAppeal.id, accept, reply.trim())
      setReply('')
    } catch (error) {
      setAppealError(error.message)
    }
  }

  return <article class="standing-account" data-user={userId}>
    <div class="standing-account-head">
      <div>
        <strong>{person?.display_name || t('adUnnamedAccount')}</strong>
        <small>{person?.barangay ? `${person.barangay} · ` : ''}{t(violations.filter((v) => !v.revoked_at).length === 1 ? 'adViolationOne' : 'adViolationMany', { n: violations.filter((v) => !v.revoked_at).length })}</small>
      </div>
      {restriction && <span class={`standing-level is-${restriction.level}`}>{levels[restriction.level]}{restriction.level === 'reports_paused' && restriction.until ? ` · ${t('adUntil', { date: day(restriction.until, lang) })}` : ''}{restriction.manual ? ` · ${t('adByHand')}` : ''}</span>}
      {person?.phone && <a href={`tel:${person.phone}`}><Icon name="phone" size={13} /> {person.phone}</a>}
    </div>

    {openAppeal && <div class="standing-appeal">
      <p><b>{t('adAppealFrom', { date: day(openAppeal.created_at, lang) })}</b> {openAppeal.message}</p>
      <textarea rows="2" maxLength="500" aria-label={t('adAppealReply')} placeholder={t('adAppealReply')} value={reply} onInput={(event) => { setReply(event.currentTarget.value); setAppealError('') }} />
      <div>
        <button type="button" class="standing-action is-good" onClick={() => decide(true)}><Icon name="check" size={13} /> {t('adAppealAccept')}</button>
        <button type="button" class="standing-action is-warning" onClick={() => decide(false)}><Icon name="x" size={13} /> {t('adAppealDecline')}</button>
      </div>
      {appealError && <p class="admin-inline-error" role="alert">{appealError}</p>}
    </div>}

    {violations.length > 0 && <ul class="standing-violations">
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
    </ul>}

    <div class="standing-restrict">
      <label>{t('adRestriction')}
        <select value={level} onChange={(event) => setLevel(event.currentTarget.value)}>
          {LEVELS.map((item) => <option value={item} key={item}>{levels[item]}</option>)}
        </select>
      </label>
      {level === 'reports_paused' && <label>{t('adPauseUntil')}<input type="date" value={until} onInput={(event) => setUntil(event.currentTarget.value)} /></label>}
      <WithReason t={t} label={t('adApplyRestriction')} confirmLabel={t('adApplyRestrictionGo')} placeholder={t('adRestrictionPlaceholder')} onConfirm={(reason) => onRestrict(userId, level, level === 'reports_paused' && until ? new Date(`${until}T23:59:00+08:00`).toISOString() : null, reason)} />
    </div>

    {sharing.length > 0 && <p class="standing-shared"><Icon name="users" size={13} /> {t('adSamePhone', { names: sharing.map(nameOf).join(', ') })}</p>}

    {audit.length > 0 && <details class="standing-audit">
      <summary>{t('adAuditLog', { n: audit.length })}</summary>
      <ol>{audit.slice(0, 20).map((entry) => <li key={entry.id}><b>{actions[entry.action] ?? entry.action}</b> {entry.detail} <small>{timeAgo(entry.created_at, lang)}</small></li>)}</ol>
    </details>}
  </article>
}

export function StandingPanel({ standing, reports = [], loading, error, onRetry, onRevoke, onRestrict, onDecide, onSaveSettings, onGuestSos, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [settings, setSettings] = useState(null)
  const [settingsNote, setSettingsNote] = useState(null)
  if (standing === null) return <section class="admin-centers-panel standing-panel"><p class="admin-field-help">{t('adStandingUnavailable')}</p></section>
  const values = settings ?? standing?.settings ?? { warning_at: 1, pause_at: 2, pause_days: 7, review_at: 3 }
  const ids = standing ? [...new Set([
    ...standing.restrictions.map((row) => row.user_id),
    ...standing.violations.filter((row) => !row.revoked_at).map((row) => row.user_id),
    ...standing.appeals.filter((row) => row.status === 'open').map((row) => row.user_id),
  ])] : []
  const accounts = ids.map((userId) => ({
    userId,
    person: standing.people.find((item) => item.id === userId),
    restriction: standing.restrictions.find((row) => row.user_id === userId) ?? null,
    violations: standing.violations.filter((row) => row.user_id === userId),
    openAppeal: standing.appeals.find((row) => row.user_id === userId && row.status === 'open') ?? null,
    audit: standing.audit.filter((row) => row.user_id === userId),
  })).sort((a, b) => Number(Boolean(b.openAppeal)) - Number(Boolean(a.openAppeal)) || (SEVERITY[b.restriction?.level] ?? 0) - (SEVERITY[a.restriction?.level] ?? 0))

  const saveSettings = async (event) => {
    event.preventDefault()
    setSettingsNote(null)
    try {
      await onSaveSettings({ warningAt: Number(values.warning_at), pauseAt: Number(values.pause_at), pauseDays: Number(values.pause_days), reviewAt: Number(values.review_at) })
      setSettingsNote({ key: 'adSettingsSaved' })
      setSettings(null)
    } catch (saveError) {
      setSettingsNote({ text: saveError.message, isError: true })
    }
  }
  const field = (key) => <input type="number" min={key === 'pause_days' ? 1 : 1} max={key === 'pause_days' ? 90 : 20} value={values[key]} onInput={(event) => setSettings({ ...values, [key]: event.currentTarget.value })} />

  return <section class="admin-centers-panel standing-panel">
    <div class="queue-heading">
      <div><span class="ops-eyebrow">{t('adStandingEyebrow')}</span><h2>{t('adStandingTitle')}</h2></div>
    </div>
    <p class="admin-field-help">{t('adStandingIntro')}</p>
    <LoadError error={error} onRetry={onRetry} text={t} />
    {loading && !standing ? <p class="admin-field-help"><span class="btn-spinner" aria-hidden="true" /> {t('adStandingLoading')}</p> : <>
      <div class="standing-accounts">
        {accounts.map((account) => <AccountCard key={account.userId} account={account} standing={standing} reports={reports} onRevoke={onRevoke} onRestrict={onRestrict} onDecide={onDecide} lang={lang} />)}
        {accounts.length === 0 && <EmptyState icon="shield">{t('adStandingNone')}</EmptyState>}
      </div>
      <form class="standing-settings" onSubmit={saveSettings}>
        <h3>{t('adThresholds')}</h3>
        <label>{t('adWarningAt')}{field('warning_at')}</label>
        <label>{t('adPauseAt')}{field('pause_at')}</label>
        <label>{t('adPauseDays')}{field('pause_days')}</label>
        <label>{t('adReviewAt')}{field('review_at')}</label>
        <button type="submit" class="standing-action is-good">{t('adSaveThresholds')}</button>
        {settingsNote && <p class={settingsNote.isError ? 'admin-inline-error' : 'admin-field-help'} role="status">{settingsNote.key ? t(settingsNote.key) : settingsNote.text}</p>}
      </form>
      {typeof standing?.settings?.guest_sos_enabled === 'boolean' && <GuestSosSwitch enabled={standing.settings.guest_sos_enabled} onChange={onGuestSos} t={t} />}
    </>}
  </section>
}

// SOS without an account (guest mode): off until MDRRMO approves it and it has
// been tested in operation. Turning it on or off asks first and is logged.
function GuestSosSwitch({ enabled, onChange, t }) {
  const [note, setNote] = useState(null)
  const change = async () => {
    setNote(null)
    try {
      await onChange(!enabled)
    } catch (changeError) {
      setNote(changeError.message)
    }
  }
  return <section class="standing-settings guest-sos-switch" aria-labelledby="guest-sos-switch-title">
    <h3 id="guest-sos-switch-title">{t('adGuestSosTitle')}</h3>
    <p class={`guest-sos-state ${enabled ? 'is-on' : 'is-off'}`}><Icon name={enabled ? 'check' : 'x'} size={14} /> {t(enabled ? 'adGuestSosOn' : 'adGuestSosOff')}</p>
    <p class="admin-field-help">{t('adGuestSosHelp')}</p>
    <ConfirmAction class={`standing-action ${enabled ? 'is-warning' : 'is-good'}`} onConfirm={change} ask={{
      title: t(enabled ? 'adGuestSosOffAsk' : 'adGuestSosOnAsk'),
      message: t(enabled ? 'adGuestSosOffAskText' : 'adGuestSosOnAskText'),
      confirmLabel: t(enabled ? 'adGuestSosTurnOff' : 'adGuestSosTurnOn'),
      cancelLabel: t('cancel'),
      tone: enabled ? 'warning' : 'danger',
      icon: 'sos',
    }}>{t(enabled ? 'adGuestSosTurnOff' : 'adGuestSosTurnOn')}</ConfirmAction>
    {note && <p class="admin-inline-error" role="alert">{note}</p>}
  </section>
}
