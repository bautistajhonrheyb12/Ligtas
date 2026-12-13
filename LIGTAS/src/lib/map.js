import L from 'leaflet'
import { santaMariaBoundary } from './santaMaria.js'
import { iconHtml } from './icons.jsx'
import { reportTypeLabel, reportTypeStyle } from './ui.jsx'
import { translate } from './i18n.js'
import { HAZARD_GROUP_STYLE, groupByPoint, historyPopupHtml } from './hazardHistory.js'
import { addressParts, centerAvailabilityKey, centerLoad, classificationOf, facilityTypeLabel, hasPin } from './centers.js'

export const mapCenter = [14.842, 120.985]
// OpenStreetMap's single address (one connection carries every tile; the old
// a., b. and c. addresses each needed their own). public/sw.js still finds
// tiles saved under the old addresses for offline use.
export const mapTileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'
export const mapAttribution = '&copy; OpenStreetMap contributors'

// Every map is Santa Maria, Bulacan and nothing else: it opens with the whole
// town filling the map, cannot be zoomed out past it or dragged away from it,
// map images are loaded only around the town, and everything outside the
// municipal border (lib/santaMaria.js) is covered with a plain background,
// with one thin line marking the edge. (Turn-by-turn
// navigation uses its own map with the surrounding roads, since a route or a
// rescuer can be outside the town.)
const areaBounds = L.latLngBounds(santaMariaBoundary)
// Just enough margin that no map image is missing along the border.
const tileBounds = areaBounds.pad(0.02)
export const OUTSIDE_COLOR = '#eef2ef'
// The town's edge: one thin LIGTAS-green line, soft enough not to compete
// with the markers.
const EDGE_COLOR = '#27745b'
// Closest zoom: single houses (the most the map images offer).
const MAX_ZOOM = 19
// Space left around the town, in pixels.
export const AREA_EDGE = 8
const worldRing = [[-89, -179], [-89, 179], [89, 179], [89, -179]]

// The view that shows the whole town as large as it fits, leaving room for
// anything drawn over the map (a header, a side panel, a bottom panel).
function wholeTownView(map, padding = {}) {
  const options = { paddingTopLeft: [AREA_EDGE, AREA_EDGE], paddingBottomRight: [AREA_EDGE, AREA_EDGE], ...padding }
  // The old limit must not hold the calculation back.
  map.setMinZoom(0)
  const { center, zoom } = map._getBoundsCenterZoom(areaBounds, options)
  const middle = map.project(center, zoom)
  const half = map.getSize().divideBy(2)
  const screen = L.latLngBounds(map.unproject(middle.subtract(half), zoom), map.unproject(middle.add(half), zoom))
  return { center, zoom, screen }
}

// People cannot zoom out past the whole town, or drag it out of view. The
// small allowance lets a selected call be shown beside a panel near the border.
function applyLimits(map, view) {
  map.setMinZoom(view.zoom)
  map.setMaxBounds(view.screen.extend(areaBounds).pad(0.05))
}

function limitToArea(map) {
  const size = map.getSize()
  if (!size.x || !size.y) return null
  const view = wholeTownView(map, map.ligtasPadding)
  applyLimits(map, view)
  return view
}

// Updates the room kept for things drawn over the map (and with it how far
// out people can zoom) without moving the map.
export function setAreaPadding(map, padding = {}) {
  map.ligtasPadding = padding
  limitToArea(map)
}

// True while the map shows the whole town (zoomed out as far as it goes).
export function showsWholeTown(map) {
  return Boolean(map._loaded) && map.getZoom() <= map.getMinZoom() + 0.01
}

// After the map's space changes (a resize, full screen): shows the whole town
// again if it was showing it, otherwise keeps the view someone zoomed into.
export function refitArea(map, padding = map.ligtasPadding ?? {}, wholeTown = showsWholeTown(map)) {
  if (wholeTown) frameArea(map, padding)
  else setAreaPadding(map, padding)
}

// Shows the whole town, filling the map. Padding keeps it clear of anything
// drawn over the map, such as a header or a side panel.
export function frameArea(map, padding = {}) {
  map.ligtasPadding = padding
  const size = map.getSize()
  if (!size.x || !size.y) {
    // A map still hidden (no size yet) opens on the town centre; it is fitted
    // once it has a size (watchMapSize).
    if (!map._loaded) map.setView(areaBounds.getCenter(), 13, { animate: false })
    return
  }
  // The old limits come off first. Leaflet slides the map back inside new
  // limits with a short animation, which could finish after the view below
  // is set and undo it (leaving the town off-centre).
  map.setMaxBounds(null)
  const view = wholeTownView(map, padding)
  map.setView(view.center, view.zoom, { animate: false })
  applyLimits(map, view)
}

// Without a centre, the map opens on the whole municipality. A map can put its
// zoom buttons in another corner, and show the map credit itself instead of
// Leaflet's corner box (the citizen map shows it in its map key).
export function createLigtasMap(container, center = null, zoom = 13, { zoomPosition = 'bottomright', attribution = true } = {}) {
  const map = L.map(container, {
    zoomControl: false,
    attributionControl: attribution,
    zoomAnimation: false,
    scrollWheelZoom: true,
    doubleClickZoom: true,
    dragging: true,
    touchZoom: true,
    boxZoom: true,
    maxBoundsViscosity: 1,
    // Small steps let the whole town fill the map snugly on any screen. The
    // farthest-out zoom is set by limitToArea: the whole town, no further.
    zoomSnap: 0.1,
    maxZoom: MAX_ZOOM,
  })
  if (center) map.setView(center, zoom)
  else frameArea(map)

  L.tileLayer(mapTileUrl, { attribution: mapAttribution, bounds: tileBounds, maxZoom: MAX_ZOOM, crossOrigin: true }).addTo(map)
  L.control.zoom({ position: zoomPosition }).addTo(map)
  // Between the tiles and the markers, and never catches clicks.
  const maskPane = map.createPane('areaMask')
  maskPane.style.zIndex = '250'
  maskPane.style.pointerEvents = 'none'
  // The cover is redrawn only when a move ends. Leaflet's usual margin (10%
  // of the map past each edge) can fall behind during a slide back inside the
  // town's limits or a flick, showing the neighbouring towns in a band at the
  // edge; half a map's margin keeps it ahead. It is one shape, so this is cheap.
  const maskRenderer = L.svg({ pane: 'areaMask', padding: 0.5 })
  // Everything outside the border is covered completely. The cover's own
  // outline, in the same plain colour, also hides the border line and the
  // neighbouring towns' edges that the map images draw along the boundary.
  L.polygon([worldRing, santaMariaBoundary], { pane: 'areaMask', renderer: maskRenderer, className: 'map-outside', interactive: false, color: OUTSIDE_COLOR, weight: 6, opacity: 1, fillColor: OUTSIDE_COLOR, fillOpacity: 1 }).addTo(map)
  // Then one clean, thin line marks the town's edge.
  L.polygon(santaMariaBoundary, { pane: 'areaMask', renderer: maskRenderer, interactive: false, fill: false, color: EDGE_COLOR, weight: 1.5, opacity: 0.55 }).addTo(map)
  // Sits below the vector overlay pane so pulse rings render behind hazard markers.
  map.createPane('hazardPulse').style.zIndex = '350'
  if (center) limitToArea(map)
  return map
}

export function removeLigtasMap(map) {
  map.stop()
  map.remove()
}

// Keeps Leaflet in sync when its container changes size (sidebar toggles,
// fullscreen, a phone's address bar). onResize can then frame the town again;
// it is told whether the whole town was showing before the size changed (the
// zoom limits move with the size, so that cannot be asked afterwards).
export function watchMapSize(map, container, onResize = null) {
  const observer = new ResizeObserver(() => {
    const wholeTown = showsWholeTown(map)
    map.invalidateSize()
    limitToArea(map)
    onResize?.(wholeTown)
  })
  observer.observe(container)
  return () => observer.disconnect()
}

export function addHazardPulse(target, lat, lng, tone) {
  return L.marker([lat, lng], {
    pane: 'hazardPulse',
    interactive: false,
    keyboard: false,
    icon: L.divIcon({ className: `hazard-pulse hazard-pulse--${tone}`, html: '<span></span><span></span>', iconSize: [64, 64] }),
  }).addTo(target)
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

// Popup text comes from users and staff, so every field is escaped.
export function hazardPopup(title, description, area, tone, label) {
  return `<span class="map-popup-tag map-popup-tag--${tone}">${escapeHtml(label)}</span><strong>${escapeHtml(title)}</strong>${description ? `<br />${escapeHtml(description)}` : ''}${area ? `<br /><small>${escapeHtml(area)}</small>` : ''}`
}

export const pointStyles = {
  'Danger zone': { stroke: '#d95452', fill: '#f4837f', tone: 'high' },
  'Closed road': { stroke: '#dc8c24', fill: '#f3bd61', tone: 'medium' },
  'Other info': { stroke: '#3d86c0', fill: '#8cc2e8', tone: 'info' },
}

// lang: the popup wording ('en' or 'tl'); the stored types stay in English.
const SEVERITY_KEYS = { High: 'sevHigh', Moderate: 'sevModerate', Medium: 'sevMedium', Low: 'sevLow' }
export function drawMapPoints(layer, points, { newIds = null, lang = 'en' } = {}) {
  points.forEach((point) => {
    const style = pointStyles[point.point_type] ?? pointStyles['Other info']
    const typeName = translate(lang, 'pointTypes')[point.point_type] ?? point.point_type
    const level = SEVERITY_KEYS[point.severity] ? translate(lang, SEVERITY_KEYS[point.severity]) : point.severity
    const risk = translate(lang, 'riskLabel', { level })
    if (point.point_type === 'Danger zone' || (point.point_type === 'Closed road' && point.severity === 'High')) {
      addHazardPulse(layer, point.latitude, point.longitude, style.tone)
    }
    L.circleMarker([point.latitude, point.longitude], {
      radius: 10,
      color: style.stroke,
      fillColor: style.fill,
      fillOpacity: 0.9,
      weight: 2,
      className: newIds?.has(point.id) ? 'map-point is-new' : 'map-point',
    })
      .bindPopup(hazardPopup(point.name, point.description, risk, style.tone === 'info' ? 'safe' : style.tone, typeName), { maxWidth: 240 })
      .addTo(layer)
  })
}

// Wording for evacuation center popups on the staff maps, in their language;
// the resident map passes its own (see CitizenMap).
export function staffCenterLabels(lang = 'en') {
  const t = (key, vars) => translate(lang, key, vars)
  return {
    official: t('centerOfficialLong'),
    temporary: t('centerTemporaryLong'),
    center: t('legendCenter'),
    closed: t('closed'),
    cluster: (n, official, temporary) => t('centerClusterTitle', { n, official, temporary }),
    type: (type) => facilityTypeLabel(type, lang),
    capacity: (center, load) => (load.status === 'documented'
      ? t('mapSpacesAvailable', { left: load.spaceLow, capacity: center.capacity })
      : load.status === 'estimated'
        ? (center.occupants > 0 ? t('capEstimate', { occupants: center.occupants, low: load.spaceLow, high: load.spaceHigh }) : t('capEstimateEmpty', { low: center.capacity, high: center.capacity_max }))
        : center.occupants > 0 ? t('capUnverifiedCount', { occupants: center.occupants }) : t('capUnknown')),
    availability: (center, load) => t(centerAvailabilityKey(center, load)),
  }
}
export const centerPopupLabels = staffCenterLabels('en')

// Official centers are solid green squares; temporary sites are white circles
// with a dashed green edge, so the two differ in shape as well as colour.
// `actions` adds buttons to the popup: [{ key, label, icon?, run(center) }].
// Zoomed out, centers close together on screen are shown as one numbered
// circle (no data is dropped: tapping it zooms in until they separate). From
// CLUSTER_UNTIL_ZOOM in, every center has its own marker. SOS points, teams,
// reports and the person's own position are never grouped.
export const CLUSTER_UNTIL_ZOOM = 16
const CLUSTER_PX = 46
export function clusterCenters(map, centers) {
  const pinned = centers.filter(hasPin)
  if (!map || map.getZoom() >= CLUSTER_UNTIL_ZOOM) return pinned.map((center) => [center])
  const zoom = map.getZoom()
  const groups = []
  for (const center of pinned) {
    const point = map.project([center.latitude, center.longitude], zoom)
    const near = groups.find((group) => group.point.distanceTo(point) < CLUSTER_PX)
    if (near) near.items.push(center)
    else groups.push({ point, items: [center] })
  }
  return groups.map((group) => group.items)
}

function drawCenterCluster(layer, map, items, labels) {
  const official = items.filter((center) => classificationOf(center) === 'official').length
  const temporary = items.filter((center) => classificationOf(center) === 'temporary').length
  const tone = temporary === 0 ? 'is-official' : official === 0 ? 'is-temporary' : 'is-mixed'
  const bounds = L.latLngBounds(items.map((center) => [center.latitude, center.longitude]))
  const middle = bounds.getCenter()
  const title = labels.cluster ? labels.cluster(items.length, official, temporary) : `${items.length} evacuation centers`
  const split = official && temporary ? `<small><i class="is-official">${official}</i><i class="is-temporary">${temporary}</i></small>` : ''
  L.marker(middle, {
    icon: L.divIcon({ className: `center-cluster ${tone}`, html: `<span><b>${items.length}</b>${split}</span>`, iconSize: [40, 40] }),
    title,
    alt: title,
    zIndexOffset: -100,
  })
    .on('click', () => map.fitBounds(bounds.pad(0.3), { maxZoom: CLUSTER_UNTIL_ZOOM, ...(map.ligtasPadding ?? {}) }))
    .addTo(layer)
}

export function drawEvacuationCenters(layer, centers, { onSelect, labels = centerPopupLabels, actions = [], map = null } = {}) {
  const groups = clusterCenters(map, centers)
  groups.filter((group) => group.length > 1).forEach((group) => drawCenterCluster(layer, map, group, labels))
  groups.filter((group) => group.length === 1).map((group) => group[0]).forEach((center) => {
    const kind = classificationOf(center)
    const load = centerLoad(center)
    const capacityText = labels.capacity(center, load)
    const tag = !center.is_open ? labels.closed : kind === 'official' ? labels.official : kind === 'temporary' ? labels.temporary : labels.center
    const details = [center.facility_type ? labels.type(center.facility_type) : null, center.barangay].filter(Boolean).join(' · ')
    const tone = center.is_open ? (kind === 'temporary' ? 'temporary' : 'safe') : 'closed'
    const availableActions = actions.filter((action) => !action.when || action.when(center))
    const buttons = availableActions.length
      ? `<div class="center-popup-actions">${availableActions.map((action, index) => `<button type="button" class="center-popup-button${index === 0 ? ' is-primary' : ''}" data-action="${action.key}">${action.icon ? iconHtml(action.icon, 14) : ''}<span>${escapeHtml(action.label)}</span></button>`).join('')}</div>`
      : ''
    const html = `<div class="center-popup"><span class="map-popup-tag map-popup-tag--${tone}">${escapeHtml(tag)}</span>`
      + `<strong class="center-popup-name">${escapeHtml(center.name)}</strong>`
      + (details ? `<span class="center-popup-meta">${escapeHtml(details)}</span>` : '')
      + `<span class="center-popup-address">${escapeHtml(addressParts(center).text)}</span>`
      + `<span class="center-popup-capacity">${escapeHtml([labels.availability?.(center, load), capacityText].filter(Boolean).join(' · '))}</span>`
      + `${buttons}</div>`
    const marker = L.marker([center.latitude, center.longitude], {
      icon: L.divIcon({
        className: ['center-marker', kind ? `is-${kind}` : '', center.is_open ? '' : 'is-closed'].filter(Boolean).join(' '),
        html: `<span>${iconHtml('home', 15)}</span>`,
        iconSize: [30, 30],
      }),
      title: `${center.name}${kind === 'temporary' ? ` (${labels.temporary})` : kind === 'official' ? ` (${labels.official})` : ''}`,
    })
      .bindPopup(html, { maxWidth: 260, minWidth: 210 })
      .addTo(layer)
    if (actions.length) {
      marker.on('popupopen', (event) => {
        event.popup.getElement()?.querySelectorAll('[data-action]').forEach((button) => {
          button.onclick = () => {
            marker.closePopup()
            actions.find((action) => action.key === button.dataset.action)?.run(center)
          }
        })
      })
    }
    if (onSelect) marker.on('click', () => onSelect(center))
  })
}

// A phone's GPS is usually right to within tens of metres. Without a GPS fix
// (indoors, location set to battery saving, or a computer) it can be off by
// hundreds of metres or kilometres; a circle that size covers much of the
// town and looks like a loading ring. So the circle is only drawn for a fix
// close enough to help, and a rough one shows as a hollow marker instead.
export const PRECISE_FIX_M = 150
export const isRoughFix = (accuracy) => Number(accuracy) > PRECISE_FIX_M

// How far to zoom in on a position, by how sure it is.
export function zoomForAccuracy(accuracy) {
  if (!accuracy || accuracy <= PRECISE_FIX_M) return 16
  if (accuracy <= 600) return 15
  if (accuracy <= 2000) return 14
  return 13
}

export function drawUserPosition(layer, position) {
  if (!position) return
  const rough = isRoughFix(position.accuracy)
  if (position.accuracy && !rough) {
    L.circle([position.latitude, position.longitude], {
      radius: position.accuracy,
      color: '#2f78b7',
      weight: 1,
      opacity: 0.5,
      fillColor: '#2f78b7',
      fillOpacity: 0.06,
      interactive: false,
    }).addTo(layer)
  }
  L.marker([position.latitude, position.longitude], {
    icon: L.divIcon({ className: rough ? 'user-marker is-approximate' : 'user-marker', html: '<span></span>', iconSize: [22, 22] }),
    interactive: false,
    keyboard: false,
  }).addTo(layer)
}

export const reportMarkerColors = {
  Critical: ['#b93a37', '#e2615d'],
  Urgent: ['#c26a1a', '#efa04e'],
  Normal: ['#2f78b7', '#7fb6e2'],
}

export function drawPublicHazards(layer, incidents, { t, lang }) {
  const [stroke, fill] = reportMarkerColors.Urgent
  for (const incident of incidents) {
    if (!Number.isFinite(incident.latitude) || !Number.isFinite(incident.longitude) || !(Date.parse(incident.expires_at) > Date.now())) continue
    const title = reportTypeLabel(incident, lang)
    const expiry = new Date(incident.expires_at).toLocaleString(lang === 'tl' ? 'fil-PH' : 'en-PH')
    L.marker([incident.latitude, incident.longitude], {
      icon: L.divIcon({
        className: 'report-marker public-hazard-marker',
        html: `<span style="--stroke:${stroke};--fill:${fill}"><b>${iconHtml(reportTypeStyle(incident.report_type).icon, 15)}</b></span>`,
        iconSize: [34, 34], iconAnchor: [17, 34], popupAnchor: [0, -30],
      }),
      title,
      alt: title,
    }).bindPopup(hazardPopup(title, t('publicHazardExpiry', { time: expiry }), t('publicHazardApproximate'), 'high', t('publicHazardTitle')))
      .addTo(layer)
  }
}

// Past flood reports (public_flood_history): light dashed squares of about
// 1 km, drawn under everything else. They show where flooding was reported
// before, not where it will happen, and are not the official flood map.
export const FLOOD_HISTORY_STROKE = '#2f78b7'
export const FLOOD_HISTORY_FILL = '#7fb6e2'
export function drawFloodHistory(layer, squares, { t }) {
  for (const square of squares) {
    const south = Number(square.south)
    const west = Number(square.west)
    const size = Number(square.size) || 0.01
    if (!Number.isFinite(south) || !Number.isFinite(west)) continue
    L.rectangle([[south, west], [south + size, west + size]], {
      color: FLOOD_HISTORY_STROKE, weight: 1.5, dashArray: '5 5', fillColor: FLOOD_HISTORY_FILL,
      fillOpacity: Math.min(0.4, 0.12 + Math.log(square.reports) / 12),
    }).bindPopup(hazardPopup(t('floodHistoryCount', { count: square.reports, year: square.last_year }), t('floodHistoryNote'), '', 'info', t('floodHistoryTitle')))
      .addTo(layer)
  }
}

// Historical hazard hotspots (lib/hazardHistory.js): one pin per position,
// coloured by the kind of hazard most recorded there. A filled pin is an exact
// spot, a hollow ring a barangay reference point; the dashed outline and clock
// mark keep it apart from live hazards. The panel lists every incident.
export function drawHazardHistory(layer, sites, { t, lang = 'en' }) {
  for (const pin of groupByPoint(sites)) {
    const style = HAZARD_GROUP_STYLE[pin.group]
    const title = pin.sites.map((site) => site.name).join(' · ')
    L.marker([pin.latitude, pin.longitude], {
      icon: L.divIcon({
        className: `history-marker is-${pin.precision}`,
        html: `<span style="--stroke:${style.stroke};--fill:${style.fill}">${iconHtml(style.icon, 13)}<i>${iconHtml('history', 9)}</i></span>`,
        iconSize: [28, 28], iconAnchor: [14, 14], popupAnchor: [0, -12],
      }),
      title,
      alt: title,
      keyboard: true,
    }).bindPopup(historyPopupHtml(pin, { t, lang }), {
      // Narrow enough to fit beside the map's edges on a small phone.
      maxWidth: Math.max(200, Math.min(300, window.innerWidth - 72)), maxHeight: 320,
      autoPanPadding: [16, 16], className: 'history-popup-shell',
    })
      .on('popupopen', (event) => keepPopupInside(event.popup))
      .addTo(layer)
  }
}

// The map cannot scroll past the town (maxBounds), so a wide panel near the
// edge of a phone screen is shifted sideways instead; its pointer is hidden
// then, since it no longer sits above the pin.
function keepPopupInside(popup) {
  const element = popup.getElement()
  const map = popup._map
  if (!element || !map) return
  // Start from the pin each time the panel opens (the map may have moved).
  popup.ligtasOffset ??= popup.options.offset
  if (element.classList.contains('is-shifted')) {
    popup.options.offset = popup.ligtasOffset
    element.classList.remove('is-shifted')
    popup.update()
  }
  const area = map.getContainer().getBoundingClientRect()
  const box = element.getBoundingClientRect()
  const edge = 8
  const shift = box.left < area.left + edge ? area.left + edge - box.left : box.right > area.right - edge ? area.right - edge - box.right : 0
  if (!shift) return
  popup.options.offset = L.point(Math.round(shift), L.point(popup.ligtasOffset ?? [0, 7]).y)
  element.classList.add('is-shifted')
  popup.update()
}

// Incident pins for staff maps; only reports with a position are drawn.
// Reports placed with lib/callLocation.js carry `accuracy` (drawn as a search
// circle) and `isLive` (a ring that pulses while the person shares their live
// location). With `onSelect`, tapping a pin selects the call instead of
// opening a popup; `selectedId` highlights it.
export function drawReports(layer, reports, { onSelect, selectedId, lang = 'en' } = {}) {
  reports.filter((report) => report.latitude != null).forEach((report) => {
    const [stroke, fill] = reportMarkerColors[report.priority] ?? reportMarkerColors.Normal
    const isOpen = report.status !== 'Resolved'
    if (report.priority === 'Critical' && isOpen) addHazardPulse(layer, report.latitude, report.longitude, 'high')
    if (isOpen && report.accuracy >= 10) {
      L.circle([report.latitude, report.longitude], {
        radius: Math.min(report.accuracy, 2000),
        color: stroke,
        weight: 1.5,
        opacity: 0.75,
        dashArray: report.isLive ? null : '4 5',
        fillColor: stroke,
        fillOpacity: 0.08,
        interactive: false,
      }).addTo(layer)
    }
    // Households with priority people (PWD, pregnant, senior, child) or other
    // vulnerable people get a purple ring, so they stand out on the map.
    const isPriorityHousehold = isOpen && Boolean(report.priority_needs?.length || report.priority_pending?.length || report.vulnerable_people)
    const classes = ['report-marker', isOpen ? '' : 'is-resolved', report.isLive && isOpen ? 'is-live' : '', isPriorityHousehold ? 'is-priority' : '', report.id === selectedId ? 'is-selected' : ''].filter(Boolean).join(' ')
    const marker = L.marker([report.latitude, report.longitude], {
      icon: L.divIcon({
        className: classes,
        html: `${report.isLive && isOpen ? '<i class="report-live-ring"></i>' : ''}<span style="--stroke:${stroke};--fill:${fill}"><b>${report.report_type === 'SOS' ? 'SOS' : iconHtml(reportTypeStyle(report.report_type).icon, 15)}</b></span>`,
        iconSize: [34, 34],
        iconAnchor: [17, 34],
        popupAnchor: [0, -30],
      }),
      title: `${reportTypeLabel(report, lang)} · ${report.location}`,
      zIndexOffset: report.id === selectedId ? 1000 : report.report_type === 'SOS' ? 500 : 0,
    })
    if (onSelect) marker.on('click', () => onSelect(report))
    else marker.bindPopup(hazardPopup(reportTypeLabel(report, lang), report.notes, report.location, report.priority === 'Normal' ? 'safe' : 'high', `${translate(lang, 'priorities')[report.priority] ?? report.priority} · ${translate(lang, 'reportStatuses')[report.status] ?? report.status}`), { maxWidth: 260 })
    marker.addTo(layer)
  })
}

// SOS tracking on the citizen map: the rescuer coming (photo or initials,
// state 'live' | 'stale' | 'lost' for how fresh the position is, label for
// hover and screen readers), the road route to the person, and the SOS spot.
// The teams coming to the person's open SOS (CitizenMap.jsx). Each team has
// one marker for the whole SOS: it is moved, not redrawn, gliding over about a
// second from where it was shown to the new real position (never inventing
// movement), with the team's photo or initials and, when known, an arrow for
// its direction of travel.
const GLIDE_MS = 1000
const faceHtml = ({ initials, photoUrl }) => (photoUrl ? `<img src="${escapeHtml(photoUrl)}" alt="">` : escapeHtml(initials))
// A photo that cannot be shown becomes the initials (never an empty circle).
function watchFacePhoto(marker, initials) {
  const img = marker.getElement()?.querySelector('.rescuer-marker-face img')
  img?.addEventListener('error', () => { img.parentElement.textContent = initials }, { once: true })
}
function rescuerIcon(team) {
  return L.divIcon({
    className: `rescuer-marker is-${team.state}`,
    html: `<span class="rescuer-marker-heading" hidden></span><span class="rescuer-marker-face">${faceHtml(team)}</span>`,
    iconSize: [44, 44],
  })
}

// team = { position, initials, photoUrl, state ('live' | 'stale' | 'lost'), label, heading }
export function createRescuerMarker(layer, team) {
  const marker = L.marker([team.position.latitude, team.position.longitude], {
    icon: rescuerIcon(team),
    title: team.label,
    keyboard: false,
    zIndexOffset: 800,
  }).addTo(layer)
  marker.ligtas = { face: faceHtml(team), shown: [team.position.latitude, team.position.longitude], frame: 0 }
  watchFacePhoto(marker, team.initials)
  setMarkerHeading(marker, headingToShow(team))
  return marker
}

export function updateRescuerMarker(marker, team) {
  const face = faceHtml(team)
  if (face !== marker.ligtas.face) {
    // Update the inner avatar/initials in place instead of replacing the whole
    // Leaflet divIcon node, avoiding marker flicker when name or photo loads.
    const faceNode = marker.getElement()?.querySelector('.rescuer-marker-face')
    if (faceNode) faceNode.innerHTML = face
    else marker.setIcon(rescuerIcon(team))
    marker.ligtas.face = face
    watchFacePhoto(marker, team.initials)
  }
  const element = marker.getElement()
  if (element) {
    element.classList.toggle('is-live', team.state === 'live')
    element.classList.toggle('is-stale', team.state === 'stale')
    // A last known position (not updating) is greyed, so it never looks live.
    element.classList.toggle('is-lost', team.state === 'lost')
    element.title = team.label
  }
  setMarkerHeading(marker, headingToShow(team))
  glideMarker(marker, [team.position.latitude, team.position.longitude])
}

export function removeRescuerMarker(layer, marker) {
  cancelAnimationFrame(marker.ligtas?.frame ?? 0)
  layer.removeLayer(marker)
}

// No arrow on a last known position: it would say the team is heading that
// way now.
const headingToShow = (team) => (team.state === 'lost' ? null : team.heading)

function setMarkerHeading(marker, heading) {
  const arrow = marker.getElement()?.querySelector('.rescuer-marker-heading')
  if (!arrow) return
  arrow.hidden = heading == null
  if (heading != null) arrow.style.transform = `rotate(${heading}deg)`
}

function glideMarker(marker, to) {
  const state = marker.ligtas
  cancelAnimationFrame(state.frame)
  const from = state.shown
  if (from[0] === to[0] && from[1] === to[1]) return
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if (reduced || document.visibilityState !== 'visible') {
    marker.setLatLng(to)
    state.shown = to
    return
  }
  const startedAt = performance.now()
  const step = (now) => {
    const k = Math.min(1, (now - startedAt) / GLIDE_MS)
    const eased = 1 - (1 - k) ** 3
    const point = [from[0] + (to[0] - from[0]) * eased, from[1] + (to[1] - from[1]) * eased]
    marker.setLatLng(point)
    state.shown = point
    if (k < 1) state.frame = requestAnimationFrame(step)
  }
  state.frame = requestAnimationFrame(step)
}

// The road route to the person (old = kept while the rescuer's location is
// old: drawn faded). Returns the line so it can be updated in place.
export function drawRoute(layer, coords, { old = false } = {}) {
  if (!coords?.length) return null
  const line = L.polyline(coords, { className: 'sos-route', interactive: false }).addTo(layer)
  line.getElement()?.classList.toggle('is-old', old)
  return line
}

export function updateRoute(line, coords, { old = false } = {}) {
  line.setLatLngs(coords)
  line.getElement()?.classList.toggle('is-old', old)
}

// The automatically generated evacuation route on the citizen safety map:
// a blue road line with a white casing (distinct from the green SOS rescuer
// route) and a ring highlighting the selected confirmed evacuation center.
export function drawEvacuationRoute(layer, coords, { nearby = false } = {}) {
  if (!coords || coords.length < 2) return null
  const casing = L.polyline(coords, { className: 'evac-route-casing', interactive: false }).addTo(layer)
  const line = L.polyline(coords, { className: `evac-route${nearby ? ' is-nearby' : ''}`, interactive: false }).addTo(layer)
  return { casing, line }
}

export function updateEvacuationRoute(parts, coords, { nearby = false } = {}) {
  if (!parts || !coords || coords.length < 2) return
  parts.casing.setLatLngs(coords)
  parts.line.setLatLngs(coords)
  parts.line.getElement()?.classList.toggle('is-nearby', nearby)
}

export function drawEvacuationTarget(layer, center, label = '') {
  if (!center || !Number.isFinite(center.latitude) || !Number.isFinite(center.longitude)) return null
  return L.marker([center.latitude, center.longitude], {
    icon: L.divIcon({ className: 'evac-target-ring', html: '<span></span>', iconSize: [42, 42] }),
    title: label,
    interactive: false,
    keyboard: false,
    zIndexOffset: -20,
  }).addTo(layer)
}

export function drawSosPoint(layer, point, label = '') {
  if (!point) return null
  return L.marker([point.latitude, point.longitude], {
    icon: L.divIcon({ className: 'sos-point-marker', html: '<span></span>', iconSize: [26, 26] }),
    title: label,
    keyboard: false,
    zIndexOffset: 700,
  }).addTo(layer)
}

export function fitToContent(map, latLngs, fallbackZoom = 13) {
  if (latLngs.length > 1) map.fitBounds(L.latLngBounds(latLngs), { padding: [40, 40], maxZoom: 15 })
  else if (latLngs.length === 1) map.setView(latLngs[0], 15)
  else map.setView(mapCenter, fallbackZoom)
}
