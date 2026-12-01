import { Icon, LoadingCards, timeAgo } from '../../lib/ui.jsx'
import { ConfirmButton } from './AdminPanels.jsx'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { translate } from '../../lib/i18n.js'

// Accounts whose reports failed the location checks, grouped so an admin can
// look into each person once and clear their flags.
export function SecurityPanel({ flags, people, loading, error, onRetry, country, onClear, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const flagLabels = t('adFlagLabels')
  const roles = t('adRoles')
  const open = flags.filter((flag) => !flag.cleared_at)
  const accounts = [...new Set(open.map((flag) => flag.user_id))].map((userId) => ({
    userId,
    person: people.find((item) => item.id === userId),
    items: open.filter((flag) => flag.user_id === userId),
  }))
  const clearedCount = flags.length - open.length
  // The database pauses ordinary reports after 3 open flags within a day.
  const isPaused = (items) => items.filter((flag) => Date.now() - new Date(flag.created_at).getTime() < 86400000).length >= 3

  return <section class="admin-centers-panel admin-security-panel">
    <div class="queue-heading">
      <div><span class="ops-eyebrow">{t('adReportSafety')}</span><h2>{t('adFlaggedAccounts')}</h2></div>
    </div>

    <div class="admin-security-checks">
      <p><Icon name="check" size={15} /><span><b>{t('adLocCheckTitle')}</b> {t('adLocCheckText')}</span></p>
      {country
        ? <p><Icon name="check" size={15} /><span><b>{t('adNetCheckTitle')}</b> {t('adNetCheckText', { country })}</span></p>
        : <p class="is-off"><Icon name="alert" size={15} /><span><b>{t('adNetOffTitle')}</b> {t('adNetOffText')}</span></p>}
    </div>

    <LoadError error={error} onRetry={onRetry} text={t} />
    {loading ? <LoadingCards label={t('adLoadingFlags')} count={2} /> : <div class="admin-security-list">
      {accounts.map(({ userId, person, items }) => {
        const name = person?.display_name || t('adThisAccount')
        const flagCount = t(items.length === 1 ? 'adFlagOne' : 'adFlagMany', { n: items.length })
        return <article class="admin-security-card" key={userId}>
          <div class="admin-security-head">
            <div>
              <strong>{person?.display_name || t('adUnnamedAccount')}</strong>
              <small>{roles[person?.role ?? 'citizen'] ?? person?.role}{person?.barangay ? ` · ${person.barangay}` : ''} · {flagCount}</small>
            </div>
            {person?.phone && <a href={`tel:${person.phone}`}><Icon name="phone" size={13} /> {person.phone}</a>}
          </div>
          <ul>
            {items.map((flag) => <li key={flag.id}>
              <span class={`admin-flag admin-flag--${flag.kind}`}>{flagLabels[flag.kind] ?? flag.kind}</span>
              <span>{flag.detail}</span>
              <small>{flag.report_id ? t('adReportKept') : t('adReportBlocked')} · {timeAgo(flag.created_at, lang)}</small>
            </li>)}
          </ul>
          {isPaused(items) && <p class="admin-security-paused"><Icon name="alert" size={14} /> {t('adPaused')}</p>}
          <ConfirmButton class="admin-security-clear" label={t('adClearFlagsLabel', { name })} onConfirm={() => onClear(userId)} ask={{
            title: t(items.length === 1 ? 'adClearFlagsTitleOne' : 'adClearFlagsTitleMany', { n: items.length, name }),
            message: `${t('adClearFlagsText')} ${isPaused(items) ? t('adClearFlagsPaused') : t('adClearFlagsReviewed')}`,
            confirmLabel: t('adClearFlags'),
            cancelLabel: t('cancel'),
            tone: 'warning',
            icon: 'shield',
          }}>
            <Icon name="check" size={13} /> {t('adClearFlags')}
          </ConfirmButton>
        </article>
      })}
      {accounts.length === 0 && <EmptyState icon="shield">{t('adNoFlagged')}</EmptyState>}
      {clearedCount > 0 && <p class="admin-field-help">{t(clearedCount === 1 ? 'adClearedOne' : 'adClearedMany', { n: clearedCount })}</p>}
    </div>}
  </section>
}
