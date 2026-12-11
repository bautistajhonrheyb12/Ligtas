import { useEffect, useRef, useState } from 'preact/hooks'
import { Icon } from '../lib/ui.jsx'
import { isRoughFix, pointStyles, reportMarkerColors } from '../lib/map.js'
import { hasPin } from '../lib/centers.js'
import { isPriorityHousehold } from '../lib/rescue.js'

// The map key: a small "Legend" button that opens a grouped list of what is
// on the map. Each sample is drawn with the map's own marker classes (or the
// same colours), so it always looks like the marker it explains. Groups are
// passed in by each map, which knows what it is showing right now.
//
//   groups: [{ id, title, items: [{ id, sample, label }] }]
//   layers: optional switches [{ id, label, on, onToggle }]
//   credit: the map data credit, kept visible beside the button.

// Samples for the markers the maps share (lib/map.js).
export const SAMPLES = {
  point: (type) => <span class="map-key-dot" style={{ '--stroke': pointStyles[type].stroke, '--fill': pointStyles[type].fill }} />,
  official: () => <span class="map-key-marker center-marker is-official"><span><Icon name="home" size={11} /></span></span>,
  temporary: () => <span class="map-key-marker center-marker is-temporary"><span><Icon name="home" size={11} /></span></span>,
  closedCenter: () => <span class="map-key-marker center-marker is-official is-closed"><span><Icon name="home" size={11} /></span></span>,
  you: () => <span class="map-key-marker user-marker"><span /></span>,
  youRough: () => <span class="map-key-marker user-marker is-approximate"><span /></span>,
  sosPoint: () => <span class="map-key-marker sos-point-marker"><span /></span>,
  // With heading, the arrow the map shows for the direction of travel.
  rescuer: (state = 'live', heading = false) => <span class={`map-key-marker rescuer-marker is-${state}`}>{heading && <span class="rescuer-marker-heading" style={{ transform: 'rotate(45deg)' }} />}<span class="rescuer-marker-face">RT</span></span>,
  route: (old = false) => <svg class="map-key-line" viewBox="0 0 36 12" aria-hidden="true"><path class={`sos-route${old ? ' is-old' : ''}`} d="M3 6 H33" /></svg>,
  evacRoute: () => <svg class="map-key-line" viewBox="0 0 36 12" aria-hidden="true"><path class="evac-route" d="M3 6 H33" /></svg>,
  report: (stroke, fill, { label = '', priority = false, live = false } = {}) => <span class={`map-key-marker report-marker${priority ? ' is-priority' : ''}${live ? ' is-live' : ''}`}>{live && <i class="report-live-ring" />}<span style={{ '--stroke': stroke, '--fill': fill }}><b>{label}</b></span></span>,
  searchArea: () => <span class="map-key-area" />,
  team: (stale = false) => <span class={`map-key-marker team-marker${stale ? ' is-stale' : ''}`}><span>RT</span></span>,
}

// The groups shared by every map: hazards and evacuation centers, listing
// only what is there (other information and closed centers when present).
export function placeGroups(t, { points = [], centers = [] }) {
  const pinned = centers.filter(hasPin)
  return [
    { id: 'hazards', title: t('legendGroupHazards'), items: [
      { id: 'danger', sample: SAMPLES.point('Danger zone'), label: t('legendDanger') },
      { id: 'closed', sample: SAMPLES.point('Closed road'), label: t('legendClosed') },
      points.some((point) => point.point_type === 'Other info') && { id: 'info', sample: SAMPLES.point('Other info'), label: t('legendInfo') },
    ].filter(Boolean) },
    { id: 'centers', title: t('legendGroupCenters'), items: [
      { id: 'official', sample: SAMPLES.official(), label: t('legendOfficial') },
      { id: 'temporary', sample: SAMPLES.temporary(), label: t('legendTemporary') },
      pinned.some((center) => !center.is_open) && { id: 'closed', sample: SAMPLES.closedCenter(), label: t('legendCenterClosed') },
      pinned.length > 1 && { id: 'cluster', sample: <span class="map-key-marker center-cluster is-mixed"><span><b>3</b></span></span>, label: t('legendCluster') },
    ].filter(Boolean) },
  ]
}

// Rescuer and admin maps: the calls (by urgency, as drawn), teams for the
// admin, the rescuer's own position, then hazards and centers. The rescuer's
// key always explains the SOS pin and the priority-household ring (the marks
// a rescuer acts on first) and the ring of a phone still sending its place.
export function staffLegend(t, { reports = [], teams = null, myPosition = null, points = [], centers = [], rescuer = false }) {
  const placed = reports.filter((report) => report.latitude != null)
  const open = placed.filter((report) => report.status !== 'Resolved')
  const pin = (priority, extra) => SAMPLES.report(reportMarkerColors[priority][0], reportMarkerColors[priority][1], extra)
  return [
    { id: 'calls', title: t('legendGroupCalls'), items: [
      rescuer && { id: 'sos', sample: pin('Critical', { label: 'SOS' }), label: t('legendCallSos') },
      { id: 'critical', sample: pin('Critical'), label: t('legendCallCritical') },
      { id: 'urgent', sample: pin('Urgent'), label: t('legendCallUrgent') },
      { id: 'normal', sample: pin('Normal'), label: t('legendCallNormal') },
      (rescuer || open.some(isPriorityHousehold)) && { id: 'priority', sample: pin('Normal', { priority: true }), label: t('legendCallPriority') },
      rescuer && open.some((report) => report.isLive) && { id: 'live', sample: pin('Critical', { label: 'SOS', live: true }), label: t('legendCallLive') },
      placed.some((report) => report.status === 'Resolved') && { id: 'resolved', sample: <span class="map-key-marker report-marker is-resolved"><span><b /></span></span>, label: t('legendCallResolved') },
      open.some((report) => report.accuracy >= 10) && { id: 'area', sample: SAMPLES.searchArea(), label: t('legendSearchArea') },
    ].filter(Boolean) },
    teams && { id: 'teams', title: t('legendGroupTeams'), items: [
      { id: 'team', sample: SAMPLES.team(), label: t('legendTeam') },
      teams.some((team) => Date.now() - new Date(team.updated_at).getTime() > 10 * 60000) && { id: 'stale', sample: SAMPLES.team(true), label: t('legendTeamStale') },
    ].filter(Boolean) },
    myPosition && { id: 'you', title: t('legendGroupYou'), items: [
      { id: 'you', sample: isRoughFix(myPosition.accuracy) ? SAMPLES.youRough() : SAMPLES.you(), label: isRoughFix(myPosition.accuracy) ? t('legendYouRough') : t('legendYou') },
    ] },
    ...placeGroups(t, { points, centers }),
  ].filter(Boolean)
}

// The buttons drawn over a map (zoom, "show me", "show the rescuer").
const MAP_CONTROLS = '.map-locate, .leaflet-control-zoom, .leaflet-top .leaflet-control'
// Panels beside the map (the citizen panel on tablets and computers).
const SIDE_PANELS = '.citizen-ui .citizen-sheet'
// The narrowest the list gets to pass beside a button on its right.
const MIN_PANEL_WIDTH = 240

export function MapLegend({ groups, layers = [], credit = '', note = '', text, isHidden = false, extra = null }) {
  const [isOpen, setIsOpen] = useState(false)
  // The list never reaches past the top of the map, under the citizen header
  // or under a map button: it narrows to pass beside a button on its right,
  // stops below one in its way, and scrolls inside the room that is left.
  const [fit, setFit] = useState(null)
  const rootRef = useRef(null)
  const panelId = useRef(`map-key-${Math.random().toString(36).slice(2, 8)}`).current
  // Escape or a tap on the map closes it.
  useEffect(() => {
    if (!isOpen) return undefined
    const onKey = (event) => { if (event.key === 'Escape') setIsOpen(false) }
    const onPointer = (event) => { if (!rootRef.current?.contains(event.target)) setIsOpen(false) }
    window.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [isOpen])
  useEffect(() => { if (isHidden) setIsOpen(false) }, [isHidden])
  const shown = groups.filter((group) => group.items.length > 0)
  // Measured again when what the list holds changes (an SOS group, or the
  // "show the rescuer" button, can appear while it is open).
  const contents = shown.map((group) => `${group.id}:${group.items.length}`).join(',')
  useEffect(() => {
    if (!isOpen) return undefined
    const measure = () => {
      const root = rootRef.current
      const bar = root?.querySelector('.map-key-bar')
      if (!bar) return
      const shell = root.closest('.ops-map-frame, .citizen-map-shell')
      const map = shell?.querySelector('.real-map')?.getBoundingClientRect()
      const header = root.closest('.citizen-map-shell') ? document.querySelector('.citizen-ui > .citizen-header') : null
      const barTop = bar.getBoundingClientRect().top
      const left = root.getBoundingClientRect().left
      let width = Math.min(300, Math.min(window.innerWidth, map?.right ?? window.innerWidth) - 10 - left)
      let top = Math.max(map?.top ?? 0, header?.getBoundingClientRect().bottom ?? 0, 0)
      const controls = [...(shell?.querySelectorAll(MAP_CONTROLS) ?? [])]
        .map((element) => element.getBoundingClientRect())
        .filter((box) => box.width > 0 && box.height > 0 && box.bottom > top && box.top < barTop)
      // A side panel on the right: the list ends before it.
      for (const panel of document.querySelectorAll(SIDE_PANELS)) {
        const box = panel.getBoundingClientRect()
        if (box.width > 0 && box.left > left && box.left < left + width && box.top < barTop && box.bottom > top) width = Math.max(MIN_PANEL_WIDTH, box.left - 8 - left)
      }
      // A button on the right of the list's lane: pass beside it if the list
      // stays wide enough; any button still in the lane: stop below it.
      for (const box of controls) {
        if (box.left > left && box.left < left + width && box.left - 8 - left >= MIN_PANEL_WIDTH) width = box.left - 8 - left
      }
      for (const box of controls) {
        if (box.right > left && box.left < left + width) top = Math.max(top, box.bottom)
      }
      setFit({ maxHeight: Math.max(120, Math.floor(barTop - top - 10)), width: Math.floor(width) })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [isOpen, contents])

  return <div ref={rootRef} class={`map-legend map-key${isOpen ? ' is-open' : ''}${isHidden ? ' is-hidden' : ''}`}>
    {isOpen && <div class="map-key-panel" id={panelId} role="region" aria-label={text.title} style={fit ? { maxHeight: `min(56vh, 460px, ${fit.maxHeight}px)`, width: `${fit.width}px` } : undefined}>
      {shown.map((group) => <section class="map-key-group" key={group.id}>
        <h4>{group.title}</h4>
        <ul>
          {group.items.map((item) => <li key={item.id}><span class="map-key-sample" aria-hidden="true">{item.sample}</span><span>{item.label}</span></li>)}
        </ul>
      </section>)}
      {extra}
      {note && <p class="map-key-note">{note}</p>}
      {layers.length > 0 && <section class="map-key-group map-key-layers">
        <h4>{text.layers}</h4>
        {layers.map((layer) => <label key={layer.id} class="map-key-switch">
          <input type="checkbox" checked={layer.on} onChange={() => layer.onToggle(!layer.on)} />
          <span>{layer.label}</span>
        </label>)}
      </section>}
    </div>}
    <div class="map-key-bar">
      <button type="button" class="map-key-toggle" aria-expanded={isOpen} aria-controls={isOpen ? panelId : undefined} onClick={() => setIsOpen((open) => !open)}>
        <Icon name="layers" size={16} />
        <span>{text.title}</span>
        {layers.some((layer) => !layer.on) && <b class="map-key-hidden-count" aria-label={text.someHidden}>{layers.filter((layer) => !layer.on).length}</b>}
      </button>
      {credit && <small class="map-credit">{credit}</small>}
    </div>
  </div>
}
