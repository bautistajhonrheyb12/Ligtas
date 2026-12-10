import { useEffect, useRef, useState } from 'preact/hooks'
import { supabase } from '../../lib/supabase.js'

const copy = {
  en: {
    title: 'Emergency drill',
    label: 'DRILL · SIMULATION',
    note: 'Practice with a synthetic household and a dummy rescue team. This exercise records activity only in the drill database tables.',
    startSelf: 'Simulate self SOS',
    startOther: 'Simulate third-party SOS',
    stages: ['Submitted', 'Assigned to Drill Team A', 'Evacuation in progress', 'Arrived at Drill Shelter A', 'Resolved'],
    actions: ['Assign dummy team', 'Start evacuation', 'Confirm arrival', 'Resolve drill'],
    household: 'Synthetic household A',
    occupancy: 'Simulated shelter headcount',
    mock: 'Run mock SMS',
    mockDone: 'Mock provider recorded a simulated delivery.',
    clear: 'Clear this drill',
    error: 'Could not complete the drill action.',
    retry: 'Check drill status',
  },
  tl: {
    title: 'Pagsasanay sa emerhensiya',
    label: 'DRILL · SIMULASYON',
    note: 'Magsanay gamit ang kathang-isip na sambahayan at pangkat. Sa mga talahanayan ng pagsasanay lamang itinatala ang aktibidad.',
    startSelf: 'Isagawa ang sariling SOS',
    startOther: 'Isagawa ang SOS para sa iba',
    stages: ['Naisumite', 'Naitalaga sa Pangkat A', 'Kasalukuyang lumilikas', 'Dumating sa Silungan A', 'Nalutas'],
    actions: ['Magtalaga ng pangkat', 'Simulan ang paglikas', 'Kumpirmahin ang pagdating', 'Tapusin ang pagsasanay'],
    household: 'Kathang-isip na sambahayan A',
    occupancy: 'Bilang sa silungan ng pagsasanay',
    mock: 'Subukan ang kunwaring SMS',
    mockDone: 'Naitala ng pangsubok na serbisyo ang kunwaring paghahatid.',
    clear: 'Burahin ang pagsasanay na ito',
    error: 'Hindi nakumpleto ang aksiyon sa pagsasanay.',
    retry: 'Suriin ang katayuan ng pagsasanay',
  },
}

export function DrillPanel({ lang }) {
  const t = copy[lang] ?? copy.en
  const [state, setState] = useState(null)
  const [error, setError] = useState(false)
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const run = state?.run

  const execute = async (command, scenario) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError(false)
    setSent(false)
    try {
      if (command === 'sms') {
        const result = await supabase.functions.invoke('drill-sms', { body: {} })
        if (result.error || result.data?.simulated !== true || result.data?.outcome !== 'delivered') throw new Error()
        setSent(true)
      } else {
        const result = await supabase.rpc('emergency_drill', {
          command, scenario_value: scenario ?? null, expected_id: run?.id ?? null, expected_stage: run?.stage ?? null,
        })
        if (result.error) throw result.error
        setState(result.data)
      }
    } catch {
      setError(true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  useEffect(() => { execute('read') }, [])

  if (!state?.enabled && !error) return null
  return <section class="admin-centers-panel sms-panel" aria-labelledby="drill-title" aria-busy={busy}>
    <div class="queue-heading"><div><span class="ops-eyebrow">{t.label}</span><h2 id="drill-title">{t.title}</h2></div></div>
    <p class="admin-field-help">{t.note}</p>
    {error && <div role="alert">
      <p class="admin-inline-error">{t.error}</p>
      <button type="button" class="standing-action" disabled={busy} onClick={() => execute('read')}>{t.retry}</button>
    </div>}
    {state?.enabled && (run ? <>
      <p role="status"><strong>{t.stages[run.stage]}</strong> · {run.scenario === 'self' ? t.startSelf : t.startOther}</p>
      <p>{t.household} ({run.household_size}) · {t.occupancy} {run.simulated_occupancy}</p>
      <div class="sms-mode-actions">
        {run.stage < t.actions.length && <button type="button" class="standing-action is-good" disabled={busy} onClick={() => execute('advance')}>{t.actions[run.stage]}</button>}
        <button type="button" class="standing-action" disabled={busy} onClick={() => execute('sms')}>{t.mock}</button>
        <button type="button" class="standing-action" disabled={busy} onClick={() => execute('clear')}>{t.clear}</button>
      </div>
      {sent && <p class="admin-field-help" role="status">{t.mockDone}</p>}
    </> : <div class="sms-mode-actions">
      <button type="button" class="standing-action" disabled={busy} onClick={() => execute('start', 'self')}>{t.startSelf}</button>
      <button type="button" class="standing-action" disabled={busy} onClick={() => execute('start', 'third_party')}>{t.startOther}</button>
    </div>)}
  </section>
}
