import { useEffect, useRef, useState } from 'preact/hooks'
import { SESSION_ENDED, isNetworkError, submitIncidentReport } from '../../lib/supabase.js'
import { PinPicker } from '../../components/PinPicker.jsx'
import { coordinatesLabel, describeLocation } from '../../lib/geocode.js'
import { queueReport } from '../../lib/offlineQueue.js'
import { isInsideSantaMaria } from '../../lib/santaMaria.js'
import { Icon, REPORT_CATEGORIES, formatDistance, getCurrentPosition, reportTypeStyle, useDialogFocus } from '../../lib/ui.jsx'
import { bilingualReportType } from '../../lib/i18n.js'
import { isRoughFix } from '../../lib/map.js'
import { nationalEmergency, rescueHotline } from '../../lib/hotlines.js'

// "Others" must say what kind of incident it is (stored as report_type_other).
const OTHER_MAX = 60
// Photos are resized before upload, so only reject files too big to process on a phone.
const MAX_PHOTO_BYTES = 25 * 1024 * 1024
// A photo from Take photo counts as taken live if the file is this recent.
const LIVE_PHOTO_MS = 10 * 60 * 1000

// limit: a report limit already reached (lib/limits.js); the form is replaced
// by an explanation, with SOS and the hotline for emergencies.
export function ReportDialog({ t, ownerId, hasPhone, onAddPhone, onClose, onDone, limit: limitNow = null, restriction = null, isSuspended = false, suspensionReason = null, onOpenStanding = null, onSuspended = null, onSos }) {
  // Decided when the form opens, so it never changes while a report is being sent.
  const [limit] = useState(limitNow)
  const [suspendedNow, setSuspendedNow] = useState(false)
  const suspended = isSuspended || suspendedNow
  const [reportType, setReportType] = useState('Flooding')
  const [otherType, setOtherType] = useState('')
  const [otherError, setOtherError] = useState(false)
  const otherRef = useRef(null)
  const [location, setLocation] = useState('')
  const [position, setPosition] = useState(null)
  const [isLocating, setIsLocating] = useState(false)
  // "Use my location": finding, found, rough (only approximate) or failed.
  const [locateStatus, setLocateStatus] = useState({ state: 'idle', message: '' })
  const [photoFile, setPhotoFile] = useState(null)
  const [photoPreview, setPhotoPreview] = useState('')
  // Where the photo came from: 'camera' (Take photo, just taken) or 'gallery'.
  const [photoSource, setPhotoSource] = useState(null)
  const [photoTakenAt, setPhotoTakenAt] = useState(null)
  const [peopleAffected, setPeopleAffected] = useState('')
  const [vulnerablePeople, setVulnerablePeople] = useState(false)
  const [inDanger, setInDanger] = useState(false)
  const [notes, setNotes] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const requestKeyRef = useRef(null)
  const locationRequestRef = useRef(null)
  const [error, setError] = useState('')
  // Set for a few seconds after a tap outside Santa Maria on the pin map.
  const [pinOutside, setPinOutside] = useState(0)

  useEffect(() => {
    if (!pinOutside) return undefined
    const timer = setTimeout(() => setPinOutside(0), 4000)
    return () => clearTimeout(timer)
  }, [pinOutside])

  // The address of the pin, looked up whenever the pin is placed or moved.
  // It fills the location field unless the person has typed their own text,
  // in which case it is offered instead.
  const [lookup, setLookup] = useState({ status: 'idle', label: '', filled: false })
  const [lookupAttempt, setLookupAttempt] = useState(0)
  const autoFilledRef = useRef('')
  const lookupSeqRef = useRef(0)
  const locationRef = useRef(location)
  locationRef.current = location

  const fillLocation = (label) => {
    const current = locationRef.current.trim()
    if (current && current !== autoFilledRef.current) return false
    autoFilledRef.current = label
    locationRef.current = label
    setLocation(label)
    return true
  }

  const clearAutoFilledLocation = () => {
    if (autoFilledRef.current && locationRef.current.trim() === autoFilledRef.current) {
      autoFilledRef.current = ''
      locationRef.current = ''
      setLocation('')
    } else {
      autoFilledRef.current = ''
    }
  }

  const posLat = position?.latitude ?? null
  const posLng = position?.longitude ?? null

  useEffect(() => {
    const seq = ++lookupSeqRef.current
    if (posLat == null || posLng == null) {
      clearAutoFilledLocation()
      setLookup({ status: 'idle', label: '', filled: false })
      return undefined
    }
    const fallback = (status = 'failed') => {
      if (lookupSeqRef.current !== seq) return
      const label = coordinatesLabel(posLat, posLng)
      setLookup({ status, label, filled: fillLocation(label) })
    }
    if (!navigator.onLine) {
      fallback('failed')
      return undefined
    }
    const controller = new AbortController()
    clearAutoFilledLocation()
    setLookup({ status: 'looking', label: '', filled: false })
    const show = (result, isFinal) => {
      if (controller.signal.aborted || lookupSeqRef.current !== seq) return
      setLookup({ status: isFinal ? 'done' : 'looking', label: result.label, filled: fillLocation(result.label) })
    }
    describeLocation(posLat, posLng, { signal: controller.signal, onPartial: (result) => show(result, false) })
      .then((result) => show(result, true))
      .catch((lookupError) => {
        if (controller.signal.aborted || lookupSeqRef.current !== seq || lookupError?.name === 'AbortError') return
        fallback(lookupError?.code === 'TIMEOUT' ? 'timeout' : 'failed')
      })
    return () => controller.abort()
  }, [posLat, posLng, lookupAttempt])

  const useSuggestedAddress = () => {
    autoFilledRef.current = lookup.label
    setLocation(lookup.label)
    setLookup((current) => ({ ...current, filled: true }))
  }

  useEffect(() => () => { if (photoPreview) URL.revokeObjectURL(photoPreview) }, [photoPreview])
  useEffect(() => () => { locationRequestRef.current = null }, [])

  useEffect(() => {
    const closeOnEscape = (event) => { if (event.key === 'Escape' && !isSubmitting) onClose() }
    const prevBodyOverflow = document.body.style.overflow
    const prevHtmlOverflow = document.documentElement.style.overflow
    document.body.style.overflow = 'hidden'
    document.documentElement.style.overflow = 'hidden'
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      document.body.style.overflow = prevBodyOverflow
      document.documentElement.style.overflow = prevHtmlOverflow
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [isSubmitting])

  const locate = async () => {
    if (locationRequestRef.current) return
    const request = {}
    locationRequestRef.current = request
    setIsLocating(true)
    setError('')
    setLocateStatus({ state: 'finding', message: t('locateFinding') })
    try {
      const here = await getCurrentPosition()
      if (locationRequestRef.current !== request) return
      // The database refuses GPS positions outside Santa Maria, so say so now.
      if (!isInsideSantaMaria(here.latitude, here.longitude)) {
        setLocateStatus({ state: 'failed', message: t('outsideAreaReport') })
        return
      }
      setPosition({ ...here, source: 'gps' })
      const distance = formatDistance((here.accuracy ?? 0) / 1000)
      setLocateStatus(isRoughFix(here.accuracy)
        ? { state: 'rough', message: t('locateRough', { distance }) }
        : { state: 'found', message: t('locateFound', { distance }) })
    } catch (locateError) {
      if (locationRequestRef.current === request) {
        setLocateStatus({ state: 'failed', message: `${locateError.message} ${t('locatePinInstead')}` })
      }
    } finally {
      if (locationRequestRef.current === request) {
        locationRequestRef.current = null
        setIsLocating(false)
      }
    }
  }

  const choosePin = (pin) => {
    locationRequestRef.current = null
    setIsLocating(false)
    setPinOutside(0)
    setLocateStatus({ state: 'idle', message: '' })
    if (pin) {
      setPosition({ ...pin, source: 'pin' })
    } else {
      setPosition(null)
    }
  }

  // Camera first: a photo counts as taken live only when it came from Take photo
  // and the file is from the last few minutes; anything else is from the
  // gallery, which is accepted and shown to staff as such.
  const choosePhoto = (event, via) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    if (!file.type.startsWith('image/') || file.size > MAX_PHOTO_BYTES) {
      setError(t(file.type.startsWith('image/') ? 'photoTooLarge' : 'photoNotImage'))
      return
    }
    setError('')
    const isLive = via === 'camera' && Math.abs(Date.now() - file.lastModified) < LIVE_PHOTO_MS
    setPhotoFile(file)
    setPhotoSource(isLive ? 'camera' : 'gallery')
    setPhotoTakenAt(isLive ? new Date(file.lastModified).toISOString() : null)
    setPhotoPreview(URL.createObjectURL(file))
  }
  const removePhoto = () => {
    setPhotoFile(null)
    setPhotoPreview('')
    setPhotoSource(null)
    setPhotoTakenAt(null)
  }

  const chooseType = (type) => {
    setReportType(type)
    setOtherError(false)
    // The "please specify" field appears below the tiles; move to it.
    if (type === 'Other') setTimeout(() => otherRef.current?.focus(), 0)
  }

  const submit = async (event) => {
    event.preventDefault()
    if (submittingRef.current || suspended) return
    const otherText = otherType.replace(/\s+/g, ' ').trim()
    if (reportType === 'Other' && otherText.length < 2) {
      setOtherError(true)
      otherRef.current?.focus()
      return
    }
    const place = location.trim() || (position ? coordinatesLabel(position.latitude, position.longitude) : '')
    const details = notes.trim()
    if (place.length < 2 || !details) {
      const needsPlace = place.length < 2
      setError(t(needsPlace ? 'reportLocationRequired' : 'reportNotesRequired'))
      event.currentTarget.elements.namedItem(needsPlace ? 'location' : 'notes')?.focus()
      return
    }
    requestKeyRef.current ??= crypto.randomUUID()
    submittingRef.current = true
    setIsSubmitting(true)
    setError('')
    const report = {
      reportType,
      requestKey: requestKeyRef.current,
      reportTypeOther: reportType === 'Other' ? otherText : null,
      location: place,
      notes: details,
      latitude: position?.latitude ?? null,
      longitude: position?.longitude ?? null,
      locationSource: position?.source ?? null,
      locationAccuracy: position?.source === 'gps' ? position.accuracy ?? null : null,
      photoFile,
      photoSource,
      photoTakenAt,
      priority: inDanger ? 'Urgent' : 'Normal',
      peopleAffected: peopleAffected === '' ? null : Number(peopleAffected),
      vulnerablePeople,
    }
    const saveForLater = () => {
      try {
        queueReport(report, ownerId)
        onDone('queued', Boolean(report.photoFile))
      } catch {
        setError(t('queueStorageFailed'))
      }
    }
    try {
      if (!navigator.onLine) return saveForLater()
      const receipt = await submitIncidentReport({ ...report, expectedOwner: ownerId, returnReceipt: true })
      onDone(receipt?.status === 'Paused' ? 'paused' : 'sent')
    } catch (submitError) {
      if (isNetworkError(submitError) || [502, 503, 504].includes(submitError?.status)) return saveForLater()
      const message = submitError instanceof Error ? submitError.message : ''
      if (/account is suspended/i.test(message)) {
        setSuspendedNow(true)
        onSuspended?.()
        return
      }
      // Signed out elsewhere: keep the report, which is sent after signing in
      // again (the app is already returning to the sign-in screen).
      if (submitError?.code === SESSION_ENDED) return saveForLater()
      setError(message || 'Could not submit incident report.')
    } finally {
      submittingRef.current = false
      setIsSubmitting(false)
    }
  }

  const dialogRef = useRef(null)
  useDialogFocus(dialogRef)
  return <div class="alert-modal-backdrop citizen-report-backdrop" onClick={(event) => {
    if (event.target === event.currentTarget && !isSubmitting) onClose()
  }}>
    <section ref={dialogRef} class="alert-modal citizen-report-dialog" role="dialog" aria-modal="true" aria-labelledby="citizen-report-title">
      <div class="alert-modal-heading">
        <div><span class="ops-eyebrow">{t('reportEyebrow')}</span><h2 id="citizen-report-title">{t('reportTitle')}</h2></div>
        <button type="button" class="alert-modal-close" aria-label={t('close')} disabled={isSubmitting} onClick={onClose}>×</button>
      </div>
      <div class="citizen-report-body">
      {suspended && <div class="report-limit report-limit--suspended" role="alert">
        <span class="report-limit-icon is-suspended" aria-hidden="true"><Icon name="blocked" size={22} /></span>
        <h3>{t('sosSuspendedTitle')}</h3>
        <p>{t('reportSuspendedText')}</p>
        {suspensionReason && <p class="sos-suspended-reason">{t('sosSuspendedReason', { reason: suspensionReason })}</p>}
        <p class="report-limit-emergency">{t('sosSuspendedEmergency')}</p>
        <div class="report-limit-actions">
          <a class="report-limit-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={17} /> {t('limitCall', { name: rescueHotline.name })}</a>
          <a class="guest-call-911" href={`tel:${nationalEmergency.number}`}><Icon name="phone" size={16} /> {t('sosCall911')}</a>
          {onOpenStanding && <button type="button" class="standing-action" onClick={onOpenStanding}><Icon name="shield" size={15} /> {t('sosSuspendedAppeal')}</button>}
        </div>
      </div>}
      {!suspended && limit && <div class="report-limit" role="alert">
        <span class="report-limit-icon" aria-hidden="true"><Icon name="clock" size={22} /></span>
        <h3>{t(`limit_${limit}_title`)}</h3>
        <p>{t(`limit_${limit}_text`)}</p>
        <p class="report-limit-emergency">{t('limitEmergency')}</p>
        <div class="report-limit-actions">
          <button type="button" class="report-limit-sos" onClick={onSos}><Icon name="sos" size={18} /> {t('limitSos')}</button>
          <a class="report-limit-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={17} /> {t('limitCall', { name: rescueHotline.name })}</a>
        </div>
      </div>}
      {!suspended && !limit && <>
      <p class="incident-report-prompt">{t('reportPrompt')}</p>
      {(restriction?.level === 'reports_paused' || restriction?.level === 'review') && <p class="report-phone-hint" role="status">
        <Icon name="alert" size={15} />
        <span>{restriction.level === 'reports_paused' && restriction.until
          ? t('reportPausedNotice', { date: new Date(restriction.until).toLocaleDateString() })
          : t('reportReviewNotice')}</span>
        {onOpenStanding && <button type="button" onClick={onOpenStanding}>{t('sosSuspendedAppeal')}</button>}
      </p>}
      {!hasPhone &&<p class="report-phone-hint"><Icon name="phone" size={15} /><span>{t('phoneHint')}</span><button type="button" onClick={onAddPhone}>{t('addPhone')}</button></p>}
      <div class="report-type-grid" role="group" aria-label={t('reportTypeGroup')}>
        {REPORT_CATEGORIES.map((type) => {
          const style = reportTypeStyle(type)
          const name = bilingualReportType(type)
          return <button
            type="button"
            key={type}
            class={`report-type rx-tone--${style.tone}${reportType === type ? ' active' : ''}`}
            aria-pressed={reportType === type}
            aria-label={`${name.en} (${name.tl})`}
            onClick={() => chooseType(type)}
          >
            <span class="report-type-icon"><Icon name={style.icon} size={18} /></span>
            <span class="report-type-text"><span class="report-type-name">{name.en}</span><small class="report-type-sub">{name.tl}</small></span>
          </button>
        })}
      </div>
      {error && <p class="form-error" role="alert" key={error}>{error}</p>}
      <form class="citizen-report-form" onSubmit={submit}>
        {reportType === 'Other' && <label class={`report-other-field${otherError ? ' has-error' : ''}`}>
          {t('otherSpecifyLabel')}
          <input
            ref={otherRef}
            name="report_type_other"
            required
            maxLength={OTHER_MAX}
            autoComplete="off"
            placeholder={t('otherSpecifyPlaceholder')}
            value={otherType}
            aria-invalid={otherError || undefined}
            aria-describedby={otherError ? 'report-other-error' : undefined}
            onInput={(event) => { setOtherType(event.currentTarget.value); if (otherError) setOtherError(false) }}
          />
          {otherError && <small id="report-other-error" class="field-error" role="alert">{t('otherSpecifyRequired')}</small>}
        </label>}
        <label>
          {t('locationLabel')}
          <div class="location-input">
            {/* Two lines, so a full address stays readable on a phone. */}
            <textarea name="location" rows="2" required={!position} minLength={position ? undefined : 2} maxLength="160" placeholder={t('locationPlaceholder')} value={location} onInput={(event) => setLocation(event.currentTarget.value.replace(/\s*\n\s*/g, ' '))} />
            <button type="button" class="location-button" onClick={locate} disabled={isLocating} aria-label={t('useMyLocation')} title={t('useMyLocation')}>
              {isLocating ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="locate" size={18} />}
            </button>
          </div>
        </label>
        {locateStatus.state !== 'idle' && <p class={`locate-status is-${locateStatus.state}`} role={locateStatus.state === 'failed' ? 'alert' : 'status'}>
          {locateStatus.state === 'finding'
            ? <span class="btn-spinner" aria-hidden="true" />
            : <Icon name={locateStatus.state === 'found' ? 'check' : 'alert'} size={15} />}
          <span>{locateStatus.message}</span>
        </p>}
        {lookup.status !== 'idle' && <p class={`address-status address-status--${lookup.status}`} role="status">
          {lookup.status === 'looking' && !lookup.label && <><span class="btn-spinner" aria-hidden="true" /> <span>{t('addressLooking')}</span></>}
          {(lookup.status === 'done' || (lookup.status === 'looking' && lookup.label)) && (lookup.filled
            ? <><Icon name="check" size={14} /> <span>{t('addressFilled')}</span></>
            : <><Icon name="pin" size={14} /> <span>{t('addressSuggest', { address: lookup.label })}</span> <button type="button" onClick={useSuggestedAddress}>{t('addressUse')}</button></>)}
          {(lookup.status === 'failed' || lookup.status === 'timeout') && <>
            <Icon name={lookup.filled ? 'alert' : 'pin'} size={14} />
            <span>{lookup.filled ? t(lookup.status === 'timeout' ? 'addressTimeout' : 'addressFailed') : t('addressSuggest', { address: lookup.label })}</span>
            {!lookup.filled && <button type="button" onClick={useSuggestedAddress}>{t('addressUse')}</button>}
            {navigator.onLine && <button type="button" onClick={() => setLookupAttempt((n) => n + 1)}>{t('addressRetry')}</button>}
          </>}
        </p>}
        <div class="pin-picker-wrap">
          <PinPicker t={t} position={position} onChange={choosePin} onOutside={() => setPinOutside((count) => count + 1)} />
          <div class="pin-picker-caption">
            {pinOutside
              ? <span class="pin-outside" role="status"><Icon name="alert" size={14} /> {t('pinOutside')}</span>
              : position
              ? <><span class="pin-attached"><Icon name="check" size={14} /> {position.source === 'gps' ? t('locationAttached') : t('pinAttached')}</span><button type="button" onClick={() => choosePin(null)}>{t('removePin')}</button></>
              : <span>{t('pinOnMap')}</span>}
          </div>
        </div>

        <div class="photo-field">
          <span class="photo-field-label">{t('photoLabel')}</span>
          {photoPreview && <img class="photo-preview" src={photoPreview} alt="" />}
          {photoFile && <p class={`photo-source is-${photoSource}`}><Icon name={photoSource === 'camera' ? 'check' : 'info'} size={14} /> {t(photoSource === 'camera' ? 'photoTakenNow' : 'photoFromGallery')}</p>}
          <div class="photo-actions">
            <label class="secondary-action photo-button">
              <Icon name="camera" size={18} /> {photoFile ? t('retakePhoto') : t('takePhoto')}
              <input class="photo-camera-input" type="file" accept="image/*" capture="environment" onChange={(event) => choosePhoto(event, 'camera')} />
            </label>
            <label class="photo-gallery-button">
              {t('chooseFromGallery')}
              <input class="photo-gallery-input" type="file" accept="image/*" onChange={(event) => choosePhoto(event, 'gallery')} />
            </label>
            {photoFile && <button type="button" class="photo-remove" onClick={removePhoto}>{t('removePhoto')}</button>}
          </div>
          <p class="photo-hint">{t('photoHint')}</p>
        </div>

        <div class="report-extra">
          <label>
            {t('peopleLabel')}
            <input type="number" min="0" max="10000" inputMode="numeric" value={peopleAffected} onInput={(event) => setPeopleAffected(event.currentTarget.value)} placeholder="0" />
          </label>
          <label class="check-row"><input type="checkbox" checked={inDanger} onChange={(event) => setInDanger(event.currentTarget.checked)} /> {t('dangerLabel')}</label>
          <label class="check-row"><input type="checkbox" checked={vulnerablePeople} onChange={(event) => setVulnerablePeople(event.currentTarget.checked)} /> {t('vulnerableLabel')}</label>
        </div>

        <label>
          {t('notesLabel')}
          <textarea name="notes" required maxLength="1000" rows="3" placeholder={t('notesPlaceholder')} value={notes} onInput={(event) => setNotes(event.currentTarget.value)} />
        </label>
        <button type="submit" class="primary report-submit" disabled={isSubmitting}>
          {isSubmitting && <span class="btn-spinner" aria-hidden="true" />}
          {isSubmitting ? t('submitting') : t('submitReport')}
        </button>
      </form>
      </>}
      </div>
    </section>
  </div>
}
