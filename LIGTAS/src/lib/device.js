// A random code this install of LIGTAS makes once and keeps on the phone, sent
// with each report. It is not a fingerprint: nothing about the phone is read,
// and clearing the app's data makes a new one. Staff see a mark on reports from
// a phone that an account with confirmed false reports also used; nothing is
// ever refused because of it (families share phones).
const KEY = 'ligtas-device-code'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function deviceCode() {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved && UUID.test(saved)) return saved
    const made = crypto.randomUUID()
    localStorage.setItem(KEY, made)
    return made
  } catch {
    // No storage (private window): the report goes without one.
    return null
  }
}
