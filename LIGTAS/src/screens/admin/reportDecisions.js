// The questions asked before an admin changes a report in a way that is hard
// to undo. Shared by the dashboard's "Needs review" list and the Reports page.
// The wording is in src/lib/i18n.js; the chosen reason is saved as written,
// in the admin's language, and shown to the citizen.
import { translate } from '../../lib/i18n.js'
import { reportTypeLabel } from '../../lib/ui.jsx'

export const REJECT_REASONS = translate('en', 'adRejectReasons')
export const RESOLVE_NOTES = translate('en', 'adResolveNotes')

// "flooding report" / "ulat na baha", or "SOS".
const kind = (report, lang) => (report.report_type === 'SOS'
  ? 'SOS'
  : translate(lang, 'adKindReport', { type: lang === 'tl' ? reportTypeLabel(report, lang).toLowerCase() : report.report_type.toLowerCase() }))

// Labels every confirmation shares: Cancel and "Other reason".
const common = (lang) => ({ cancelLabel: translate(lang, 'cancel'), otherLabel: translate(lang, 'adOtherReason') })

export function rejectQuestion(report, lang = 'en') {
  const t = (key, vars) => translate(lang, key, vars)
  return {
    ...common(lang),
    title: t('adRejectTitle', { kind: kind(report, lang) }),
    message: t('adRejectText', { place: report.location }),
    confirmLabel: t('adRejectReport'),
    reasons: t('adRejectReasons'),
    reasonLabel: t('adReasonCitizen'),
    otherPlaceholder: t('adRejectOtherHint'),
    icon: 'x',
  }
}

// What changing a report's status does, and the change to send.
export function statusQuestion(report, status, lang = 'en') {
  const t = (key, vars) => translate(lang, key, vars)
  if (status === 'Rejected') return { ask: rejectQuestion(report, lang), changes: (reason) => ({ status, resolution_note: reason }) }
  if (status === 'Resolved') {
    return {
      ask: {
        ...common(lang),
        title: t('adResolveTitle', { kind: kind(report, lang) }),
        message: t('adResolveText'),
        confirmLabel: t('adMarkResolved'),
        tone: 'primary',
        reasons: t('adResolveNotes'),
        reasonLabel: t('adNoteCitizen'),
        otherPlaceholder: t('adResolveOtherHint'),
        icon: 'check',
      },
      changes: (note) => ({ status, resolution_note: note }),
    }
  }
  if (status === 'Pending') {
    return {
      ask: {
        ...common(lang),
        title: t('adReviewTitle', { kind: kind(report, lang) }),
        message: report.assigned_to ? t('adReviewTextAssigned') : t('adReviewText'),
        confirmLabel: t('adSendBackReview'),
        tone: 'warning',
        icon: 'history',
      },
      changes: () => ({ status }),
    }
  }
  return {
    ask: {
      ...common(lang),
      title: t('adReopenTitle', { kind: kind(report, lang) }),
      message: t('adReopenText'),
      confirmLabel: t('adReopen'),
      tone: 'primary',
      icon: 'refresh',
    },
    changes: () => ({ status }),
  }
}

// Only taking a team off a call, or moving it to another team, is asked.
export function assignQuestion(report, nextTeamId, teamName, lang = 'en') {
  const t = (key, vars) => translate(lang, key, vars)
  if (!report.assigned_to || report.assigned_to === nextTeamId) return null
  // The stage as stored ("En route"), or in Filipino by its step.
  const stage = lang === 'tl' ? translate(lang, 'steps')[{ 'En route': 'enroute', 'On scene': 'onscene', 'In progress': 'inprogress' }[report.response_stage] ?? 'accepted'] : report.response_stage ?? 'Assigned'
  return nextTeamId
    ? {
      ...common(lang),
      title: t('adMoveTitle', { team: teamName(nextTeamId) }),
      message: t('adMoveText', { from: teamName(report.assigned_to), stage, to: teamName(nextTeamId) }),
      confirmLabel: t('adMoveCall'),
      tone: 'warning',
      icon: 'users',
    }
    : {
      ...common(lang),
      title: t('adUnassignTitle', { team: teamName(report.assigned_to) }),
      message: t('adUnassignText'),
      confirmLabel: t('adUnassignTeam'),
      tone: 'warning',
      icon: 'users',
    }
}
