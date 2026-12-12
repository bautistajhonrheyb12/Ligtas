import { Icon, LoadingCards, timeAgo } from '../../lib/ui.jsx'
import { ConfirmButton } from './AdminPanels.jsx'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { translate } from '../../lib/i18n.js'

// Security monitoring checks and accounts whose reports failed location or
// network checks, separated into clear Monitoring and Flagged Activities blocks.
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

  return <div class="sec-stack">
    <section class="admin-centers-panel sec-panel" aria-labelledby="sec-monitoring-title">
      <div class="sec-panel-head">
        <div>
          <span class="ops-eyebrow">{t('adReportSafety')}</span>
          <h2 id="sec-monitoring-title">{t('adSecMonitoringTitle')}</h2>
        </div>
      </div>

      <div class="sec-checks-grid">
        <article class="sec-check-card is-on">
          <div class="sec-check-top">
            <span class="sec-check-icon" aria-hidden="true"><Icon name="locate" size={16} /></span>
            <strong>{t('adLocCheckTitle')}</strong>
            <span class="sec-badge is-good">{t('adSecStatusActive')}</span>
          </div>
          <p>{t('adLocCheckText')}</p>
        </article>
        <article class={`sec-check-card ${country ? 'is-on' : 'is-off'}`}>
          <div class="sec-check-top">
            <span class="sec-check-icon" aria-hidden="true"><Icon name={country ? 'globe' : 'alert'} size={16} /></span>
            <strong>{country ? t('adNetCheckTitle') : t('adNetOffTitle')}</strong>
            <span class={`sec-badge ${country ? 'is-good' : 'is-warning'}`}>{country ? t('adSecStatusActive') : t('adSecStatusOff')}</span>
          </div>
          <p>{country ? t('adNetCheckText', { country }) : t('adNetOffText')}</p>
        </article>
      </div>
    </section>

    <section class="admin-centers-panel sec-panel admin-security-panel" aria-labelledby="sec-flagged-title">
      <div class="sec-panel-head">
        <div>
          <span class="ops-eyebrow">{t('adReportSafety')}</span>
          <h2 id="sec-flagged-title">
            {t('adFlaggedAccounts')}
            {!loading && <span class={`admin-count-chip${accounts.length > 0 ? ' is-danger' : ''}`}>{accounts.length}</span>}
          </h2>
        </div>
        {clearedCount > 0 && <span class="sec-meta-pill">{t(clearedCount === 1 ? 'adClearedOne' : 'adClearedMany', { n: clearedCount })}</span>}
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
                <small>{roles[person?.role ?? 'citizen'] ?? person?.role}{person?.barangay ? ` · ${person.barangay}` : ''}</small>
              </div>
              <div class="admin-security-head-right">
                <span class="sec-badge is-danger">{flagCount}</span>
                {person?.phone && <a href={`tel:${person.phone}`}><Icon name="phone" size={13} /> {person.phone}</a>}
              </div>
            </div>
            <ul>
              {items.map((flag) => <li key={flag.id}>
                <div class="admin-security-flag-row">
                  <span class={`admin-flag admin-flag--${flag.kind}`}>{flagLabels[flag.kind] ?? flag.kind}</span>
                  <small>{flag.report_id ? t('adReportKept') : t('adReportBlocked')} · {timeAgo(flag.created_at, lang)}</small>
                </div>
                <span class="admin-security-flag-detail">{flag.detail}</span>
              </li>)}
            </ul>
            <div class="admin-security-foot">
              <ConfirmButton class="admin-security-clear" label={t('adClearFlagsLabel', { name })} onConfirm={() => onClear(userId)} ask={{
                title: t(items.length === 1 ? 'adClearFlagsTitleOne' : 'adClearFlagsTitleMany', { n: items.length, name }),
                message: t('adClearFlagsText'),
                confirmLabel: t('adClearFlags'),
                cancelLabel: t('cancel'),
                tone: 'warning',
                icon: 'shield',
              }}>
                <Icon name="check" size={13} /> {t('adClearFlags')}
              </ConfirmButton>
            </div>
          </article>
        })}
        {accounts.length === 0 && <EmptyState icon="shield">{t('adNoFlagged')}</EmptyState>}
      </div>}
    </section>
  </div>
}
