import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { addSosUpdate, isNetworkError, sendSosMessage, shareSosLocation, submitCitizenSos } from '../../lib/supabase.js'
import { GettingWorseButton } from '../../components/SosConversation.jsx'
import { SosOutcomeControls } from '../../components/SosOutcomeControls.jsx'
import { SosPlaceCorrection } from '../../components/SosPlaceCorrection.jsx'
import { PinPicker } from '../../components/PinPicker.jsx'
import { isRoughFix } from '../../lib/map.js'
import { nationalEmergency, rescueHotline } from '../../lib/hotlines.js'
import { inServiceArea } from '../../lib/santaMaria.js'
import { queueReport, reportRetryable } from '../../lib/offlineQueue.js'
import { Icon, getCurrentPosition, timeAgo, useDialogFocus } from '../../lib/ui.jsx'

// The map's live location counts if it is this recent.
const LIVE_POSITION_MAX_AGE_MS = 2 * 60 * 1000
// Sending: "still sending" after this long, and "not confirmed yet" (with the
// hotline first) once no answer has come back for this long. The request
// itself is not cancelled: if the answer comes later, the SOS shows as sent.
const SEND_SLOW_MS = 8000
const SEND_WAIT_MS = 20000

// SOS normally reaches rescuers immediately, so it asks for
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
// The database's refusals for an SOS for someone else, translated.
const OTHER_ERRORS = [[/outside Santa Maria/i, 'sosOtherOutside'], [/3 open SOS for other people/i, 'sosOtherTooMany'], [/mark where they are/i, 'sosOtherWhereNeeded']]

export function SosDialog({ t, lang = 'en', livePosition, openSos = null, openStep = null, ownerId = null, isGuest = false, isSuspended = false, suspensionReason = null, onOpenStanding = null, onSuspended = null, onClose, onSent, onSaved }) {
  const [requested, setRequested] = useState(null)
  const [requestFailure, setRequestFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [locationText, setLocationText] = useState('')
  const [note, setNote] = useState('')
  const [phase, setPhase] = useState(openSos ? 'active' : isSuspended ? 'suspended' : 'confirm')
  const [victimContactOmitted, setVictimContactOmitted] = useState(false)
  const [activeId, setActiveId] = useState(openSos?.id ?? null)
  const activeSos = openSos?.id === activeId ? openSos : null
  const view = phase === 'active' && !activeSos ? 'closed'
    : isSuspended && ['confirm', 'sending', 'offline', 'unconfirmed', 'failed', 'queued'].includes(phase) ? 'suspended'
      : phase
  const [update, setUpdate] = useState('')
  const [updating, setUpdating] = useState(false)
  const [updateStatus, setUpdateStatus] = useState(null)
  const [error, setError] = useState('')
  // The SOS sent without a position, waiting for one to add.
  const [pendingSosId, setPendingSosId] = useState(null)
  const [locationAdded, setLocationAdded] = useState(false)
  const [gpsFailedAtSend, setGpsFailedAtSend] = useState(false)
  const isAddingLocation = useRef(false)
  // Who needs help: 'self' (the fast flow, as before) or 'other' (someone
  // else, at the place the person marks; never this phone's GPS).
  const [mode, setMode] = useState('self')
  const [sentMode, setSentMode] = useState('self')
  // A place marked on the map: the person's own when GPS failed or is rough,
  // or where the other person is.
  const [ownPin, setOwnPin] = useState(null)
  const [otherPin, setOtherPin] = useState(null)
  const [isPinning, setIsPinning] = useState(false)
  const [pinOutside, setPinOutside] = useState(false)
  const [victimName, setVictimName] = useState('')
  const [victimPhone, setVictimPhone] = useState('')
  const [people, setPeople] = useState(1)
  const isOther = mode === 'other'

  // The map already follows the person, so a recent fix from it is ready at
  // once. A fresh fix is still requested, and the more accurate one is used.
  const live = livePosition && Date.now() - livePosition.at < LIVE_POSITION_MAX_AGE_MS ? livePosition : null
  const position = [requested, live].filter(Boolean).sort((a, b) => a.accuracy - b.accuracy)[0] ?? null
  const locationState = position ? 'ready' : requestFailure ? 'failed' : 'locating'
  // The place sent with the person's own SOS: their pin, else the GPS fix.
  const ownPlace = ownPin ? { ...ownPin, source: 'pin' } : position ? { ...position, source: 'gps' } : null
  // Kept the same object between renders, so typing does not move the map.
  const ownPickerPosition = useMemo(() => ownPin ?? (position ? { ...position, source: 'gps' } : null), [ownPin, position])

  useEffect(() => {
    let isMounted = true
    setRequestFailure('')
    getCurrentPosition()
      .then((coords) => { if (isMounted) setRequested(coords) })
      .catch((locationError) => { if (isMounted) setRequestFailure(locationError.message) })
    return () => { isMounted = false }
  }, [attempt])

  // The person's reports may still be loading when the form opens (from the
  // emergency shortcut, or SOS tapped at once): an open SOS found meanwhile
  // turns the form into that SOS, so a second one is not sent by mistake.
  useEffect(() => {
    if (openSos && openSos.request_mode !== 'other' && phase === 'confirm' && mode === 'self' && !sentRef.current) {
      setActiveId(openSos.id)
      setPhase('active')
    }
  }, [openSos?.id])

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

  const attemptRef = useRef(0)
  const sendingRef = useRef(false)
  const submissionRef = useRef(null)
  const sentRef = useRef(false)
  const [isSlow, setIsSlow] = useState(false)

  const markSent = (result) => {
    if (sentRef.current) return
    sentRef.current = true
    setSentMode(result.mode)
    if (result.status === 'Paused') {
      setPhase('paused')
    } else if (!['Pending', 'Verified'].includes(result.status)) {
      setPhase('closed')
    } else {
      setPhase('sent')
    }
    if (result.mode === 'self' && result.status === 'Verified' && !result.has_position) {
      setPendingSosId(result.id)
      setGpsFailedAtSend(locationState === 'failed')
      // One more try in the background; a fix found is added to the SOS.
      if (locationState === 'failed') setAttempt((count) => count + 1)
    }
    onSent(result, submissionRef.current?.requestKey)
  }

  const send = async (event) => {
    event?.preventDefault()
    if (sentRef.current || sendingRef.current) return
    if (isSuspended) {
      submissionRef.current = null
      setPhase('suspended')
      return
    }
    const sendMode = mode
    const landmark = locationText.replace(/\s+/g, ' ').trim()
    // For someone else, where they are is needed: a pin or a description.
    if (sendMode === 'other') {
      if (!otherPin && landmark.length < 3) {
        setError(t('sosOtherWhereNeeded'))
        return
      }
      if (victimPhone.trim() && victimPhone.replace(/\D/g, '').length < 7) {
        setError(t('sosOtherPhoneInvalid'))
        return
      }
    }
    const buildSubmission = () => {
      const place = sendMode === 'other' ? (otherPin ? { ...otherPin, source: 'pin' } : null) : ownPlace
      const coordinates = place && `${place.source === 'pin' ? 'Pin' : 'GPS'} ${place.latitude.toFixed(5)}, ${place.longitude.toFixed(5)}`
      // What rescuers read when there is no position yet (staff screens are in English).
      const noPositionText = landmark
        || (locationState === 'failed' ? 'Location unknown: GPS unavailable. Call the person.' : 'Location not known yet: GPS still searching, added automatically.')
      const location = !place ? noPositionText.slice(0, 160)
        : place.source === 'pin' && landmark ? `${coordinates} · ${landmark}`.slice(0, 160) : coordinates
      return {
        reportType: 'SOS',
        requestKey: crypto.randomUUID(),
        requestMode: sendMode,
        location,
        notes: note.trim() || (sendMode === 'other' ? 'SOS for someone else: needs immediate help.' : 'SOS: needs immediate help.'),
        latitude: place?.latitude ?? null,
        longitude: place?.longitude ?? null,
        locationSource: place?.source ?? null,
        locationAccuracy: place?.source === 'gps' ? place.accuracy : null,
        ...(sendMode === 'other' && {
          victimName: victimName.replace(/\s+/g, ' ').trim() || null,
          victimPhone: victimPhone.trim() || null,
          peopleAffected: people,
        }),
      }
    }
    if (!navigator.onLine) {
      setPhase(attemptRef.current ? 'unconfirmed' : 'offline')
      return
    }
    if (!submissionRef.current) submissionRef.current = buildSubmission()

    const attemptNumber = ++attemptRef.current
    sendingRef.current = true
    setPhase('sending')
    setError('')
    setIsSlow(false)
    const slowTimer = setTimeout(() => { if (attemptRef.current === attemptNumber) setIsSlow(true) }, SEND_SLOW_MS)
    const waitTimer = setTimeout(() => {
      if (attemptRef.current !== attemptNumber || sentRef.current) return
      sendingRef.current = false
      setPhase('unconfirmed')
    }, SEND_WAIT_MS)
    try {
      markSent(await submitCitizenSos(submissionRef.current, ownerId))
    } catch (sendError) {
      if (attemptRef.current !== attemptNumber || sentRef.current) return
      if (isNetworkError(sendError) || sendError.status === 408 || sendError.status >= 500) {
        setPhase('unconfirmed')
        return
      }
      const message = sendError instanceof Error ? sendError.message : ''
      if (/account is suspended/i.test(message)) {
        submissionRef.current = null
        setError('')
        setPhase('suspended')
        onSuspended?.()
        return
      }
      const known = sendMode === 'other' && OTHER_ERRORS.find(([pattern]) => pattern.test(message))
      setError(known ? t(known[1]) : message || t('sosFailed'))
      if (reportRetryable(sendError)) setPhase('failed')
      else {
        submissionRef.current = null
        setPhase('confirm')
      }
    } finally {
      clearTimeout(slowTimer)
      clearTimeout(waitTimer)
      if (attemptRef.current === attemptNumber) sendingRef.current = false
    }
  }

  const saveForLater = () => {
    if (sentRef.current) return
    const sendMode = mode
    const landmark = locationText.replace(/\s+/g, ' ').trim()
    const currentPlace = sendMode === 'other' ? (otherPin ? { ...otherPin, source: 'pin' } : null) : ownPlace
    const coordinates = currentPlace && `${currentPlace.source === 'pin' ? 'Pin' : 'GPS'} ${currentPlace.latitude.toFixed(5)}, ${currentPlace.longitude.toFixed(5)}`
    const noPositionText = landmark
      || (locationState === 'failed' ? 'Location unknown: GPS unavailable. Call the person.' : 'Location not known yet: GPS still searching, added automatically.')
    const currentLocation = !currentPlace ? noPositionText.slice(0, 160)
      : currentPlace.source === 'pin' && landmark ? `${coordinates} · ${landmark}`.slice(0, 160) : coordinates
    const payload = submissionRef.current ?? {
      reportType: 'SOS',
      requestKey: crypto.randomUUID(),
      requestMode: sendMode,
      location: currentLocation,
      notes: note.trim() || (sendMode === 'other' ? 'SOS for someone else: needs immediate help.' : 'SOS: needs immediate help.'),
      latitude: currentPlace?.latitude ?? null,
      longitude: currentPlace?.longitude ?? null,
      locationSource: currentPlace?.source ?? null,
      locationAccuracy: currentPlace?.source === 'gps' ? currentPlace.accuracy : null,
      ...(sendMode === 'other' && {
        victimName: victimName.replace(/\s+/g, ' ').trim() || null,
        victimPhone: victimPhone.trim() || null,
        peopleAffected: people,
      }),
    }
    try {
      queueReport(payload, ownerId)
      setError('')
      setVictimContactOmitted(Boolean(payload.victimName || payload.victimPhone))
      setPhase('queued')
      onSaved?.()
    } catch {
      setError(t('queueStorageFailed'))
    }
  }

  const sendUpdate = async (event) => {
    event.preventDefault()
    if (!activeSos || updating) return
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
      await addSosUpdate(activeSos.id, text)
      setUpdate('')
      setUpdateStatus({ key: 'sosUpdateSent' })
      // Only the person's own SOS follows this phone.
      if (activeSos.request_mode !== 'other' && position && inServiceArea(position.latitude, position.longitude)) {
        shareSosLocation({ sosId: activeSos.id, latitude: position.latitude, longitude: position.longitude, accuracy: position.accuracy }).catch(() => {})
      }
    } catch (updateError) {
      const known = UPDATE_ERRORS.find(([pattern]) => pattern.test(updateError?.message ?? ''))
      setUpdateStatus(isNetworkError(updateError) ? { key: 'sosUpdateOffline', isError: true } : known ? { key: known[1], isError: true } : { text: updateError.message, isError: true })
    } finally {
      setUpdating(false)
    }
  }

  const needsLocationText = locationState === 'failed' && !ownPin
  // A pin is offered when GPS failed or is too rough to find the person by.
  const canPinOwn = locationState === 'failed' || Boolean(ownPin) || (Boolean(position) && isRoughFix(position.accuracy))
  // Outside the area LIGTAS serves (with the database's slack for GPS error):
  // the SOS still goes out, and the person is told and given 911 as well.
  const isOutside = !isOther && !ownPin && Boolean(position) && !inServiceArea(position.latitude, position.longitude)
  const chooseMode = (next) => {
    // While their own SOS is open, "I need help" goes back to it.
    if (next === 'self' && openSos && openSos.request_mode !== 'other') {
      setActiveId(openSos.id)
      setPhase('active')
      return
    }
    setMode(next)
    setError('')
    setPinOutside(false)
    setIsPinning(next === 'other' && !otherPin)
  }
  const pinMap = (pin, setPin, hint) => isPinning && <div class="guest-pin-map sos-pin-map">
    <PinPicker t={t} position={pin} onChange={(next) => { setPin(next); setPinOutside(false); setError('') }} onOutside={() => setPinOutside(true)} />
    <p class={`section-hint${pinOutside ? ' is-error' : ''}`} role={pinOutside ? 'alert' : undefined}>
      {pinOutside ? isOther ? <>{t('sosOtherOutside')} <a href={`tel:${nationalEmergency.number}`}><Icon name="phone" size={13} /> {t('sosCall911')}</a></> : t('guestPinOutside') : t(hint)}
    </p>
  </div>
  const outsideNote = isOutside && <p class="sos-outside" role="note">
    <Icon name="alert" size={16} /><span>{t('sosOutside')} <a href={`tel:${nationalEmergency.number}`}><Icon name="phone" size={14} /> {t('sosCall911')}</a></span>
  </p>

  const dialogRef = useRef(null)
  useDialogFocus(dialogRef)
  // The form (and the Send button that had focus) is replaced by the result:
  // focus moves to the result so a screen reader reads it out at once.
  const resultRef = useRef(null)
  useEffect(() => { resultRef.current?.focus({ preventScroll: true }) }, [view])
  return <div class="alert-modal-backdrop sos-backdrop" onClick={(event) => {
    if (event.target === event.currentTarget && phase !== 'sending') onClose()
  }}>
    <section ref={dialogRef} class={`alert-modal sos-dialog${isOther && phase !== 'sent' ? ' is-other' : ''}`} role="alertdialog" aria-modal="true" aria-labelledby="sos-title" aria-describedby="sos-text">
      <div class={`sos-badge${phase === 'sent' ? ' is-sent' : view === 'suspended' ? ' is-suspended' : ''}`} aria-hidden="true"><Icon name={phase === 'sent' ? 'check' : view === 'suspended' ? 'blocked' : 'sos'} size={34} /></div>
      {view === 'suspended' && <div class="sos-result sos-suspended" ref={resultRef} tabIndex="-1">
        <h2 id="sos-title">{t('sosSuspendedTitle')}</h2>
        <p id="sos-text">{t('sosSuspendedText')}</p>
        {suspensionReason && <p class="sos-suspended-reason">{t('sosSuspendedReason', { reason: suspensionReason })}</p>}
        <p class="sos-offline">{t('sosSuspendedEmergency')}</p>
        <div class="guest-call-row">
          <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
          <a class="guest-call-911" href={`tel:${nationalEmergency.number}`}><Icon name="phone" size={16} /> {t('sosCall911')}</a>
        </div>
        <div class="sos-actions">
          {onOpenStanding && <button type="button" class="sos-retry" onClick={onOpenStanding}><Icon name="shield" size={15} /> {t('sosSuspendedAppeal')}</button>}
          <button type="button" class="sos-cancel" onClick={onClose}>{t('close')}</button>
        </div>
      </div>}
      {view === 'active' && <form class="sos-active" onSubmit={sendUpdate}>
        <h2 id="sos-title">{t('sosActiveTitle')}</h2>
        {activeSos.request_mode === 'other' && <p class="sos-other-note"><Icon name="users" size={15} /> {t('sosTrackOther')}{activeSos.victim_name ? `: ${activeSos.victim_name}` : ''}</p>}
        <p id="sos-text">{t('sosActiveText', { time: timeAgo(activeSos.created_at, lang).toLowerCase() })}</p>
        {openStep && <p class="sos-active-step"><Icon name="clock" size={15} /> {t('sosActiveStep', { step: t('sosSteps')[openStep] })}</p>}
        <GettingWorseButton onSend={(kind, body) => sendSosMessage(activeSos.id, kind, body)} lang={lang} />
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
        <SosOutcomeControls key={activeSos.id} report={activeSos} lang={lang} />
        {activeSos.request_mode === 'other' && <SosPlaceCorrection key={`place:${activeSos.id}`} report={activeSos} lang={lang} />}
        {!isGuest && !isSuspended && (activeSos.request_mode === 'other'
          ? <button type="button" class="sos-other-switch" onClick={() => { setMode('self'); setUpdateStatus(null); setIsPinning(false); setPhase('confirm') }}><Icon name="user" size={15} /> {t('sosModeSelf')}</button>
          : <button type="button" class="sos-other-switch" onClick={() => { setMode('other'); setUpdateStatus(null); setIsPinning(!otherPin); setPhase('confirm') }}><Icon name="users" size={15} /> {t('sosModeOther')}</button>)}
        <button type="button" class="sos-cancel sos-active-close" onClick={onClose}>{t('close')}</button>
      </form>}
      {view === 'closed' && <div class="sos-result" ref={resultRef} tabIndex="-1">
        <h2 id="sos-title">{t('sosTitle')}</h2>
        <p id="sos-text" role="status">{t('sosNoLongerActive')}</p>
        <div class="sos-actions">
          <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
          <button type="button" class="sos-cancel" onClick={onClose}>{t('close')}</button>
        </div>
      </div>}
      {view === 'paused' && <div class="sos-result sos-unconfirmed" ref={resultRef} tabIndex="-1">
        <h2 id="sos-title">{t('sosPausedTitle')}</h2>
        <p id="sos-text" class="sos-offline">{t('sosPausedText')}</p>
        <div class="sos-actions">
          <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
          <button type="button" class="sos-cancel" onClick={onClose}>{t('close')}</button>
        </div>
      </div>}
      {(view === 'confirm' || view === 'sending') && <form onSubmit={send}>
        <h2 id="sos-title">{t('sosConfirmTitle')}</h2>
        <div class="guest-chips sos-mode" role="radiogroup" aria-label={t('sosModeLabel')}>
          {['self', 'other'].map((kind) => <button type="button" role="radio" aria-checked={mode === kind} class={`guest-chip${mode === kind ? ' is-on' : ''}`} onClick={() => chooseMode(kind)} disabled={phase === 'sending'} key={kind}>
            <Icon name={kind === 'self' ? 'user' : 'users'} size={15} /> {t(kind === 'self' ? 'sosModeSelf' : 'sosModeOther')}
          </button>)}
        </div>
        <p id="sos-text">{t('sosConfirmText')}</p>
        {isOther && <>
          <p class="sos-other-note" role="note"><Icon name="info" size={15} /> {t('sosOtherNote')}</p>
          <fieldset class="guest-field">
            <legend>{t('sosOtherWhereLabel')}</legend>
            <div class={`sos-location sos-location--${otherPin ? 'ready' : 'locating'}`}>
              <Icon name={otherPin ? 'check' : 'pin'} size={16} /> {otherPin ? t('guestPinned') : t('sosOtherNoPin')}
            </div>
            <div class="guest-where-actions">
              <button type="button" class="guest-small-button" onClick={() => { setIsPinning((value) => !value); setPinOutside(false) }} aria-expanded={isPinning}><Icon name="pin" size={14} /> {otherPin ? t('guestMovePin') : t('guestPinButton')}</button>
            </div>
            {pinMap(otherPin, setOtherPin, 'sosOtherPinHint')}
            <label class="guest-label">
              {otherPin ? t('guestLandmarkLabel') : <>{t('guestLandmarkNeeded')} <b aria-hidden="true">*</b></>}
              <input class="sos-input" maxLength="120" value={locationText} onInput={(event) => { setLocationText(event.currentTarget.value); setError('') }} placeholder={t('sosLocationPlaceholder')} />
            </label>
          </fieldset>
          <fieldset class="guest-field guest-contact">
            <legend>{t('sosOtherPersonLabel')}</legend>
            <div class="guest-contact-grid">
              <label class="guest-label">{t('sosOtherNameLabel')}<input class="sos-input" maxLength="80" value={victimName} onInput={(event) => setVictimName(event.currentTarget.value)} autocomplete="off" /></label>
              <label class="guest-label">{t('sosOtherPhoneLabel')}<input class="sos-input" type="tel" inputMode="tel" maxLength="20" value={victimPhone} onInput={(event) => { setVictimPhone(event.currentTarget.value); setError('') }} placeholder="09XX XXX XXXX" autocomplete="off" /></label>
            </div>
          </fieldset>
          <fieldset class="guest-field guest-people">
            <legend>{t('guestPeopleLabel')}</legend>
            <div class="guest-stepper">
              <button type="button" onClick={() => setPeople((count) => Math.max(1, count - 1))} aria-label={t('guestPeopleFewer')} disabled={people <= 1}>−</button>
              <output aria-live="polite">{people}</output>
              <button type="button" onClick={() => setPeople((count) => Math.min(99, count + 1))} aria-label={t('guestPeopleMore')} disabled={people >= 99}>+</button>
            </div>
          </fieldset>
        </>}
        {!isOther && outsideNote}
        {!isOther && <div class={`sos-location sos-location--${ownPin ? 'ready' : locationState}`}>
          <Icon name={ownPin || locationState === 'ready' ? 'check' : 'locate'} size={16} />
          {ownPin && t('guestPinned')}
          {!ownPin && locationState === 'locating' && t('sosGettingLocation')}
          {!ownPin && locationState === 'ready' && t('sosLocationReady', { accuracy: Math.round(position.accuracy) })}
          {needsLocationText && t('sosLocationFailed')}
        </div>}
        {!isOther && canPinOwn && <div class="guest-where-actions sos-own-pin">
          <button type="button" class="guest-small-button" onClick={() => { setIsPinning((value) => !value); setPinOutside(false) }} aria-expanded={isPinning}><Icon name="pin" size={14} /> {ownPin ? t('guestMovePin') : t('sosPinOwn')}</button>
          {ownPin && <button type="button" class="guest-small-button" onClick={() => { setOwnPin(null); setIsPinning(false) }}><Icon name="locate" size={14} /> {t('guestUseGps')}</button>}
        </div>}
        {!isOther && pinMap(ownPickerPosition, setOwnPin, 'guestPinHint')}
        {!isOther && needsLocationText && <div class="sos-location-reason">
          <p>{requestFailure}</p>
          <div>
            <button type="button" onClick={() => setAttempt((count) => count + 1)}><Icon name="refresh" size={13} /> {t('sosLocationRetry')}</button>
            <a href={`tel:${rescueHotline.number}`}><Icon name="phone" size={13} /> {rescueHotline.display}</a>
          </div>
        </div>}
        {!isOther && needsLocationText && <input class="sos-input" maxLength="160" value={locationText} onInput={(event) => setLocationText(event.currentTarget.value)} placeholder={t('sosLocationPlaceholder')} aria-label={t('locationLabel')} />}
        <label class="sos-note">
          {isOther ? t('sosOtherDetailsLabel') : t('sosNoteLabel')}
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
        {sentMode === 'other' ? <p id="sos-text">{t('sosSentOther')}</p> : <>
          <p id="sos-text">{pendingSosId && !locationAdded ? t(gpsFailedAtSend ? 'sosSentNoLocation' : 'sosSentFindingLocation') : t('sosSent')}</p>
          {locationAdded && <p class="sos-location-added" role="status"><Icon name="check" size={15} /> {t('sosLocationAdded')}</p>}
          {outsideNote}
          <p class="sos-live-note"><Icon name="locate" size={15} /> {t('sosLiveNote')}</p>
        </>}
        <div class="sos-actions">
          <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
          <button type="button" class="sos-cancel" onClick={onClose}>{t('close')}</button>
        </div>
      </div>}
      {['offline', 'unconfirmed', 'failed', 'queued'].includes(view) && <div class="sos-result" ref={resultRef} tabIndex="-1">
        <h2 id="sos-title">{t(view === 'unconfirmed' ? 'sosUnconfirmedTitle' : view === 'queued' ? 'sosSavedTitle' : 'sosTitle')}</h2>
        <p id="sos-text" class="sos-offline">{view === 'failed' ? t('sosRateLimited') : t({ offline: 'sosOffline', unconfirmed: 'sosSubmissionPending', queued: 'sosSavedDevice' }[view])}</p>
        {view === 'queued' && victimContactOmitted && <p class="section-hint">{t('sosSavedContactOmitted')}</p>}
        <div class="sos-actions">
          <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
          <button type="button" class="sos-cancel" onClick={onClose}>{t('close')}</button>
        </div>
        {error && view !== 'queued' && <p class="form-error" role="alert">{error}</p>}
        {view !== 'queued' && <>
          <button type="button" class="sos-retry" onClick={send}><Icon name="refresh" size={15} /> {t('sosTryAgain')}</button>
          {ownerId && <>
            <p class="section-hint">{t('sosSaveDeviceHint')}</p>
            <button type="button" class="sos-retry" onClick={saveForLater}><Icon name="download" size={15} /> {t('sosSaveDevice')}</button>
          </>}
        </>}
      </div>}
    </section>
  </div>
}
