import { useEffect, useState } from 'preact/hooks'
import { Icon } from '../../lib/ui.jsx'
import { translate } from '../../lib/i18n.js'
import { SecurityPanel } from './SecurityPanel.jsx'
import { AccountStandingRecords, GuestSosSwitch, StandingReviews, buildStandingAccounts } from './StandingPanel.jsx'
import { RescuerReviewPanel } from './RescuerReviewPanel.jsx'
import { SmsPanel } from './SmsPanel.jsx'
import { DrillPanel } from './DrillPanel.jsx'

const SECTIONS = [
  { id: 'monitoring', icon: 'shield' },
  { id: 'abuse', icon: 'flag' },
  { id: 'accounts', icon: 'blocked' },
  { id: 'rescuer', icon: 'calls' },
  { id: 'controls', icon: 'send' },
]

// Organizes the admin Security dashboard into a top summary strip and five
// clearly separated sections so monitoring, abuse review, account suspensions,
// rescuer oversight and emergency controls are easy to scan and act on.
export function SecurityWorkspace({
  security,
  securityLoading,
  securityError,
  onRetrySecurity,
  networkCountry,
  onClearFlags,
  standing,
  reports,
  standingError,
  onRetryStanding,
  onRevoke,
  onRestrict,
  onDecide,
  onGuestSos,
  standingReviews,
  standingReviewError,
  onReviewRetry,
  onStandingReview,
  onLoadOlderReviews,
  focusReportId,
  rescuerActions,
  rescuerActionsError,
  onRetryRescuerActions,
  onReviewAction,
  lang = 'en',
}) {
  const t = (key, vars) => translate(lang, key, vars)
  const [section, setSection] = useState(() => (focusReportId ? 'abuse' : 'monitoring'))

  // Deep-links from report cards ("Open account review") switch straight to Abuse prevention.
  useEffect(() => {
    if (focusReportId) setSection('abuse')
  }, [focusReportId])

  const openFlags = (security?.flags ?? []).filter((flag) => !flag.cleared_at)
  const flaggedAccountsCount = new Set(openFlags.map((flag) => flag.user_id)).size
  const pendingReviewsCount = standingReviews?.pending?.length ?? 0
  const standingAccounts = buildStandingAccounts(standing)
  const suspendedCount = standingAccounts.filter((account) => account.restriction?.level === 'suspended').length
  const openAppealsCount = standingAccounts.filter((account) => Boolean(account.openAppeal)).length
  const accountAttentionCount = suspendedCount + openAppealsCount
  const rescuerItems = Array.isArray(rescuerActions) ? rescuerActions : []
  const openRescuerCount = rescuerItems.filter((item) => !item.verdict).length
  const followUpRescuerCount = rescuerItems.filter((item) => item.verdict === 'follow_up').length

  const tabLabels = t('adSecTabs')
  const tabBadges = {
    monitoring: flaggedAccountsCount,
    abuse: pendingReviewsCount,
    accounts: accountAttentionCount,
    rescuer: openRescuerCount,
    controls: 0,
  }
  const tabTones = {
    monitoring: flaggedAccountsCount > 0 ? 'danger' : '',
    abuse: pendingReviewsCount > 0 ? 'warning' : '',
    accounts: suspendedCount > 0 ? 'danger' : openAppealsCount > 0 ? 'warning' : '',
    rescuer: openRescuerCount > 0 ? 'warning' : '',
    controls: '',
  }

  const summaryCards = [
    {
      id: 'monitoring',
      icon: 'shield',
      title: t('adSecCardMonitoring'),
      value: securityLoading ? '–' : flaggedAccountsCount,
      sub: networkCountry ? t('adSecCardMonitoringOn') : t('adSecCardMonitoringOff'),
      tone: flaggedAccountsCount > 0 ? 'danger' : !networkCountry ? 'warning' : 'good',
    },
    {
      id: 'abuse',
      icon: 'flag',
      title: t('adSecCardAbuse'),
      value: !standingReviews && !standingReviewError ? '–' : pendingReviewsCount,
      sub: pendingReviewsCount > 0 ? t('adSecCardAbuseSub') : t('adSecCardAbuseClear'),
      tone: pendingReviewsCount > 0 ? 'warning' : 'good',
    },
    {
      id: 'accounts',
      icon: 'blocked',
      title: t('adSecCardSuspensions'),
      value: standing === undefined ? '–' : accountAttentionCount,
      sub: accountAttentionCount > 0
        ? t('adSecCardSuspensionsSub', { suspended: suspendedCount, appeals: openAppealsCount })
        : t('adSecCardSuspensionsClear'),
      tone: suspendedCount > 0 ? 'danger' : openAppealsCount > 0 ? 'warning' : 'good',
    },
    {
      id: 'rescuer',
      icon: 'calls',
      title: t('adSecCardRescuer'),
      value: rescuerActions === undefined ? '–' : openRescuerCount,
      sub: followUpRescuerCount > 0
        ? t('adSecCardRescuerSub', { followUp: followUpRescuerCount })
        : t('adSecCardRescuerClear'),
      tone: openRescuerCount > 0 || followUpRescuerCount > 0 ? 'warning' : 'good',
    },
  ]

  const onTabKeyDown = (event, index) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const next = SECTIONS[(index + (event.key === 'ArrowRight' ? 1 : -1) + SECTIONS.length) % SECTIONS.length]
    setSection(next.id)
    document.getElementById(`sec-tab-${next.id}`)?.focus()
  }

  return <div class="sec-workspace">
    <div class="sec-summary" role="group" aria-label={t('adSecOverviewLabel')}>
      {summaryCards.map((card) => <button
        type="button"
        key={card.id}
        class={`sec-summary-card is-${card.tone}${section === card.id ? ' is-current' : ''}`}
        onClick={() => setSection(card.id)}
      >
        <div class="sec-summary-top">
          <span class="sec-summary-icon" aria-hidden="true"><Icon name={card.icon} size={17} /></span>
          <strong class="sec-summary-value">{card.value}</strong>
        </div>
        <span class="sec-summary-title">{card.title}</span>
        <small class="sec-summary-sub">{card.sub}</small>
      </button>)}
    </div>

    <div class="sec-tabs" role="tablist" aria-label={t('adSecSectionsLabel')}>
      {SECTIONS.map((item, index) => {
        const active = section === item.id
        const badge = tabBadges[item.id]
        const tone = tabTones[item.id]
        return <button
          type="button"
          key={item.id}
          id={`sec-tab-${item.id}`}
          role="tab"
          aria-selected={active}
          aria-controls={`sec-panel-${item.id}`}
          tabIndex={active ? 0 : -1}
          class={`sec-tab${active ? ' is-active' : ''}`}
          onClick={() => setSection(item.id)}
          onKeyDown={(event) => onTabKeyDown(event, index)}
        >
          <Icon name={item.icon} size={15} />
          <span>{tabLabels[item.id]}</span>
          {badge > 0 && <b class={`sec-tab-badge${tone ? ` is-${tone}` : ''}`}>{badge}</b>}
        </button>
      })}
    </div>

    <div class="sec-tabpanel" id={`sec-panel-${section}`} role="tabpanel" aria-labelledby={`sec-tab-${section}`}>
      {section === 'monitoring' && <SecurityPanel
        flags={security.flags}
        people={security.people}
        loading={securityLoading}
        error={securityError}
        onRetry={onRetrySecurity}
        country={networkCountry}
        onClear={onClearFlags}
        lang={lang}
      />}

      {section === 'abuse' && <StandingReviews
        reviews={standingReviews}
        reviewError={standingReviewError}
        onReviewRetry={onReviewRetry}
        onReview={onStandingReview}
        onLoadOlder={onLoadOlderReviews}
        focusReportId={focusReportId}
        lang={lang}
      />}

      {section === 'accounts' && <AccountStandingRecords
        standing={standing}
        reports={reports}
        loading={standing === undefined}
        error={standingError}
        onRetry={onRetryStanding}
        onRevoke={onRevoke}
        onRestrict={onRestrict}
        onDecide={onDecide}
        lang={lang}
      />}

      {section === 'rescuer' && <RescuerReviewPanel
        actions={rescuerActions}
        loading={rescuerActions === undefined}
        error={rescuerActionsError}
        onRetry={onRetryRescuerActions}
        onReview={onReviewAction}
        lang={lang}
      />}

      {section === 'controls' && <div class="sec-stack">
        <p class="sec-controls-intro"><Icon name="info" size={15} /> <span>{t('adSecControlsNotice')}</span></p>
        <GuestSosSwitch enabled={standing?.settings?.guest_sos_enabled} onChange={onGuestSos} lang={lang} />
        <SmsPanel lang={lang} />
        <DrillPanel lang={lang} />
      </div>}
    </div>
  </div>
}
