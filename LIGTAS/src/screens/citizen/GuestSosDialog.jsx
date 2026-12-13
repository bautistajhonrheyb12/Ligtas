import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { endGuestSession, findMyOpenSosSince, isNetworkError, recordGuestCheck, shareSosLocation, startGuestSession, submitGuestSos } from '../../lib/supabase.js'
import { PinPicker } from '../../components/PinPicker.jsx'
import { Turnstile, turnstileSiteKey } from '../../components/Turnstile.jsx'
import { nationalEmergency, rescueHotline } from '../../lib/hotlines.js'
import { inServiceArea } from '../../lib/santaMaria.js'
import { privacyUrl, termsUrl } from '../../lib/legal.js'
import { Icon, getCurrentPosition, useDialogFocus } from '../../lib/ui.jsx'

// SOS without an account (guest mode). The same promise as a citizen's SOS:
// it is shown as sent only once the server has it, it never waits for GPS,
// and a phone call is always one tap away. What a guest adds that an account
// already has on file: the kind of emergency, how many people, anyone
// vulnerable, and a name and number to call back (both optional).
//
// Against pranks and bots: one deliberate confirmation, and Cloudflare's bot
// check (usually invisible). Neither ever blocks the SOS: a failed or missing
// check only marks it for staff, and the server may hold it for an admin to
// check first, in which case the guest is told to call.
//
// The guest sign-in starts at the first step (choosing the emergency), not on
// opening the form, so a look at the form leaves nothing behind.

const LIVE_POSITION_MAX_AGE_MS = 2 * 60 * 1000
const SEND_SLOW_MS = 8000
const SEND_WAIT_MS = 20000
const CLOCK_SLACK_MS = 2 * 60 * 1000
// How long Send waits for the bot check's answer before going without it.
const CHECK_WAIT_MS = 4000
export const GUEST_EMERGENCIES = ['flood', 'fire', 'medical', 'trapped', 'accident', 'landslide', 'other']
// What staff read (their screens are in English).
const STAFF_EMERGENCY = { flood: 'Flood', fire: 'Fire', medical: 'Medical emergency', trapped: 'Trapped, needs rescue', accident: 'Vehicular accident', landslide: 'Landslide', other: 'Emergency' }
const EMERGENCY_ICONS = { flood: 'droplet', fire: 'fire', medical: 'medical', trapped: 'lifebuoy', accident: 'car', landslide: 'mountain', other: 'alert' }
const VULNERABLE = ['senior', 'child', 'infant', 'pwd', 'pregnant', 'bedridden']
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

export function GuestSosDialog({ t, lang = 'en', enabled, livePosition, onClose, onSent, onLogin, onRegister }) {
  // enabled is null until the public map data says whether guest SOS is on
  // (the form can open from the landing page before that has loaded).
  const [phase, setPhase] = useState(enabled ? 'form' : enabled === false ? 'off' : 'loading')
  useEffect(() => {
    if (enabled) setPhase((current) => (current === 'loading' || current === 'off' ? 'form' : current))
    else if (enabled === false) setPhase((current) => (current === 'loading' ? 'off' : current))
  }, [enabled])
  const [emergency, setEmergency] = useState('')
  const [people, setPeople] = useState(1)
  const [vulnerable, setVulnerable] = useState([])
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [details, setDetails] = useState('')
  const [landmark, setLandmark] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [formError, setFormError] = useState('')
  const [sendError, setSendError] = useState('')
  const [isSlow, setIsSlow] = useState(false)

  // Where: the phone's GPS, or a pin the guest places.
  const [requested, setRequested] = useState(null)
  const [requestFailure, setRequestFailure] = useState('')
  const [gpsAttempt, setGpsAttempt] = useState(0)
  const [pin, setPin] = useState(null)
  const [isPinning, setIsPinning] = useState(false)
  const [pinOutside, setPinOutside] = useState(false)
  const live = livePosition && Date.now() - livePosition.at < LIVE_POSITION_MAX_AGE_MS ? livePosition : null
  const gps = [requested, live].filter(Boolean).sort((a, b) => a.accuracy - b.accuracy)[0] ?? null
  const gpsState = gps ? 'ready' : requestFailure ? 'failed' : 'locating'
  // One object per fix: a new one each render would move the map back to
  // the GPS spot on every keystroke in the form.
  const pickerPosition = useMemo(() => pin ?? (gps ? { ...gps, source: 'gps' } : null), [pin, gps])
  useEffect(() => {
    if (!enabled) return undefined
    let isMounted = true
    setRequestFailure('')
    getCurrentPosition()
      .then((coords) => { if (isMounted) setRequested(coords) })
      .catch((error) => { if (isMounted) setRequestFailure(error.message) })
    return () => { isMounted = false }
  }, [gpsAttempt, enabled === true])

  // The guest sign-in: 'none' → 'starting' → 'ready' | 'failed'.
  const [session, setSession] = useState('none')
  const [sessionError, setSessionError] = useState('')
  const sessionRef = useRef(null)
  const madeSessionRef = useRef(false)
  const startSession = () => {
    if (!sessionRef.current) {
      setSession('starting')
      sessionRef.current = startGuestSession().then(({ isNew }) => {
        if (isNew) madeSessionRef.current = true
        setSession('ready')
      }, (error) => {
        sessionRef.current = null
        setSession('failed')
        setSessionError(isNetworkError(error.cause ?? error) ? t('guestNoConnection') : error.message)
        throw error
      })
    }
    return sessionRef.current
  }

  // The bot check: its token is sent for checking once the guest sign-in exists.
  const [token, setToken] = useState('')
  const [check, setCheck] = useState(turnstileSiteKey ? 'waiting' : 'none')
  const checkRef = useRef(null)
  useEffect(() => {
    if (!token || session !== 'ready' || checkRef.current) return
    setCheck('checking')
    checkRef.current = recordGuestCheck(token).then(
      (result) => { setCheck(result); return result },
      () => { setCheck('unavailable'); return 'unavailable' },
    )
  }, [token, session])

  const chooseEmergency = (kind) => {
    setEmergency(kind)
    setFormError('')
    startSession().catch(() => {})
  }
  const toggleVulnerable = (kind) => setVulnerable((current) => (current.includes(kind) ? current.filter((item) => item !== kind) : [...current, kind]))

  // A position added later to an SOS sent before GPS had a fix.
  const [pendingSosId, setPendingSosId] = useState(null)
  const [locationAdded, setLocationAdded] = useState(false)
  const isAddingLocation = useRef(false)
  useEffect(() => {
    if (!pendingSosId || !gps || locationAdded || isAddingLocation.current) return
    if (!inServiceArea(gps.latitude, gps.longitude)) return
    isAddingLocation.current = true
    shareSosLocation({ sosId: pendingSosId, latitude: gps.latitude, longitude: gps.longitude, accuracy: gps.accuracy })
      .then((saved) => { if (saved) setLocationAdded(true) })
      .catch(() => {})
      .finally(() => { isAddingLocation.current = false })
  }, [pendingSosId, gps, locationAdded])

  const attemptRef = useRef(0)
  const firstTryAtRef = useRef(null)
  const sentRef = useRef(false)
  const attemptedRef = useRef(false)
  const markSent = (report, hadPosition) => {
    if (sentRef.current) return
    sentRef.current = true
    if (!hadPosition && report?.id && report.status !== 'Paused') setPendingSosId(report.id)
    setPhase(report?.status === 'Paused' ? 'paused' : report?.status === 'Pending' ? 'held' : 'sent')
    onSent(report)
  }

  const where = pin ? { ...pin, source: 'pin' } : gps ? { ...gps, source: 'gps' } : null
  const isOutside = Boolean(where) && !inServiceArea(where.latitude, where.longitude)

  const send = async (event) => {
    event?.preventDefault()
    if (sentRef.current) return
    setFormError('')
    if (!emergency) { setFormError(t('guestNeedEmergency')); return }
    if (!where && gpsState === 'failed' && landmark.trim().length < 3) { setFormError(t('guestNeedPlace')); return }
    if (!confirmed) { setFormError(t('guestNeedConfirm')); return }
    if (!navigator.onLine) { setPhase('offline'); return }

    const attemptNumber = attemptRef.current + 1
    attemptRef.current = attemptNumber
    if (!firstTryAtRef.current) firstTryAtRef.current = Date.now()
    setPhase('sending')
    setSendError('')
    setIsSlow(false)
    const slowTimer = setTimeout(() => { if (attemptRef.current === attemptNumber) setIsSlow(true) }, SEND_SLOW_MS)
    const waitTimer = setTimeout(() => {
      if (attemptRef.current === attemptNumber && !sentRef.current) setPhase((current) => (current === 'sending' ? 'unconfirmed' : current))
    }, SEND_WAIT_MS)
    const stopTimers = () => { clearTimeout(slowTimer); clearTimeout(waitTimer) }
    const hadPosition = Boolean(where)
    try {
      await startSession()
      if (token && !checkRef.current) {
        setCheck('checking')
        checkRef.current = recordGuestCheck(token).then(
          (result) => { setCheck(result); return result },
          () => { setCheck('unavailable'); return 'unavailable' },
        )
      }
      // The bot check's answer, if it comes quickly; never a reason to wait long.
      if (checkRef.current) await Promise.race([checkRef.current, wait(CHECK_WAIT_MS)])
      // A try with no answer may still have arrived: ask before sending again.
      if (attemptNumber > 1) {
        const earlier = await findMyOpenSosSince(new Date(firstTryAtRef.current - CLOCK_SLACK_MS).toISOString()).catch(() => null)
        if (earlier) {
          stopTimers()
          markSent(earlier, earlier.latitude != null)
          return
        }
      }
      const place = landmark.trim()
      const coords = where ? `${where.source === 'pin' ? 'Pinned' : 'GPS'} ${where.latitude.toFixed(5)}, ${where.longitude.toFixed(5)}` : ''
      const location = (coords && place ? `${coords} · ${place}` : coords || place
        || (gpsState === 'failed' ? 'Location unknown: GPS unavailable. Call the person.' : 'Location not known yet: GPS still searching, added automatically.')).slice(0, 160)
      attemptedRef.current = true
      const report = await submitGuestSos({
        emergency: STAFF_EMERGENCY[emergency],
        location,
        notes: details.trim() || 'Needs immediate help.',
        latitude: where?.latitude ?? null,
        longitude: where?.longitude ?? null,
        locationSource: where?.source ?? null,
        locationAccuracy: where?.source === 'gps' ? where.accuracy : null,
        peopleAffected: people,
        vulnerableKinds: vulnerable,
        contactName: name,
        contactPhone: phone,
      })
      stopTimers()
      markSent(report, hadPosition)
    } catch (error) {
      stopTimers()
      if (attemptRef.current !== attemptNumber || sentRef.current) return
      if (attemptedRef.current && firstTryAtRef.current) {
        const earlier = await findMyOpenSosSince(new Date(firstTryAtRef.current - CLOCK_SLACK_MS).toISOString()).catch(() => null)
        if (earlier) {
          markSent(earlier, earlier.latitude != null)
          return
        }
      }
      if (isNetworkError(error) || isNetworkError(error?.cause)) {
        setPhase(navigator.onLine ? 'unconfirmed' : 'offline')
        return
      }
      setSendError(error instanceof Error ? error.message : t('sosFailed'))
      setPhase('form')
    }
  }

  // Closing before any submission attempt ends a guest sign-in this form started.
  const close = () => {
    if (!sentRef.current && !attemptedRef.current && madeSessionRef.current) endGuestSession().catch(() => {})
    onClose()
  }
  useEffect(() => {
    const closeOnEscape = (event) => { if (event.key === 'Escape' && phase !== 'sending') close() }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [phase])

  const dialogRef = useRef(null)
  useDialogFocus(dialogRef)
  const resultRef = useRef(null)
  useEffect(() => { if (['sent', 'held', 'paused', 'offline', 'unconfirmed'].includes(phase)) resultRef.current?.focus({ preventScroll: true }) }, [phase])

  const callButtons = <div class="guest-call-row">
    <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
    <a class="guest-call-911" href={`tel:${nationalEmergency.number}`}><Icon name="phone" size={16} /> {t('sosCall911')}</a>
  </div>
  const leaveForAccount = (go) => () => {
    if (!sentRef.current && !attemptedRef.current && madeSessionRef.current) {
      endGuestSession().catch(() => {}).finally(go)
    } else {
      go?.()
    }
  }
  const accountLinks = <p class="guest-account-links">
    {t('guestHaveAccount')} <button type="button" class="inline-link" onClick={leaveForAccount(onLogin)}>{t('navLogin')}</button> · <button type="button" class="inline-link" onClick={leaveForAccount(onRegister)}>{t('guestRegister')}</button>
  </p>

  return <div class="alert-modal-backdrop sos-backdrop" onClick={(event) => {
    if (event.target === event.currentTarget && phase !== 'sending') close()
  }}>
    <section ref={dialogRef} class={`alert-modal sos-dialog guest-sos-dialog${phase === 'form' || phase === 'sending' ? ' is-form' : ''}`} role="alertdialog" aria-modal="true" aria-labelledby="guest-sos-title" aria-describedby="guest-sos-text">
      <div class={`sos-badge${phase === 'sent' ? ' is-sent' : ''}`} aria-hidden="true"><Icon name={phase === 'sent' ? 'check' : 'sos'} size={34} /></div>

      {phase === 'loading' && <div class="sos-result" tabIndex="-1" aria-busy="true">
        <h2 id="guest-sos-title">{t('guestSosLoadingTitle')}</h2>
        <p id="guest-sos-text">{t('guestSosLoadingText')}</p>
        {callButtons}
        <button type="button" class="sos-cancel" onClick={close}>{t('close')}</button>
      </div>}

      {phase === 'off' && <div class="sos-result" tabIndex="-1">
        <h2 id="guest-sos-title">{t('guestSosOffTitle')}</h2>
        <p id="guest-sos-text">{t('guestSosOffText')}</p>
        {callButtons}
        {accountLinks}
        <button type="button" class="sos-cancel" onClick={close}>{t('close')}</button>
      </div>}

      {(phase === 'form' || phase === 'sending') && <form onSubmit={send} noValidate>
        <h2 id="guest-sos-title">{t('guestSosTitle')}</h2>
        <p id="guest-sos-text">{t('guestSosText')}</p>
        {callButtons}

        <fieldset class="guest-field">
          <legend>{t('guestEmergencyLabel')} <b aria-hidden="true">*</b></legend>
          <div class="guest-chips" role="radiogroup" aria-label={t('guestEmergencyLabel')}>
            {GUEST_EMERGENCIES.map((kind) => <button type="button" role="radio" aria-checked={emergency === kind} class={`guest-chip${emergency === kind ? ' is-on' : ''}`} onClick={() => chooseEmergency(kind)} key={kind}>
              <Icon name={EMERGENCY_ICONS[kind]} size={15} /> {t('guestEmergencies')[kind]}
            </button>)}
          </div>
        </fieldset>

        <fieldset class="guest-field">
          <legend>{t('guestWhereLabel')}</legend>
          <div class={`sos-location sos-location--${pin ? 'ready' : gpsState}`}>
            <Icon name={pin || gpsState === 'ready' ? 'check' : 'locate'} size={16} />
            {pin ? t('guestPinned') : gpsState === 'ready' ? t('sosLocationReady', { accuracy: Math.round(gps.accuracy) }) : gpsState === 'locating' ? t('sosGettingLocation') : t('guestGpsFailed')}
          </div>
          {isOutside && <p class="sos-outside" role="note"><Icon name="alert" size={16} /><span>{t('sosOutside')} <a href={`tel:${nationalEmergency.number}`}><Icon name="phone" size={14} /> {t('sosCall911')}</a></span></p>}
          <div class="guest-where-actions">
            <button type="button" class="guest-small-button" onClick={() => { setIsPinning((value) => !value); setPinOutside(false) }} aria-expanded={isPinning}><Icon name="pin" size={14} /> {pin ? t('guestMovePin') : t('guestPinButton')}</button>
            {gpsState === 'failed' && !pin && <button type="button" class="guest-small-button" onClick={() => setGpsAttempt((count) => count + 1)}><Icon name="refresh" size={14} /> {t('sosLocationRetry')}</button>}
            {pin && <button type="button" class="guest-small-button" onClick={() => { setPin(null); setIsPinning(false) }}><Icon name="locate" size={14} /> {t('guestUseGps')}</button>}
          </div>
          {isPinning && <div class="guest-pin-map">
            <PinPicker t={t} position={pickerPosition} onChange={(position) => { setPin(position); setPinOutside(false) }} onOutside={() => setPinOutside(true)} />
            <p class="section-hint" role={pinOutside ? 'alert' : undefined}>{pinOutside ? t('guestPinOutside') : t('guestPinHint')}</p>
          </div>}
          <label class="guest-label">
            {gpsState === 'failed' && !pin ? <>{t('guestLandmarkNeeded')} <b aria-hidden="true">*</b></> : t('guestLandmarkLabel')}
            <input class="sos-input" maxLength="120" value={landmark} onInput={(event) => setLandmark(event.currentTarget.value)} placeholder={t('sosLocationPlaceholder')} autocomplete="street-address" />
          </label>
        </fieldset>

        <fieldset class="guest-field guest-people">
          <legend>{t('guestPeopleLabel')}</legend>
          <div class="guest-stepper">
            <button type="button" onClick={() => setPeople((count) => Math.max(1, count - 1))} aria-label={t('guestPeopleFewer')} disabled={people <= 1}>−</button>
            <output aria-live="polite">{people}</output>
            <button type="button" onClick={() => setPeople((count) => Math.min(99, count + 1))} aria-label={t('guestPeopleMore')} disabled={people >= 99}>+</button>
          </div>
          <p class="guest-sub">{t('guestVulnerableLabel')}</p>
          <div class="guest-chips">
            {VULNERABLE.map((kind) => <button type="button" aria-pressed={vulnerable.includes(kind)} class={`guest-chip guest-chip--soft${vulnerable.includes(kind) ? ' is-on' : ''}`} onClick={() => toggleVulnerable(kind)} key={kind}>
              {vulnerable.includes(kind) && <Icon name="check" size={13} />} {t('priorityNeeds')[kind]}
            </button>)}
          </div>
        </fieldset>

        <fieldset class="guest-field guest-contact">
          <legend>{t('guestContactLabel')}</legend>
          <div class="guest-contact-grid">
            <label class="guest-label">{t('guestNameLabel')}<input class="sos-input" maxLength="80" value={name} onInput={(event) => setName(event.currentTarget.value)} autocomplete="name" /></label>
            <label class="guest-label">{t('guestPhoneLabel')}<input class="sos-input" type="tel" inputMode="tel" maxLength="20" value={phone} onInput={(event) => setPhone(event.currentTarget.value)} placeholder="09XX XXX XXXX" autocomplete="tel" /></label>
          </div>
          <p class="guest-sub">{t('guestContactHint')}</p>
        </fieldset>

        <label class="sos-note">
          {t('guestDetailsLabel')}
          <textarea rows="2" maxLength="500" value={details} onInput={(event) => setDetails(event.currentTarget.value)} placeholder={t('sosNotePlaceholder')} />
        </label>

        <Turnstile
          lang={lang}
          onToken={setToken}
          onExpired={() => { setToken(''); checkRef.current = null; setCheck('waiting') }}
          onTrouble={() => setCheck((current) => (current === 'waiting' || current === 'checking' ? 'trouble' : current))}
        />
        {check === 'trouble' && <p class="guest-sub" role="status">{t('guestCheckTrouble')}</p>}

        <label class={`guest-confirm${confirmed ? ' is-on' : ''}`}>
          <input type="checkbox" checked={confirmed} onChange={(event) => { setConfirmed(event.currentTarget.checked); setFormError('') }} />
          <span>{t('guestConfirmText')}</span>
        </label>
        <p class="guest-legal">{t('guestLegalBefore')} <a href={termsUrl} target="_blank" rel="noopener">{t('navTerms')}</a> · <a href={privacyUrl} target="_blank" rel="noopener">{t('navPrivacy')}</a></p>

        {session === 'failed' && <p class="form-error" role="alert">{t('guestSessionFailed')} {sessionError} <a href={`tel:${rescueHotline.number}`}><Icon name="phone" size={13} /> {rescueHotline.display}</a></p>}
        {formError && <p class="form-error" role="alert" key={formError}>{formError}</p>}
        {sendError && <p class="form-error sos-send-error" role="alert" key={sendError}>{sendError} <a href={`tel:${rescueHotline.number}`}><Icon name="phone" size={13} /> {rescueHotline.display}</a></p>}
        {phase === 'sending' && isSlow && <p class="sos-send-slow" role="status"><Icon name="wifiOff" size={14} /> {t('sosSendingSlow')}</p>}
        <div class="sos-actions">
          <button type="button" class="sos-cancel" onClick={close} disabled={phase === 'sending'}>{t('cancel')}</button>
          <button type="submit" class="sos-send" disabled={phase === 'sending'}>
            {phase === 'sending' && <span class="btn-spinner" aria-hidden="true" />}
            {phase === 'sending' ? t('sosSending') : t('sosConfirmSend')}
          </button>
        </div>
        {accountLinks}
      </form>}

      {phase === 'sent' && <div class="sos-result" ref={resultRef} tabIndex="-1">
        <h2 id="guest-sos-title">{t('sosButton')}</h2>
        <p id="guest-sos-text">{pendingSosId && !locationAdded ? t(gpsState === 'failed' ? 'sosSentNoLocation' : 'sosSentFindingLocation') : t('sosSent')}</p>
        {locationAdded && <p class="sos-location-added" role="status"><Icon name="check" size={15} /> {t('sosLocationAdded')}</p>}
        <p class="sos-live-note"><Icon name="locate" size={15} /> {t('guestTrackNote')}</p>
        <div class="sos-actions">
          <a class="sos-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={18} /> {t('sosCall')}</a>
          <button type="button" class="sos-cancel" onClick={onClose}>{t('guestFollowRescue')}</button>
        </div>
      </div>}

      {(phase === 'held' || phase === 'paused') && <div class="sos-result sos-unconfirmed" ref={resultRef} tabIndex="-1">
        <h2 id="guest-sos-title">{t(phase === 'paused' ? 'sosPausedTitle' : 'guestHeldTitle')}</h2>
        <p id="guest-sos-text" class="sos-offline">{t(phase === 'paused' ? 'sosPausedText' : 'guestHeldText')}</p>
        {callButtons}
        <button type="button" class="sos-cancel" onClick={onClose}>{t('close')}</button>
      </div>}

      {phase === 'offline' && <div class="sos-result" ref={resultRef} tabIndex="-1">
        <h2 id="guest-sos-title">{t('sosTitle')}</h2>
        <p id="guest-sos-text" class="sos-offline">{t('sosOffline')}</p>
        {callButtons}
        <button type="button" class="sos-retry" onClick={send}><Icon name="refresh" size={15} /> {t('sosTryAgain')}</button>
        <button type="button" class="sos-cancel" onClick={close}>{t('close')}</button>
      </div>}

      {phase === 'unconfirmed' && <div class="sos-result sos-unconfirmed" ref={resultRef} tabIndex="-1">
        <h2 id="guest-sos-title">{t('sosUnconfirmedTitle')}</h2>
        <p id="guest-sos-text" class="sos-offline">{t('sosUnconfirmedText')}</p>
        {callButtons}
        <button type="button" class="sos-retry" onClick={send}><Icon name="refresh" size={15} /> {t('sosCheckAndRetry')}</button>
        <button type="button" class="sos-cancel" onClick={close}>{t('close')}</button>
      </div>}
    </section>
  </div>
}
