import { useEffect, useState } from 'preact/hooks'
import { deleteEmergencyContact, getSmsAvailability, getSmsForReport, isNetworkError, listEmergencyContacts, saveEmergencyContact } from '../../lib/supabase.js'
import { formatLocalDigits, isValidMobile } from '../../lib/phone.js'
import { Icon } from '../../lib/ui.jsx'
import { ConfirmAction } from '../../components/ConfirmDialog.jsx'
import { PhoneInput } from '../../components/PhoneInput.jsx'

const MAX_CONTACTS = 5
// The database's refusals, translated.
const ERRORS = [
  [/Philippine mobile/i, 'ecPhoneInvalid'],
  [/up to 5/i, 'ecTooMany'],
  [/duplicate key|unique/i, 'ecDuplicate'],
  [/contact's name/i, 'ecNameNeeded'],
]
const problemKey = (error) => (isNetworkError(error) ? 'ecOffline' : ERRORS.find(([pattern]) => pattern.test(error?.message ?? ''))?.[1] ?? null)

const empty = { id: null, name: '', relationship: '', phone: '', smsOptIn: false }

// "Emergency contacts" (profile): people LIGTAS can text when the citizen
// sends an SOS, if they agreed. Only the citizen sees this list. What the
// screen promises follows whether texts are really on (sms_available).
export function EmergencyContactsPage({ t, onToast }) {
  const [contacts, setContacts] = useState(undefined)
  const [availability, setAvailability] = useState('off')
  const [form, setForm] = useState(null)
  const [problem, setProblem] = useState('')
  const [saving, setSaving] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)

  const load = () => {
    setLoadFailed(false)
    listEmergencyContacts().then(setContacts).catch(() => setLoadFailed(true))
    getSmsAvailability().then(setAvailability).catch(() => {})
  }
  useEffect(load, [])

  const save = async (event) => {
    event.preventDefault()
    const name = form.name.replace(/\s+/g, ' ').trim()
    if (!name) return setProblem(t('ecNameNeeded'))
    if (!isValidMobile(form.phone)) return setProblem(t('ecPhoneInvalid'))
    setSaving(true)
    setProblem('')
    try {
      await saveEmergencyContact({ ...form, name, relationship: form.relationship.trim() })
      setForm(null)
      onToast?.(t('ecSaved'), 'success')
      load()
    } catch (error) {
      const key = problemKey(error)
      setProblem(key ? t(key) : error.message)
    } finally {
      setSaving(false)
    }
  }
  const remove = async (contact) => {
    try {
      await deleteEmergencyContact(contact.id)
      onToast?.(t('ecRemoved'), 'success')
      load()
    } catch (error) {
      const key = problemKey(error)
      onToast?.(key ? t(key) : error.message, 'urgent')
    }
  }

  const note = availability === 'live' ? t('ecNoteLive') : availability === 'mock' ? t('ecNoteTest') : t('ecNoteOff')
  return <div class="citizen-panel prepare-panel ec-page">
    <section class="prepare-card" aria-labelledby="ec-title">
      <h2 id="ec-title"><Icon name="phone" size={18} /> {t('ecTitle')}</h2>
      <p class="prepare-note">{t('ecIntro')}</p>
      <p class={`ec-availability is-${availability}`} role="note"><Icon name={availability === 'live' ? 'check' : 'info'} size={15} /> {note}</p>
      {contacts === null && <p class="prepare-note">{t('ecNotReady')}</p>}
      {loadFailed && <p class="form-error" role="alert">{t('ecLoadFailed')} <button type="button" class="ec-link" onClick={load}>{t('tryAgain')}</button></p>}
      {contacts === undefined && !loadFailed && <p class="prepare-note"><span class="btn-spinner" aria-hidden="true" /> {t('ecLoading')}</p>}
      {Array.isArray(contacts) && <>
        {contacts.length === 0 && !form && <p class="ec-empty">{t('ecEmpty')}</p>}
        <ul class="ec-list">
          {contacts.map((contact) => <li key={contact.id} class="ec-item">
            <span class="ec-who">
              <strong>{contact.name}</strong>
              <small>{[contact.relationship, `+63 ${formatLocalDigits(contact.phone)}`].filter(Boolean).join(' · ')}</small>
              <em class={`ec-sms ${contact.sms_opt_in ? 'is-on' : 'is-off'}`}>{contact.sms_opt_in ? t('ecGetsSms') : t('ecNoSms')}</em>
            </span>
            <span class="ec-actions">
              <button type="button" class="ec-link" onClick={() => { setProblem(''); setForm({ id: contact.id, name: contact.name, relationship: contact.relationship ?? '', phone: contact.phone, smsOptIn: contact.sms_opt_in }) }} aria-label={t('ecEditLabel', { name: contact.name })}><Icon name="edit" size={15} /></button>
              <ConfirmAction class="ec-link is-danger" label={t('ecRemoveLabel', { name: contact.name })} onConfirm={() => remove(contact)} ask={{
                title: t('ecRemoveAsk', { name: contact.name }),
                message: t('ecRemoveAskText'),
                confirmLabel: t('ecRemove'),
                cancelLabel: t('cancel'),
                icon: 'trash',
              }}><Icon name="trash" size={15} /></ConfirmAction>
            </span>
          </li>)}
        </ul>
        {!form && contacts.length < MAX_CONTACTS && <button type="button" class="ec-add" onClick={() => { setProblem(''); setForm({ ...empty }) }}><Icon name="userPlus" size={16} /> {t('ecAdd')}</button>}
        {!form && contacts.length >= MAX_CONTACTS && <p class="prepare-note">{t('ecTooMany')}</p>}
        {form && <form class="ec-form" onSubmit={save} noValidate>
          <h3>{form.id ? t('ecEditTitle') : t('ecAddTitle')}</h3>
          <label class="guest-label">{t('ecName')}<input class="sos-input" maxLength="80" value={form.name} onInput={(event) => setForm({ ...form, name: event.currentTarget.value })} autocomplete="off" /></label>
          <label class="guest-label">{t('ecRelationship')}<input class="sos-input" maxLength="40" value={form.relationship} onInput={(event) => setForm({ ...form, relationship: event.currentTarget.value })} placeholder={t('ecRelationshipHint')} autocomplete="off" /></label>
          <label class="guest-label">{t('ecPhone')}<PhoneInput class="phone-field phone-field--boxed" value={form.phone} onChange={(phone) => setForm({ ...form, phone })} title={t('ecPhoneInvalid')} autoComplete="off" /></label>
          <label class="ec-consent">
            <input type="checkbox" checked={form.smsOptIn} onChange={(event) => setForm({ ...form, smsOptIn: event.currentTarget.checked })} />
            <span>{t('ecConsent')}</span>
          </label>
          {problem && <p class="form-error" role="alert">{problem}</p>}
          <div class="ec-form-actions">
            <button type="button" class="sos-cancel" onClick={() => { setForm(null); setProblem('') }}>{t('cancel')}</button>
            <button type="submit" class="ec-save" disabled={saving}>{saving && <span class="btn-spinner" aria-hidden="true" />}{t('ecSave')}</button>
          </div>
        </form>}
      </>}
    </section>
  </div>
}

// Under the person's own open SOS: what happened to the texts to their
// contacts, kept apart from the SOS itself (a text failing never changes it).
// Shows nothing when no text was queued.
export function SmsStatusLine({ t, reportId }) {
  const [rows, setRows] = useState([])
  useEffect(() => {
    if (!reportId) return undefined
    let stopped = false
    let timer = null
    let pending = false
    const load = () => getSmsForReport(reportId).then((list) => {
      if (stopped) return
      const own = list.filter((row) => row.kind === 'sos_created')
      setRows(own)
      pending = own.some((row) => ['queued', 'sending', 'submitted'].includes(row.status))
      // Looked at again while some are still on their way.
      if (pending) {
        timer = setTimeout(() => { if (document.visibilityState === 'visible') load() }, 15000)
      }
    }).catch(() => {})
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && pending) {
        clearTimeout(timer)
        load()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    load()
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [reportId])
  if (!rows.length) return null
  const isTest = rows.every((row) => row.mode === 'mock')
  const count = (states) => rows.filter((row) => states.includes(row.status)).length
  const sent = count(['submitted', 'delivered'])
  const waiting = count(['queued', 'sending'])
  const failed = count(['failed'])
  const unknown = count(['unknown'])
  const parts = [
    sent && t(isTest ? 'smsTestRecorded' : 'smsSent', { n: sent }),
    waiting && t('smsWaiting', { n: waiting }),
    unknown && t('smsUnknown', { n: unknown }),
    failed && t('smsFailed', { n: failed }),
  ].filter(Boolean)
  return <p class={`sms-status${failed ? ' has-failed' : ''}`} role="status">
    <Icon name="send" size={14} /> <span><b>{t('smsTitle')}</b> {parts.join(' · ')}{isTest && <em> {t('smsTestNote')}</em>}</span>
  </p>
}
