// Reports of the same incident share a group: the database sets cluster_id to
// the first report's id (same kind, within 300 m, last 2 hours, someone else;
// SOS only with SOS). The first report itself has no cluster_id.
export const groupKey = (report) => report.cluster_id ?? report.id

export function incidentGroups(reports) {
  const groups = new Map()
  for (const report of reports) {
    const key = groupKey(report)
    const group = groups.get(key) ?? { reports: [], reporters: new Set() }
    group.reports.push(report)
    group.reporters.add(report.reporter_id ?? `report:${report.id}`)
    groups.set(key, group)
  }
  return groups
}

// How many different people reported this incident, and its other reports.
export function corroboration(report, groups) {
  const group = groups.get(groupKey(report))
  if (!group) return { people: 1, others: [] }
  return { people: group.reporters.size, others: group.reports.filter((item) => item.id !== report.id) }
}

// When this many people report the same incident, admins are offered to mark
// it urgent. Nothing changes priority on its own, and nothing lowers it.
export const SUGGEST_URGENT_AT = 3
