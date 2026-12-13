// Pure metadata computation for the five Admin Security navigation tabs so
// count badges, monitoring indicators, and status tones stay consistent and
// unit-testable without adding extra API queries or state.

export const SECURITY_SECTIONS = [
  { id: 'monitoring', icon: 'shield' },
  { id: 'abuse', icon: 'flag' },
  { id: 'accounts', icon: 'blocked' },
  { id: 'rescuer', icon: 'calls' },
  { id: 'controls', icon: 'send' },
]

export function buildSecurityTabMeta({
  security,
  securityLoading,
  networkCountry,
  standingAccounts,
  standingLoaded,
  guestSosPaused,
  standingReviews,
  standingReviewError,
  rescuerActions,
}) {
  const openFlags = (security?.flags ?? []).filter((flag) => !flag.cleared_at)
  const flaggedAccountsCount = new Set(openFlags.map((flag) => flag.user_id)).size
  const pendingReviewsCount = standingReviews?.pending?.length ?? 0

  const accounts = Array.isArray(standingAccounts) ? standingAccounts : []
  const suspendedCount = accounts.filter((account) => account.restriction?.level === 'suspended').length
  const openAppealsCount = accounts.filter((account) => Boolean(account.openAppeal)).length
  const accountAttentionCount = suspendedCount + openAppealsCount

  const rescuerItems = Array.isArray(rescuerActions) ? rescuerActions : []
  const openRescuerCount = rescuerItems.filter((item) => !item.verdict).length
  const followUpRescuerCount = rescuerItems.filter((item) => item.verdict === 'follow_up').length

  const abuseLoading = !standingReviews && !standingReviewError
  const accountsLoading = !standingLoaded
  const rescuerLoading = rescuerActions === undefined

  return {
    monitoring: {
      count: flaggedAccountsCount,
      loading: Boolean(securityLoading),
      badgeText: securityLoading ? '–' : String(flaggedAccountsCount),
      badgeTone: flaggedAccountsCount > 0 ? 'danger' : 'neutral',
      statusTone: securityLoading
        ? 'neutral'
        : flaggedAccountsCount > 0
          ? 'danger'
          : !networkCountry
            ? 'warning'
            : 'good',
      monitoringOn: Boolean(networkCountry),
    },
    abuse: {
      count: pendingReviewsCount,
      loading: abuseLoading,
      badgeText: abuseLoading ? '–' : String(pendingReviewsCount),
      badgeTone: pendingReviewsCount > 0 ? 'warning' : 'neutral',
      statusTone: abuseLoading
        ? 'neutral'
        : pendingReviewsCount > 0
          ? 'warning'
          : 'good',
    },
    accounts: {
      count: accountAttentionCount,
      suspendedCount,
      openAppealsCount,
      loading: accountsLoading,
      badgeText: accountsLoading ? '–' : String(accountAttentionCount),
      badgeTone: suspendedCount > 0 ? 'danger' : openAppealsCount > 0 ? 'warning' : 'neutral',
      statusTone: accountsLoading
        ? 'neutral'
        : suspendedCount > 0
          ? 'danger'
          : openAppealsCount > 0
            ? 'warning'
            : 'good',
    },
    rescuer: {
      count: openRescuerCount,
      followUpCount: followUpRescuerCount,
      loading: rescuerLoading,
      badgeText: rescuerLoading ? '–' : String(openRescuerCount),
      badgeTone: openRescuerCount > 0 ? 'warning' : 'neutral',
      statusTone: rescuerLoading
        ? 'neutral'
        : (openRescuerCount > 0 || followUpRescuerCount > 0)
          ? 'warning'
          : 'good',
    },
    controls: {
      badgeText: null,
      guestSosPaused: Boolean(guestSosPaused),
      statusTone: guestSosPaused ? 'warning' : 'neutral',
    },
  }
}
