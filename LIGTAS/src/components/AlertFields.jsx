import { ALERT_TYPES, alertEndText, alertTypeLabel } from '../lib/ui.jsx'
import { translate } from '../lib/i18n.js'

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
export function expiryFor(choice, custom, now = Date.now(), lang = 'en') {
  if (!choice) return { expiresAt: null, error: '' }
  if (choice !== 'custom') return { expiresAt: new Date(now + Number(choice) * 3600000).toISOString(), error: '' }
  if (!custom) return { expiresAt: null, error: translate(lang, 'adExpiryNeedCustom') }
  // A datetime-local value has no time zone, so it is read as local time.
  const end = new Date(custom)
  if (Number.isNaN(end.getTime())) return { expiresAt: null, error: translate(lang, 'adExpiryInvalid') }
  if (end.getTime() < now + MIN_MINUTES * 60000) return { expiresAt: null, error: translate(lang, 'adExpiryTooSoon', { n: MIN_MINUTES }) }
  if (end.getTime() > now + MAX_DAYS * 86400000) return { expiresAt: null, error: translate(lang, 'adExpiryTooLate', { n: MAX_DAYS }) }
  return { expiresAt: end.toISOString(), error: '' }
}

// When the alert ends: a preset, or a chosen date and time. The line below
// always says exactly when it will end.
export function ExpiryField({ choice, onChoiceChange, custom, onCustomChange, now, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const { expiresAt, error } = expiryFor(choice, custom, now, lang)
  const presetLabels = t('adExpiryPresets')
  const choose = (value) => {
    onChoiceChange(value)
    // A sensible starting point: this time tomorrow.
    if (value === 'custom' && !custom) onCustomChange(toLocalInput(new Date(now + 24 * 3600000)))
  }
  return <div class="alert-expiry-field">
    <label>
      {t('adEndsLabel')}
      <select name="expiresIn" value={choice} onChange={(event) => choose(event.currentTarget.value)}>
        {PRESETS.map((value) => <option value={value} key={value}>{presetLabels[value]}</option>)}
      </select>
    </label>
    {choice === 'custom' && <label class="field-reveal">
      {t('adEndDateTime')}
      <input
        type="datetime-local"
        name="expiresAt"
        required
        min={toLocalInput(new Date(now + MIN_MINUTES * 60000))}
        max={toLocalInput(new Date(now + MAX_DAYS * 86400000))}
        value={custom}
        onInput={(event) => onCustomChange(event.currentTarget.value)}
      />
    </label>}
    <p class={`alert-expiry-summary${error ? ' is-error' : ''}`} aria-live="polite">
      {!choice ? t('adStaysUntilEnded') : expiresAt ? t('adEndsSentence', { when: alertEndText(expiresAt, now, lang) }) : error}
    </p>
  </div>
}
