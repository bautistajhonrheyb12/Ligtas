import { useEffect, useState } from 'preact/hooks'
import { DateRangeForm } from '../../components/DateRangeForm.jsx'
import { DAY_MS, dateInputValue, manilaDayStart } from '../../lib/dates.js'
import { supabase } from '../../lib/supabase.js'
import { reportTypeLabel } from '../../lib/ui.jsx'

const categories = ['Flooding', 'Fire', 'Landslide', 'Vehicular accident', 'Blocked road', 'Fallen tree', 'Downed power line', 'Power outage']
const copy = {
  en: {
    open: 'Show historical hotspots', close: 'Return to operations map', title: 'Historical incident hotspots',
    method: 'Each square covers about half a kilometer per side and shows at least two verified incidents. Confirmed duplicates count once under the original report’s date. The map describes historical observations and cannot predict future hazards.',
    category: 'Incident type', all: 'All geographic incident types', loading: 'Loading historical incidents…',
    count: '{total} qualifying incidents · {cells} hotspot cells',
    empty: 'No cell contains at least two qualifying incidents in this period.',
    error: 'Could not load historical incidents.', retry: 'Retry',
  },
  tl: {
    open: 'Ipakita ang mga lugar na maraming naitalang insidente', close: 'Bumalik sa mapa ng operasyon', title: 'Mga lugar na maraming naitalang insidente',
    method: 'Humigit-kumulang kalahating kilometro ang bawat gilid ng parisukat. Ipinapakita rito ang hindi bababa sa dalawang kumpirmadong insidente. Isang beses lamang binibilang ang magkaparehong ulat gamit ang petsa ng orihinal. Hindi ginagamit ang kasaysayang ito upang hulaan ang panganib.',
    category: 'Uri ng insidente', all: 'Lahat ng uri ng insidenteng may lokasyon', loading: 'Kinukuha ang mga naitalang insidente…',
    count: '{total} na angkop na insidente · {cells} na lugar',
    empty: 'Walang lugar na may dalawang angkop na insidente o higit pa sa panahong ito.',
    error: 'Hindi nakuha ang mga naitalang insidente.', retry: 'Subukan muli',
  },
}

export function HistoricalHotspots({ active, onToggle, onCells, lang }) {
  const t = copy[lang] ?? copy.en
  const [dates, setDates] = useState(() => {
    const today = manilaDayStart(Date.now())
    return { from: dateInputValue(today - 29 * DAY_MS), to: dateInputValue(today) }
  })
  const [category, setCategory] = useState('')
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!active) return
    let alive = true
    setResult(null)
    setError(false)
    onCells([])
    async function load() {
      try {
        const { data, error: rpcError } = await supabase.rpc('historical_incident_hotspots', {
          start_date: dates.from, end_date: dates.to, report_category: category || null,
        })
        if (rpcError) throw rpcError
        if (alive) {
          setResult(data)
          onCells(data.cells)
        }
      } catch {
        if (alive) setError(true)
      }
    }
    load()
    return () => { alive = false }
  }, [active, dates.from, dates.to, category, attempt])

  return <section aria-label={t.title}>
    <button type="button" class="admin-chip-button" onClick={onToggle} aria-expanded={active}>{active ? t.close : t.open}</button>
    {active && <>
      <p class="admin-field-help">{t.method}</p>
      <label class="admin-status-override">{t.category}
        <select value={category} onChange={(event) => setCategory(event.currentTarget.value)}>
          <option value="">{t.all}</option>
          {categories.map((type) => <option key={type} value={type}>{reportTypeLabel({ report_type: type }, lang)}</option>)}
        </select>
      </label>
      <DateRangeForm lang={lang} applied={dates} onApply={setDates} />
      {error
        ? <p class="admin-inline-error" role="alert">{t.error} <button type="button" class="admin-chip-button" onClick={() => retry(attempt + 1)}>{t.retry}</button></p>
        : <p role="status">{result ? t.count.replace('{total}', result.total).replace('{cells}', result.cells.length) : t.loading}</p>}
      {result?.cells.length === 0 && <p class="admin-field-help">{t.empty}</p>}
    </>}
  </section>
}
