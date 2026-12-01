import { useEffect, useRef } from 'preact/hooks'
import L from 'leaflet'
import {
  createLigtasMap,
  drawEvacuationCenters,
  drawMapPoints,
  drawReports,
  escapeHtml,
  refitArea,
  removeLigtasMap,
  staffCenterLabels,
  watchMapSize,
} from '../../lib/map.js'
import { MapFullscreenButton, timeAgo, useFullscreenMap } from '../../lib/ui.jsx'
import { translate } from '../../lib/i18n.js'

function drawTeams(layer, teams, lang) {
  teams.forEach((team) => {
    const initials = (team.name || 'R').split(/\s+/).map((word) => word[0]).join('').slice(0, 2).toUpperCase()
    const isStale = Date.now() - new Date(team.updated_at).getTime() > 10 * 60000
    L.marker([team.latitude, team.longitude], {
      icon: L.divIcon({ className: `team-marker${isStale ? ' is-stale' : ''}`, html: `<span>${escapeHtml(initials)}</span>`, iconSize: [34, 34] }),
      title: team.name,
      zIndexOffset: 500,
    })
      .bindPopup(`<span class="map-popup-tag map-popup-tag--safe">${escapeHtml(translate(lang, 'adRescueTeam'))}</span><strong>${escapeHtml(team.name)}</strong><br /><small>${escapeHtml(translate(lang, 'adLocationUpdated', { time: timeAgo(team.updated_at, lang).toLowerCase() }))}</small>`)
      .addTo(layer)
  })
}

export function AdminOperationsMap({
  points,
  centers,
  reports = [],
  teams = [],
  addingPoint = '',
  onMapClick,
  isFullscreen,
  onToggleFullscreen,
  newPointIds = null,
  lang = 'en',
}) {
  const t = (key, vars) => translate(lang, key, vars)
  const mapRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const layerRef = useRef(null)
  const onMapClickRef = useRef(onMapClick)
  const addingPointRef = useRef(addingPoint)
  onMapClickRef.current = onMapClick
  addingPointRef.current = addingPoint

  useEffect(() => {
    if (!mapRef.current) return undefined
    // Opens on the whole town, where every point, center and report is.
    const map = createLigtasMap(mapRef.current)
    map.on('click', (event) => {
      if (addingPointRef.current) onMapClickRef.current?.(event.latlng.lat, event.latlng.lng)
    })
    mapInstanceRef.current = map
    layerRef.current = L.layerGroup().addTo(map)
    // Full screen and window changes: the whole town is fitted to the new size.
    const stopWatching = watchMapSize(map, mapRef.current, (wholeTown) => refitArea(map, undefined, wholeTown))
    return () => {
      stopWatching()
      mapInstanceRef.current = null
      layerRef.current = null
      removeLigtasMap(map)
    }
  }, [])

  useEffect(() => {
    const map = mapInstanceRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    drawMapPoints(layer, points, { newIds: newPointIds, lang })
    drawEvacuationCenters(layer, centers, { labels: staffCenterLabels(lang) })
    drawReports(layer, reports, { lang })
    drawTeams(layer, teams, lang)
  }, [points, centers, reports, teams, lang])

  // Leaflet adds its own classes to this element (including the one that clips the
  // tiles), so the placing-mode class is toggled here rather than set in JSX,
  // which would overwrite them.
  useEffect(() => {
    mapRef.current?.classList.toggle('is-adding-point', Boolean(addingPoint))
  }, [addingPoint])

  const located = reports.filter((report) => report.latitude != null).length
  useFullscreenMap(isFullscreen, onToggleFullscreen)
  const legend = t('adLegend')

  return <section class={`ops-map-frame admin-map-frame${isFullscreen ? ' is-fullscreen' : ''}`}>
    <div class="map-toolbar">
      <div><strong>{t('adOpsMap')}</strong><span>{t('adMapSummary', { points: points.length, reports: located, teams: teams.length })}</span></div>
      <MapFullscreenButton isFullscreen={isFullscreen} onToggle={onToggleFullscreen} lang={lang} />
    </div>
    <div class="real-map" ref={mapRef} />
    <div class="map-legend">
      <span><i class="legend-red" /> {legend.danger}</span>
      <span><i class="legend-yellow" /> {legend.closed}</span>
      <span><i class="legend-blue" /> {legend.report}</span>
      <span><i class="legend-official" /> {legend.official}</span>
      <span><i class="legend-temporary" /> {legend.temporary}</span>
      <span><i class="legend-team" /> {legend.team}</span>
    </div>
  </section>
}
