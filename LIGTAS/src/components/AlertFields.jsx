import { useEffect, useRef, useState } from 'preact/hooks'
import { ALERT_TYPES, Icon, alertEndText, alertTypeLabel, useMinuteClock } from '../lib/ui.jsx'
import { translate } from '../lib/i18n.js'
import { getAlertPhotoUrl, prepareAlertPhoto } from '../lib/supabase.js'

// Phone photos are rarely over 15 MB; larger files are not worth decoding.
const PHOTO_SOURCE_MAX_BYTES = 25 * 1024 * 1024
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']

// An optional photo for a new alert: choose one, see it, replace or remove it
// before sending. file is the prepared photo (lib/supabase.js,
// prepareAlertPhoto) or null; nothing is uploaded until the alert is sent.
export function AlertPhotoField({ file, onChange, disabled = false, lang = 'en' }) {
  const t = (key) => translate(lang, key)
  const [preview, setPreview] = useState('')
  const [error, setError] = useState('')
  const [isPreparing, setIsPreparing] = useState(false)
  useEffect(() => {
    if (!file) {
      setPreview('')
      return undefined
    }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  // Changing the language clears a message shown in the other one.
  useEffect(() => setError(''), [lang])

  const choose = async (event) => {
    const chosen = event.currentTarget.files?.[0]
    // The same file can be chosen again after removing it.
    event.currentTarget.value = ''
    if (!chosen) return
    setError('')
    if (!PHOTO_TYPES.includes(chosen.type)) {
      setError(t('alertPhotoWrongType'))
      return
    }
    if (chosen.size > PHOTO_SOURCE_MAX_BYTES) {
      setError(t('alertPhotoSourceTooLarge'))
      return
    }
    setIsPreparing(true)
    try {
      onChange(await prepareAlertPhoto(chosen))
    } catch (photoError) {
      setError(t(photoError.messageKey ?? 'alertPhotoUnreadable'))
    } finally {
      setIsPreparing(false)
    }
  }
  const input = <input class="alert-photo-input" type="file" accept="image/jpeg,image/png,image/webp" onChange={choose} disabled={disabled || isPreparing} />

  return <div class="alert-photo-field">
    <span class="alert-photo-label">{t('alertPhotoLabel')} <small>{t('alertPhotoOptional')}</small></span>
    <small class="admin-field-help">{t('alertPhotoHelp')}</small>
    {preview && <img class="alert-photo-preview" src={preview} alt={t('alertPhotoPreviewAlt')} />}
    <div class="alert-photo-actions">
      {preview
        ? <>
          <label class={`alert-photo-button${disabled ? ' is-disabled' : ''}`}><Icon name="camera" size={16} /> {t('alertPhotoReplace')}{input}</label>
          <button type="button" class="alert-photo-remove" disabled={disabled} onClick={() => { setError(''); onChange(null) }}><Icon name="x" size={14} /> {t('alertPhotoRemove')}</button>
        </>
        : <label class={`alert-photo-button${disabled || isPreparing ? ' is-disabled' : ''}`}>
          {isPreparing ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="camera" size={16} />} {isPreparing ? t('alertPhotoPreparing') : t('alertPhotoAdd')}{input}
        </label>}
    </div>
    {error && <p class="form-error" role="alert">{error}</p>}
  </div>
}

// An alert's photo on its card. Its link is fetched once the card comes into
// view; a photo that cannot load (offline, or removed) is left out, so the
// alert itself always shows. Tapping opens it full size.
export function AlertPhoto({ path, title, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  const boxRef = useRef(null)
  useEffect(() => {
    setUrl('')
    setFailed(false)
    if (!path) return undefined
    let isActive = true
    const load = () => getAlertPhotoUrl(path).then((link) => { if (isActive) setUrl(link) }, () => { if (isActive) setFailed(true) })
    const box = boxRef.current
    if (!box || !('IntersectionObserver' in window)) {
      load()
      return () => { isActive = false }
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      load()
    }, { rootMargin: '200px' })
    observer.observe(box)
    return () => { isActive = false; observer.disconnect() }
  }, [path])
  if (!path || failed) return null
  if (!url) return <span ref={boxRef} class="alert-photo is-loading" aria-hidden="true" />
  return <a class="alert-photo" href={url} target="_blank" rel="noreferrer" title={t('alertPhotoOpen')}>
    <img src={url} alt={t('alertPhotoAlt', { title })} onError={() => setFailed(true)} />
  </a>
}

// Fields shared by the admin and rescuer alert forms.

// The alert type. "Other" must say what it really is (for example "Chemical
// spill"); that text is shown to everyone instead of "Other". The stored type
// stays in English; the menu shows it in the person's language.
export function AlertTypeField({ type, onTypeChange, other, onOtherChange, lang = 'en' }) {
  const t = (key) => translate(lang, key)
  return <div class="alert-type-field">
    <label>
      {t('alertTypeLabel')}
      <select name="type" value={type} onChange={(event) => onTypeChange(event.currentTarget.value)}>
        {ALERT_TYPES.map((item) => <option key={item} value={item}>{alertTypeLabel({ type: item }, lang)}</option>)}
      </select>
    </label>
    {type === 'Other' && <label class="field-reveal">
      {t('alertOtherLabel')}
      <input
        name="typeOther"
        required
        minLength="2"
        maxLength="60"
        value={other}
        placeholder={t('alertOtherExample')}
        autoFocus
        onInput={(event) => onOtherChange(event.currentTarget.value)}
      />
      <small class="admin-field-help">{t('alertOtherHelp')}</small>
    </label>}
  </div>
}

// '' when the type is fine, otherwise what to fix.
export function alertTypeProblem(type, other, lang = 'en') {
  if (type !== 'Other') return ''
  const text = other.trim()
  if (text.length < 2) return translate(lang, 'alertOtherNeeded')
  if (/^(others?|iba pa)$/i.test(text)) return translate(lang, 'alertOtherNotOther')
  return ''
}

// The choices, in hours ('' never ends); their wording is in adExpiryPresets.
const PRESETS = ['', '3', '6', '12', '24', '72', 'custom']
// The same limits as the database (alerts_validate): from 15 minutes to 30 days ahead.
const MIN_MINUTES = 15
const MAX_DAYS = 30

// The value a datetime-local input uses, in the phone's own time zone.
function toLocalInput(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16)
}

// The end time for a choice: { expiresAt, error }.
export function expiryFor(choice, custom, now = Date.now(), lang = 'en', maxHours = null) {
  if (!choice) return { expiresAt: null, error: '' }
  const maxMs = maxHours ? maxHours * 3600000 : MAX_DAYS * 86400000
  if (choice !== 'custom') {
    const hours = Number(choice)
    if (maxHours && hours > maxHours) return { expiresAt: null, error: translate(lang, 'adExpiryTooLateHours', { n: maxHours }) }
    return { expiresAt: new Date(now + hours * 3600000).toISOString(), error: '' }
  }
  if (!custom) return { expiresAt: null, error: translate(lang, 'adExpiryNeedCustom') }
  // A datetime-local value has no time zone, so it is read as local time.
  const end = new Date(custom)
  if (Number.isNaN(end.getTime())) return { expiresAt: null, error: translate(lang, 'adExpiryInvalid') }
  if (end.getTime() < now + MIN_MINUTES * 60000) return { expiresAt: null, error: translate(lang, 'adExpiryTooSoon', { n: MIN_MINUTES }) }
  if (end.getTime() > now + maxMs) {
    return { expiresAt: null, error: maxHours ? translate(lang, 'adExpiryTooLateHours', { n: maxHours }) : translate(lang, 'adExpiryTooLate', { n: MAX_DAYS }) }
  }
  return { expiresAt: end.toISOString(), error: '' }
}

// When the alert ends: a preset, or a chosen date and time. The line below
// always says exactly when it will end. allowNoEnd: false leaves out "Does not
// expire" (rescuer alerts always end; the database also ends them after 24 hours).
// now: the screen's clock, if it has one.
export function ExpiryField({ choice, onChoiceChange, custom, onCustomChange, now: screenNow, allowNoEnd = true, maxHours = null, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const clock = useMinuteClock()
  const now = screenNow ?? clock
  const maxMs = maxHours ? maxHours * 3600000 : MAX_DAYS * 86400000
  const { expiresAt, error } = expiryFor(choice, custom, now, lang, maxHours)
  const presetLabels = t('adExpiryPresets')
  const visiblePresets = PRESETS.filter((value) => {
    if (!allowNoEnd && !value) return false
    if (maxHours && value && value !== 'custom' && Number(value) > maxHours) return false
    return true
  })
  const choose = (value) => {
    onChoiceChange(value)
    // A sensible starting point: 24 h ahead, or half the allowed cap when capped.
    if (value === 'custom' && !custom) onCustomChange(toLocalInput(new Date(now + (maxHours ? Math.min(12, maxHours) : 24) * 3600000)))
  }
  return <div class="alert-expiry-field">
    <label>
      {t('adEndsLabel')}
      <select name="expiresIn" value={choice} onChange={(event) => choose(event.currentTarget.value)}>
        {visiblePresets.map((value) => <option value={value} key={value}>{presetLabels[value]}</option>)}
      </select>
    </label>
    {choice === 'custom' && <label class="field-reveal">
      {t('adEndDateTime')}
      <input
        type="datetime-local"
        name="expiresAt"
        required
        min={toLocalInput(new Date(now + MIN_MINUTES * 60000))}
        max={toLocalInput(new Date(now + maxMs))}
        value={custom}
        onInput={(event) => onCustomChange(event.currentTarget.value)}
      />
    </label>}
    <p class={`alert-expiry-summary${error ? ' is-error' : ''}`} aria-live="polite">
      {!choice ? t('adStaysUntilEnded') : expiresAt ? t('adEndsSentence', { when: alertEndText(expiresAt, now, lang) }) : error}
    </p>
  </div>
}
