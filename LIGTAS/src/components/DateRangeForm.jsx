import { useState } from 'preact/hooks'
import { Icon } from '../lib/ui.jsx'
import { translate } from '../lib/i18n.js'
import { DAY_MS, MIN_DATE, dateInputValue, dateRangeProblem, manilaDayStart } from '../lib/dates.js'

// "Custom" dates for a date filter: From and To (both days included), applied
// with Apply. A reversed, incomplete or future range is refused with a
// message, and the last applied range stays. Used by admin Analytics and the
// rescuer's Rescue history. onApply gets { from, to } as "YYYY-MM-DD";
// applied (the range in use, if any) fills the fields when the form reopens.
export function DateRangeForm({ lang = 'en', applied, onApply }) {
  const t = (key, vars) => translate(lang, key, vars)
  const todayStart = manilaDayStart(Date.now())
  const today = dateInputValue(todayStart)
  const [draft, setDraft] = useState(() => applied ?? { from: dateInputValue(todayStart - 29 * DAY_MS), to: today })
  const [problem, setProblem] = useState('')

  // Reads the fields themselves when Apply is pressed, so a date filled in a
  // moment before (by a date picker, autofill or a quick tap) is never missed.
  const apply = (event) => {
    event.preventDefault()
    const fields = event.currentTarget.elements
    const chosen = { from: fields.from.value, to: fields.to.value }
    setDraft(chosen)
    const found = dateRangeProblem(chosen)
    setProblem(found)
    if (!found) onApply(chosen)
  }

  return <form class="date-range-form" onSubmit={apply} noValidate>
    <label>{t('dateFrom')}<input type="date" name="from" value={draft.from} min={MIN_DATE} max={today} onInput={(event) => { const from = event.currentTarget.value; setDraft((current) => ({ ...current, from })) }} /></label>
    <label>{t('dateTo')}<input type="date" name="to" value={draft.to} min={MIN_DATE} max={today} onInput={(event) => { const to = event.currentTarget.value; setDraft((current) => ({ ...current, to })) }} /></label>
    <button type="submit" class="secondary-action"><Icon name="calendar" size={16} /> {t('dateApply')}</button>
    <small>{t('dateWholeDays')}</small>
    {problem && <p class="form-error" role="alert">{t(problem)}</p>}
  </form>
}
