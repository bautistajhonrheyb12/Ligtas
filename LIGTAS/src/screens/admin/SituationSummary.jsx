import { useEffect, useState } from 'preact/hooks'
import { supabase } from '../../lib/supabase.js'
import { BARANGAYS, centerAvailabilityKey, centerLoad } from '../../lib/centers.js'
import { barangayKey } from '../../lib/barangays.js'
import { hazardZones } from '../../lib/hazards.js'
import { householdExposure, householdRisk } from '../../lib/householdRanking.js'
import { PRIORITY_CATEGORIES, STAFF_LABELS, countCategories } from '../../lib/priority.js'
import { teamStatus } from '../../lib/teamStatus.js'
import { DAY_MS, dateInputValue, manilaDayStart } from '../../lib/dates.js'
import { translate } from '../../lib/i18n.js'
import { BarList } from './AnalyticsPanel.jsx'

// Brief §25: the situation right now, for administrators. Everything is
// counted from records already loaded on the dashboard, one row per
// household (the database groups members by account), so nothing is counted
// twice. Exposure is "possibly exposed", never "affected"; capacity keeps
// documented and estimated figures apart; drill runs are stored separately and
// never appear here. Household figures cover only households that shared their
// details in LIGTAS, not the population of Santa Maria.
const OPEN = new Set(['Pending', 'Verified'])
const RISK_ORDER = ['high', 'moderate', 'low', 'unknown']
const CENTER_ORDER = ['capOpen', 'capAvailableEstimated', 'capNearFull', 'capNearFullEstimated', 'capFull', 'capFullEstimated', 'capOccupancyUnknown', 'capUnknown', 'closed']

function useHotspotSummary() {
  const [summary, setSummary] = useState(undefined)
  useEffect(() => {
    let alive = true
    const today = manilaDayStart(Date.now())
    supabase.rpc('historical_incident_hotspots', { start_date: dateInputValue(today - 364 * DAY_MS), end_date: dateInputValue(today), report_category: null })
      .then(({ data, error }) => { if (alive) setSummary(error ? null : data) })
      .catch(() => { if (alive) setSummary(null) })
    return () => { alive = false }
  }, [])
  return summary
}

export function SituationSummary({ households, householdsError, evacuations, reports, centers, staff, statuses, locations, backups, points, alerts, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const hotspots = useHotspotSummary()
  const number = (value) => value.toLocaleString(lang === 'tl' ? 'fil-PH' : 'en-PH')

  // Households
  const zones = hazardZones({ points, reports })
  const rows = (households ?? []).map((household) => {
    const exposure = householdExposure(household, { zones, alerts })
    return { ...household, exposure, risk: householdRisk(household, exposure) }
  })
  const people = rows.reduce((sum, household) => sum + (household.people ?? 0), 0)
  const withNeeds = rows.filter((household) => household.priority_people > 0)
  const needPeople = rows.reduce((sum, household) => sum + (household.priority_people ?? 0), 0)
  const unverified = rows.reduce((sum, household) => sum + (household.unverified ?? 0), 0)
  // Unverified reports never count as exposure (same rule as the risk level).
  const hasAreaExposure = (household) => household.exposure.areas.some((zone) => zone.sourceKind !== 'unverifiedReport')
  const hasAlertExposure = (household) => household.exposure.alerts.length > 0
  const inArea = rows.filter(hasAreaExposure)
  const underAlert = rows.filter(hasAlertExposure)
  const exposed = rows.filter((household) => hasAreaExposure(household) || hasAlertExposure(household))
  const verifiedCall = rows.filter((household) => household.open_call?.status === 'Verified')
  const pendingCall = rows.filter((household) => household.open_call?.status === 'Pending')

  const perBarangay = new Map(BARANGAYS.map((name) => [barangayKey(name), { label: name, value: 0 }]))
  let noBarangay = 0
  for (const household of rows) {
    const entry = perBarangay.get(barangayKey(household.barangay))
    if (entry) entry.value += 1
    else noBarangay += 1
  }
  const covered = [...perBarangay.values()].filter((entry) => entry.value > 0)
  const barangayItems = covered.sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
    .map((entry) => ({ ...entry, detail: t('adSitHouseholdsHere') }))
  if (noBarangay) barangayItems.push({ label: t('adSitNoBarangay'), value: noBarangay })

  const riskCounts = RISK_ORDER.map((level) => ({ label: t('adSitRiskLevels')[level], value: rows.filter((household) => household.risk.level === level).length }))
    .filter((item) => item.value > 0)
  const needCounts = new Map(countCategories(rows.flatMap((household) => household.categories ?? [])))
  const needItems = PRIORITY_CATEGORIES.filter((category) => needCounts.get(category))
    .map((category) => ({ label: translate(lang, 'priorityNeeds')[category] ?? STAFF_LABELS[category], value: needCounts.get(category) }))

  // Emergencies
  const open = reports.filter((report) => OPEN.has(report.status))
  const openSos = open.filter((report) => report.report_type === 'SOS')
  const sosNoTeam = openSos.filter((report) => !report.assigned_to)

  // Household evacuation help: the latest case per household (loaded for the last 7 days and every open case).
  const latest = new Map()
  for (const item of evacuations ?? []) if (!latest.has(item.owner_id)) latest.set(item.owner_id, item)
  const cases = [...latest.values()]
  const openCases = cases.filter((item) => !item.closed_at)
  const moving = openCases.filter((item) => item.stage === 'in_progress')
  const reached = cases.filter((item) => item.closed_at && (item.stage === 'evacuated' || item.stage === 'safe'))

  // Centers: a headcount counts only once recorded; capacity stays documented or estimated.
  const loads = centers.map((center) => ({ center, load: centerLoad(center) }))
  const counted = loads.filter(({ center, load }) => center.is_open && load.occupancyRecorded)
  const sheltered = counted.reduce((sum, { center }) => sum + (center.occupants ?? 0), 0)
  const documentedSpace = counted.filter(({ load }) => load.status === 'documented').reduce((sum, { load }) => sum + load.spaceLow, 0)
  const estimated = counted.filter(({ load }) => load.status === 'estimated')
  const estimatedLow = estimated.reduce((sum, { load }) => sum + load.spaceLow, 0)
  const estimatedHigh = estimated.reduce((sum, { load }) => sum + load.spaceHigh, 0)
  const centerKeys = loads.reduce((map, { center, load }) => map.set(centerAvailabilityKey(center, load), (map.get(centerAvailabilityKey(center, load)) ?? 0) + 1), new Map())
  const centerItems = CENTER_ORDER.filter((key) => centerKeys.get(key)).map((key) => ({ label: key === 'closed' ? t('adSitCenterClosed') : t(key), value: centerKeys.get(key) }))

  // Rescue teams, with the same rules as the Teams page (lib/teamStatus.js).
  const teams = staff.filter((person) => person.role === 'rescuer').map((person) => {
    const status = statuses.find((row) => row.rescuer_id === person.id)
    const location = locations.find((row) => row.rescuer_id === person.id)
    const active = [
      ...reports.filter((report) => report.assigned_to === person.id && report.status === 'Verified'),
      ...backups.filter((row) => row.rescuer_id === person.id)
        .map((row) => { const report = reports.find((item) => item.id === row.report_id && item.status === 'Verified'); return report && { ...report, response_stage: row.stage } })
        .filter(Boolean),
    ]
    return teamStatus({ availability: status?.availability, seenAt: status?.seen_at, lastPositionAt: location?.updated_at, activeCalls: active })
  })
  const available = teams.filter((team) => team === 'available').length
  const onCall = teams.filter((team) => team === 'assigned' || team === 'en_route' || team === 'responding').length
  const away = teams.filter((team) => team === 'unavailable' || team === 'offline').length

  const householdsLoading = households == null && !householdsError
  const tile = (label, value, subs, warning = false) => <article class="stat-tile">
    <span>{label}</span>
    <strong>{value}</strong>
    {subs.filter(Boolean).map((sub, index) => <small key={index} class={warning && index === 0 ? 'is-warning' : ''}>{sub}</small>)}
  </article>

  return <section class="admin-analytics situation-summary" aria-labelledby="situation-title">
    <div class="analytics-toolbar">
      <div><span class="ops-eyebrow">{t('adSitEyebrow')}</span><h2 id="situation-title">{t('adSitTitle')}</h2></div>
    </div>
    <p class="admin-field-help">{t('adSitIntro')}</p>

    <h3 class="situation-heading">{t('adSitHouseholds')}</h3>
    {householdsError && <p class="admin-inline-error" role="alert">{t('adSitHouseholdsFailed')}</p>}
    {householdsLoading && <p class="analytics-loading" role="status"><span class="btn-spinner" aria-hidden="true" /> {t('adSitLoading')}</p>}
    {households && <div class="analytics-tiles">
      {tile(t('adSitRegistered'), number(rows.length), [t('adSitRegisteredSub', { people: number(people), covered: covered.length, total: BARANGAYS.length }), t('adSitNotPopulation')])}
      {tile(t('adSitNeeds'), number(withNeeds.length), [t('adSitNeedsSub', { people: number(needPeople) }), unverified ? t('adSitUnverified', { n: number(unverified) }) : ''])}
      {tile(t('adSitExposed'), number(exposed.length), [t('adSitExposedSub', { area: number(inArea.length), alert: number(underAlert.length) }), t('adSitExposedNote')])}
      {tile(t('adSitVerifiedCalls'), number(verifiedCall.length), [t('adSitVerifiedCallsSub', { n: number(pendingCall.length) })], pendingCall.length > 0)}
    </div>}

    <h3 class="situation-heading">{t('adSitOperations')}</h3>
    <div class="analytics-tiles">
      {tile(t('adSitActive'), number(openSos.length), [t('adSitActiveSub', { noTeam: number(sosNoTeam.length), other: number(open.length - openSos.length) })], sosNoTeam.length > 0)}
      {tile(t('adSitEvacuation'), evacuations === null ? '–' : number(openCases.length), [evacuations === null ? t('adSitEvacuationOff') : t('adSitEvacuationSub', { moving: number(moving.length), reached: number(reached.length) })])}
      {tile(t('adSitSheltered'), number(sheltered), [t('adSitShelteredSub', { counted: counted.length, total: centers.filter((center) => center.is_open).length }), estimated.length ? t('adSitSpaceBoth', { documented: number(documentedSpace), low: number(estimatedLow), high: number(estimatedHigh) }) : t('adSitSpaceDocumented', { documented: number(documentedSpace) })])}
      {tile(t('adSitTeams'), t('adSitTeamsValue', { available, total: teams.length }), [t('adSitTeamsSub', { onCall, away })])}
    </div>

    {households && <div class="analytics-grid situation-grid">
      <BarList title={t('adSitByBarangay')} subtitle={t('adSitByBarangaySub', { covered: covered.length, total: BARANGAYS.length })} items={barangayItems} empty={t('adSitNoHouseholds')} valueLabel={t('adSitHouseholdsUnit')} lang={lang} />
      <BarList title={t('adSitRisk')} subtitle={t('adSitRiskSub')} items={riskCounts} empty={t('adSitNoHouseholds')} valueLabel={t('adSitHouseholdsUnit')} lang={lang} />
      <BarList title={t('adSitNeedTypes')} subtitle={t('adSitNeedTypesSub')} items={needItems} empty={t('adSitNoNeeds')} valueLabel={t('adSitPeopleUnit')} lang={lang} />
      <BarList title={t('adSitCenters')} subtitle={t('adSitCentersSub')} items={centerItems} empty={t('adSitNoCenters')} valueLabel={t('adSitCentersUnit')} lang={lang} />
    </div>}

    <figure class="chart-card situation-history">
      <figcaption><strong>{t('adSitHistory')}</strong><span>{t('adSitHistorySub')}</span></figcaption>
      {hotspots === undefined && <p class="analytics-loading" role="status"><span class="btn-spinner" aria-hidden="true" /> {t('adSitLoading')}</p>}
      {hotspots === null && <p class="admin-field-help">{t('adSitHistoryUnavailable')}</p>}
      {hotspots && <p>{t('adSitHistoryValue', { total: number(Number(hotspots.total) || 0), cells: number(hotspots.cells?.length ?? 0) })}</p>}
    </figure>

    <details class="chart-table">
      <summary>{t('adSitMethod')}</summary>
      <ul class="situation-method">{t('adSitMethodItems').map((item) => <li key={item}>{item}</li>)}</ul>
    </details>
  </section>
}
