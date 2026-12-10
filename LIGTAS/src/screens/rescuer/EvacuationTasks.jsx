import { useEffect, useRef, useState } from 'preact/hooks'
import { getCheckinsFor, getEvacuationHousehold, getHouseholdEvacuations, onRealtimeRecovered, subscribeToTable, updateHouseholdEvacuation } from '../../lib/supabase.js'
import { Icon, directionsUrl, timeAgo } from '../../lib/ui.jsx'
import { PRIORITY_ICONS } from '../../lib/priority.js'
import { translate } from '../../lib/i18n.js'

// Evacuation help assigned to this team by MDRRMO (household evacuation
// migration). Only the team's own open cases come back from the database.
// The household opens on tap and each look is recorded. Nothing shows before
// the migration is applied.
const TEAM_STEPS = [
  ['in_progress', 'rxEvacStartMoving'],
  ['evacuated', 'rxEvacArrivedAction'],
  ['safe', 'rxEvacSafeAction'],
  ['not_evacuated', 'rxEvacNotGone'],
  ['unknown', 'rxEvacNotFound'],
]

function EvacuationHousehold({ caseId, lang }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [state, setState] = useState({ status: 'idle', data: null, error: '' })
  const load = () => {
    if (state.status === 'loading' || state.status === 'ready') return
    setState({ status: 'loading', data: null, error: '' })
    getEvacuationHousehold(caseId)
      .then((data) => setState({ status: 'ready', data, error: '' }))
      .catch((error) => setState({ status: 'failed', data: null, error: error.message }))
  }
  const data = state.data
  const names = t('priorityNeeds')
  return <details class="rx-household" onToggle={(event) => { if (event.currentTarget.open) load() }}>
    <summary>
      <Icon name="users" size={15} />
      <span>{t('rxEvacShow')}</span>
      {data && <small>{t('rxEvacPeople', { people: data.people, priority: data.priority_people })}</small>}
    </summary>
    {state.status === 'loading' && <p class="rx-household-note"><span class="btn-spinner" aria-hidden="true" /> {t('rxHouseholdLoading')}</p>}
    {state.status === 'failed' && <p class="rx-household-note is-error" role="alert">{state.error} <button type="button" onClick={() => { setState({ status: 'idle', data: null, error: '' }); setTimeout(load) }}>{t('tryAgain')}</button></p>}
    {data?.barangay && <p class="rx-household-note"><Icon name="pin" size={13} /> {data.barangay}</p>}
    {data?.limited && <p class="rx-household-note">{t('rxEvacLimited')}</p>}
    {data && data.members.length > 0 && <ul class="rx-household-list">
      {data.members.map((member, index) => <li key={member.id ?? index} class={member.categories?.length ? 'needs-priority' : ''}>
        <span class="rx-household-who">
          <strong>{member.full_name || t('rxHouseholdPerson', { n: index + 1 })}</strong>
          <small>{member.age != null ? t('priorityAge', { age: member.age }) : ''}</small>
        </span>
        {member.categories?.length > 0 && <span class="hh-chips">
          {member.categories.map((category) => <span class={`hh-chip is-${category}`} key={category}><Icon name={PRIORITY_ICONS[category]} size={13} /> {names[category]}</span>)}
        </span>}
        {member.details && <p>{t('hhAssistanceShort')} {member.details}</p>}
      </li>)}
    </ul>}
    {data && data.home_latitude == null && <p class="rx-household-note">{t('rxEvacNoHome')}</p>}
    {data?.home_landmark && <p class="rx-household-note"><Icon name="home" size={13} /> {t('rxEvacHome', { landmark: data.home_landmark })}</p>}
    {data?.home_latitude != null && <a class="rx-household-home" href={directionsUrl({ latitude: data.home_latitude, longitude: data.home_longitude })} target="_blank" rel="noreferrer"><Icon name="pin" size={13} /> {t('rxEvacOpenMap')}</a>}
    {data?.phone && <a class="rx-household-home" href={`tel:${data.phone.replace(/[^+\d]/g, '')}`}><Icon name="phone" size={13} /> {t('rxCallNumber', { number: data.phone })}</a>}
  </details>
}

function EvacuationTask({ evacuation, centers, safe, lang, onSaved }) {
  const t = (key, vars) => translate(lang, key, vars)
  const stages = t('evacStages')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(null)
  const inFlight = useRef(false)
  const center = centers.find((item) => item.id === evacuation.destination_center_id)
  const record = async (stage) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setStatus(null)
    try {
      // The note goes to "help given" while moving, otherwise to the outcome.
      await updateHouseholdEvacuation(evacuation.id, stage === 'in_progress' ? { stage, assistance: note } : { stage, outcome: note })
      setNote('')
      setStatus({ error: false, text: t('evacSaved') })
      onSaved()
    } catch (failure) {
      setStatus({ error: true, text: failure?.message || t('evacFailed') })
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return <article class="rx-call rx-evac-task">
    <p class="rx-household-note"><strong>{stages[evacuation.stage] ?? evacuation.stage}</strong> · {timeAgo(evacuation.updated_at, lang)}</p>
    {(center || evacuation.destination_note) && <p class="rx-household-note"><Icon name="home" size={13} /> {t('evacDestination')}: {[center?.name, evacuation.destination_note].filter(Boolean).join(' · ')}</p>}
    {evacuation.remarks && <p class="rx-household-note">{evacuation.remarks}</p>}
    {safe && <p class="rx-evac-safe" role="status"><Icon name="check" size={14} /> <span><strong>{t('rxSafeMarked', { time: timeAgo(safe.updated_at, lang).toLowerCase() })}</strong><small>{t('rxSafeConfirm')}</small></span></p>}
    <EvacuationHousehold caseId={evacuation.id} lang={lang} />
    <label class="sos-note">{evacuation.stage === 'in_progress' ? t('evacOutcome') : t('evacAssistance')}
      <textarea class="sos-update-input" rows="2" maxLength="300" value={note} onInput={(event) => setNote(event.currentTarget.value)} disabled={busy} />
    </label>
    <div class="sos-track-actions">
      {TEAM_STEPS.filter(([stage]) => stage !== evacuation.stage).map(([stage, label]) => <button type="button" key={stage} class={stage === 'in_progress' || stage === 'evacuated' ? 'sos-update-send' : 'sos-track-update'} onClick={() => record(stage)} disabled={busy}>{t(label)}</button>)}
    </div>
    <p class="section-hint">{t('evacSafeNote')}</p>
    {status && <p class={`sos-update-status${status.error ? ' is-error' : ''}`} role={status.error ? 'alert' : 'status'}>{status.text}</p>}
  </article>
}

export function EvacuationTasks({ centers = [], lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [cases, setCases] = useState(null)
  // The household account holder's "I'm safe", only when made after the case
  // started (the database decides: marked-safe-lists migration).
  const [safe, setSafe] = useState({})
  const loadSafe = (rows) => getCheckinsFor([...new Set(rows.map((row) => row.owner_id))])
    .then((list) => setSafe(Object.fromEntries(list.filter((item) => item.status === 'Safe').map((item) => [item.user_id, item]))))
    .catch(() => {})
  const load = () => getHouseholdEvacuations({ sinceDays: 0 })
    .then((rows) => {
      const open = rows === null ? null : rows.filter((row) => !row.closed_at)
      setCases(open)
      if (open) loadSafe(open)
    })
    .catch(() => {})
  const available = cases !== null
  useEffect(() => {
    load()
    const stopRecovered = onRealtimeRecovered(load)
    const timer = setInterval(() => { if (!document.hidden) load() }, 60000)
    return () => { stopRecovered(); clearInterval(timer) }
  }, [])
  // Subscribe only once the table is known to exist.
  useEffect(() => {
    if (!available) return undefined
    const stopCases = subscribeToTable('household_evacuations', () => load())
    const stopSafe = subscribeToTable('safety_checkins', () => load())
    return () => { stopCases(); stopSafe() }
  }, [available])
  if (!cases?.length) return null
  return <section class="rx-evac" aria-labelledby="rx-evac-title">
    <h3 id="rx-evac-title"><Icon name="home" size={16} /> {t('rxEvacTitle')}</h3>
    {cases.map((evacuation) => <EvacuationTask key={evacuation.id} evacuation={evacuation} centers={centers} safe={safe[evacuation.owner_id]} lang={lang} onSaved={load} />)}
  </section>
}
