import { useRef, useState } from 'preact/hooks'
import { supabase } from '../../lib/supabase.js'
import { distanceKm, reportTypeLabel, timeAgo } from '../../lib/ui.jsx'
import { translate } from '../../lib/i18n.js'

// Brief §11 and §17: an admin can mark a verified report as the same incident
// as an earlier verified report of the same type (manage_incident_duplicate).
// Nothing is deleted or merged; the link only stops the incident being counted
// twice in historical hotspots, and it can be removed. Candidates are reports
// already on screen of the same type, within 1 km, earliest first.
const NEAR_KM = 1
const HOTSPOT_TYPES = new Set(['Flooding', 'Fire', 'Landslide', 'Vehicular accident', 'Blocked road', 'Fallen tree', 'Downed power line', 'Power outage'])
const counted = (report) => report.status === 'Verified' || report.status === 'Resolved'

export function LinkDuplicate({ report, reports, lang }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [linked, setLinked] = useState(undefined)
  const [choice, setChoice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  if (!HOTSPOT_TYPES.has(report.report_type) || !counted(report) || report.latitude == null) return null
  const candidates = reports
    .filter((other) => other.id !== report.id && other.report_type === report.report_type && counted(other) && other.latitude != null
      && Date.parse(other.created_at) <= Date.parse(report.created_at)
      && distanceKm(report, other) <= NEAR_KM)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))

  const run = async (command, canonical = null) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const { data, error: rpcError } = await supabase.rpc('manage_incident_duplicate', { target_report: report.id, canonical_report: canonical, command })
      if (rpcError) throw rpcError
      setLinked(command === 'unlink' ? null : data ?? null)
      setChoice('')
    } catch {
      // The database's reasons are in English; the admin sees them in their language.
      setError(t(command === 'read' ? 'adDuplicateLoadFailed' : 'adDuplicateFailed'))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const original = linked ? reports.find((other) => other.id === linked) : null
  const describe = (other) => `${reportTypeLabel(other, lang)} · ${other.location} · ${timeAgo(other.created_at, lang)}`

  return <details class="hh-admin-more" onToggle={(event) => { if (event.currentTarget.open && linked === undefined) run('read') }}>
    <summary>{t('adDuplicateTitle')}</summary>
    <p class="admin-field-help">{t('adDuplicateHelp')}</p>
    {error && <p class="admin-inline-error" role="alert">{error}</p>}
    {linked && <p role="status">{t('adDuplicateLinked', { report: original ? describe(original) : t('adDuplicateOtherReport') })}</p>}
    {linked && <button type="button" class="admin-chip-button" disabled={busy} onClick={() => run('unlink')}>{t('adDuplicateUnlink')}</button>}
    {linked === null && (candidates.length === 0
      ? <p class="admin-field-help">{t('adDuplicateNone')}</p>
      : <label class="admin-status-override">{t('adDuplicateChoose')}
        <select value={choice} disabled={busy} onChange={(event) => setChoice(event.currentTarget.value)}>
          <option value="">{t('adDuplicatePick')}</option>
          {candidates.map((other) => <option key={other.id} value={other.id}>{describe(other)}</option>)}
        </select>
        <button type="button" class="admin-chip-button" disabled={busy || !choice} onClick={() => run('confirm', choice)}>{t('adDuplicateConfirm')}</button>
      </label>)}
  </details>
}
