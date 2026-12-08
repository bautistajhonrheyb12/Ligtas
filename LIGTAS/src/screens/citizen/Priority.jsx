import { useEffect, useState, useRef } from 'preact/hooks'
import { rescueHotline } from '../../lib/hotlines.js'
import { PRIORITY_CATEGORIES, PRIORITY_ICONS, memberCategories } from '../../lib/priority.js'
import { answerPriorityQuestion } from '../../lib/supabase.js'
import { Icon, Logo, useDialogFocus } from '../../lib/ui.jsx'
import { HouseholdEditor, consentIsOld } from './Household.jsx'

// Asked of every citizen once, after signing in. SOS and the rescue hotline
// stay one tap away, so the question never stands between someone and help.
export function PriorityQuestion({ t, lang, setLang, profile, members, onReload, onConsented, onAnswered, onSos, onSignOut, onToast }) {
  const [step, setStep] = useState(members.length ? 'yes' : 'ask')
  const [confirmNo, setConfirmNo] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const hasConsent = Boolean(profile.priority_consent_at) && !consentIsOld(profile)
  // People added who are not in a priority group (the answer is then No).
  const needing = members.filter((member) => memberCategories(member).length > 0).length

  useEffect(() => {
    if (!confirmNo) return undefined
    const timer = setTimeout(() => setConfirmNo(false), 5000)
    return () => clearTimeout(timer)
  }, [confirmNo])

  const answer = async (hasPriority) => {
    setIsSaving(true)
    setError('')
    try {
      await answerPriorityQuestion(hasPriority)
      onAnswered()
    } catch (answerError) {
      setError(answerError.message)
      setIsSaving(false)
    }
  }

  const dialogRef = useRef(null)
  useDialogFocus(dialogRef)
  return <div ref={dialogRef} class="app-gate" role="dialog" aria-modal="true" aria-label={t('priorityQTitle')}>
    <header class="app-gate-bar">
      <span class="app-gate-brand"><Logo small /> LIGTAS</span>
      <div>
        <button type="button" class="app-gate-tool" onClick={() => setLang(lang === 'en' ? 'tl' : 'en')}><Icon name="globe" size={15} /> {t('langToggle')}</button>
        <button type="button" class="app-gate-tool" onClick={onSignOut}>{t('signOut')}</button>
      </div>
    </header>
    <div class="app-gate-scroll">
      <div class="app-gate-emergency">
        <span>{t('priorityEmergency')}</span>
        <div>
          <button type="button" class="app-gate-sos" onClick={onSos}><Icon name="sos" size={16} /> SOS</button>
          <a class="app-gate-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={15} /> {rescueHotline.display}</a>
        </div>
      </div>

      <section class="app-gate-card">
        {step === 'ask' && <>
          <span class="priority-eyebrow">{t('priorityQEyebrow')}</span>
          <h2>{t('priorityQTitle')}</h2>
          <p class="priority-lead">{t('priorityQText')}</p>
          <ul class="priority-category-grid">
            {PRIORITY_CATEGORIES.map((category) => <li key={category}><Icon name={PRIORITY_ICONS[category]} size={26} /><span>{t('priorityNeeds')[category]}</span></li>)}
          </ul>
          {error && <p class="form-error" role="alert">{error}</p>}
          <div class="app-gate-actions">
            <button type="button" class="priority-primary" disabled={isSaving} onClick={() => setStep('yes')}>{t('priorityYes')}</button>
            <button type="button" class={`priority-secondary${confirmNo ? ' is-confirming' : ''}`} disabled={isSaving} onClick={() => confirmNo ? answer(false) : setConfirmNo(true)}>
              {isSaving && <span class="btn-spinner" aria-hidden="true" />}
              {confirmNo ? t('priorityNoConfirm') : t('priorityNo')}
            </button>
          </div>
          <small class="priority-footnote">{t('priorityChangeLater')}</small>
        </>}

        {step === 'yes' && <>
          {members.length === 0 && <button type="button" class="priority-back" onClick={() => { setStep('ask'); setError('') }}>‹ {t('priorityBack')}</button>}
          {hasConsent && <h2>{t('priorityListTitle')}</h2>}
          <HouseholdEditor t={t} lang={lang} members={members} profile={profile} startAdding onConsented={onConsented} onChanged={onReload} onToast={onToast} />
          {hasConsent && <>
            {error && <p class="form-error" role="alert">{error}</p>}
            <button type="button" class="priority-primary priority-finish" disabled={!members.length || isSaving} onClick={() => answer(needing > 0)}>
              {isSaving && <span class="btn-spinner" aria-hidden="true" />}
              {t('priorityFinish')}
            </button>
            {!members.length && <small class="priority-footnote">{t('priorityFinishHint')}</small>}
            {members.length > 0 && !needing && <small class="priority-footnote">{t('hhFinishNoPriority')}</small>}
          </>}
        </>}
      </section>
    </div>
  </div>
}
