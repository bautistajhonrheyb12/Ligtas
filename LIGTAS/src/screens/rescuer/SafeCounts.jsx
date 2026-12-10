import { useEffect, useState } from 'preact/hooks'
import { getSafeCheckinCounts, onRealtimeRecovered } from '../../lib/supabase.js'
import { Icon } from '../../lib/ui.jsx'
import { translate } from '../../lib/i18n.js'

// How many people marked safe per barangay in the last 3 days, with no names
// (marked-safe-lists migration), in the Alerts tab. Nothing shows before the
// database has it.
export function SafeCounts({ lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  // undefined: loading; null: not available.
  const [counts, setCounts] = useState(undefined)
  const [failed, setFailed] = useState(false)
  const load = () => getSafeCheckinCounts()
    .then((rows) => { setCounts(rows); setFailed(false) })
    .catch(() => setFailed(true))
  useEffect(() => {
    load()
    const stopRecovered = onRealtimeRecovered(load)
    const timer = setInterval(() => { if (!document.hidden) load() }, 60000)
    return () => { stopRecovered(); clearInterval(timer) }
  }, [])
  if (counts === null) return null
  const total = (counts ?? []).reduce((sum, row) => sum + row.people, 0)
  return <section class="rx-safe-counts" aria-labelledby="rx-safe-title">
    <h3 id="rx-safe-title"><Icon name="check" size={16} /> {t('rxSafeTitle')}</h3>
    <p class="rx-safe-note">{counts?.length ? t('rxSafeTotal', { n: total }) : ''} {t('rxSafeNote')}</p>
    {failed && !counts && <p class="rx-safe-note is-error" role="alert">{t('rxSafeCountsFailed')} <button type="button" onClick={load}>{t('tryAgain')}</button></p>}
    {counts?.length === 0 && <p class="rx-safe-note">{t('rxSafeNone')}</p>}
    {counts?.length > 0 && <ul>
      {counts.map((row) => <li key={row.barangay ?? '-'}><b>{row.people}</b> {row.barangay ?? t('rxSafeNoBarangay')}</li>)}
    </ul>}
  </section>
}
