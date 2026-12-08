import { Icon } from '../lib/ui.jsx'
import { PRIORITY_ICONS, countCategories, splitPriority } from '../lib/priority.js'
import { translate } from '../lib/i18n.js'

// The priority categories on a report or SOS call, for rescuers and admins.
// Verified ones were checked against a proof by an admin; the others were
// listed by the household but not checked yet (they count the same). No
// names or documents appear.
export function PriorityTags({ report, lang = 'en' }) {
  const t = (key) => translate(lang, key)
  const split = splitPriority(report)
  const verified = countCategories(split.verified)
  const unverified = countCategories(split.unverified)
  return <>
    {verified.map(([category, count]) => <span class="priority-tag is-verified" key={`v-${category}`} title={t('priorityVerifiedTitle')}>
      <Icon name={PRIORITY_ICONS[category]} size={14} /> {t('priorityNeeds')[category]}{count > 1 ? ` ×${count}` : ''}
    </span>)}
    {unverified.map(([category, count]) => <span class="priority-tag is-pending" key={`p-${category}`} title={t('priorityPendingTitle')}>
      <Icon name={PRIORITY_ICONS[category]} size={14} /> {t('priorityNeeds')[category]}{count > 1 ? ` ×${count}` : ''} · {t('priorityUnverified')}
    </span>)}
  </>
}

export function hasPriority(report) {
  return Boolean(report.priority_needs?.length || report.priority_pending?.length)
}
