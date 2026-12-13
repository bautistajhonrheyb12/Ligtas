// Household members and the people who need help first. The database checks
// every rule again (household information migration); these are for the forms
// and labels.

// Every category, in the order staff read them (most help needed first).
export const PRIORITY_CATEGORIES = ['bedridden', 'mobility', 'pwd', 'pregnant', 'infant', 'senior', 'child']
// What a household declares. Infant, child and senior come from the age.
export const DECLARED_NEEDS = ['pwd', 'pregnant', 'bedridden', 'mobility']
export const AGE_CATEGORIES = ['infant', 'child', 'senior']

export const PRIORITY_ICONS = { pwd: 'accessible', pregnant: 'pregnant', senior: 'senior', child: 'child', infant: 'infant', bedridden: 'bed', mobility: 'mobilityHelp' }

// Staff screens are in English.
export const STAFF_LABELS = { pwd: 'PWD', pregnant: 'Pregnant', senior: 'Senior citizen', child: 'Child', infant: 'Infant', bedridden: 'Bedridden', mobility: 'Limited mobility' }

export const RELATIONSHIPS = ['self', 'spouse', 'child', 'parent', 'grandparent', 'grandchild', 'sibling', 'relative', 'other']

// The proofs accepted (photo or PDF). A proof is optional.
export const PROOF_ACCEPT = 'image/*,application/pdf'

// Consent given before this agreed to less sharing (public.household_terms_date).
export const HOUSEHOLD_TERMS_DATE = new Date('2026-12-09T00:00:00+08:00')

export const SENIOR_AGE = 60
export const CHILD_MAX_AGE = 17
// A pregnancy with no due date counts for this long after it was last saved.
const PREGNANCY_NO_DUE_DAYS = 300

export function ageFromBirthYear(birthYear, year = new Date().getFullYear()) {
  return birthYear ? year - Number(birthYear) : null
}

// Age in whole years from a birth date (YYYY-MM-DD) or, failing that, a year.
export function ageOf({ birth_date: birthDate = null, birth_year: birthYear = null } = {}, today = new Date()) {
  if (birthDate) {
    const born = new Date(`${birthDate}T00:00:00`)
    let years = today.getFullYear() - born.getFullYear()
    if (today.getMonth() < born.getMonth() || (today.getMonth() === born.getMonth() && today.getDate() < born.getDate())) years -= 1
    return years
  }
  return ageFromBirthYear(birthYear, today.getFullYear())
}

// The categories that apply to a member now (as public.member_categories does).
export function memberCategories(member, today = new Date()) {
  const found = new Set((member.needs ?? []).filter((need) => DECLARED_NEEDS.includes(need)))
  if (found.has('pregnant')) {
    const due = member.due_date ? new Date(`${member.due_date}T00:00:00`) : null
    const saved = new Date(member.updated_at ?? member.created_at ?? today)
    const stillCounts = due ? today - due <= 60 * 86400000 : today - saved <= PREGNANCY_NO_DUE_DAYS * 86400000
    if (!stillCounts) found.delete('pregnant')
  }
  const age = ageOf(member, today)
  if (age !== null && age < 1) found.add('infant')
  if (age !== null && age >= 1 && age <= CHILD_MAX_AGE) found.add('child')
  if (age !== null && age >= SENIOR_AGE) found.add('senior')
  return PRIORITY_CATEGORIES.filter((category) => found.has(category))
}

// ['senior', 'pwd', 'senior'] -> [['pwd', 1], ['senior', 2]] in the standard order.
export function countCategories(list = []) {
  return PRIORITY_CATEGORIES
    .map((category) => [category, list.filter((item) => item === category).length])
    .filter(([, count]) => count > 0)
}

// The categories on a call, split into verified and not verified. After the
// household migration (the call has priority_people) priority_needs holds every
// declared category and priority_pending the unverified ones among them;
// before it, priority_needs held only the verified ones.
export function splitPriority(report) {
  const needs = report.priority_needs ?? []
  const pending = report.priority_pending ?? []
  if (report.priority_people === undefined) return { verified: needs, unverified: pending }
  const left = [...pending]
  const verified = needs.filter((category) => {
    const at = left.indexOf(category)
    if (at < 0) return true
    left.splice(at, 1)
    return false
  })
  return { verified, unverified: pending }
}

// How many people on a call need priority: the count the database keeps, or
// (before the household migration) one per category listed.
export const priorityPeopleOf = (report) => report.priority_people ?? report.priority_needs?.length ?? 0

export const isoOffset = (days) => {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

// The form's checks, the same as the database's, so people see them before sending.
export function householdFormProblem(draft, t) {
  if (draft.fullName.trim().length < 2) return t('priorityErrName')
  if (draft.useYear) {
    if (draft.birthYear && (Number(draft.birthYear) > new Date().getFullYear() || Number(draft.birthYear) < 1900)) return t('priorityErrBirthYear')
  } else if (draft.birthDate) {
    if (draft.birthDate > isoOffset(0)) return t('hhErrBirthDate')
    if (draft.birthDate < '1900-01-01') return t('hhErrBirthDateRange')
  }
  if (draft.needs?.includes('pregnant') && draft.dueDate && (draft.dueDate < isoOffset(-30) || draft.dueDate > isoOffset(300))) {
    return t('hhErrDueDate')
  }
  return ''
}
