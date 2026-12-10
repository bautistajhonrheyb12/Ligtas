// The "Marked safe" list for admins (marked-safe-lists migration). Entries come
// from admin_safe_checkins(), newest first: { kind, id, name, barangay, at, open_sos }.

const plain = (text) => String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

// The entries matching the search (by name or barangay), in the same order;
// a missing name reads "Name not given".
export function safeListRows(entries, { query = '', t }) {
  const wanted = plain(query)
  return (entries ?? [])
    .filter((entry) => !wanted || plain(entry.name).includes(wanted) || plain(entry.barangay).includes(wanted))
    .map((entry) => ({ ...entry, name: entry.name || t('adSafeNoName') }))
}

// How many per barangay, most first; no barangay (null) sorts after a tie.
export function countByBarangay(entries) {
  const counts = new Map()
  for (const entry of entries ?? []) counts.set(entry.barangay ?? null, (counts.get(entry.barangay ?? null) ?? 0) + 1)
  return [...counts]
    .map(([barangay, people]) => ({ barangay, people }))
    .sort((a, b) => b.people - a.people || (a.barangay === null) - (b.barangay === null) || String(a.barangay).localeCompare(String(b.barangay)))
}
