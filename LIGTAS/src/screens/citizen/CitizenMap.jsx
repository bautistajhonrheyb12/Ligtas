import { useEffect, useRef, useState } from 'preact/hooks'
import L from 'leaflet'
import { Icon } from '../../lib/ui.jsx'
import { centerMapLabels } from '../../components/CentersDirectory.jsx'
import { canNavigateToCenter } from '../../lib/centers.js'
import { MapLegend, SAMPLES, placeGroups } from '../../components/MapLegend.jsx'
import { freshnessText, initialsOf } from './SosTracking.jsx'
import { filterSites } from '../../lib/hazardHistory.js'
import { HistoryFilters, NO_HISTORY_FILTERS, hasHistoryFilter, historyLegendGroup, usePublicHazardHistory } from '../../components/HazardHistoryKey.jsx'
import {
  AREA_EDGE,
  createLigtasMap,
  createRescuerMarker,
  isRoughFix,
  drawEvacuationCenters,
  drawEvacuationRoute,
  drawEvacuationTarget,
  drawFloodHistory,
  drawHazardHistory,
  drawMapPoints,
  drawPublicHazards,
  drawRoute,
  drawSosPoint,
  drawUserPosition,
  frameArea,
  refitArea,
  reportMarkerColors,
  showsWholeTown,
  removeLigtasMap,
  removeRescuerMarker,
  updateEvacuationRoute,
  updateRescuerMarker,
  updateRoute,
  watchMapSize,
  zoomForAccuracy,
} from '../../lib/map.js'

// The map key slides between its two places in this time (account for it
// before measuring where the key ended up).
const LEGEND_MOVE_MS = 280
const NO_PUBLIC_INCIDENTS = []

// Where an element sits in the page once any slide-in animation has finished:
// offsets ignore transforms, so the header and panel are measured at rest even
// while they are still sliding into place.
function restingBox(element) {
  if (!element) return null
  let top = 0
  let left = 0
  for (let node = element; node; node = node.offsetParent) {
    top += node.offsetTop
    left += node.offsetLeft
  }
  const width = element.offsetWidth
  const height = element.offsetHeight
  return { top, left, width, height, bottom: top + height, right: left + width }
}

// Room for the header and the information panel drawn over the map, so the
// municipality is framed in the part of the map people can actually see.
function overlayPadding(container) {
  const box = restingBox(container)
  const header = restingBox(document.querySelector('.citizen-ui > .citizen-header'))
  const sheet = restingBox(document.querySelector('.citizen-ui .citizen-sheet'))
  const legend = restingBox(container.parentElement?.querySelector('.map-legend .map-key-bar') ?? container.parentElement?.querySelector('.map-legend'))
  let top = AREA_EDGE
  let right = AREA_EDGE
  let bottom = AREA_EDGE
  if (header?.height) top = Math.max(top, header.bottom - box.top + AREA_EDGE)
  // The map key along the bottom.
  const keyBottom = legend?.height ? box.bottom - legend.top + AREA_EDGE : AREA_EDGE
  bottom = Math.max(bottom, keyBottom)
  if (sheet?.width && sheet.height) {
    // A bottom sheet spans the width of a phone; on wider screens the panel
    // stands at the side (on tablets it can be more than half the width).
    if (sheet.width >= box.width - 40) bottom = Math.max(bottom, box.bottom - sheet.top + AREA_EDGE)
    else right = Math.max(right, box.right - sheet.left + AREA_EDGE)
  }
  // Never squeeze the town into a sliver: with too little room beside the
  // panel, it is framed as if the panel were not there.
  if (box.width - AREA_EDGE - right < 180 || box.height - top - bottom < 180) {
    right = AREA_EDGE
    bottom = keyBottom
  }
  return { paddingTopLeft: [AREA_EDGE, top], paddingBottomRight: [right, bottom] }
}

// Fits the town to the space left between the header, the panel and the map
// key. While someone is zoomed in on a street, their view is kept and only
// the zoom-out limit follows the new space.
function refit(map, container, wholeTown) {
  refitArea(map, overlayPadding(container), wholeTown)
}

// isSheetOpen: the panel is pulled up over the map (on phones the key then
// steps aside instead of hiding under it).
export function CitizenMap({ points, centers, publicIncidents = NO_PUBLIC_INCIDENTS, userPosition, focusTarget, locationError, isLocating, onLocate, isFullscreen = false, isSheetOpen = false, t, lang = 'en', onNavigateCenter, onCenterDetails, tracking = null, evacuationRoute = null }) {
  // The popup buttons always call the latest handlers.
  const centerActionsRef = useRef({})
  centerActionsRef.current = { navigate: onNavigateCenter, details: onCenterDetails }
  const mapRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const layerRef = useRef(null)
  // Evacuation centers on their own layer: redrawn as the zoom changes, since
  // nearby centers are grouped when zoomed out (lib/map.js clusterCenters).
  const centersLayerRef = useRef(null)
  const drawCentersRef = useRef(() => {})
  // Map layers the person switched off in the map key (for this visit only).
  // Historical hazard hotspots start off, and are fetched only when switched
  // on: documented past incidents (pins) and LIGTAS's own verified flood
  // reports (squares). A record of the past, never a live hazard.
  const [shown, setShown] = useState({ hazards: true, centers: true, publicIncidents: true, history: false })
  const history = usePublicHazardHistory(shown.history)
  const [historyFilters, setHistoryFilters] = useState(NO_HISTORY_FILTERS)
  const historyFiltered = hasHistoryFilter(historyFilters)
  const historySites = history ? filterSites(history.sites, historyFilters) : []
  const userLayerRef = useRef(null)
  const evacLayerRef = useRef(null)
  const evacPartsRef = useRef({ route: null, target: null })
  const framedEvacCenterRef = useRef(null)
  const trackLayerRef = useRef(null)
  const framedSosRef = useRef(null)
  // What the tracking layer shows, kept between updates so nothing is redrawn
  // from scratch: the route line, the SOS point and one marker per team.
  const trackPartsRef = useRef({ route: null, sos: null, teams: new Map() })
  const hasShownUserRef = useRef(false)
  const userMovedRef = useRef(false)
  const wasFullscreenRef = useRef(isFullscreen)

  useEffect(() => {
    if (!mapRef.current) return undefined
    const container = mapRef.current
    // Zoom buttons at the top (the bottom is covered by the panel); the map
    // credit is shown in the map key below.
    const map = createLigtasMap(container, null, 13, { zoomPosition: 'topright', attribution: false })
    frameArea(map, overlayPadding(container))
    mapInstanceRef.current = map
    layerRef.current = L.layerGroup().addTo(map)
    centersLayerRef.current = L.layerGroup().addTo(map)
    map.on('zoomend', () => drawCentersRef.current())
    // Kept apart so frequent location updates don't redraw every marker.
    userLayerRef.current = L.layerGroup().addTo(map)
    // Automatic route from the user's location to the nearest confirmed center.
    evacLayerRef.current = L.layerGroup().addTo(map)
    // The rescuer coming to the person's open SOS, the route and the SOS spot.
    trackLayerRef.current = L.layerGroup().addTo(map)
    map.on('dragstart', () => { userMovedRef.current = true })
    // Keep the town framed whenever the map's space changes size.
    const stopWatching = watchMapSize(map, container, (wholeTown) => refit(map, container, wholeTown))
    return () => {
      stopWatching()
      layerRef.current = null
      centersLayerRef.current = null
      userLayerRef.current = null
      evacLayerRef.current = null
      evacPartsRef.current = { route: null, target: null }
      trackLayerRef.current = null
      trackPartsRef.current.teams.forEach((marker) => cancelAnimationFrame(marker.ligtas?.frame ?? 0))
      trackPartsRef.current = { route: null, sos: null, teams: new Map() }
      mapInstanceRef.current = null
      removeLigtasMap(map)
    }
  }, [])

  // Full screen hides the panel and drops the map key to the bottom edge (and
  // back): once the key has moved, the town is fitted to the new space.
  useEffect(() => {
    if (wasFullscreenRef.current === isFullscreen) return undefined
    wasFullscreenRef.current = isFullscreen
    const timer = setTimeout(() => {
      if (!mapInstanceRef.current || !mapRef.current) return
      // The layout has settled: Leaflet re-reads its size (the map's own box
      // may not change, but anything that did is picked up), then reframes.
      const wholeTown = showsWholeTown(mapInstanceRef.current)
      mapInstanceRef.current.invalidateSize({ pan: false })
      refit(mapInstanceRef.current, mapRef.current, wholeTown)
    }, LEGEND_MOVE_MS + 40)
    return () => clearTimeout(timer)
  }, [isFullscreen])

  useEffect(() => {
    const map = mapInstanceRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    // LIGTAS's report squares carry no type, place or year, so a filter hides them.
    if (shown.history && history && !historyFiltered) drawFloodHistory(layer, history.squares, { t })
    if (shown.history && history) drawHazardHistory(layer, historySites, { t, lang })
    if (shown.hazards) drawMapPoints(layer, points, { lang })
    if (shown.publicIncidents) drawPublicHazards(layer, publicIncidents, { t, lang })
    drawCentersRef.current = () => {
      const centersLayer = centersLayerRef.current
      if (!centersLayer || !mapInstanceRef.current) return
      centersLayer.clearLayers()
      if (!shown.centers) return
      drawEvacuationCenters(centersLayer, centers, {
        map: mapInstanceRef.current,
        labels: centerMapLabels(t, lang),
        actions: [
          { key: 'navigate', label: t('navigate'), icon: 'navigate', when: canNavigateToCenter, run: (center) => centerActionsRef.current.navigate?.(center) },
          { key: 'details', label: t('centerDetails'), run: (center) => centerActionsRef.current.details?.(center) },
        ],
      })
    }
    drawCentersRef.current()
  }, [points, centers, publicIncidents, lang, shown.hazards, shown.centers, shown.publicIncidents, shown.history, history, historyFilters])

  useEffect(() => {
    const map = mapInstanceRef.current
    const layer = userLayerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    drawUserPosition(layer, userPosition)
    // Bring the person into view the first time they are found, unless they
    // have already moved the map themselves.
    if (userPosition && !hasShownUserRef.current) {
      hasShownUserRef.current = true
      const here = [userPosition.latitude, userPosition.longitude]
      if (!userMovedRef.current && !map.getBounds().contains(here)) map.panTo(here)
    }
  }, [userPosition])

  // SOS tracking: drawn while the SOS is open; gone the moment it ends. Each
  // part is updated in place (markers glide to new positions, the route line is
  // reshaped), so nothing flickers or disappears between updates. The teams and
  // the person are framed once per SOS, when its tracking starts; after that
  // the person can move the map freely ("Show the rescuer" frames them again).
  const trackingMode = tracking?.mode === 'tracking' || tracking?.mode === 'waiting' ? tracking.mode : null
  const isShown = (freshness) => freshness?.state === 'live' || freshness?.state === 'stale' || freshness?.state === 'lost'

  // Automatic evacuation route: drawn from the user's current position to the
  // nearest confirmed evacuation center (hidden while an active SOS rescue
  // tracking overlay is displayed so SOS tracking always takes priority).
  const activeEvacRoute = !trackingMode && evacuationRoute?.center && evacuationRoute?.route?.coords?.length > 1
    ? evacuationRoute
    : null
  useEffect(() => {
    const map = mapInstanceRef.current
    const layer = evacLayerRef.current
    if (!map || !layer) return
    const parts = evacPartsRef.current
    if (!activeEvacRoute) {
      layer.clearLayers()
      evacPartsRef.current = { route: null, target: null }
      framedEvacCenterRef.current = null
      return
    }
    const { center, route, alreadyNearby } = activeEvacRoute
    const coords = route.coords
    if (parts.route) updateEvacuationRoute(parts.route, coords, { nearby: Boolean(alreadyNearby) })
    else parts.route = drawEvacuationRoute(layer, coords, { nearby: Boolean(alreadyNearby) })

    if (parts.target) parts.target.setLatLng([center.latitude, center.longitude])
    else parts.target = drawEvacuationTarget(layer, center, center.name)

    // Frame the user and their nearest confirmed center once when the route
    // first appears (or switches to a different center), unless they already
    // dragged the map themselves.
    if (!userMovedRef.current && framedEvacCenterRef.current !== center.id && mapRef.current) {
      framedEvacCenterRef.current = center.id
      const bounds = L.latLngBounds(coords).extend([center.latitude, center.longitude])
      if (userPosition) bounds.extend([userPosition.latitude, userPosition.longitude])
      map.fitBounds(bounds, { ...overlayPadding(mapRef.current), maxZoom: alreadyNearby ? 17 : 16 })
    }
  }, [activeEvacRoute?.center?.id, activeEvacRoute?.route, activeEvacRoute?.alreadyNearby])
  useEffect(() => {
    const map = mapInstanceRef.current
    const layer = trackLayerRef.current
    if (!map || !layer) return
    const parts = trackPartsRef.current
    if (!trackingMode) {
      parts.teams.forEach((marker) => removeRescuerMarker(layer, marker))
      layer.clearLayers()
      trackPartsRef.current = { route: null, sos: null, teams: new Map() }
      return
    }
    const { position, citizen, route, freshness, responder, report } = tracking

    // The road route (kept, faded, while the rescuer's location is old).
    if (route?.coords?.length > 1) {
      if (parts.route) updateRoute(parts.route, route.coords, { old: Boolean(route.old) })
      else parts.route = drawRoute(layer, route.coords, { old: Boolean(route.old) })
    } else if (parts.route) {
      layer.removeLayer(parts.route)
      parts.route = null
    }

    // Where the person is.
    if (citizen) {
      if (parts.sos) parts.sos.setLatLng([citizen.latitude, citizen.longitude])
      else parts.sos = drawSosPoint(layer, citizen, t('legendSosPoint'))
    } else if (parts.sos) {
      layer.removeLayer(parts.sos)
      parts.sos = null
    }

    // The teams with a position: the main one and any others coming. A
    // position more than ten minutes old stays on the map greyed out, labelled
    // as the last known location (never shown as where the team is now).
    const teams = []
    if (responder && position && isShown(freshness)) teams.push({ id: responder.rescuerId, name: responder.name, photoUrl: responder.photoUrl, position, freshness })
    for (const team of tracking.otherTeams ?? []) {
      if (team.position && isShown(team.freshness)) teams.push({ id: team.rescuerId, name: team.name, photoUrl: team.photoUrl, position: team.position, freshness: team.freshness })
    }
    const seen = new Set()
    for (const team of teams) {
      seen.add(team.id)
      const name = team.name || t('trackRescuer')
      const shown = { position: team.position, initials: initialsOf(name), photoUrl: team.photoUrl, state: team.freshness.state, heading: team.position.heading ?? null, label: `${name} · ${freshnessText(team.freshness, t)}` }
      const marker = parts.teams.get(team.id)
      if (marker) updateRescuerMarker(marker, shown)
      else parts.teams.set(team.id, createRescuerMarker(layer, shown))
    }
    for (const [id, marker] of parts.teams) {
      if (seen.has(id)) continue
      removeRescuerMarker(layer, marker)
      parts.teams.delete(id)
    }

    if (position && isShown(freshness) && citizen && framedSosRef.current !== report.id && mapRef.current) {
      framedSosRef.current = report.id
      map.fitBounds(L.latLngBounds([[position.latitude, position.longitude], [citizen.latitude, citizen.longitude]]), { ...overlayPadding(mapRef.current), maxZoom: 16 })
    }
  }, [trackingMode, tracking?.report?.id, tracking?.position, tracking?.route, tracking?.citizen?.latitude, tracking?.citizen?.longitude, tracking?.freshness?.state, tracking?.freshness?.minutes, tracking?.responder, tracking?.otherTeams, lang])

  // "Show the rescuer": frames the team coming and the person once, without
  // locking the map (the person can move it again straight away).
  const canShowRescuer = trackingMode === 'tracking' && Boolean(tracking?.position) && isShown(tracking?.freshness)
  const showRescuer = () => {
    const map = mapInstanceRef.current
    const { position, citizen } = tracking ?? {}
    if (!map || !position || !mapRef.current) return
    userMovedRef.current = false
    if (citizen) map.fitBounds(L.latLngBounds([[position.latitude, position.longitude], [citizen.latitude, citizen.longitude]]), { ...overlayPadding(mapRef.current), maxZoom: 17 })
    else map.setView([position.latitude, position.longitude], Math.max(map.getZoom(), 16))
  }

  useEffect(() => {
    if (focusTarget && mapInstanceRef.current) {
      mapInstanceRef.current.setView([focusTarget.latitude, focusTarget.longitude], zoomForAccuracy(focusTarget.accuracy))
    }
  }, [focusTarget])

  return <div class={`real-map-shell citizen-map-shell${isFullscreen ? ' is-fullscreen' : ''}`}>
    <div class="real-map" ref={mapRef} />
    <button
      type="button"
      class={`map-locate${userPosition ? ' is-found' : ''}${locationError ? ' is-off' : ''}`}
      onClick={onLocate}
      aria-label={t('showMe')}
      title={locationError || t('showMe')}
    >
      {isLocating ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="locate" size={20} />}
    </button>
    {canShowRescuer && <button type="button" class="map-locate map-find-rescuer" onClick={showRescuer} aria-label={t('trackShowRescuer')} title={t('trackShowRescuer')}>
      <Icon name="navigate" size={20} />
    </button>}
    <MapLegend
      text={{ title: t('legendTitle'), layers: t('legendLayers'), someHidden: t('legendSomeHidden') }}
      credit="© OpenStreetMap contributors"
      isHidden={isSheetOpen}
      groups={citizenLegend({ t, points, centers, publicIncidents, history: shown.history && history ? { sites: historySites, squares: history.squares, filtered: historyFiltered } : null, userPosition, trackingMode, tracking, isShown, hasEvacRoute: Boolean(activeEvacRoute) })}
      extra={shown.history && history?.sites.length > 0 ? <HistoryFilters sites={history.sites} filters={historyFilters} onChange={setHistoryFilters} t={t} /> : null}
      note={!trackingMode ? t('legendSosNote') : teamsOnMap(tracking, isShown).length === 0 ? t('legendWaitingTeam') : ''}
      layers={[
        { id: 'hazards', label: t('legendShowHazards'), on: shown.hazards, onToggle: (on) => setShown((current) => ({ ...current, hazards: on })) },
        { id: 'publicIncidents', label: t('publicHazardTitle'), on: shown.publicIncidents, onToggle: (on) => setShown((current) => ({ ...current, publicIncidents: on })) },
        { id: 'centers', label: t('legendShowCenters'), on: shown.centers, onToggle: (on) => setShown((current) => ({ ...current, centers: on })) },
        { id: 'history', label: t('historyTitle'), on: shown.history, onToggle: (on) => setShown((current) => ({ ...current, history: on })) },
      ]}
    />
  </div>
}

// The teams the map draws during an SOS (the main one and any backup teams
// with a position), the same rule as the tracking layer above.
function teamsOnMap(tracking, isShown) {
  const teams = []
  if (tracking?.responder && tracking.position && isShown(tracking.freshness)) teams.push({ state: tracking.freshness.state, heading: tracking.position.heading })
  for (const team of tracking?.otherTeams ?? []) {
    if (team.position && isShown(team.freshness)) teams.push({ state: team.freshness.state, heading: team.position.heading })
  }
  return teams
}

// What the key lists: only what can be on this map now (the SOS group only
// while the person's SOS is open, closed centers only if there are any). Each
// state a team is shown in gets its own line: coming (with the direction
// arrow when the map shows one), a location a few minutes old, the last
// known place.
function citizenLegend({ t, points, centers, publicIncidents, history, userPosition, trackingMode, tracking, isShown, hasEvacRoute = false }) {
  const teams = trackingMode ? teamsOnMap(tracking, isShown) : []
  const has = (state) => teams.some((team) => team.state === state)
  // The map draws the arrow for a live or few-minutes-old team with a known
  // direction (never for a last known place).
  const arrow = (state) => teams.some((team) => team.state === state && team.heading != null)
  return [
    trackingMode && { id: 'sos', title: t('legendGroupSos'), items: [
      tracking?.citizen && { id: 'sos', sample: SAMPLES.sosPoint(), label: t('legendSosPoint') },
      has('live') && { id: 'team', sample: SAMPLES.rescuer('live', arrow('live')), label: arrow('live') ? t('legendRescuerHeading') : t('legendRescuer') },
      has('stale') && { id: 'team-stale', sample: SAMPLES.rescuer('stale', arrow('stale')), label: t('legendRescuerStale') },
      has('lost') && { id: 'team-lost', sample: SAMPLES.rescuer('lost'), label: t('legendRescuerLastKnown') },
      tracking?.route?.coords?.length > 1 && { id: 'route', sample: SAMPLES.route(Boolean(tracking.route.old)), label: tracking.route.old ? t('legendRouteOld') : t('legendRoute') },
    ].filter(Boolean) },
    ...placeGroups(t, { points, centers }),
    hasEvacRoute && { id: 'evac-route', title: t('legendGroupEvacRoute'), items: [
      { id: 'evac-route', sample: SAMPLES.evacRoute(), label: t('legendEvacRoute') },
    ] },
    publicIncidents.length > 0 && { id: 'verified-hazards', title: t('publicHazardTitle'), items: [
      { id: 'approximate', sample: SAMPLES.report(...reportMarkerColors.Urgent, { label: '!' }), label: t('publicHazardApproximate') },
    ] },
    history && historyLegendGroup(t, history),
    userPosition && { id: 'you', title: t('legendGroupYou'), items: [
      { id: 'you', sample: isRoughFix(userPosition.accuracy) ? SAMPLES.youRough() : SAMPLES.you(), label: isRoughFix(userPosition.accuracy) ? t('legendYouRough') : t('legendYou') },
    ] },
  ].filter(Boolean)
}
