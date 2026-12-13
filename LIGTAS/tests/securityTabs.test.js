import test from 'node:test'
import assert from 'node:assert/strict'
import { SECURITY_SECTIONS, buildSecurityTabMeta } from '../src/lib/securityTabs.js'

test('SECURITY_SECTIONS preserves the five Admin Security tabs and icons', () => {
  assert.deepEqual(SECURITY_SECTIONS, [
    { id: 'monitoring', icon: 'shield' },
    { id: 'abuse', icon: 'flag' },
    { id: 'accounts', icon: 'blocked' },
    { id: 'rescuer', icon: 'calls' },
    { id: 'controls', icon: 'send' },
  ])
})

test('loading states render dash badges and neutral tones without errors', () => {
  const meta = buildSecurityTabMeta({
    security: { flags: [] },
    securityLoading: true,
    networkCountry: '',
    standingAccounts: [],
    standingLoaded: false,
    guestSosPaused: false,
    standingReviews: null,
    standingReviewError: null,
    rescuerActions: undefined,
  })

  assert.equal(meta.monitoring.badgeText, '–')
  assert.equal(meta.monitoring.statusTone, 'neutral')
  assert.equal(meta.abuse.badgeText, '–')
  assert.equal(meta.abuse.statusTone, 'neutral')
  assert.equal(meta.accounts.badgeText, '–')
  assert.equal(meta.accounts.statusTone, 'neutral')
  assert.equal(meta.rescuer.badgeText, '–')
  assert.equal(meta.rescuer.statusTone, 'neutral')
  assert.equal(meta.controls.badgeText, null)
  assert.equal(meta.controls.statusTone, 'neutral')
})

test('all-clear security state preserves zero badges, good tones, and network-check indicator', () => {
  const clear = buildSecurityTabMeta({
    security: { flags: [{ id: '1', user_id: 'u1', cleared_at: '2026-12-01T00:00:00Z' }] },
    securityLoading: false,
    networkCountry: 'PH',
    standingAccounts: [],
    standingLoaded: true,
    guestSosPaused: false,
    standingReviews: { pending: [] },
    standingReviewError: null,
    rescuerActions: [{ id: 'a1', verdict: 'ok' }],
  })

  assert.equal(clear.monitoring.count, 0)
  assert.equal(clear.monitoring.badgeText, '0')
  assert.equal(clear.monitoring.badgeTone, 'neutral')
  assert.equal(clear.monitoring.statusTone, 'good')
  assert.equal(clear.monitoring.monitoringOn, true)
  assert.equal(clear.abuse.badgeText, '0')
  assert.equal(clear.abuse.statusTone, 'good')
  assert.equal(clear.accounts.badgeText, '0')
  assert.equal(clear.accounts.statusTone, 'good')
  assert.equal(clear.rescuer.badgeText, '0')
  assert.equal(clear.rescuer.followUpCount, 0)
  assert.equal(clear.rescuer.statusTone, 'good')

  const netOff = buildSecurityTabMeta({
    security: { flags: [] },
    securityLoading: false,
    networkCountry: '',
    standingAccounts: [],
    standingLoaded: true,
    guestSosPaused: false,
    standingReviews: { pending: [] },
    standingReviewError: null,
    rescuerActions: [],
  })
  assert.equal(netOff.monitoring.monitoringOn, false)
  assert.equal(netOff.monitoring.statusTone, 'warning')
})

test('active counts deduplicate flagged users, sum suspensions/appeals, track rescuer follow-ups, and reflect guest SOS state', () => {
  const meta = buildSecurityTabMeta({
    security: {
      flags: [
        { id: 'f1', user_id: 'u1', cleared_at: null },
        { id: 'f2', user_id: 'u1', cleared_at: null },
        { id: 'f3', user_id: 'u2', cleared_at: null },
        { id: 'f4', user_id: 'u3', cleared_at: '2026-12-10T00:00:00Z' },
      ],
    },
    securityLoading: false,
    networkCountry: 'PH',
    standingAccounts: [
      { restriction: { level: 'suspended' }, openAppeal: { id: 'ap1' } },
      { restriction: { level: 'warning' }, openAppeal: { id: 'ap2' } },
      { restriction: { level: 'suspended' }, openAppeal: null },
    ],
    standingLoaded: true,
    guestSosPaused: true,
    standingReviews: { pending: [{ id: 'r1' }, { id: 'r2' }] },
    standingReviewError: null,
    rescuerActions: [
      { id: 'a1', verdict: null },
      { id: 'a2', verdict: 'follow_up' },
      { id: 'a3', verdict: 'follow_up' },
    ],
  })

  assert.equal(meta.monitoring.count, 2)
  assert.equal(meta.monitoring.badgeText, '2')
  assert.equal(meta.monitoring.badgeTone, 'danger')
  assert.equal(meta.monitoring.statusTone, 'danger')

  assert.equal(meta.abuse.count, 2)
  assert.equal(meta.abuse.badgeText, '2')
  assert.equal(meta.abuse.badgeTone, 'warning')

  assert.equal(meta.accounts.suspendedCount, 2)
  assert.equal(meta.accounts.openAppealsCount, 2)
  assert.equal(meta.accounts.count, 4)
  assert.equal(meta.accounts.badgeText, '4')
  assert.equal(meta.accounts.badgeTone, 'danger')
  assert.equal(meta.accounts.statusTone, 'danger')

  assert.equal(meta.rescuer.count, 1)
  assert.equal(meta.rescuer.followUpCount, 2)
  assert.equal(meta.rescuer.badgeText, '1')
  assert.equal(meta.rescuer.badgeTone, 'warning')
  assert.equal(meta.rescuer.statusTone, 'warning')

  assert.equal(meta.controls.guestSosPaused, true)
  assert.equal(meta.controls.statusTone, 'warning')

  const appealAndFollowUpOnly = buildSecurityTabMeta({
    security: { flags: [] },
    securityLoading: false,
    networkCountry: 'PH',
    standingAccounts: [{ restriction: { level: 'reports_paused' }, openAppeal: { id: 'ap9' } }],
    standingLoaded: true,
    guestSosPaused: false,
    standingReviews: { pending: [] },
    standingReviewError: null,
    rescuerActions: [{ id: 'a9', verdict: 'follow_up' }],
  })
  assert.equal(appealAndFollowUpOnly.accounts.badgeText, '1')
  assert.equal(appealAndFollowUpOnly.accounts.badgeTone, 'warning')
  assert.equal(appealAndFollowUpOnly.accounts.statusTone, 'warning')
  assert.equal(appealAndFollowUpOnly.rescuer.badgeText, '0')
  assert.equal(appealAndFollowUpOnly.rescuer.followUpCount, 1)
  assert.equal(appealAndFollowUpOnly.rescuer.statusTone, 'warning')
})
