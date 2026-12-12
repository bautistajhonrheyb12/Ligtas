// Recipient selection for the admin alert creation form (AdminPanels.jsx).
//
// Scope rules:
// - "All users" ("Everyone") targets citizens, rescuers, and the operations
//   team ('admin'): ['citizen', 'rescuer', 'admin'].
// - "Citizens" + "Rescuers" without "All users" targets ['citizen', 'rescuer']
//   and intentionally excludes 'admin' so operations staff are only pinged when
//   "Everyone" is explicitly chosen.
// - Selecting "All users" selects and highlights "Citizens" and "Rescuers" too;
//   deselecting "All users" clears all choices; deselecting either "Citizens"
//   or "Rescuers" automatically deselects "All users".

export const ALERT_AUDIENCES = ['All users', 'Citizens', 'Rescuers']
export const DEFAULT_ALERT_AUDIENCE = ['Citizens', 'Rescuers']

const INDIVIDUAL_AUDIENCES = ['Citizens', 'Rescuers']

export function normalizeAlertAudience(current = []) {
  const list = Array.isArray(current) ? current : []
  if (list.includes('All users')) return [...ALERT_AUDIENCES]
  return INDIVIDUAL_AUDIENCES.filter((item) => list.includes(item))
}

export function toggleAlertAudience(current, value) {
  const selected = normalizeAlertAudience(current)
  if (value === 'All users') {
    return selected.includes('All users') ? [] : [...ALERT_AUDIENCES]
  }
  if (!INDIVIDUAL_AUDIENCES.includes(value)) return selected
  if (selected.includes(value)) {
    return selected.filter((item) => item !== value && item !== 'All users')
  }
  return normalizeAlertAudience([...selected, value])
}

// Resolves deduplicated database target_roles in canonical order so no
// recipient role is listed twice when multiple audience chips are active.
export function resolveAlertTargetRoles(audience = []) {
  const selected = normalizeAlertAudience(audience)
  if (selected.includes('All users')) return ['citizen', 'rescuer', 'admin']
  const roles = []
  if (selected.includes('Citizens')) roles.push('citizen')
  if (selected.includes('Rescuers')) roles.push('rescuer')
  return roles
}
