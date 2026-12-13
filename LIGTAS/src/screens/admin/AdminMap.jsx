import { useEffect, useRef, useState } from 'preact/hooks'
import L from 'leaflet'
import {
  CLUSTER_UNTIL_ZOOM,
  createLigtasMap,
  drawEvacuationCenters,
  drawFloodHistory,
  drawHazardHistory,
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
import { MapLegend, staffLegend } from '../../components/MapLegend.jsx'
import { historyLegendGroup, usePublicHazardHistory } from '../../components/HazardHistoryKey.jsx'

const HISTORICAL_STROKE = '#2f78b7'
const HISTORICAL_FILL = '#7fb6e2'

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
  historical = null,
  // History mode: documented past incidents (staff_hazard_history), and while
  // an admin places a pin, the next map click goes to onPlaceHistory.
  documented = null,
  placingHistory = false,
  onPlaceHistory,
  lang = 'en',
}) {
  const t = (key, vars) => translate(lang, key, vars)
  const mapRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const layerRef = useRef(null)
  // Centers on their own layer, regrouped as the zoom changes (lib/map.js).
  const centersLayerRef = useRef(null)
  const drawCentersRef = useRef(() => {})
  // Historical hazard hotspots (past floods) on the everyday map too, as on
  // the residents' and rescuers' maps; off until switched on in the key.
  const [shown, setShown] = useState({ hazards: true, centers: true, history: false })
  const pastHazards = usePublicHazardHistory(shown.history && !historical)
  const onMapClickRef = useRef(onMapClick)
  const addingPointRef = useRef(addingPoint)
  const placingHistoryRef = useRef(placingHistory)
  const onPlaceHistoryRef = useRef(onPlaceHistory)
  onMapClickRef.current = onMapClick
  addingPointRef.current = addingPoint
  placingHistoryRef.current = placingHistory
  onPlaceHistoryRef.current = onPlaceHistory

  useEffect(() => {
    if (!mapRef.current) return undefined
    // Opens on the whole town, where every point, center and report is.
    const map = createLigtasMap(mapRef.current)
    map.on('click', (event) => {
      if (placingHistoryRef.current) onPlaceHistoryRef.current?.(event.latlng.lat, event.latlng.lng)
      else if (addingPointRef.current) onMapClickRef.current?.(event.latlng.lat, event.latlng.lng)
    })
    mapInstanceRef.current = map
    layerRef.current = L.layerGroup().addTo(map)
    centersLayerRef.current = L.layerGroup().addTo(map)
    let lastZoom = map.getZoom()
    map.on('zoomend', () => {
      const nextZoom = map.getZoom()
      if (lastZoom >= CLUSTER_UNTIL_ZOOM && nextZoom >= CLUSTER_UNTIL_ZOOM) {
        lastZoom = nextZoom
        return
      }
      lastZoom = nextZoom
      drawCentersRef.current()
    })
    // Full screen and window changes: the whole town is fitted to the new size.
    const stopWatching = watchMapSize(map, mapRef.current, (wholeTown) => refitArea(map, undefined, wholeTown))
    return () => {
      stopWatching()
      mapInstanceRef.current = null
      layerRef.current = null
      centersLayerRef.current = null
      removeLigtasMap(map)
    }
  }, [])

  useEffect(() => {
    const map = mapInstanceRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    if (historical) {
      for (const cell of historical) {
        const south = Number(cell.south)
        const west = Number(cell.west)
        L.rectangle([[south, west], [south + 0.005, west + 0.005]], {
          color: HISTORICAL_STROKE, weight: 2, fillColor: HISTORICAL_FILL, fillOpacity: Math.min(0.75, 0.18 + Math.log(cell.incidents) / 7),
        }).bindTooltip(escapeHtml(`${cell.incidents} · ${lang === 'tl' ? 'Mga naitalang insidente' : 'Historical incidents'}`), { sticky: true }).addTo(layer)
      }
      if (documented) drawHazardHistory(layer, documented, { t, lang })
    } else {
      if (shown.history && pastHazards) {
        drawFloodHistory(layer, pastHazards.squares, { t })
        drawHazardHistory(layer, pastHazards.sites, { t, lang })
      }
      if (shown.hazards) drawMapPoints(layer, points, { newIds: newPointIds, lang })
      drawReports(layer, reports, { lang })
      drawTeams(layer, teams, lang)
    }
  }, [points, reports, teams, historical, documented, lang, shown.hazards, shown.history, pastHazards])

  useEffect(() => {
    drawCentersRef.current = () => {
      const centersLayer = centersLayerRef.current
      if (!centersLayer || !mapInstanceRef.current) return
      centersLayer.clearLayers()
      if (!historical && shown.centers) drawEvacuationCenters(centersLayer, centers, { labels: staffCenterLabels(lang), map: mapInstanceRef.current })
    }
    drawCentersRef.current()
  }, [centers, historical, lang, shown.centers])

  // Leaflet adds its own classes to this element (including the one that clips the
  // tiles), so the placing-mode class is toggled here rather than set in JSX,
  // which would overwrite them.
  useEffect(() => {
    mapRef.current?.classList.toggle('is-adding-point', Boolean(addingPoint) || placingHistory)
  }, [addingPoint, placingHistory])

  const located = reports.filter((report) => report.latitude != null).length
  const historyLabel = lang === 'tl' ? 'Mga naitalang insidente' : 'Historical incident hotspots'
  useFullscreenMap(isFullscreen, onToggleFullscreen)

  return <section class={`ops-map-frame admin-map-frame${isFullscreen ? ' is-fullscreen' : ''}`}>
    <div class="map-toolbar">
      <div><strong>{historical ? historyLabel : t('adOpsMap')}</strong>{!historical && <span>{t('adMapSummary', { points: points.length, reports: located, teams: teams.length })}</span>}</div>
      <MapFullscreenButton isFullscreen={isFullscreen} onToggle={onToggleFullscreen} lang={lang} />
    </div>
    <div class="real-map" ref={mapRef} />
    <MapLegend
      text={{ title: t('legendTitle'), layers: t('legendLayers'), someHidden: t('legendSomeHidden') }}
      groups={historical ? [documented && historyLegendGroup(t, { sites: documented }), { id: 'history', title: historyLabel, items: [
        { id: 'grid', sample: <span class="map-key-area" style={{ borderColor: HISTORICAL_STROKE, background: HISTORICAL_FILL }} />, label: lang === 'tl' ? 'Mas matingkad kung mas maraming ulat' : 'Darker cells contain more incidents' },
      ] }].filter(Boolean) : [...staffLegend(t, { reports, teams, points, centers }), shown.history && pastHazards && historyLegendGroup(t, pastHazards)].filter(Boolean)}
      layers={historical ? [] : [
        { id: 'hazards', label: t('legendShowHazards'), on: shown.hazards, onToggle: (on) => setShown((current) => ({ ...current, hazards: on })) },
        { id: 'centers', label: t('legendShowCenters'), on: shown.centers, onToggle: (on) => setShown((current) => ({ ...current, centers: on })) },
        { id: 'history', label: t('historyTitle'), on: shown.history, onToggle: (on) => setShown((current) => ({ ...current, history: on })) },
      ]}
    />
  </section>
}
