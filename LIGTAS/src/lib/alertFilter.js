// The severity filter on the citizen and rescuer alert lists: All, then one
// button per level. Screens hold severity as toAlertView writes it
// ('Low Severity'); the database stores 'Low'. Both are accepted.
export const ALERT_SEVERITY_FILTERS = ['all', 'Low', 'Moderate', 'High']

const levelOf = (alert) => String(alert?.severity ?? '').replace(/ Severity$/, '')

export function alertsForSeverity(alerts, filter) {
  if (!ALERT_SEVERITY_FILTERS.includes(filter) || filter === 'all') return alerts
  return alerts.filter((alert) => levelOf(alert) === filter)
}
