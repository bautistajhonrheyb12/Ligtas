import { useEffect, useRef, useState } from 'preact/hooks'
import { DECLARED_NEEDS, HOUSEHOLD_TERMS_DATE, PRIORITY_ICONS, PROOF_ACCEPT, RELATIONSHIPS, ageOf, householdFormProblem, memberCategories } from '../../lib/priority.js'
import { clearPriorityInformation, getPriorityProofUrl, givePriorityConsent, removePriorityMember, saveMyHousehold, savePriorityMember } from '../../lib/supabase.js'
import { Icon, getCurrentPosition } from '../../lib/ui.jsx'
import { ConfirmAction } from '../../components/ConfirmDialog.jsx'
import { PinPicker } from '../../components/PinPicker.jsx'
import { inServiceArea } from '../../lib/santaMaria.js'
import { FamilyCard } from './Family.jsx'

// My household (profile menu): the people who live with the account owner and
// who among them needs help first, the home pin, and the family safety group.
// Residents declare it themselves: no proof is needed, and an administrator's
// verification (optional) never decides whether anyone gets help.

const isoDate = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10)
const formatDate = (value, lang) => new Date(`${value}T00:00:00`).toLocaleDateString(lang === 'tl' ? 'fil-PH' : [], { month: 'short', day: 'numeric', year: 'numeric' })

// Consent given before the household change agreed to less sharing.
export const consentIsOld = (profile) => Boolean(profile?.priority_consent_at) && new Date(profile.priority_consent_at) < HOUSEHOLD_TERMS_DATE

// The categories as small chips (icon and name).
export function CategoryChips({ categories, t }) {
  if (!categories.length) return null
  const names = t('priorityNeeds')
  return <span class="hh-chips">
    {categories.map((category) => <span class={`hh-chip is-${category}`} key={category}><Icon name={PRIORITY_ICONS[category]} size={13} /> {names[category]}</span>)}
  </span>
}

function ageText(member, t) {
  const age = ageOf(member)
  if (age === null) return ''
  return age < 1 ? t('hhAgeUnderOne') : t('priorityAge', { age })
}

// Opens the person's own proof in a new tab through a short-lived link.
function ProofButton({ t, path }) {
  const [failed, setFailed] = useState(false)
  const open = async () => {
    // Opened before the link is fetched so phones do not block it as a pop-up.
    const tab = window.open('', '_blank')
    if (tab) tab.opener = null
    try {
      const url = await getPriorityProofUrl(path)
      if (tab) tab.location.href = url
      else window.location.assign(url)
    } catch {
      tab?.close()
      setFailed(true)
    }
  }
  return <button type="button" class="priority-link" onClick={open} disabled={failed}>
    <Icon name="file" size={14} /> {t('priorityViewProof')}
  </button>
}

const draftFrom = (member) => ({
  id: member?.id ?? null,
  fullName: member?.full_name ?? '',
  relationship: member?.relationship ?? '',
  birthDate: member?.birth_date ?? '',
  birthYear: member?.birth_year && !member?.birth_date ? String(member.birth_year) : '',
  // Only the birth year is known (older entries, or by choice).
  useYear: Boolean(member?.birth_year && !member?.birth_date),
  needs: member?.needs ?? [],
  dueDate: member?.due_date ?? '',
  details: member?.details ?? '',
  proofFile: null,
  oldProofPath: member?.proof_path ?? null,
  removedOldProofPath: null,
  // A supporting document is preferred; a photo of the person is the
  // alternative (a child's photo needs a parent's or guardian's consent).
  proofKind: member?.proof_kind ?? 'document',
  guardianConsent: Boolean(member?.guardian_consent),
})

function MemberForm({ t, member, onSaved, onCancel }) {
  const [draft, setDraft] = useState(() => draftFrom(member))
  const [error, setError] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const year = new Date().getFullYear()
  const edit = (field, value) => {
    setDraft((current) => ({ ...current, [field]: value }))
    setError('')
  }
  const toggleNeed = (need) => edit('needs', draft.needs.includes(need) ? draft.needs.filter((item) => item !== need) : [...draft.needs, need])
  // What LIGTAS will count this person as, worked out as the database does.
  const preview = memberCategories({
    needs: draft.needs,
    birth_date: draft.useYear ? null : draft.birthDate || null,
    birth_year: draft.useYear ? draft.birthYear || null : null,
    due_date: draft.dueDate || null,
    updated_at: new Date().toISOString(),
  })
  const relationships = t('hhRelationships')
  const hasProof = Boolean(draft.proofFile || draft.oldProofPath)
  const isChild = preview.includes('child') || preview.includes('infant')
  const evidenceProblem = () => {
    if (!hasProof || draft.proofKind !== 'photo') return ''
    const isPdf = draft.proofFile ? draft.proofFile.type === 'application/pdf' : /\.pdf$/i.test(draft.oldProofPath ?? '')
    if (isPdf) return t('hhPhotoNotPdf')
    if (isChild && !draft.guardianConsent) return t('hhGuardianNeeded')
    return ''
  }

  const save = async (event) => {
    event.preventDefault()
    const cleanDraft = {
      ...draft,
      birthDate: draft.useYear ? '' : draft.birthDate,
      birthYear: draft.useYear ? draft.birthYear : '',
    }
    const problem = householdFormProblem(cleanDraft, t) || evidenceProblem()
    if (problem) {
      setError(problem)
      return
    }
    setIsSaving(true)
    try {
      onSaved(await savePriorityMember(cleanDraft))
    } catch (saveError) {
      setError(saveError.message)
      setIsSaving(false)
    }
  }

  return <form class="priority-form hh-form" onSubmit={save} noValidate>
    <h3>{member ? t('hhFormEdit') : t('hhFormAdd')}</h3>
    <label>
      {t('priorityNameLabel')}
      <input value={draft.fullName} maxLength="80" autoComplete="off" placeholder={t('priorityNamePlaceholder')} onInput={(event) => edit('fullName', event.currentTarget.value)} />
    </label>
    <label>
      {t('hhRelationshipLabel')}
      <select value={draft.relationship} onChange={(event) => edit('relationship', event.currentTarget.value)}>
        <option value="">{t('hhRelationshipNone')}</option>
        {RELATIONSHIPS.map((key) => <option value={key} key={key}>{relationships[key]}</option>)}
      </select>
    </label>
    {draft.useYear
      ? <label>
        {t('priorityBirthYearOptional')}
        <input type="number" inputMode="numeric" min="1900" max={year} value={draft.birthYear} onInput={(event) => edit('birthYear', event.currentTarget.value)} />
        <button type="button" class="hh-inline-link" onClick={() => edit('useYear', false)}>{t('hhUseBirthDate')}</button>
      </label>
      : <label>
        {t('hhBirthDateLabel')}
        <input type="date" min="1900-01-01" max={isoDate(0)} value={draft.birthDate} onInput={(event) => edit('birthDate', event.currentTarget.value)} />
        <button type="button" class="hh-inline-link" onClick={() => edit('useYear', true)}>{t('hhUseBirthYear')}</button>
      </label>}

    <fieldset class="priority-category-picker hh-needs">
      <legend>{t('hhNeedsLabel')}</legend>
      <small>{t('hhNeedsHelp')}</small>
      {DECLARED_NEEDS.map((need) => <label key={need} class={draft.needs.includes(need) ? 'is-selected' : ''}>
        <input type="checkbox" checked={draft.needs.includes(need)} onChange={() => toggleNeed(need)} />
        <Icon name={PRIORITY_ICONS[need]} size={20} />
        <span>{t('hhNeedNames')[need]}</span>
      </label>)}
    </fieldset>
    {draft.needs.includes('pregnant') && <label>
      {t('hhDueOptional')}
      <input type="date" min={isoDate(-30)} max={isoDate(300)} value={draft.dueDate} onInput={(event) => edit('dueDate', event.currentTarget.value)} />
    </label>}

    <div class="hh-preview" role="status">
      <span>{t('hhCountedAs')}</span>
      {preview.length ? <CategoryChips categories={preview} t={t} /> : <em>{t('hhNoPriority')}</em>}
      <small>{t('hhAgeAuto')}</small>
    </div>

    <label>
      {t('hhAssistanceLabel')}
      <textarea rows="2" maxLength="300" value={draft.details} placeholder={t('hhAssistancePlaceholder')} onInput={(event) => edit('details', event.currentTarget.value)} />
    </label>

    <details class="hh-proof" open={Boolean(draft.oldProofPath || draft.proofFile)}>
      <summary>{t('hhProofOptional')}</summary>
      <small>{t('hhProofHelp')}</small>
      <fieldset class="hh-proof-kind">
        <legend>{t('hhProofKindLabel')}</legend>
        <label class={draft.proofKind === 'document' ? 'is-selected' : ''}>
          <input type="radio" name="proof-kind" value="document" checked={draft.proofKind === 'document'} onChange={() => edit('proofKind', 'document')} />
          <span><b>{t('hhProofDocument')}</b><small>{t('hhProofDocumentHelp')}</small></span>
        </label>
        <label class={draft.proofKind === 'photo' ? 'is-selected' : ''}>
          <input type="radio" name="proof-kind" value="photo" checked={draft.proofKind === 'photo'} onChange={() => edit('proofKind', 'photo')} />
          <span><b>{t('hhProofPhoto')}</b><small>{t('hhProofPhotoHelp')}</small></span>
        </label>
      </fieldset>
      {draft.proofKind === 'photo' && isChild && <label class="hh-guardian">
        <input type="checkbox" checked={draft.guardianConsent} onChange={(event) => edit('guardianConsent', event.currentTarget.checked)} />
        <span>{t('hhGuardianConsent')}</span>
      </label>}
      <small>{draft.proofKind === 'photo' ? t('hhPhotoTypes') : t('priorityProofTypes')}</small>
      <label class={`priority-proof-pick${draft.proofFile ? ' has-file' : ''}`}>
        <input type="file" accept={draft.proofKind === 'photo' ? 'image/*' : PROOF_ACCEPT} onChange={(event) => edit('proofFile', event.currentTarget.files?.[0] ?? null)} />
        <Icon name={draft.proofFile ? 'check' : 'camera'} size={18} />
        <span>{draft.proofFile ? draft.proofFile.name : draft.oldProofPath ? t('priorityProofReplace') : t('priorityProofChoose')}</span>
      </label>
      {(draft.proofFile || draft.oldProofPath) && <button
        type="button"
        class="hh-inline-link"
        onClick={() => setDraft((current) => ({
          ...current,
          proofFile: null,
          removedOldProofPath: current.proofFile ? current.removedOldProofPath : (current.oldProofPath ?? current.removedOldProofPath),
          oldProofPath: current.proofFile ? current.oldProofPath : null,
          proofKind: current.proofFile ? current.proofKind : 'document',
          guardianConsent: current.proofFile ? current.guardianConsent : false,
        }))}
      >{t('hhProofRemove')}</button>}
      {!draft.proofFile && draft.oldProofPath && <small>{t('priorityProofKeep')}</small>}
      {!draft.proofFile && !draft.oldProofPath && draft.removedOldProofPath && <small>{t('hhProofRemoved')}</small>}
    </details>

    {error && <p class="form-error" role="alert" key={error}>{error}</p>}
    <div class="priority-form-actions">
      <button type="button" class="priority-secondary" onClick={onCancel} disabled={isSaving}>{t('cancel')}</button>
      <button type="submit" class="priority-primary" disabled={isSaving}>
        {isSaving && <span class="btn-spinner" aria-hidden="true" />}
        {isSaving ? t('prioritySaving') : t('prioritySave')}
      </button>
    </div>
  </form>
}

function MemberList({ t, lang, members, onEdit, onRemove }) {
  const relationships = t('hhRelationships')
  return <ul class="priority-list hh-list">
    {members.map((member) => {
      const categories = memberCategories(member)
      const facts = [member.relationship ? relationships[member.relationship] : '', ageText(member, t), member.due_date ? t('priorityDue', { date: formatDate(member.due_date, lang) }) : ''].filter(Boolean).join(' · ')
      return <li class={`priority-member hh-member${categories.length ? ' needs-priority' : ''}`} key={member.id}>
        <span class="priority-member-icon"><Icon name={categories.length ? PRIORITY_ICONS[categories[0]] : 'user'} size={20} /></span>
        <div class="priority-member-body">
          <strong>{member.full_name}</strong>
          {facts && <small>{facts}</small>}
          {categories.length ? <CategoryChips categories={categories} t={t} /> : <small class="hh-none">{t('hhNoPriority')}</small>}
          {member.details && <p class="hh-assistance"><b>{t('hhAssistanceShort')}</b> {member.details}</p>}
          {categories.length > 0 && <span class={`hh-verify is-${member.status}`}>
            <Icon name={member.status === 'verified' ? 'check' : 'info'} size={12} />
            {member.status === 'verified' ? t('priorityStatusVerified') : t('hhSelfDeclared')}
          </span>}
          {member.status === 'rejected' && member.review_note && <p class="priority-reason">{t('hhProofDeclined', { reason: member.review_note })}</p>}
          <div class="priority-member-actions">
            {member.proof_path && <ProofButton t={t} path={member.proof_path} />}
            <button type="button" class="priority-link" onClick={() => onEdit(member)}><Icon name="edit" size={14} /> {t('priorityEdit')}</button>
            <ConfirmAction class="priority-link is-danger" onConfirm={() => onRemove(member)} ask={{
              title: t('priorityRemoveAskTitle', { name: member.full_name }),
              message: t('hhRemoveAskText'),
              confirmLabel: t('priorityRemoveAskButton'),
              cancelLabel: t('cancel'),
              icon: 'trash',
            }}><Icon name="trash" size={14} /> {t('priorityRemove')}</ConfirmAction>
          </div>
        </div>
      </li>
    })}
  </ul>
}

// What is shared and with whom, agreed to before anyone is added (and again
// when the wording changed: isUpdate).
export function HouseholdConsent({ t, isUpdate = false, onAgreed }) {
  const [agreed, setAgreed] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const agree = async () => {
    setIsSaving(true)
    setError('')
    try {
      await givePriorityConsent()
      onAgreed()
    } catch (consentError) {
      setError(consentError.message)
      setIsSaving(false)
    }
  }
  return <div class="priority-consent">
    <h3><Icon name="shield" size={18} /> {isUpdate ? t('hhConsentUpdatedTitle') : t('priorityConsentTitle')}</h3>
    {isUpdate && <p class="priority-law">{t('hhConsentUpdatedText')}</p>}
    <ul>
      {t('priorityConsentPoints').map(([lead, text]) => <li key={lead}><b>{lead}:</b> {text}</li>)}
    </ul>
    <p class="priority-law">{t('priorityConsentLaw')}</p>
    <label class="priority-check">
      <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.currentTarget.checked)} />
      <span>{t('priorityConsentCheck')}</span>
    </label>
    {error && <p class="form-error" role="alert">{error}</p>}
    <button type="button" class="priority-primary" disabled={!agreed || isSaving} onClick={agree}>
      {isSaving && <span class="btn-spinner" aria-hidden="true" />}
      {t('priorityConsentButton')}
    </button>
  </div>
}

// Consent first, then the members and the form to add or edit one.
export function HouseholdEditor({ t, lang, members, profile, startAdding = false, onConsented, onChanged, onToast }) {
  const [editing, setEditing] = useState(startAdding && members.length === 0 ? 'new' : null)
  const hasConsent = Boolean(profile?.priority_consent_at)
  const needsNewConsent = consentIsOld(profile)

  if (!hasConsent || needsNewConsent) {
    return <HouseholdConsent t={t} isUpdate={needsNewConsent} onAgreed={() => { onConsented(); if (members.length === 0) setEditing('new') }} />
  }

  const remove = async (member) => {
    try {
      await removePriorityMember(member)
      onToast(t('priorityRemoved'), 'success')
      onChanged()
    } catch (error) {
      onToast(error.message, 'urgent')
    }
  }
  const needing = members.filter((member) => memberCategories(member).length > 0).length

  return <div class="priority-editor">
    {members.length > 0 && <p class="hh-summary">{t('hhSummary', { people: members.length, priority: needing })}</p>}
    {members.length > 0 && <MemberList t={t} lang={lang} members={members} onEdit={setEditing} onRemove={remove} />}
    {editing
      ? <MemberForm
        key={editing === 'new' ? 'new' : editing.id}
        t={t}
        member={editing === 'new' ? null : editing}
        onCancel={() => setEditing(null)}
        onSaved={() => {
          setEditing(null)
          onToast(t('hhSaved'), 'success')
          onChanged()
        }}
      />
      : <button type="button" class="priority-add" onClick={() => setEditing('new')}>
        <Icon name="plus" size={16} /> {members.length ? t('priorityAddAnother') : t('priorityAdd')}
      </button>}
  </div>
}

// The optional home pin and landmark.
function HomeLocation({ t, household, onSaved, onToast }) {
  const hasPin = household?.home_latitude != null
  const savedLandmark = household?.home_landmark?.trim() ?? ''
  const hasHome = hasPin || Boolean(savedLandmark)
  const [isEditing, setIsEditing] = useState(false)
  const [position, setPosition] = useState(hasPin ? { latitude: household.home_latitude, longitude: household.home_longitude } : null)
  const [landmark, setLandmark] = useState(household?.home_landmark ?? '')
  const [note, setNote] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [isLocating, setIsLocating] = useState(false)
  useEffect(() => {
    if (isEditing) return
    setPosition(household?.home_latitude != null ? { latitude: household.home_latitude, longitude: household.home_longitude } : null)
    setLandmark(household?.home_landmark ?? '')
  }, [household?.home_latitude, household?.home_longitude, household?.home_landmark, isEditing])
  // Opened: the map comes fully into view, clear of the page's sticky top bar.
  // Half under the bar, a tap on it would first scroll the page and the pin
  // would land away from the finger.
  const editRef = useRef(null)
  useEffect(() => { if (isEditing) editRef.current?.scrollIntoView({ block: 'nearest' }) }, [isEditing])

  const cancelEdit = () => {
    setPosition(hasPin ? { latitude: household.home_latitude, longitude: household.home_longitude } : null)
    setLandmark(household?.home_landmark ?? '')
    setNote('')
    setIsEditing(false)
  }

  const save = async (clear = false) => {
    setIsSaving(true)
    setNote('')
    try {
      const saved = await saveMyHousehold(clear ? { landmark: '' } : { latitude: position?.latitude ?? null, longitude: position?.longitude ?? null, landmark })
      onSaved(saved)
      if (clear) {
        setPosition(null)
        setLandmark('')
      }
      setIsEditing(false)
      onToast(clear ? t('hhHomeCleared') : t('hhHomeSaved'), 'success')
    } catch (error) {
      setNote(error.message)
    } finally {
      setIsSaving(false)
    }
  }
  const useHere = async () => {
    setIsLocating(true)
    setNote('')
    try {
      const here = await getCurrentPosition()
      if (inServiceArea(here.latitude, here.longitude)) setPosition({ latitude: here.latitude, longitude: here.longitude, accuracy: here.accuracy, source: 'gps' })
      else setNote(t('hhHomeOutside'))
    } catch (error) {
      setNote(error.message)
    } finally {
      setIsLocating(false)
    }
  }

  const summary = hasPin
    ? (savedLandmark ? t('hhHomeSetWith', { landmark: savedLandmark }) : t('hhHomeSet'))
    : (savedLandmark || t('hhHomeNone'))

  return <section class="prepare-card hh-home" id="household-home">
    <h2><Icon name="home" size={18} /> {t('hhHomeTitle')}</h2>
    <p class="prepare-note">{t('hhHomeNote')}</p>
    {!isEditing && <>
      <p class={`hh-home-state${hasHome ? ' is-set' : ''}`}>
        <Icon name={hasHome ? 'pin' : 'info'} size={15} />
        {summary}
      </p>
      <button type="button" class="priority-add" onClick={() => setIsEditing(true)}><Icon name={hasHome ? 'edit' : 'pin'} size={16} /> {hasHome ? t('hhHomeChange') : t('hhHomeAdd')}</button>
    </>}
    {isEditing && <div class="hh-home-edit" ref={editRef}>
      <p class="prepare-note">{t('hhHomeTap')}</p>
      <PinPicker t={t} position={position} onChange={(next) => { setPosition(next); setNote('') }} onOutside={() => setNote(t('hhHomeOutside'))} />
      <button type="button" class="hh-inline-link" onClick={useHere} disabled={isLocating}>
        {isLocating ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="locate" size={14} />} {t('hhHomeUseHere')}
      </button>
      <label>
        {t('hhLandmarkLabel')}
        <input value={landmark} maxLength="160" placeholder={t('hhLandmarkPlaceholder')} onInput={(event) => setLandmark(event.currentTarget.value)} />
      </label>
      {note && <p class="form-error" role="alert">{note}</p>}
      <div class="priority-form-actions">
        <button type="button" class="priority-secondary" onClick={cancelEdit} disabled={isSaving}>{t('cancel')}</button>
        <button type="button" class="priority-primary" onClick={() => save(false)} disabled={isSaving || (!position && !landmark.trim())}>
          {isSaving && <span class="btn-spinner" aria-hidden="true" />} {t('prioritySave')}
        </button>
      </div>
      {hasHome && <button type="button" class="hh-inline-link is-danger" onClick={() => save(true)} disabled={isSaving}>{t('hhHomeRemove')}</button>}
    </div>}
  </section>
}

// The page in the profile menu.
export function HouseholdPage({ t, lang, profile, members, household, family, onReload, onHouseholdSaved, onConsented, onWithdrawn, onToast }) {
  const hasConsent = Boolean(profile?.priority_consent_at) && !consentIsOld(profile)
  const withdraw = async () => {
    try {
      await clearPriorityInformation()
      onWithdrawn()
      onToast(t('hhWithdrawn'), 'success')
    } catch (error) {
      onToast(error.message, 'urgent')
    }
  }
  // Before the household migration the profile has no such field.
  const isAvailable = profile && profile.priority_answered_at !== undefined
  return <div class="citizen-panel prepare-panel hh-page">
    {isAvailable && <section class="prepare-card priority-card" id="household-members">
      <h2><Icon name="users" size={18} /> {t('hhMembersTitle')}</h2>
      <p class="prepare-note">{t('hhMembersNote')}</p>
      <HouseholdEditor t={t} lang={lang} members={members} profile={profile} onConsented={onConsented} onChanged={onReload} onToast={onToast} />
    </section>}
    {isAvailable && hasConsent && <HomeLocation t={t} household={household} onSaved={onHouseholdSaved} onToast={onToast} />}
    {family && <FamilyCard t={t} lang={lang} {...family} />}
    {isAvailable && Boolean(profile.priority_consent_at) && (members.length > 0 || household) && <ConfirmAction class="priority-withdraw" onConfirm={withdraw} ask={{
      title: t('hhWithdrawAskTitle'),
      message: t('hhWithdrawAskText'),
      confirmLabel: t('priorityWithdrawAskButton'),
      cancelLabel: t('cancel'),
      icon: 'trash',
    }}>{t('hhWithdraw')}</ConfirmAction>}
  </div>
}

// Prepare keeps a short way in to the household page.
export function HouseholdLinkCard({ t, members, onOpen }) {
  const needing = members.filter((member) => memberCategories(member).length > 0).length
  return <button type="button" class="prepare-card hh-link" onClick={onOpen}>
    <span class="hh-link-icon" aria-hidden="true"><Icon name="users" size={20} /></span>
    <span class="hh-link-text">
      <strong>{t('hhTitle')}</strong>
      <small>{members.length ? t('hhSummary', { people: members.length, priority: needing }) : t('hhLinkEmpty')}</small>
    </span>
    <Icon name="chevron" size={18} />
  </button>
}
