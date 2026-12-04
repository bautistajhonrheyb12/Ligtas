// One verification label per call, for rescuers and admins:
//   unverified  an ordinary report waiting for review, or an SOS no team has
//               taken yet (an SOS skips review, so a team taking it is the check)
//   verified    confirmed by an admin, or an SOS a team took
//   duplicate   a potential duplicate: a repeat SOS from the same person, or
//               the same text repeated or copied from someone else's report
//   suspicious  needs a closer look: a test, prank or random-typing message,
//               an account with confirmed false reports, a phone such an
//               account used, a location problem, or a changed report
//   false       an admin confirmed it as a deliberately false report
// A label never hides, rejects or lowers anything: a suspicious SOS is shown
// and handled like any other.

const SUSPICIOUS_FLAGS = ['test', 'prank', 'gibberish', 'restricted_account', 'shared_device']
const DUPLICATE_FLAGS = ['repeated', 'copied']

export const VERIFICATION_LABELS = ['unverified', 'verified', 'duplicate', 'suspicious', 'false']

export function verificationLabel(report, { isFalse = false, isTampered = false } = {}) {
  if (isFalse) return 'false'
  const flags = report.content_flags ?? []
  if (isTampered || report.location_flag || flags.some((flag) => SUSPICIOUS_FLAGS.includes(flag))) return 'suspicious'
  if (report.repeat_of || flags.some((flag) => DUPLICATE_FLAGS.includes(flag))) return 'duplicate'
  if (report.report_type === 'SOS') return report.assigned_to || report.status === 'Resolved' ? 'verified' : 'unverified'
  return report.status === 'Verified' || report.status === 'Resolved' ? 'verified' : 'unverified'
}

// The newer call filters (rescuer Calls list): label, when it was sent, and
// barangay (matched in the address, so a GPS-only SOS has none).
export const DEFAULT_CHECK_FILTERS = { check: 'all', since: 'any', barangay: '' }

export function matchesCheckFilters(call, filters, now = Date.now()) {
  const check = filters.check ?? 'all'
  if (check !== 'all' && verificationLabel(call) !== check) return false
  const since = filters.since ?? 'any'
  if (since !== 'any' && now - new Date(call.created_at).getTime() > Number(since) * 3600000) return false
  const barangay = (filters.barangay ?? '').trim().toLowerCase()
  if (barangay && !(call.location ?? '').toLowerCase().includes(barangay)) return false
  return true
}
