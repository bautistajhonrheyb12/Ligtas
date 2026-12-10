import { useRef, useState } from 'preact/hooks'
import { supabase } from '../../lib/supabase.js'

const PUBLIC_TYPES = new Set(['Flooding', 'Blocked road', 'Fallen tree', 'Landslide', 'Fire', 'Vehicular accident', 'Downed power line'])
const copy = {
  en: {
    title: 'Public hazard map',
    help: 'Publish only if you confirmed a current hazard that affects a public road. The map and evacuation routing use an approximate location for up to six hours.',
    publish: 'Publish for six hours',
    withdraw: 'Withdraw public hazard',
    active: 'Published until {time}',
    failed: 'Could not update the public hazard.',
    retry: 'Check publication status',
  },
  tl: {
    title: 'Mapa ng panganib para sa publiko',
    help: 'Ilathala lamang ang kumpirmado at kasalukuyang panganib sa pampublikong kalsada. Gagamit ang mapa at ruta ng paglikas ng tinatayang lokasyon sa loob ng hanggang anim na oras.',
    publish: 'Ilathala nang anim na oras',
    withdraw: 'Alisin ang pampublikong babala',
    active: 'Nakalathala hanggang {time}',
    failed: 'Hindi na-update ang pampublikong babala.',
    retry: 'Suriin ang katayuan',
  },
}

export function PublishHazard({ report, integrity, lang }) {
  const t = copy[lang] ?? copy.en
  const [expires, setExpires] = useState(undefined)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  if (report.status !== 'Verified' || !PUBLIC_TYPES.has(report.report_type) || report.latitude == null || report.longitude == null) return null

  const update = async (command) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError(false)
    try {
      const { data, error: rpcError } = await supabase.rpc('manage_incident_hazard', { target_report: report.id, command })
      if (rpcError) throw rpcError
      setExpires(data)
    } catch {
      setError(true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const published = Date.parse(expires) > Date.now()
  return <details class="hh-admin-more" onToggle={(event) => { if (event.currentTarget.open) update('read') }}>
    <summary>{t.title}</summary>
    <p class="admin-field-help">{t.help}</p>
    {published && <p role="status">{t.active.replace('{time}', new Date(expires).toLocaleString(lang === 'tl' ? 'fil-PH' : 'en-PH'))}</p>}
    {error && <p class="admin-inline-error" role="alert">{t.failed}</p>}
    {error
      ? <button type="button" class="admin-chip-button" disabled={busy} onClick={() => update('read')}>{t.retry}</button>
      : expires !== undefined && (published || integrity !== 'tampered') && <button type="button" class="admin-chip-button" disabled={busy} onClick={() => update(published ? 'withdraw' : 'publish')}>{published ? t.withdraw : t.publish}</button>}
  </details>
}
