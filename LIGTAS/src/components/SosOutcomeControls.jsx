import { useEffect, useRef, useState } from 'preact/hooks'
import { translate } from '../lib/i18n.js'
import { getSosOutcomeRequest, onRealtimeRecovered, requestSosOutcome, reviewSosOutcome, subscribeToTable } from '../lib/supabase.js'
import { Icon, timeAgo } from '../lib/ui.jsx'

const OUTCOME_EVENTS = new Set(['SOS cancellation requested', 'Third-party safety reported', 'SOS request reviewed'])

export function SosOutcomeControls({ report, lang = 'en', viewer = 'reporter', onChanged }) {
  const t = (key) => translate(lang, key)
  const eager = viewer !== 'admin'
  const [expanded, setExpanded] = useState(false)
  const [request, setRequest] = useState(undefined)
  const [action, setAction] = useState(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const loadEnabled = eager || expanded
  const isReporter = viewer === 'reporter'
  const isOpen = report.status === 'Verified' || report.status === 'Pending'

  useEffect(() => {
    if (!loadEnabled) return undefined
    let active = true
    let generation = 0
    const load = () => {
      const next = ++generation
      getSosOutcomeRequest(report.id)
        .then((data) => {
          if (active && generation === next && !inFlight.current) {
            setRequest(data)
            setError('')
          }
        })
        .catch(() => { if (active && generation === next && !inFlight.current) setError(t('sosOutcomeUnavailable')) })
    }
    load()
    const unsubscribe = subscribeToTable('report_events', (change) => {
      if (change.new?.report_id === report.id && OUTCOME_EVENTS.has(change.new.action)) load()
    })
    const stopRecovered = onRealtimeRecovered(load)
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) load()
    }, 30000)
    return () => { active = false; unsubscribe(); stopRecovered(); clearInterval(timer) }
  }, [report.id, loadEnabled])

  const submit = async () => {
    if (inFlight.current || !action || text.trim().length < 3) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      const result = isReporter
        ? await requestSosOutcome(report.id, action, text)
        : await reviewSosOutcome(report.id, request.id, action === 'accept', text)
      setRequest(result)
      setAction(null)
      setText('')
      onChanged?.(result)
    } catch (failure) {
      setError(failure?.message || t('sosOutcomeUnavailable'))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const pending = request?.decision === 'pending'
  const requestLabel = t(request?.kind === 'person_safe' ? 'sosOutcomeSafety' : 'sosOutcomeCancel')
  const body = <div class="sos-outcome-controls">
    {request && (isOpen || !pending) && <p class="sos-update-status" role="status">
      <b>{requestLabel}</b> · {t(pending ? 'sosOutcomePending' : request.decision === 'accepted' ? 'sosOutcomeAccepted' : 'sosOutcomeDeclined')} · {timeAgo(request.requested_at, lang)}
    </p>}
    {request && !isReporter && <p class="sos-track-note">{request.reason}</p>}
    {isOpen && !action && (isReporter ? request !== undefined && !pending && <div class="sos-track-actions">
      <button type="button" class="sos-track-update" onClick={() => setAction('cancel')}><Icon name="x" size={15} /> {t('sosOutcomeCancel')}</button>
      {report.request_mode === 'other' && <button type="button" class="sos-track-update" onClick={() => setAction('person_safe')}><Icon name="shield" size={15} /> {t('sosOutcomeSafety')}</button>}
    </div> : pending && <div class="sos-track-actions">
      <button type="button" class="sos-track-update" onClick={() => setAction('accept')}><Icon name="check" size={15} /> {t(request.kind === 'person_safe' ? 'sosOutcomeVerifySafe' : 'sosOutcomeApproveCancel')}</button>
      <button type="button" class="sos-track-update" onClick={() => setAction('decline')}>{t('sosOutcomeKeepOpen')}</button>
    </div>)}
    {action && <>
      <label class="sos-note">{t(isReporter ? 'sosOutcomeReason' : 'sosOutcomeReviewNote')}
        <textarea class="sos-update-input" rows="2" maxLength="300" value={text} onInput={(event) => setText(event.currentTarget.value)} disabled={busy} />
      </label>
      {isReporter && <p class="section-hint">{t('sosOutcomeStaysOpen')}</p>}
      <div class="sos-track-actions">
        <button type="button" class="sos-track-update" onClick={() => { setAction(null); setText('') }} disabled={busy}>{t('cancel')}</button>
        <button type="button" class="sos-update-send" onClick={submit} disabled={busy || text.trim().length < 3}>
          {busy ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="send" size={15} />}
          {t(isReporter ? 'sosOutcomeSubmit' : 'sosOutcomeRecordReview')}
        </button>
      </div>
    </>}
    {error && <p class="sos-update-status is-error" role="alert">{error}</p>}
    {!eager && request === undefined && !error && <p class="section-hint" role="status">{t('sosOutcomeLoading')}</p>}
    {!eager && request === null && <p class="section-hint">{t('sosOutcomeNone')}</p>}
  </div>

  return eager ? body : <details class="sos-track-progress" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>{t('sosOutcomeHeading')}</summary>
    {expanded && body}
  </details>
}
