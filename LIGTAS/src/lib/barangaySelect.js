import { BARANGAYS } from './centers.js'

export const MUNICIPALITY_WIDE_AREA = 'Santa Maria, Bulacan (Municipality-wide)'

const normalizeText = (value) => String(value ?? '')
  .normalize('NFD')
  .replace(/\p{Diacritic}/gu, '')
  .replace(/\s+/g, ' ')
  .toLowerCase()

export function normalizeBarangaySelection(selected = [], all = BARANGAYS) {
  if (!Array.isArray(selected) || !selected.length) return []
  const set = new Set(selected)
  return all.filter((name) => set.has(name))
}

export function isAllBarangaysSelected(selected = [], all = BARANGAYS) {
  if (!Array.isArray(selected) || !all.length) return false
  const set = new Set(selected)
  return all.every((name) => set.has(name))
}

export function toggleAllBarangays(selected = [], all = BARANGAYS) {
  return isAllBarangaysSelected(selected, all) ? [] : [...all]
}

export function toggleSingleBarangay(selected = [], name, all = BARANGAYS) {
  if (!all.includes(name)) return normalizeBarangaySelection(selected, all)
  const clean = normalizeBarangaySelection(selected, all)
  if (clean.includes(name)) return clean.filter((item) => item !== name)
  return all.filter((item) => item === name || clean.includes(item))
}

export function clearBarangaySelection() {
  return []
}

export function filterBarangays(query = '', all = BARANGAYS) {
  const needle = normalizeText(query).trimStart()
  if (!needle.trim()) return [...all]
  return all.filter((name) => normalizeText(name).includes(needle))
}

export function barangaySummaryKey(selected = [], all = BARANGAYS) {
  const clean = normalizeBarangaySelection(selected, all)
  if (clean.length === 0) return { kind: 'none', count: 0, total: all.length }
  if (clean.length === all.length) return { kind: 'all', count: all.length, total: all.length }
  if (clean.length === 1) return { kind: 'one', count: 1, total: all.length }
  return { kind: 'some', count: clean.length, total: all.length }
}

// Preserves existing backend contract: NULL targets the entire town (including
// residents without a saved home barangay), while a partial array targets only
// the selected canonical barangay names.
export function resolveAlertBarangaysPayload(selected = [], all = BARANGAYS) {
  const clean = normalizeBarangaySelection(selected, all)
  if (clean.length === all.length) return null
  return clean
}

export function suggestAffectedArea(currentArea = '', allSelected = false) {
  if (allSelected && !String(currentArea ?? '').trim()) return MUNICIPALITY_WIDE_AREA
  return currentArea
}
