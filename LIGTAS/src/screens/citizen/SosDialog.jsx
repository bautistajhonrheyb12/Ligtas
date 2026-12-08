import { useEffect, useRef, useState } from 'preact/hooks'
import { addSosUpdate, findMyOpenSosSince, isNetworkError, saveCheckin, sendSosMessage, shareSosLocation, submitIncidentReport } from '../../lib/supabase.js'
import { GettingWorseButton } from '../../components/SosConversation.jsx'
import { nationalEmergency, rescueHotline } from '../../lib/hotlines.js'
import { inServiceArea } from '../../lib/santaMaria.js'
import { Icon, getCurrentPosition, timeAgo, useDialogFocus } from '../../lib/ui.jsx'

// The map's live location counts if it is this recent.
const LIVE_POSITION_MAX_AGE_MS = 2 * 60 * 1000
// Sending: "still sending" after this long, and "not confirmed yet" (with the
// hotline first) once no answer has come back for this long. The request
// itself is not cancelled: if the answer comes later, the SOS shows as sent.
const SEND_SLOW_MS = 8000
const SEND_WAIT_MS = 20000
// Before sending again, the server is asked for an SOS sent since the first
// try, allowing this much for the phone's clock being off.
const CLOCK_SLACK_MS = 2 * 60 * 1000

// SOS skips admin review and reaches rescuers immediately, so it asks for
// one deliberate confirmation and always offers a phone fallback. It is never
// held back waiting for GPS: Send works at once. Without a fix yet, the SOS
// goes out straight away and the position is added the moment it is found
// (the same live-location sharing that follows the person afterwards).
//
// One open SOS per person: while one is open (openSos), pressing SOS opens it
// instead of sending another. The person can add an update for rescuers,
// which also adds the phone's current position, or call. openStep is the step
// the SOS has reached (lib/sosTracking.js).
// The database's answers are in English; the ones people meet are translated.
const UPDATE_ERRORS = [[/closed/i, 'sosUpdateClosed'], [/wait a few seconds/i, 'sosUpdateTooSoon'], [/30 updates/i, 'sosUpdateTooMany']]

export function SosDialog({ t, lang = 'en', livePosition, openSos = null, openStep = null, onClose, onSent }) {
  const [requested, setRequested] = useState(null)
  const [requestFailure, setRequestFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [locationText, setLocationText] = useState('')
  const [note, setNote] = useState('')
  const [phase, setPhase] = useState(openSos ? 'active' : 'confirm')
  const [update, setUpdate] = useState('')
  const [updating, setUpdating] = useState(false)
  const [updateStatus, setUpdateStatus] = useState(null)
  const [error, setError] = useState('')
  // The SOS sent without a position, waiting for one to add.
  const [pendingSosId, setPendingSosId] = useState(null)
  const [locationAdded, setLocationAdded] = useState(false)
  const [gpsFailedAtSend, setGpsFailedAtSend] = useState(false)
  const isAddingLocation = useRef(false)

  // The map already follows the person, so a recent fix from it is ready at
  // once. A fresh fix is still requested, and the more accurate one is used.
  const live = livePosition && Date.now() - livePosition.at < LIVE_POSITION_MAX_AGE_MS ? livePosition : null
  const position = [requested, live].filter(Boolean).sort((a, b) => a.accuracy - b.accuracy)[0] ?? null
  const locationState = position ? 'ready' : requestFailure ? 'failed' : 'locating'

  useEffect(() => {
    let isMounted = true
    setRequestFailure('')
    getCurrentPosition()
      .then((coords) => { if (isMounted) setRequested(coords) })
      .catch((locationError) => { if (isMounted) setRequestFailure(locationError.message) })
    return () => { isMounted = false }
  }, [attempt])

  useEffect(() => {
    const closeOnEscape = (event) => { if (event.key === 'Escape' && phase !== 'sending') onClose() }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [phase])

  // A fix found after an SOS went out without one is added to it straight away.
  useEffect(() => {
    if (!pendingSosId || !position || locationAdded || isAddingLocation.current) return
    if (!inServiceArea(position.latitude, position.longitude)) return
    isAddingLocation.current = true
    shareSosLocation({ sosId: pendingSosId, latitude: position.latitude, longitude: position.longitude, accuracy: position.accuracy })
      .then((saved) => { if (saved) setLocationAdded(true) })
      .catch(() => {})
      .finally(() => { isAddingLocation.current = false })
  }, [pendingSosId, position, locationAdded])

  // Each press of Send is one attempt; an answer to an older attempt that comes
  // in late still counts (the SOS did arrive), but only once.
  const attemptRef = useRef(0)
  const firstTryAtRef = useRef(null)
  const sentRef = useRef(false)
  const [isSlow, setIsSlow] = useState(false)

  // The server has the SOS (its id): only now is it shown as sent.
  const markSent = (sosId, hadPosition) => {
    if (sentRef.current) return
    sentRef.current = true
    saveCheckin({ status: 'Need help', note: note.trim() || null, latitude: position?.latitude ?? null, longitude: position?.longitude ?? null }).catch(() => {})
    if (!hadPosition && sosId) {
      setPendingSosId(sosId)
      setGpsFailedAtSend(locationState === 'failed')
      // One more try in the background; a fix found is added to the SOS.
      if (locationState === 'failed') setAttempt((count) => count + 1)
    }
    setPhase('sent')
    onSent()
  }

  const send = async (event) => {
    event?.preventDefault()
    if (sentRef.current) return
    if (!navigator.onLine) {
      setPhase('offline')
      return
    }
    const attemptNumber = attemptRef.current + 1
    attemptRef.current = attemptNumber
    if (!firstTryAtRef.current) firstTryAtRef.current = Date.now()
    setPhase('sending')
    setError('')
    setIsSlow(false)
    const slowTimer = setTimeout(() => { if (attemptRef.current === attemptNumber) setIsSlow(true) }, SEND_SLOW_MS)
    const waitTimer = setTimeout(() => {
      if (attemptRef.current === attemptNumber && !sentRef.current) setPhase((current) => (current === 'sending' ? 'unconfirmed' : current))
    }, SEND_WAIT_MS)
    const stopTimers = () => { clearTimeout(slowTimer); clearTimeout(waitTimer) }
    // A try with no answer may still have reached the server: ask before
    // sending again, so rescuers never get the same SOS twice.
    if (attemptNumber > 1) {
      try {
        const earlier = await findMyOpenSosSince(new Date(firstTryAtRef.current - CLOCK_SLACK_MS).toISOString())
        if (earlier) {
          stopTimers()
          markSent(earlier.id, earlier.latitude != null)
          return
        }
      } catch {
        // Could not ask: sending again is safer than not sending. The
        // database marks a repeat from the same person for rescuers.
      }
    }
    // What rescuers read when there is no position yet (staff screens are in English).
    const noPositionText = locationText.trim()
      || (locationState === 'failed' ? 'Location unknown: GPS unavailable. Call the person.' : 'Location not known yet: GPS still searching, added automatically.')
    const hadPosition = Boolean(position)
    try {
      const sosId = await submitIncidentReport({
        reportType: 'SOS',
        location: position ? `GPS ${position.latitude.toFixed(5)}, ${position.longitude.toFixed(5)}` : noPositionText,
        notes: note.trim() || 'SOS: needs immediate help.',
        latitude: position?.latitude ?? null,
        longitude: position?.longitude ?? null,
        locationSource: position ? 'gps' : null,
        locationAccuracy: position?.accuracy ?? null,
        priority: 'Critical',
      })
      stopTimers()
      markSent(sosId, hadPosition)
    } catch (sendError) {
      stopTimers()
      // A newer attempt is under way (or the SOS already counts as sent).
      if (attemptRef.current !== attemptNumber || sentRef.current) return
      if (isNetworkError(sendError)) {
        setPhase(navigator.onLine ? 'unconfirmed' : 'offline')
        return
      }
      setError(sendError instanceof Error ? sendError.message : t('sosFailed'))
      setPhase('confirm')
    }
  }

  const sendUpdate = async (event) => {
    event.preventDefault()
    const text = update.replace(/\s+/g, ' ').trim()
    if (text.length < 2) {
      setUpdateStatus({ key: 'sosUpdateFirst', isError: true })
      return
    }
    if (!navigator.onLine) {
      setUpdateStatus({ key: 'sosUpdateOffline', isError: true })
      return
    }
    setUpdating(true)
    setUpdateStatus(null)
    try {
      await addSosUpdate(openSos.id, text)
      setUpdate('')
      setUpdateStatus({ key: 'sosUpdateSent' })
      if (position && inServiceArea(position.latitude, position.longitude)) {
        shareSosLocation({ sosId: openSos.id, latitude: position.latitude, longitude: position.longitude, accuracy: position.accuracy }).catch(() => {})
      }
    } catch (updateError) {
      const known = UPDATE_ERRORS.find(([pattern]) => pattern.test(updateError?.message ?? ''))
      setUpdateStatus(isNetworkError(updateError) ? { key: 'sosUpdateOffline', isError: true } : known ? { key: known[1], isError: true } : { text: updateError.message, isError: true })
    } finally {
      setUpdating(false)
    }
  }

  const needsLocationText = locationState === 'failed'
  // Outside the area LIGTAS serves (with the database's slack for GPS error):
  // the SOS still goes out, and the person is told and given 911 as well.
  const isOutside = Boolean(position) && !inServiceArea(position.latitude, position.longitude)
  const outsideNote = isOutside && <p class="sos-outside" role="note">
    <Icon name="alert" size={16} /><span>{t('sosOutside')} <a href={`tel:${nationalEmergency.number}`}><Icon name="phone" size={14} /> {t('sosCall911')}</a></span>
  </p>

  const dialogRef = useRef(null)
  useDialogFocus(dialogRef)
  // The form (and the Send button that had focus) is replaced by the result:
  // focus moves to the result so a screen reader reads it out at once.
  const resultRef = useRef(null)
  useEffect(() => { if (phase === 'sent' || phase === 'offline' || phase === 'unconfirmed') resultRef.current?.focus({ preventScroll: true }) }, [phase])
  return <div class="alert-modal-backdrop sos-backdrop" onClick={(event) => {
    if (event.target === event.currentTarget && phase !== 'sending') onClose()
  }}>
    <section ref={dialogRef} class="alert-modal sos-dialog" role="alertdialog" aria-modal="true" aria-labelledby="sos-title" aria-describedby="sos-text">
      <div class={`sos-badge${phase === 'sent' ? ' is-sent' : ''}`} aria-hidden="true"><Icon name={phase === 'sent' ? 'check' : 'sos'} size={34} /></div>
      {phase === 'active' && <form class="sos-active" onSubmit={sendUpdate}>
        <h2 id="sos-title">{t('sosActiveTitle')}</h2>
        <p id="sos-text">{t('sosActiveText', { time: timeAgo(openSos.created_at, lang).toLowerCase() })}</p>
        {openStep && <p class="sos-active-step"><Icon name="clock" size={15} /> {t('sosActiveStep', { step: t('sosSteps')[openStep] })}</p>}
        <GettingWorseButton onSend={(kind, body) => sendSosMessage(openSos.id, kind, body)} lang={lang} />
        <label class="sos-note">
          {t('sosUpdateLabel')}
          <textarea class="sos-update-input" rows="2" maxLength="300" value={update} onInput={(event) => { setUpdate(event.currentTarget.value); setUpdateStatus(null) }} placeholder={t('sosUpdatePlaceholder')} />
        </label>
        <p class={`sos-update-status${updateStatus?.isError ? ' is-error' : ''}`} role="status">{updateStatus ? (updateStatus.key ? t(updateStatus.key) : updateStatus.text) : ''}</p>
        <div class="sos-actions">
          <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
          <button type="submit" class="sos-update-send" disabled={updating}>
            {updating ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="send" size={17} />}
            {t('sosUpdateSend')}
          </button>
        </div>
        <button type="button" class="sos-cancel sos-active-close" onClick={onClose}>{t('close')}</button>
      </form>}
      {(phase === 'confirm' || phase === 'sending') && <form onSubmit={send}>
        <h2 id="sos-title">{t('sosConfirmTitle')}</h2>
        <p id="sos-text">{t('sosConfirmText')}</p>
        {outsideNote}
        <div class={`sos-location sos-location--${locationState}`}>
          <Icon name={locationState === 'ready' ? 'check' : 'locate'} size={16} />
          {locationState === 'locating' && t('sosGettingLocation')}
          {locationState === 'ready' && t('sosLocationReady', { accuracy: Math.round(position.accuracy) })}
          {needsLocationText && t('sosLocationFailed')}
        </div>
        {needsLocationText && <div class="sos-location-reason">
          <p>{requestFailure}</p>
          <div>
            <button type="button" onClick={() => setAttempt((count) => count + 1)}><Icon name="refresh" size={13} /> {t('sosLocationRetry')}</button>
            <a href={`tel:${rescueHotline.number}`}><Icon name="phone" size={13} /> {rescueHotline.display}</a>
          </div>
        </div>}
        {needsLocationText && <input class="sos-input" maxLength="160" value={locationText} onInput={(event) => setLocationText(event.currentTarget.value)} placeholder={t('sosLocationPlaceholder')} aria-label={t('locationLabel')} />}
        <label class="sos-note">
          {t('sosNoteLabel')}
          <textarea rows="2" maxLength="500" value={note} onInput={(event) => setNote(event.currentTarget.value)} placeholder={t('sosNotePlaceholder')} />
        </label>
        {error && <p class="form-error sos-send-error" role="alert" key={error}>{error} <a href={`tel:${rescueHotline.number}`}><Icon name="phone" size={13} /> {rescueHotline.display}</a></p>}
        {phase === 'sending' && isSlow && <p class="sos-send-slow" role="status"><Icon name="wifiOff" size={14} /> {t('sosSendingSlow')}</p>}
        <div class="sos-actions">
          <button type="button" class="sos-cancel" onClick={onClose} disabled={phase === 'sending'}>{t('cancel')}</button>
          <button type="submit" class="sos-send" disabled={phase === 'sending'}>
            {phase === 'sending' && <span class="btn-spinner" aria-hidden="true" />}
            {phase === 'sending' ? t('sosSending') : t('sosConfirmSend')}
          </button>
        </div>
      </form>}
      {phase === 'sent' && <div class="sos-result" ref={resultRef} tabIndex="-1">
        <h2 id="sos-title">{t('sosButton')}</h2>
        <p id="sos-text">{pendingSosId && !locationAdded ? t(gpsFailedAtSend ? 'sosSentNoLocation' : 'sosSentFindingLocation') : t('sosSent')}</p>
        {locationAdded && <p class="sos-location-added" role="status"><Icon name="check" size={15} /> {t('sosLocationAdded')}</p>}
        {outsideNote}
        <p class="sos-live-note"><Icon name="locate" size={15} /> {t('sosLiveNote')}</p>
        <div class="sos-actions">
          <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
          <button type="button" class="sos-cancel" onClick={onClose}>{t('close')}</button>
        </div>
      </div>}
      {phase === 'offline' && <div class="sos-result" ref={resultRef} tabIndex="-1">
        <h2 id="sos-title">{t('sosTitle')}</h2>
        <p id="sos-text" class="sos-offline">{t('sosOffline')}</p>
        <div class="sos-actions">
          <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
          <button type="button" class="sos-cancel" onClick={onClose}>{t('close')}</button>
        </div>
        <button type="button" class="sos-retry" onClick={send}><Icon name="refresh" size={15} /> {t('sosTryAgain')}</button>
      </div>}
      {/* No answer from the server: the SOS may or may not have arrived. It is
          never shown as sent until the server has it; trying again checks
          first, so it is never sent twice. */}
      {phase === 'unconfirmed' && <div class="sos-result sos-unconfirmed" ref={resultRef} tabIndex="-1">
        <h2 id="sos-title">{t('sosUnconfirmedTitle')}</h2>
        <p id="sos-text" class="sos-offline">{t('sosUnconfirmedText')}</p>
        <div class="sos-actions">
          <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
          <button type="button" class="sos-cancel" onClick={onClose}>{t('close')}</button>
        </div>
        <button type="button" class="sos-retry" onClick={send}><Icon name="refresh" size={15} /> {t('sosCheckAndRetry')}</button>
      </div>}
    </section>
  </div>
}
