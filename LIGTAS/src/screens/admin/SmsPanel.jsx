import { useEffect, useState } from 'preact/hooks'
import { Icon, timeAgo } from '../../lib/ui.jsx'
import { translate } from '../../lib/i18n.js'
import { ConfirmAction } from '../../components/ConfirmDialog.jsx'
import { LoadError } from '../../components/States.jsx'
import { getSmsOutbox, getSmsSettings, retrySms, saveSmsSettings } from '../../lib/supabase.js'
import { PhoneInput } from '../../components/PhoneInput.jsx'

// The database's refusals, translated.
const ERRORS = [
  [/dispatch mobile number/i, 'adSmsDispatchNumberNeeded'],
  [/who monitors/i, 'adSmsDispatchWhoNeeded'],
  [/sms_settings_dispatch_number_check|dispatch_number/i, 'adSmsDispatchNumberNeeded'],
  [/failed or unknown text from the last hour/i, 'adSmsRetryTooOld'],
]
const say = (t, error) => {
  const known = ERRORS.find(([pattern]) => pattern.test(error?.message ?? ''))
  return known ? t(known[1]) : error?.message ?? String(error)
}
const NUMBER_FIELDS = [['per_report_cap', 1, 20], ['per_owner_daily_cap', 1, 50], ['daily_cap', 1, 5000], ['monthly_cap', 1, 100000]]

// Text messages (SMS) about an SOS: off, test mode or live; who gets them;
// limits; and the most recent texts with their delivery state. Live texts
// cost money and go to real phones, so turning them on asks first, and the
// send-sms function still refuses until the provider's secrets are set.
export function SmsPanel({ lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [settings, setSettings] = useState(undefined)
  const [draft, setDraft] = useState(null)
  const [outbox, setOutbox] = useState([])
  const [error, setError] = useState('')
  const [note, setNote] = useState(null)
  const [saving, setSaving] = useState(false)

  const load = () => {
    setError('')
    getSmsSettings().then((value) => { setSettings(value); setDraft(value) }).catch((loadError) => setError(loadError.message))
    getSmsOutbox(30).then((rows) => setOutbox(rows ?? [])).catch(() => {})
  }
  useEffect(load, [])

  if (settings === null) return <section class="admin-centers-panel sms-panel"><p class="admin-field-help">{t('adSmsUnavailable')}</p></section>

  const save = async (changes) => {
    setSaving(true)
    setNote(null)
    try {
      const saved = await saveSmsSettings(changes)
      setSettings(saved)
      const isModeOnly = 'mode' in changes && Object.keys(changes).length === 1
      setDraft((current) => (isModeOnly && current
        ? { ...current, mode: saved.mode, live_approved_at: saved.live_approved_at }
        : saved))
      setNote({ key: 'adSmsSaved' })
    } catch (saveError) {
      setNote({ text: say(t, saveError), isError: true })
    } finally {
      setSaving(false)
    }
  }
  const saveForm = (event) => {
    event.preventDefault()
    const changes = {
      sos_contacts: draft.sos_contacts,
      status_updates: draft.status_updates,
      dispatch_enabled: draft.dispatch_enabled,
      dispatch_number: draft.dispatch_number || null,
      dispatch_monitored_by: draft.dispatch_monitored_by?.trim() || null,
    }
    for (const [key, min, max] of NUMBER_FIELDS) changes[key] = Math.min(max, Math.max(min, Math.round(Number(draft[key]) || min)))
    save(changes)
  }
  const retry = async (row) => {
    try {
      await retrySms(row.id)
      load()
    } catch (retryError) {
      setNote({ text: say(t, retryError), isError: true })
    }
  }
  const set = (key) => (event) => setDraft({ ...draft, [key]: event.currentTarget.type === 'checkbox' ? event.currentTarget.checked : event.currentTarget.value })
  const mode = settings?.mode ?? 'off'

  return <section class="admin-centers-panel sms-panel" aria-labelledby="sms-panel-title">
    <div class="queue-heading">
      <div><span class="ops-eyebrow">{t('adSmsEyebrow')}</span><h2 id="sms-panel-title">{t('adSmsTitle')}</h2></div>
    </div>
    <p class="admin-field-help">{t('adSmsIntro')}</p>
    <LoadError error={error} onRetry={load} text={t} />
    {settings === undefined && !error && <p class="admin-field-help"><span class="btn-spinner" aria-hidden="true" /> {t('adSmsLoading')}</p>}
    {settings && draft && <>
      <div class="sms-mode" role="group" aria-label={t('adSmsModeLabel')}>
        <p class={`sms-mode-state is-${mode}`}><Icon name={mode === 'live' ? 'send' : mode === 'mock' ? 'info' : 'x'} size={14} /> {t(`adSmsMode_${mode}`)}</p>
        <div class="sms-mode-actions">
          {mode !== 'off' && <button type="button" class="standing-action" disabled={saving} onClick={() => save({ mode: 'off' })}>{t('adSmsTurnOff')}</button>}
          {mode !== 'mock' && <button type="button" class="standing-action is-good" disabled={saving} onClick={() => save({ mode: 'mock' })}>{t('adSmsUseTest')}</button>}
          {mode !== 'live' && <ConfirmAction class="standing-action is-warning" disabled={saving} onConfirm={() => save({ mode: 'live' })} ask={{
            title: t('adSmsLiveAsk'),
            message: t('adSmsLiveAskText'),
            confirmLabel: t('adSmsGoLive'),
            cancelLabel: t('cancel'),
            tone: 'danger',
            icon: 'send',
          }}>{t('adSmsGoLive')}</ConfirmAction>}
        </div>
        {mode === 'live' && settings.live_approved_at && <p class="admin-field-help">{t('adSmsLiveSince', { time: timeAgo(settings.live_approved_at, lang).toLowerCase() })}</p>}
      </div>

      <form class="standing-settings sms-settings" onSubmit={saveForm}>
        <h3>{t('adSmsWhoTitle')}</h3>
        <label class="sms-check"><input type="checkbox" checked={draft.sos_contacts} onChange={set('sos_contacts')} /> <span>{t('adSmsContacts')}</span></label>
        <label class="sms-check"><input type="checkbox" checked={draft.status_updates} onChange={set('status_updates')} /> <span>{t('adSmsStatusUpdates')}</span></label>
        <label class="sms-check"><input type="checkbox" checked={draft.dispatch_enabled} onChange={set('dispatch_enabled')} /> <span>{t('adSmsDispatch')}</span></label>
        <label>{t('adSmsDispatchNumber')}<PhoneInput class="phone-field phone-field--boxed" value={draft.dispatch_number ?? ''} onChange={(value) => setDraft({ ...draft, dispatch_number: value })} title={t('adSmsDispatchNumberNeeded')} autoComplete="off" /></label>
        <label>{t('adSmsDispatchWho')}<input maxLength="120" value={draft.dispatch_monitored_by ?? ''} onInput={set('dispatch_monitored_by')} placeholder={t('adSmsDispatchWhoHint')} /></label>
        <p class="admin-field-help sms-dispatch-help">{t('adSmsDispatchHelp')}</p>
        <h3>{t('adSmsLimitsTitle')}</h3>
        {NUMBER_FIELDS.map(([key, min, max]) => <label key={key}>{t(`adSms_${key}`)}<input type="number" min={min} max={max} value={draft[key]} onInput={set(key)} /></label>)}
        <button type="submit" class="standing-action is-good" disabled={saving}>{t('adSmsSave')}</button>
        {note && <p class={note.isError ? 'admin-inline-error' : 'admin-field-help'} role="status">{note.key ? t(note.key) : note.text}</p>}
      </form>

      <div class="queue-heading">
        <h3 class="sms-outbox-title">{t('adSmsRecent')}</h3>
        <button type="button" class="standing-action" onClick={load}>{t('adHhRefresh')}</button>
      </div>
      {outbox.length === 0 ? <p class="admin-field-help">{t('adSmsNone')}</p> : <div class="sms-outbox-wrap"><table class="sms-outbox">
        <thead><tr><th>{t('adSmsWhen')}</th><th>{t('adSmsRef')}</th><th>{t('adSmsTo')}</th><th>{t('adSmsState')}</th><th><span class="sr-only">{t('adSmsActions')}</span></th></tr></thead>
        <tbody>
          {outbox.map((row) => <tr key={row.id}>
            <td>{timeAgo(row.created_at, lang)}</td>
            <td>{row.report_ref ?? '—'}</td>
            <td>{row.recipient_masked}<small>{t(row.recipient_kind === 'dispatch' ? 'adSmsToDispatch' : 'adSmsToContact')}{row.kind === 'status_update' ? ` · ${t('adSmsUpdate')}` : ''}</small></td>
            <td><span class={`sms-state is-${row.status}`}>{t(`adSmsState_${row.status}`)}</span>{row.mode === 'mock' && <small>{t('adSmsTest')}</small>}{row.last_error && <small class="sms-error">{row.last_error}</small>}</td>
            <td>{['failed', 'unknown'].includes(row.status) && Date.now() - Date.parse(row.created_at) < 3600000 && <ConfirmAction class="standing-action" onConfirm={() => retry(row)} ask={{
              title: t('adSmsRetryAsk'),
              message: t(row.status === 'unknown' ? 'adSmsRetryUnknownText' : 'adSmsRetryText'),
              confirmLabel: t('adSmsRetry'),
              cancelLabel: t('cancel'),
              tone: row.status === 'unknown' ? 'warning' : undefined,
              icon: 'send',
            }}>{t('adSmsRetry')}</ConfirmAction>}</td>
          </tr>)}
        </tbody>
      </table></div>}
    </>}
  </section>
}
