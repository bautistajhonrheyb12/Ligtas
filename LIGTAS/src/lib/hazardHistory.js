// Historical hazard hotspots: documented past incidents (public_hazard_history).
// A record of the past only. Nothing here may feed routing, hazard zones,
// household exposure or risk (see lib/hazards.js, lib/householdRanking.js).
// Pure helpers, so they can be tested without a browser; lib/map.js draws.
import { barangayKey } from './barangays.js'

export const HAZARD_TYPES = ['Flood', 'Flash flood', 'River overflow', 'River current', 'Impassable road / bridge', 'Landslide / rockslide', 'Fallen tree / road obstruction']
const GROUP_OF = {
  Flood: 'water', 'Flash flood': 'water', 'River overflow': 'water', 'River current': 'water',
  'Impassable road / bridge': 'road', 'Landslide / rockslide': 'landslide', 'Fallen tree / road obstruction': 'obstruction',
}
export const HAZARD_GROUPS = ['water', 'road', 'landslide', 'obstruction']
// Map colours: no red, which the map keeps for live danger.
export const HAZARD_GROUP_STYLE = {
  water: { stroke: '#2f78b7', fill: '#7fb6e2', icon: 'droplet' },
  road: { stroke: '#a8561d', fill: '#e8a878', icon: 'blocked' },
  landslide: { stroke: '#7a5a3a', fill: '#c9a982', icon: 'mountain' },
  obstruction: { stroke: '#3f7d4a', fill: '#93c79f', icon: 'tree' },
}
export const hazardGroup = (type) => GROUP_OF[type] ?? 'water'
export const VERIFICATIONS = ['verified', 'partial']
const yearOf = (incident) => Number(String(incident.incident_date ?? '').slice(0, 4))

// Keeps, in each site, the incidents that match every chosen filter; sites
// left with none are dropped. An empty filter value means "any".
export function filterSites(sites, { type = '', barangay = '', year = '', verification = '' } = {}) {
  const place = barangay ? barangayKey(barangay) : ''
  return (sites ?? []).flatMap((site) => {
    if (place && barangayKey(site.barangay) !== place) return []
    const incidents = (site.incidents ?? []).filter((incident) => (!type || (incident.hazard_types ?? []).includes(type))
      && (!year || yearOf(incident) === Number(year))
      && (!verification || incident.verification === verification))
    return incidents.length ? [{ ...site, incidents }] : []
  })
}

// The choices each filter offers, from the records themselves.
export function filterOptions(sites) {
  const incidents = (sites ?? []).flatMap((site) => site.incidents ?? [])
  const types = new Set(incidents.flatMap((incident) => incident.hazard_types ?? []))
  return {
    types: HAZARD_TYPES.filter((type) => types.has(type)),
    barangays: [...new Set((sites ?? []).map((site) => site.barangay).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    years: [...new Set(incidents.map(yearOf).filter(Boolean))].sort((a, b) => b - a),
    verifications: VERIFICATIONS.filter((value) => incidents.some((incident) => incident.verification === value)),
  }
}

// The group most of a site's incidents belong to (ties: the order above).
export function dominantGroup(incidents) {
  const counts = new Map()
  for (const incident of incidents ?? []) for (const type of incident.hazard_types ?? []) counts.set(hazardGroup(type), (counts.get(hazardGroup(type)) ?? 0) + 1)
  return HAZARD_GROUPS.reduce((best, group) => ((counts.get(group) ?? 0) > (counts.get(best) ?? 0) ? group : best), HAZARD_GROUPS[0])
}

// One pin per position: places recorded at the same point (for example two
// records sharing a barangay reference point) share a pin that lists both.
export function groupByPoint(sites) {
  const pins = new Map()
  for (const site of sites ?? []) {
    const lat = Number(site.latitude)
    const lng = Number(site.longitude)
    if (site.latitude == null || site.longitude == null || !Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const key = `${lat.toFixed(6)},${lng.toFixed(6)}`
    if (!pins.has(key)) pins.set(key, { latitude: lat, longitude: lng, sites: [] })
    pins.get(key).sites.push(site)
  }
  return [...pins.values()].map((pin) => ({
    ...pin,
    group: dominantGroup(pin.sites.flatMap((site) => site.incidents ?? [])),
    precision: pin.sites.some((site) => site.precision === 'exact') ? 'exact' : 'approximate',
    count: pin.sites.reduce((sum, site) => sum + (site.incidents?.length ?? 0), 0),
  }))
}

const MONTH_OPTIONS = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }
// "30 Jul 2011", "13–14 Nov 2020", and "reported 10 Jul 2015" when only the
// date of the news report is known.
export function incidentDateText(incident, { t, lang = 'en' }) {
  const locale = lang === 'tl' ? 'fil-PH' : 'en-PH'
  const date = (value) => new Date(`${value}T00:00:00Z`).toLocaleDateString(locale, MONTH_OPTIONS)
  if (!incident?.incident_date) return ''
  const text = incident.incident_end ? `${date(incident.incident_date)} – ${date(incident.incident_end)}` : date(incident.incident_date)
  return incident.date_is_report ? t('historyDateReported', { date: text }) : text
}

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const typeLabel = (t, type) => t('historyTypes')?.[type] ?? type

// The panel a pin opens: each place, how exact its pin is, the notice, then
// every documented incident (newest first) with its sources.
export function historyPopupHtml(pin, { t, lang = 'en' }) {
  const sites = pin.sites.map((site) => {
    const where = [site.barangay, site.precision === 'exact' ? t('historyExact') : t('historyApproximate')].filter(Boolean).join(' · ')
    const incidents = (site.incidents ?? []).map((incident) => {
      const details = [
        incident.weather_event && `${t('historyWeather')}: ${incident.weather_event}`,
        incident.severity && `${t('historySeverity')}: ${incident.severity}`,
        incident.road_status && `${t('historyRoad')}: ${incident.road_status}`,
      ].filter(Boolean).map((line) => `<small>${escape(line)}</small>`).join('')
      const verification = incident.verification === 'verified' ? t('historyVerified') : t('historyPartial')
      const sources = (incident.sources ?? []).map((source) => typeof source.url === 'string' && /^https:\/\//i.test(source.url)
        ? `<a href="${escape(source.url)}" target="_blank" rel="noreferrer noopener">${escape(source.outlet || source.title)}</a>`
        : escape(source.outlet || source.title)).join(', ')
      return `<li><b>${escape(incidentDateText(incident, { t, lang }))}</b> · ${escape((incident.hazard_types ?? []).map((type) => typeLabel(t, type)).join(', '))}
        <p>${escape(incident.description)}</p>${details}
        <small class="history-verification">${escape(verification)}${incident.verification_note ? ` (${escape(incident.verification_note)})` : ''}</small>
        ${sources ? `<small class="history-sources">${escape(t('historySources'))}: ${sources}</small>` : ''}</li>`
    }).join('')
    const note = site.precision === 'exact' ? '' : `<small class="history-place-note">${escape(t('historyApproximateNote'))}</small>`
    return `<section><strong>${escape(site.name)}</strong><small>${escape(where)}</small>${note}<ol class="history-incidents">${incidents}</ol></section>`
  }).join('')
  return `<div class="history-popup"><span class="map-popup-tag map-popup-tag--history">${escape(t('historyTag'))}</span>
    <p class="history-notice">${escape(t('historyNotice'))}</p>${sites}</div>`
}
