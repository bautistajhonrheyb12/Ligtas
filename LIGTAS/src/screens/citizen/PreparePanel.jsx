import { useEffect, useState } from 'preact/hooks'
import { hotlines, nationalEmergency } from '../../lib/hotlines.js'
import { Icon, timeAgo } from '../../lib/ui.jsx'
import { HouseholdLinkCard } from './Household.jsx'
import { contactCard, contactPath, contactSlug } from '../../lib/vcard.js'
import { QuickAccessCard } from '../EmergencyScreen.jsx'

// Prepare holds what helps before and during a disaster: hotlines, a way in
// to My household (family and priority rescue, in the profile menu), the
// go-bag checklist and safety tips. Account
// details and app settings are in the profile (components/Profile.jsx).

const CHECKLIST_KEY = 'ligtas-gobag'

function readChecklist() {
  try {
    return JSON.parse(localStorage.getItem(CHECKLIST_KEY)) ?? []
  } catch {
    return []
  }
}

// "Save contact" beside a hotline: opens the phone's own add-contact screen
// with a contact card (lib/vcard.js), or copies the number. Calling stays the
// main action. LIGTAS cannot know whether the person saved it, so it never
// says it was saved.
function SaveContact({ t, line }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(null)
  const id = `save-${contactSlug(line)}`
  // Offline, the card is made here instead of fetched.
  const openCard = (event) => {
    if (navigator.onLine !== false) return
    event.preventDefault()
    const url = URL.createObjectURL(new Blob([contactCard(line)], { type: 'text/vcard' }))
    const link = Object.assign(document.createElement('a'), { href: url, download: `${contactSlug(line)}.vcf` })
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line.display)
      setCopied('ok')
    } catch {
      // Some phones and in-app browsers refuse the clipboard: the older way.
      const field = Object.assign(document.createElement('textarea'), { value: line.display, readOnly: true })
      field.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
      document.body.append(field)
      field.select()
      let done = false
      try { done = document.execCommand('copy') } catch { done = false }
      field.remove()
      setCopied(done ? 'ok' : 'failed')
    }
  }
  return <>
    <button type="button" class={`hotline-save${open ? ' is-open' : ''}`} aria-expanded={open} aria-controls={id} aria-label={t('saveContactLabel', { name: line.name })} onClick={() => { setOpen(!open); setCopied(null) }}>
      <Icon name="userPlus" size={17} /><span>{t('saveContact')}</span>
    </button>
    {open && <div class="hotline-save-panel" id={id}>
      <a class="hotline-save-open" href={contactPath(line)} type="text/vcard" onClick={openCard}><Icon name="userPlus" size={15} /> {t('saveContactOpen')}</a>
      <button type="button" class="hotline-save-copy" onClick={copy}><Icon name="copy" size={15} /> {t('saveContactCopy')}</button>
      <p class="hotline-save-note" role="status">
        {copied === 'ok' ? t('saveContactCopied', { number: line.display }) : copied === 'failed' ? t('saveContactCopyFailed', { number: line.display }) : t('saveContactNote')}
      </p>
    </div>}
  </>
}

// "I'm safe": the same check-in as before (status Safe, with the position when
// known), which responders and the family see.
function SafetyCheckin({ t, lang, status, saving, onMarkSafe }) {
  const isSafe = status?.status === 'Safe'
  const when = status?.updated_at ? timeAgo(status.updated_at, lang).toLowerCase() : ''
  return <section class="prepare-card safety-checkin" id="safety-checkin">
    <h2><Icon name="heart" size={18} /> {t('checkinTitle')}</h2>
    <p class="prepare-note">{t('checkinText')}</p>
    <p class={`safety-checkin-status${isSafe ? ' is-safe' : status?.status === 'Need help' ? ' is-help' : ''}`} role="status">
      {isSafe ? t('safeMarked', { time: when }) : status?.status === 'Need help' ? t('checkinNeedHelp', { time: when }) : t('checkinNone')}
    </p>
    <button type="button" class={`safe-trigger${isSafe ? ' is-marked' : ''}`} onClick={onMarkSafe} disabled={saving}>
      <span class="safe-trigger-icon">{saving ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name={isSafe ? 'check' : 'heart'} size={22} />}</span>
      <span><strong>{t('safeButton')}</strong><small>{isSafe ? t('safeMarked', { time: when }) : t('safeHint')}</small></span>
    </button>
  </section>
}

// part: 'all', or for guests 'hotlines' (their own tab, with 911 added) or
// 'guides' (the checklist and safety tips).
export function PreparePanel({ t, lang, household, checkin, part = 'all' }) {
  const [packed, setPacked] = useState(readChecklist)
  const [hazard, setHazard] = useState('flood')
  const [phase, setPhase] = useState('before')
  const items = t('checklist')
  const hazards = t('hazards')

  useEffect(() => {
    try {
      localStorage.setItem(CHECKLIST_KEY, JSON.stringify(packed))
    } catch {
      // The checklist simply won't persist on this device.
    }
  }, [packed])

  const toggleItem = (index) => setPacked((current) => current.includes(index)
    ? current.filter((item) => item !== index)
    : [...current, index])

  return <div class="citizen-panel prepare-panel">
    {checkin && <SafetyCheckin t={t} lang={lang} {...checkin} />}

    {part !== 'guides' && <section class="prepare-card">
      <h2><Icon name="phone" size={18} /> {t('hotlinesTitle')}</h2>
      <p class="prepare-note">{t('hotlinesNote')}</p>
      <div class="hotline-list">
        {hotlines.map((line) => <div class="hotline-row" key={line.number}>
          <a class={`hotline rx-tone--${line.tone}`} href={`tel:${line.number}`}>
            <span class="hotline-icon"><Icon name={line.icon} size={18} /></span>
            <span class="hotline-copy"><strong>{line.name}</strong><small>{line.description}</small></span>
            <span class="hotline-number">{line.display}<Icon name="phone" size={14} /></span>
          </a>
          <SaveContact t={t} line={line} />
        </div>)}
        {part === 'hotlines' && <a class="hotline rx-tone--red" href={`tel:${nationalEmergency.number}`}>
          <span class="hotline-icon"><Icon name="phone" size={18} /></span>
          <span class="hotline-copy"><strong>{nationalEmergency.name}</strong><small>{t('hotline911Note')}</small></span>
          <span class="hotline-number">{nationalEmergency.display}<Icon name="phone" size={14} /></span>
        </a>}
      </div>
      <QuickAccessCard t={t} lang={lang} />
    </section>}

    {household && <HouseholdLinkCard t={t} {...household} />}

    {part !== 'hotlines' && <>
    <section class="prepare-card">
      <div class="prepare-card-head">
        <h2><Icon name="bag" size={18} /> {t('checklistTitle')}</h2>
        <span class="prepare-progress">{t('checklistProgress', { done: packed.length, total: items.length })}</span>
      </div>
      <div class="prepare-meter" aria-hidden="true"><i style={{ width: `${packed.length / items.length * 100}%` }} /></div>
      <ul class="checklist">
        {items.map((item, index) => <li key={item}>
          <label class={packed.includes(index) ? 'is-checked' : ''}>
            <input type="checkbox" checked={packed.includes(index)} onChange={() => toggleItem(index)} />
            <span class="checkbox-mark" aria-hidden="true"><Icon name="check" size={14} /></span>
            {item}
          </label>
        </li>)}
      </ul>
    </section>

    <section class="prepare-card">
      <h2><Icon name="shield" size={18} /> {t('tipsTitle')}</h2>
      <div class="hazard-tabs" role="tablist" aria-label={t('tipsTitle')}>
        {Object.entries(hazards).map(([key, value]) => <button type="button" role="tab" aria-selected={hazard === key} class={hazard === key ? 'is-active' : ''} onClick={() => setHazard(key)} key={key}>{value.name}</button>)}
      </div>
      <div class="rx-segment phase-tabs" role="tablist">
        {['before', 'during', 'after'].map((key) => <button type="button" role="tab" aria-selected={phase === key} class={phase === key ? 'is-active' : ''} onClick={() => setPhase(key)} key={key}>{t(key)}</button>)}
      </div>
      <ul class="tip-list" key={`${hazard}-${phase}`}>
        {hazards[hazard][phase].map((tip) => <li key={tip}><Icon name="check" size={16} />{tip}</li>)}
      </ul>
    </section>
    </>}
  </div>
}
