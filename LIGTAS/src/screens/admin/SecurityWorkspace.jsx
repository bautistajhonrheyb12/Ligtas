import { useEffect, useState } from 'preact/hooks'
import { Icon } from '../../lib/ui.jsx'
import { translate } from '../../lib/i18n.js'
import { SECURITY_SECTIONS, buildSecurityTabMeta } from '../../lib/securityTabs.js'
import { SecurityPanel } from './SecurityPanel.jsx'
import { AccountStandingRecords, GuestSosSwitch, StandingReviews, buildStandingAccounts } from './StandingPanel.jsx'
import { RescuerReviewPanel } from './RescuerReviewPanel.jsx'
import { SmsPanel } from './SmsPanel.jsx'
import { DrillPanel } from './DrillPanel.jsx'

// Organizes the admin Security dashboard into five compact status-bearing tabs so
// monitoring, abuse review, account suspensions, rescuer oversight and emergency
// controls stay scannable without redundant summary cards above the tabs.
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

  const standingAccounts = buildStandingAccounts(standing)
  const guestSosPaused = standing?.settings?.guest_sos_enabled === false
  const tabMeta = buildSecurityTabMeta({
    security,
    securityLoading,
    networkCountry,
    standingAccounts,
    standingLoaded: standing !== undefined,
    guestSosPaused,
    standingReviews,
    standingReviewError,
    rescuerActions,
  })

  const tabLabels = t('adSecTabs')

  const getTabDetails = (id) => {
    const meta = tabMeta[id]
    if (id === 'monitoring') {
      const statusText = meta.monitoringOn ? t('adSecTabMonitoringOn') : t('adSecTabMonitoringOff')
      const fullStatus = meta.monitoringOn ? t('adSecCardMonitoringOn') : t('adSecCardMonitoringOff')
      return {
        secondary: meta.loading ? t('adSecTabLoading') : statusText,
        tooltip: meta.loading ? tabLabels[id] : t('adSecTabTooltipMonitoring', { count: meta.count, status: fullStatus }),
      }
    }
    if (id === 'abuse') {
      const secondary = meta.loading ? t('adSecTabLoading') : meta.count > 0 ? t('adSecTabAbusePending') : t('adSecTabAbuseClear')
      return {
        secondary,
        tooltip: meta.loading ? tabLabels[id] : meta.count > 0 ? t('adSecTabTooltipAbuse', { count: meta.count }) : t('adSecCardAbuseClear'),
      }
    }
    if (id === 'accounts') {
      const subText = t('adSecTabSuspensionsSub', { suspended: meta.suspendedCount, appeals: meta.openAppealsCount })
      const fullSub = t('adSecCardSuspensionsSub', { suspended: meta.suspendedCount, appeals: meta.openAppealsCount })
      return {
        secondary: meta.loading ? t('adSecTabLoading') : meta.count > 0 ? subText : t('adSecTabSuspensionsClear'),
        tooltip: meta.loading ? tabLabels[id] : meta.count > 0 ? fullSub : t('adSecCardSuspensionsClear'),
      }
    }
    if (id === 'rescuer') {
      const secondary = meta.loading
        ? t('adSecTabLoading')
        : meta.followUpCount > 0
          ? t('adSecTabRescuerFollowUp', { followUp: meta.followUpCount })
          : meta.count > 0
            ? t('adSecTabRescuerPending')
            : t('adSecTabRescuerClear')
      const tooltip = meta.loading
        ? tabLabels[id]
        : (meta.count > 0 || meta.followUpCount > 0)
          ? t('adSecTabTooltipRescuer', { open: meta.count, followUp: meta.followUpCount })
          : t('adSecCardRescuerClear')
      return { secondary, tooltip }
    }
    const secondary = meta.guestSosPaused ? t('adSecTabControlsPaused') : t('adSecTabControlsReady')
    return { secondary, tooltip: `${tabLabels[id]} · ${secondary}` }
  }

  const onTabKeyDown = (event, index) => {
    let nextIndex = -1
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % SECURITY_SECTIONS.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + SECURITY_SECTIONS.length) % SECURITY_SECTIONS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = SECURITY_SECTIONS.length - 1
    if (nextIndex < 0) return
    event.preventDefault()
    const next = SECURITY_SECTIONS[nextIndex]
    setSection(next.id)
    document.getElementById(`sec-tab-${next.id}`)?.focus()
  }

  return <div class="sec-workspace">
    <div class="sec-tabs" role="tablist" aria-label={t('adSecSectionsLabel')}>
      {SECURITY_SECTIONS.map((item, index) => {
        const active = section === item.id
        const meta = tabMeta[item.id]
        const details = getTabDetails(item.id)
        return <button
          type="button"
          key={item.id}
          id={`sec-tab-${item.id}`}
          role="tab"
          aria-selected={active}
          aria-controls={`sec-panel-${item.id}`}
          tabIndex={active ? 0 : -1}
          title={details.tooltip}
          class={`sec-tab${active ? ' is-active' : ''}`}
          onClick={() => setSection(item.id)}
          onKeyDown={(event) => onTabKeyDown(event, index)}
        >
          <span class={`sec-tab-icon is-${meta.statusTone}`} aria-hidden="true">
            <Icon name={item.icon} size={15} />
          </span>
          <span class="sec-tab-copy">
            <span class="sec-tab-top">
              <span class="sec-tab-label">{tabLabels[item.id]}</span>
              {meta.badgeText !== null && <b class={`sec-tab-badge is-${meta.badgeTone}`}>{meta.badgeText}</b>}
            </span>
            <span class="sec-tab-meta">
              {meta.statusTone !== 'neutral' && <span class={`sec-tab-dot is-${meta.statusTone}`} aria-hidden="true" />}
              <span class="sec-tab-meta-text">{details.secondary}</span>
            </span>
          </span>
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
