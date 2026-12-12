const SOS_STAGE = { Assigned: 'famSosAssigned', 'En route': 'famSosEnRoute', 'On scene': 'famSosOnScene', 'In progress': 'famSosInProgress' }

// What to show for one family member: tone, words and since when.
export function memberState(member, t) {
  if (member.sos_status === 'Verified') {
    return { tone: 'sos', icon: 'sos', label: t(SOS_STAGE[member.sos_stage] ?? 'famSosWaiting'), at: member.sos_at }
  }
  if (member.sos_status === 'Resolved' && member.status === 'Need help') {
    const resolvedAt = member.sos_resolved_at ? new Date(member.sos_resolved_at).getTime() : new Date(member.sos_at).getTime() + 5000
    if (!member.status_at || new Date(member.status_at).getTime() <= resolvedAt) {
      return { tone: 'resolved', icon: 'check', label: t('famSosResolved'), at: member.sos_resolved_at ?? member.sos_at }
    }
  }
  if (member.status === 'Need help') return { tone: 'help', icon: 'alert', label: t('famNeedsHelp'), at: member.status_at }
  if (member.status === 'Safe') return { tone: 'safe', icon: 'check', label: t('famSafe'), at: member.status_at }
  if (member.sos_status === 'Resolved') return { tone: 'resolved', icon: 'check', label: t('famSosResolved'), at: member.sos_at }
  return { tone: 'none', icon: 'clock', label: t('famNoUpdate'), at: null }
}
