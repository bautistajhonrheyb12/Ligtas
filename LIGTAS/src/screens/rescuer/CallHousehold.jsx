import { useState } from 'preact/hooks'
import { getCallHousehold } from '../../lib/supabase.js'
import { Icon, directionsUrl } from '../../lib/ui.jsx'
import { PRIORITY_ICONS, priorityPeopleOf } from '../../lib/priority.js'
import { translate } from '../../lib/i18n.js'

// The household of a call, for the team on it while it is open: closed until
// tapped, then read once from the database (public.call_household checks that
// this rescuer is on the call, and records the look). Households that agreed
// before 9 December 2026 show categories and ages only, until they agree again.
export function CallHousehold({ report, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [state, setState] = useState({ status: 'idle', data: null, error: '' })
  const priorityPeople = priorityPeopleOf(report)
  const load = () => {
    if (state.status === 'loading' || state.status === 'ready') return
    setState({ status: 'loading', data: null, error: '' })
    getCallHousehold(report.id)
      .then((data) => setState({ status: 'ready', data, error: '' }))
      .catch((error) => setState({ status: 'failed', data: null, error: error.message }))
  }
  const data = state.data
  const names = t('priorityNeeds')
  const relationships = t('hhRelationships')
  return <details class="rx-household" onToggle={(event) => { if (event.currentTarget.open) load() }}>
    <summary>
      <Icon name="users" size={15} />
      <span>{t('rxHousehold')}</span>
      <small>{data ? t('rxHouseholdCount', { people: data.people, priority: data.priority_people }) : priorityPeople ? t('rxHouseholdPriority', { n: priorityPeople }) : t('rxHouseholdTap')}</small>
    </summary>
    {state.status === 'loading' && <p class="rx-household-note"><span class="btn-spinner" aria-hidden="true" /> {t('rxHouseholdLoading')}</p>}
    {state.status === 'failed' && <p class="rx-household-note is-error" role="alert">{state.error} <button type="button" onClick={() => { setState({ status: 'idle', data: null, error: '' }); setTimeout(load) }}>{t('tryAgain')}</button></p>}
    {data && data.people === 0 && <p class="rx-household-note">{t('rxHouseholdNone')}</p>}
    {data && data.limited && <p class="rx-household-note">{t('rxHouseholdLimited')}</p>}
    {data && data.members.length > 0 && <ul class="rx-household-list">
      {data.members.map((member, index) => <li key={member.id ?? index} class={member.categories?.length ? 'needs-priority' : ''}>
        <span class="rx-household-who">
          <strong>{member.full_name || t('rxHouseholdPerson', { n: index + 1 })}</strong>
          <small>{[member.relationship ? relationships[member.relationship] : '', member.age != null ? t('priorityAge', { age: member.age }) : ''].filter(Boolean).join(' · ')}</small>
        </span>
        {member.categories?.length > 0 && <span class="hh-chips">
          {member.categories.map((category) => <span class={`hh-chip is-${category}`} key={category}><Icon name={PRIORITY_ICONS[category]} size={13} /> {names[category]}</span>)}
        </span>}
        {member.details && <p>{t('hhAssistanceShort')} {member.details}</p>}
      </li>)}
    </ul>}
    {data?.home_landmark && <p class="rx-household-note"><Icon name="home" size={13} /> {t('rxHouseholdLandmark', { landmark: data.home_landmark })}</p>}
    {data && data.home_latitude != null && <a class="rx-household-home" href={directionsUrl({ latitude: data.home_latitude, longitude: data.home_longitude })} target="_blank" rel="noreferrer"><Icon name="pin" size={13} /> {t('rxHouseholdHomePin')}</a>}
  </details>
}
