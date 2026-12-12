import { useEffect, useState } from 'preact/hooks'
import { getMyStanding, submitAppeal } from '../lib/supabase.js'
import { nationalEmergency, rescueHotline } from '../lib/hotlines.js'
import { translate } from '../lib/i18n.js'
import { Icon } from '../lib/ui.jsx'

// A citizen's standing: confirmed false reports, what they mean, and an
// appeal. Warning and ordinary-report pauses still allow SOS; a suspended
// account blocks both reports and new SOS requests while emergency hotlines
// remain one tap away.
// Only a violation an admin confirmed is shown (nothing counts on its own).

const day = (value, lang) => new Date(value).toLocaleDateString(lang === 'tl' ? 'fil-PH' : 'en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric' })

// The restriction that limits the account right now (a warning does not).
export function activeRestriction(standing) {
  const restriction = standing?.restriction
  if (!restriction) return null
  if (restriction.level === 'reports_paused' && new Date(restriction.until) <= new Date()) return null
  return restriction
}

function statusText(restriction, t, lang) {
  if (!restriction) return { tone: 'good', title: t('standingGoodTitle') }
  if (restriction.level === 'warning') return { tone: 'warning', title: t('standingWarningTitle'), text: t('standingWarningText') }
  if (restriction.level === 'reports_paused') return { tone: 'paused', title: t('standingPausedTitle', { date: day(restriction.until, lang) }), text: t('standingPausedText') }
  if (restriction.level === 'review') return { tone: 'paused', title: t('standingReviewTitle'), text: t('standingReviewText') }
  return { tone: 'suspended', title: t('standingSuspendedTitle'), text: t('standingSuspendedText') }
}

export function AccountStanding({ lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [standing, setStanding] = useState(undefined)
  const [loadError, setLoadError] = useState('')
  const [message, setMessage] = useState('')
  const [violationId, setViolationId] = useState('')
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState(null)

  const load = () => getMyStanding().then((data) => { setStanding(data); setLoadError('') }).catch((error) => setLoadError(error.message))
  useEffect(() => { load() }, [])

  if (loadError) return <p class="form-error" role="alert">{loadError}</p>
  if (standing === undefined) return <p class="standing-loading"><span class="btn-spinner" aria-hidden="true" /> {t('standingLoading')}</p>
  if (standing === null) return <p class="standing-note">{t('standingUnavailable')}</p>

  const restriction = activeRestriction(standing) ?? (standing.restriction?.level === 'warning' ? standing.restriction : null)
  const status = statusText(restriction, t, lang)
  const active = standing.violations.filter((violation) => !violation.revoked_at)
  const openAppeal = standing.appeals.find((appeal) => appeal.status === 'open')
  const canAppeal = !openAppeal && (active.length > 0 || Boolean(standing.restriction))

  const send = async (event) => {
    event.preventDefault()
    const text = message.replace(/\s+/g, ' ').trim()
    if (text.length < 10) {
      setNote({ key: 'standingAppealTooShort', isError: true })
      return
    }
    setSending(true)
    setNote(null)
    try {
      await submitAppeal(text, violationId ? Number(violationId) : active[0]?.id ?? null)
      setMessage('')
      setNote({ key: 'standingAppealSent' })
      await load()
    } catch (error) {
      setNote({ text: error.message, isError: true })
    } finally {
      setSending(false)
    }
  }

  const isSuspended = restriction?.level === 'suspended'

  return <div class="standing">
    <section class={`standing-status is-${status.tone}`} aria-live="polite">
      <Icon name={status.tone === 'good' ? 'check' : isSuspended ? 'blocked' : 'alert'} size={18} />
      <div>
        <strong>{status.title}</strong>
        {status.text && <p>{status.text}</p>}
        {isSuspended && restriction?.reason && <p class="standing-reason-note">{t('sosSuspendedReason', { reason: restriction.reason })}</p>}
        {isSuspended
          ? <p class="standing-sos is-suspended"><Icon name="phone" size={14} /> {t('standingSosSuspended')} <a href={`tel:${rescueHotline.number}`}>{rescueHotline.display}</a> · <a href={`tel:${nationalEmergency.number}`}>{t('sosCall911')}</a></p>
          : <p class="standing-sos"><Icon name="sos" size={14} /> {t('standingSosAlways')} <a href={`tel:${rescueHotline.number}`}>{rescueHotline.display}</a></p>}
      </div>
    </section>

    {standing.violations.length > 0 && <section class="standing-group">
      <h3>{t('standingViolations')}</h3>
      <ol class="standing-list">
        {standing.violations.map((violation) => <li key={violation.id} class={violation.revoked_at ? 'is-revoked' : ''}>
          <strong>{day(violation.created_at, lang)}</strong>
          <span>{violation.reason}</span>
          {violation.revoked_at && <small>{t('standingRevoked', { reason: violation.revoke_reason ?? '' })}</small>}
        </li>)}
      </ol>
    </section>}

    {(openAppeal || canAppeal || standing.appeals.length > 0) && <section class="standing-group">
      <h3>{t('standingAppeal')}</h3>
      {openAppeal && <p class="standing-note standing-open-appeal"><Icon name="clock" size={14} /> {t('standingAppealOpen', { date: day(openAppeal.created_at, lang) })}</p>}
      {canAppeal && <form class="standing-appeal-form" onSubmit={send}>
        {active.length > 1 && <label>
          {t('standingAppealWhich')}
          <select value={violationId} onChange={(event) => setViolationId(event.currentTarget.value)}>
            {active.map((violation) => <option value={violation.id} key={violation.id}>{day(violation.created_at, lang)}: {violation.reason.slice(0, 60)}</option>)}
          </select>
        </label>}
        <label>
          {t('standingAppealLabel')}
          <textarea rows="3" maxLength="1000" value={message} placeholder={t('standingAppealPlaceholder')} onInput={(event) => { setMessage(event.currentTarget.value); setNote(null) }} />
        </label>
        <button type="submit" class="primary standing-appeal-send" disabled={sending}>
          {sending ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="send" size={16} />} {t('standingAppealSend')}
        </button>
      </form>}
      {note && <p class={`standing-appeal-status${note.isError ? ' is-error' : ''}`} role="status">{note.key ? t(note.key) : note.text}</p>}
      {standing.appeals.filter((appeal) => appeal.status !== 'open').map((appeal) => <p class={`standing-decided is-${appeal.status}`} key={appeal.id}>
        <b>{t(appeal.status === 'accepted' ? 'standingAppealAccepted' : 'standingAppealDeclined', { date: day(appeal.decided_at ?? appeal.created_at, lang) })}</b> {appeal.reply}
      </p>)}
    </section>}
  </div>
}

// A short line on the citizen's home while the account has a warning, paused
// reporting, or suspension. "Details" opens Account standing in Profile.
export function StandingBanner({ lang = 'en', standing: externalStanding = undefined, onOpen }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [loadedStanding, setLoadedStanding] = useState(null)
  useEffect(() => {
    if (externalStanding !== undefined) return
    getMyStanding().then(setLoadedStanding).catch(() => {})
  }, [externalStanding !== undefined])
  const standing = externalStanding !== undefined ? externalStanding : loadedStanding
  const restriction = activeRestriction(standing) ?? (standing?.restriction?.level === 'warning' ? standing.restriction : null)
  if (!restriction) return null
  const isSuspended = restriction.level === 'suspended'
  const text = restriction.level === 'warning' ? t('standingBannerWarning')
    : restriction.level === 'reports_paused' ? t('standingBannerPaused', { date: day(restriction.until, lang) })
      : isSuspended ? t('standingBannerSuspended')
        : t('standingBannerReview')
  return <div class={`standing-banner is-${restriction.level}`} role={isSuspended ? 'alert' : 'status'}>
    <Icon name={isSuspended ? 'blocked' : 'alert'} size={16} />
    <span>
      {text}{' '}
      {isSuspended
        ? <>{t('standingCallEmergency')} <a href={`tel:${rescueHotline.number}`}>{rescueHotline.display}</a></>
        : <b>{t('standingSosAlways')}</b>}
    </span>
    <button type="button" onClick={onOpen}>{t('standingDetails')}</button>
  </div>
}
