import { useEffect, useState } from 'preact/hooks'
import { HAZARD_GROUPS, HAZARD_GROUP_STYLE, filterOptions, hazardGroup } from '../lib/hazardHistory.js'
import { getPublicFloodHistory, getPublicHazardHistory } from '../lib/supabase.js'
import { FLOOD_HISTORY_FILL, FLOOD_HISTORY_STROKE } from '../lib/map.js'
import { iconHtml } from '../lib/icons.jsx'

export const NO_HISTORY_FILTERS = { type: '', barangay: '', year: '', verification: '' }

// The historical hazard hotspots every map can show: documented past
// incidents (pins) and LIGTAS's verified flood reports (squares), read once
// the layer is first switched on. { sites, squares } or null until then.
export function usePublicHazardHistory(on) {
  const [history, setHistory] = useState(null)
  useEffect(() => {
    if (!on || history) return undefined
    let alive = true
    Promise.all([getPublicHazardHistory().catch(() => []), getPublicFloodHistory().catch(() => [])])
      .then(([sites, squares]) => { if (alive) setHistory({ sites, squares }) })
    return () => { alive = false }
  }, [on])
  return history
}
export const hasHistoryFilter = (filters) => Object.values(filters ?? {}).some(Boolean)

const marker = (group, precision) => {
  const style = HAZARD_GROUP_STYLE[group]
  return <span class={`map-key-marker history-marker is-${precision}`}>
    <span style={{ '--stroke': style.stroke, '--fill': style.fill }} dangerouslySetInnerHTML={{ __html: iconHtml(style.icon, 11) }} />
  </span>
}

// The map key group for historical hazard hotspots: what the colours and pin
// styles mean, the LIGTAS report squares when shown, the notice, and how this
// differs from official hazard maps and live alerts.
export function historyLegendGroup(t, { sites = [], squares = null, filtered = false }) {
  const groups = new Set(sites.flatMap((site) => (site.incidents ?? []).flatMap((incident) => incident.hazard_types ?? [])).map(hazardGroup))
  return { id: 'hazard-history', title: t('historyTitle'), items: [
    ...HAZARD_GROUPS.filter((group) => groups.has(group)).map((group) => ({ id: group, sample: marker(group, 'exact'), label: t('historyGroups')[group] })),
    sites.length > 0 && { id: 'approximate', sample: marker('water', 'approximate'), label: t('historyLegendApproximate') },
    sites.length === 0 && { id: 'none', sample: null, label: filtered ? t('historyNoneFiltered') : t('historyNone') },
    squares?.length > 0 && !filtered && { id: 'squares', sample: <span class="map-key-area" style={{ borderColor: FLOOD_HISTORY_STROKE, borderStyle: 'dashed', borderRadius: '3px', background: FLOOD_HISTORY_FILL }} />, label: t('floodHistoryLegend') },
    { id: 'notice', sample: null, label: <span class="history-key-note">{t('historyNotice')}</span> },
    { id: 'meanings', sample: null, label: <span class="history-key-note">{t('historyMeanings')} <a href="https://hazardhunter.georisk.gov.ph/" target="_blank" rel="noreferrer noopener">{t('historyOfficialLink')}</a></span> },
  ].filter(Boolean) }
}

// Four filters under the key while the layer is on: hazard type, barangay,
// year and verification. Choices come from the records themselves.
export function HistoryFilters({ sites, filters, onChange, t }) {
  const options = filterOptions(sites)
  const set = (key) => (event) => onChange({ ...filters, [key]: event.currentTarget.value })
  return <section class="map-key-group history-filters" aria-label={t('historyFilterTitle')}>
    <h4>{t('historyFilterTitle')}</h4>
    <label>{t('historyFilterType')}
      <select value={filters.type} onChange={set('type')}>
        <option value="">{t('historyFilterAny')}</option>
        {options.types.map((type) => <option key={type} value={type}>{t('historyTypes')[type] ?? type}</option>)}
      </select>
    </label>
    <label>{t('historyFilterBarangay')}
      <select value={filters.barangay} onChange={set('barangay')}>
        <option value="">{t('historyFilterAny')}</option>
        {options.barangays.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>
    <label>{t('historyFilterYear')}
      <select value={filters.year} onChange={set('year')}>
        <option value="">{t('historyFilterAny')}</option>
        {options.years.map((year) => <option key={year} value={String(year)}>{year}</option>)}
      </select>
    </label>
    <label>{t('historyFilterVerification')}
      <select value={filters.verification} onChange={set('verification')}>
        <option value="">{t('historyFilterAny')}</option>
        {options.verifications.map((value) => <option key={value} value={value}>{value === 'verified' ? t('historyVerified') : t('historyPartial')}</option>)}
      </select>
    </label>
    {hasHistoryFilter(filters) && <button type="button" class="history-filter-clear" onClick={() => onChange(NO_HISTORY_FILTERS)}>{t('historyFilterClear')}</button>}
  </section>
}
