import { useState } from 'preact/hooks'
import { getPriorityProofUrl } from '../../lib/supabase.js'
import { useConfirm } from '../../components/ConfirmDialog.jsx'
import { Icon, LoadingCards, timeAgo, useFreshIds } from '../../lib/ui.jsx'
import { CHILD_MAX_AGE, PRIORITY_ICONS, SENIOR_AGE, STAFF_LABELS, ageOf, memberCategories } from '../../lib/priority.js'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { translate } from '../../lib/i18n.js'

const FILTERS = ['pending', 'verified', 'rejected', 'all']

const formatDate = (value, lang) => new Date(`${value}T00:00:00`).toLocaleDateString(lang === 'tl' ? 'fil-PH' : [], { month: 'short', day: 'numeric', year: 'numeric' })
const categoryLabel = (category, lang) => translate(lang, 'priorityNeeds')[category] ?? STAFF_LABELS[category]

// Loads the proof through a five-minute link only when the admin asks for it.
function ProofViewer({ path, lang }) {
  const t = (key) => translate(lang, key)
  const [state, setState] = useState({ status: 'idle', url: '' })
  const isPdf = path.toLowerCase().endsWith('.pdf')
  const load = async () => {
    setState({ status: 'loading', url: '' })
    try {
      setState({ status: 'ready', url: await getPriorityProofUrl(path) })
    } catch {
      setState({ status: 'failed', url: '' })
    }
  }
  if (state.status === 'ready' && isPdf) {
    return <a class="admin-chip-button priority-proof-open" href={state.url} target="_blank" rel="noreferrer noopener"><Icon name="file" size={14} /> {t('adOpenPdfProof')}</a>
  }
  if (state.status === 'ready') {
    return <figure class="priority-proof">
      <img src={state.url} alt={t('adProofAlt')} referrerpolicy="no-referrer" />
      <figcaption>
        <a href={state.url} target="_blank" rel="noreferrer noopener">{t('adOpenFullSize')}</a>
        <button type="button" onClick={() => setState({ status: 'idle', url: '' })}>{t('adHide')}</button>
      </figcaption>
    </figure>
  }
  return <button type="button" class="admin-chip-button priority-proof-open" onClick={load} disabled={state.status === 'loading'}>
    {state.status === 'loading' ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="file" size={14} />}
    {state.status === 'failed' ? t('adProofUnavailable') : isPdf ? t('adViewProofPdf') : t('adViewProof')}
  </button>
}

// The evidence a household sent, if any, and the Approve / Reject (or
// Revoke) buttons. Used on the review cards and on each member in the
// household list. Rejecting always asks for a reason; the database checks the
// reviewer is a verified admin and records the decision.
export function ReviewActions({ member, busy, onReview, lang, compact = false }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [confirm, confirmDialog] = useConfirm()
  const proofPath = member.proof_path ?? null
  const hasProof = Boolean(proofPath || member.has_proof)
  const kinds = t('adEvidenceKind')
  const kind = !hasProof ? kinds.none : kinds[member.proof_kind] ?? kinds.legacy
  const reject = async () => {
    const revoking = member.status === 'verified'
    const reason = await confirm({
      title: revoking ? t('adRevokeTitle', { name: member.full_name }) : t(hasProof ? 'adRejectProofTitle' : 'adRejectMemberTitle', { name: member.full_name }),
      message: revoking ? t('adRevokeText') : t(hasProof ? 'adRejectProofText' : 'adRejectMemberText'),
      confirmLabel: revoking ? t('adRevoke') : t('adRejectProof'),
      cancelLabel: t('cancel'),
      reasons: t(hasProof ? 'adProofRejectReasons' : 'adMemberRejectReasons'),
      reasonLabel: t('adReasonHousehold'),
      otherLabel: t('adOtherReason'),
      otherPlaceholder: t('adProofOtherHint'),
      icon: 'x',
    })
    if (reason) onReview(member, 'rejected', reason)
  }
  return <div class={`priority-review-evidence${compact ? ' is-compact' : ''}`}>
    <p class="priority-evidence-kind"><Icon name={hasProof ? (member.proof_kind === 'photo' ? 'camera' : 'file') : 'info'} size={14} /> <b>{kind}</b>
      {member.proof_kind === 'photo' && member.guardian_consent && <span> · {t('adGuardianGiven')}</span>}</p>
    {!hasProof && !compact && <p class="admin-field-help">{t('adNoProofNote')}</p>}
    {member.proof_kind === 'photo' && <p class="admin-field-help">{t('adPhotoCaution')}</p>}
    {proofPath && <ProofViewer key={proofPath} path={proofPath} lang={lang} />}
    <div class="priority-review-actions">
      {member.status !== 'verified' && <button type="button" class="approve-button" disabled={busy} onClick={() => onReview(member, 'verified')} aria-label={compact ? t('adApproveName', { name: member.full_name }) : undefined}><Icon name="check" size={14} /> {t('adApprove')}</button>}
      {member.status !== 'rejected' && <button type="button" class="reject-button" disabled={busy} onClick={reject} aria-label={compact ? t(member.status === 'verified' ? 'adRevokeName' : 'adRejectName', { name: member.full_name }) : undefined}><Icon name="x" size={14} /> {member.status === 'verified' ? t('adRevoke') : t('adReject')}</button>}
    </div>
    {confirmDialog}
  </div>
}

function ReviewCard({ member, busy, onReview, lang, staffName, isFresh = false }) {
  const t = (key, vars) => translate(lang, key, vars)
  const age = ageOf(member)
  // Worked out now, as the database does: a child turns 18, a pregnancy ends.
  const categories = memberCategories(member)
  const lapsed = categories.length === 0
  const proofNeeded = t('adProofNeeded')
  const household = member.household ?? {}
  return <article class={`priority-review-card is-${member.status}${isFresh ? ' is-fresh' : ''}`}>
    <div class="priority-review-head">
      <span class="priority-review-icon"><Icon name={categories.length ? PRIORITY_ICONS[categories[0]] : 'user'} size={20} /></span>
      <div>
        <strong>{member.full_name}</strong>
        <small>
          {categories.map((category) => categoryLabel(category, lang)).join(', ') || t('adHhNoCategory')}
          {age !== null ? ` · ${member.birth_date ? t('priorityAge', { age }) : t('adAgeBorn', { age, year: member.birth_year })}` : ''}
          {member.due_date ? ` · ${t('adDue', { date: formatDate(member.due_date, lang) })}` : ''}
        </small>
      </div>
      <span class={`priority-review-status is-${member.status}`}>{t('adPriorityStatus')[member.status]}</span>
    </div>
    {lapsed && <p class="priority-review-lapsed"><Icon name="clock" size={14} /> {t('adHhLapsed')}</p>}
    <dl class="priority-review-facts">
      <div><dt>{t('adHousehold')}</dt><dd>
        {household.display_name || t('adUnnamedAccount')}{household.barangay ? ` · ${household.barangay}` : ''}
        {household.phone && <a href={`tel:${household.phone}`}><Icon name="phone" size={12} /> {household.phone}</a>}
      </dd></div>
      {categories.some((category) => proofNeeded[category]) && <div><dt>{t('adProofToLookFor')}</dt><dd>{categories.map((category) => proofNeeded[category]).filter(Boolean).join('; ')}</dd></div>}
      {member.details && <div><dt>{t('adDetails')}</dt><dd>{member.details}</dd></div>}
      <div><dt>{member.status === 'pending' ? t('adSent') : t('adReviewed')}</dt><dd>{timeAgo(member.status === 'pending' ? member.updated_at : member.reviewed_at ?? member.updated_at, lang)}{member.status !== 'pending' && member.reviewed_by ? ` · ${t('adReviewedBy', { name: staffName(member.reviewed_by) })}` : ''}</dd></div>
      {member.review_note && <div><dt>{member.status === 'rejected' ? t('adReasonGiven') : t('adNote')}</dt><dd>{member.review_note}</dd></div>}
    </dl>
    <ReviewActions member={member} busy={busy} onReview={onReview} lang={lang} />
  </article>
}

// Every household member waiting for review, with or without a proof
// (persons with disability, pregnant women, senior citizens, children...).
// Verifying adds a mark; help never waits for it and an unverified or
// rejected person still counts on the household's calls and in the ranking.
export function PriorityPanel({ members, loading, error, onRetry, busyId, onReview, staffName = () => '', lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const filterLabels = t('adPriorityFilters')
  const [filter, setFilter] = useState('pending')
  const [search, setSearch] = useState('')
  const fresh = useFreshIds(members, (member) => [member.status, member.updated_at].join('|'), { ready: !loading })
  const count = (status) => members.filter((member) => member.status === status).length
  const query = search.trim().toLowerCase()
  const shown = members
    .filter((member) => filter === 'all' || member.status === filter)
    .filter((member) => !query || `${member.full_name} ${member.household?.display_name ?? ''} ${member.household?.barangay ?? ''} ${memberCategories(member).map((category) => `${STAFF_LABELS[category]} ${categoryLabel(category, lang)}`).join(' ')}`.toLowerCase().includes(query))
    // Waiting: oldest first, so nobody waits longest. Others: most recent first.
    .sort((a, b) => filter === 'pending'
      ? new Date(a.updated_at) - new Date(b.updated_at)
      : new Date(b.reviewed_at ?? b.updated_at) - new Date(a.reviewed_at ?? a.updated_at))
  const households = new Set(members.filter((member) => member.status === 'verified').map((member) => member.user_id)).size

  return <section class="admin-centers-panel priority-review-panel" id="priority-review">
    <div class="queue-heading">
      <div><span class="ops-eyebrow">{t('adPriorityEyebrow')}</span><h2>{t('adPriorityProofs')}</h2></div>
    </div>
    <div class="admin-security-checks">
      <p><Icon name="shield" size={15} /><span><b>{t('adPrivacyTitle')}</b> {t('adPrivacyText')}</span></p>
    </div>
    <div class="priority-review-stats">
      <span><b>{count('pending')}</b> {t('adWaitingWord')}</span>
      <span><b>{count('verified')}</b> {t(households === 1 ? 'adVerifiedHouseholdOne' : 'adVerifiedHouseholdsMany', { n: households })}</span>
      <span><b>{count('rejected')}</b> {t('adRejectedWord')}</span>
    </div>
    <div class="priority-review-tools">
      <div class="rx-segment" role="tablist" aria-label={t('adReviewStatus')}>
        {FILTERS.map((id) => <button type="button" role="tab" key={id} aria-selected={filter === id} class={filter === id ? 'is-active' : ''} onClick={() => setFilter(id)}>
          {filterLabels[id]} <b>{id === 'all' ? members.length : count(id)}</b>
        </button>)}
      </div>
      <input type="search" value={search} placeholder={t('adSearchPriority')} onInput={(event) => setSearch(event.currentTarget.value)} aria-label={t('adSearchPriorityLabel')} />
    </div>
    <LoadError error={error} onRetry={onRetry} text={t} />
    {loading
      ? <LoadingCards label={t('adLoadingPriority')} count={2} />
      : <div class="priority-review-list">
        {shown.map((member) => <ReviewCard key={member.id} member={member} busy={busyId === member.id} onReview={onReview} staffName={staffName} lang={lang} isFresh={fresh.has(member.id)} />)}
        {shown.length === 0 && <EmptyState icon="check">{filter === 'pending' ? t('adNoProofsWaiting') : t('adNothingHere')}</EmptyState>}
      </div>}
    <p class="admin-field-help">{t('adPriorityRules', { senior: SENIOR_AGE, child: CHILD_MAX_AGE + 1 })}</p>
  </section>
}
