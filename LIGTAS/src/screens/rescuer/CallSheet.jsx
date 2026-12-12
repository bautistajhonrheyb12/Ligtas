import { useEffect, useRef, useState } from 'preact/hooks'
import { PriorityTags } from '../../components/PriorityTags.jsx'
import { isLiveFresh } from '../../lib/callLocation.js'
import { describeLocation } from '../../lib/geocode.js'
import { avoidAreas, hazardZones } from '../../lib/hazards.js'
import { distanceM, formatMeters, formatMinutes } from '../../lib/navigation.js'
import { requestTravelTimes } from '../../lib/routing.js'
import { Icon, directionsUrl, reportTypeLabel, reportTypeStyle, timeAgo } from '../../lib/ui.jsx'
import { centerAvailabilityKey, centerLoad, centerTitle, hasPin } from '../../lib/centers.js'
import { priorityLabel } from '../../lib/rescue.js'
import { translate } from '../../lib/i18n.js'
import { acknowledgeOnce } from '../../lib/useAcknowledgeOnView.js'
import { ContentFlagsNote } from '../../components/ReportChecks.jsx'
import { CallHousehold } from './CallHousehold.jsx'

// A call picked on the field map: where exactly it is and how sure that is,
// how long it takes to get there by road, who is involved, and the same
// actions as in the queue (take the call, navigate, update the stage).

const ROAD_REFRESH_M = 150
const ADDRESS_REFRESH_M = 30

function positionLine(report, t, lang) {
  if (report.isLive) {
    const fresh = isLiveFresh(report)
    const time = timeAgo(report.locationUpdatedAt, lang).toLowerCase()
    return { tone: fresh ? 'live' : 'stale', text: t(fresh ? 'rxLiveUpdated' : 'rxLastLive', { time }) }
  }
  if (report.location_source === 'pin') return { tone: 'pin', text: t('rxPinned') }
  return { tone: 'sent', text: t(report.report_type === 'SOS' ? 'rxSentWithSos' : 'rxSentWithReport', { time: timeAgo(report.created_at, lang).toLowerCase() }) }
}

// Free space at a center, said honestly: an estimate says so, and an unknown
// capacity is never shown as a number.
function spaceText(center, t) {
  const load = centerLoad(center)
  if (load.availability === 'full' || !load.occupancyRecorded) return t(centerAvailabilityKey(center, load))
  if (load.status === 'unverified') return center.occupants > 0 ? t('rxShelteredUnconfirmed', { n: center.occupants }) : t('rxCapacityUnconfirmed')
  if (load.status === 'estimated') return t('rxSpaceEstimate', { low: load.spaceLow, high: load.spaceHigh })
  return t('rxSpaceFree', { free: load.spaceLow, capacity: center.capacity })
}

// The open centers nearest the call (straight line), for where to bring people.
function nearestCenters(centers, target, count = 2) {
  return centers
    .filter((center) => center.is_open && hasPin(center))
    .map((center) => ({ center, meters: distanceM(target, [center.latitude, center.longitude]) }))
    .sort((a, b) => a.meters - b.meters)
    .slice(0, count)
}

// isOnCall: this team leads the call or is a backup on it (it sees the household).
export function CallSheet({ report, myPosition, points, reports, centers = [], isTampered, isOnCall = false, actions, onClose, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [address, setAddress] = useState({ status: 'idle', label: '' })
  const [road, setRoad] = useState({ status: 'idle' })
  const addressAtRef = useRef(null)
  const roadFromRef = useRef(null)
  const type = reportTypeStyle(report.report_type)
  const target = [report.latitude, report.longitude]
  const position = positionLine(report, t, lang)
  const isGpsOnly = /^GPS\s/i.test(report.location ?? '')
  // Opening an SOS here counts as a responder having seen it (SOS tracking).
  useEffect(() => { acknowledgeOnce(report) }, [report.id])

  // The street and barangay, looked up again when the person has moved.
  useEffect(() => {
    const last = addressAtRef.current
    if (last && last.id === report.id && distanceM(last.point, target) < ADDRESS_REFRESH_M) return undefined
    addressAtRef.current = { id: report.id, point: target }
    const controller = new AbortController()
    setAddress((current) => ({ status: 'looking', label: current.label }))
    describeLocation(target[0], target[1], { signal: controller.signal, onPartial: (result) => setAddress({ status: 'looking', label: result.label }) })
      .then((result) => setAddress({ status: 'done', label: result.label }))
      .catch((error) => { if (error.name !== 'AbortError') setAddress({ status: 'failed', label: '' }) })
    return () => controller.abort()
  }, [report.id, target[0], target[1]])

  // Time and distance by road, avoiding reported hazards, from the rescuer.
  useEffect(() => {
    if (!myPosition) {
      setRoad({ status: 'no-position' })
      return undefined
    }
    const origin = [myPosition.latitude, myPosition.longitude]
    const last = roadFromRef.current
    if (last && last.id === report.id && distanceM(last.origin, origin) < ROAD_REFRESH_M && distanceM(last.target, target) < ROAD_REFRESH_M) return undefined
    roadFromRef.current = { id: report.id, origin, target }
    const controller = new AbortController()
    setRoad((current) => ({ ...current, status: 'looking' }))
    const zones = hazardZones({ points, reports })
    requestTravelTimes({ origin, targets: [target], avoid: avoidAreas(zones, origin, target).polygons, signal: controller.signal })
      .then(([travel]) => setRoad(travel ? { status: 'done', ...travel } : { status: 'no-route' }))
      .catch(() => { if (!controller.signal.aborted) setRoad({ status: 'failed' }) })
    return () => controller.abort()
  }, [report.id, target[0], target[1], myPosition?.latitude, myPosition?.longitude])

  const straightM = myPosition ? distanceM([myPosition.latitude, myPosition.longitude], target) : null
  const accuracy = report.accuracy

  return <section class={`rx-call-sheet rx-tone--${type.tone}${report.priority === 'Critical' ? ' is-critical' : ''}`} aria-label={t('rxCallAria', { type: reportTypeLabel(report, lang) })}>
    <div class="rx-sheet-head">
      <span class="rx-type-icon"><Icon name={type.icon} size={22} /></span>
      <div>
        <strong>{reportTypeLabel(report, lang)}</strong>
        <small><Icon name="clock" size={12} /> {timeAgo(report.created_at, lang)}{report.priority !== 'Normal' ? ` · ${priorityLabel(report.priority, lang)}` : ''}</small>
      </div>
      <button type="button" class="rx-sheet-close" onClick={onClose} aria-label={t('rxCloseCall')}><Icon name="x" size={18} /></button>
    </div>

    <div class="rx-sheet-place">
      <p class="rx-sheet-address">
        <Icon name="pin" size={16} />
        <span>
          {address.label || (isGpsOnly ? (address.status === 'failed' ? report.location : t('rxFindingAddress')) : report.location)}
          {!isGpsOnly && address.label && address.label !== report.location && <small>{t('rxReporterWrote', { text: report.location })}</small>}
        </span>
      </p>
      <p class={`rx-sheet-position is-${position.tone}`}>
        <i aria-hidden="true" />
        <span>{position.text}{accuracy ? ` · ${t('rxAccurateTo', { m: formatMeters(accuracy) })}` : ''}</span>
      </p>
      {accuracy >= 100 && <p class="rx-sheet-search"><Icon name="locate" size={14} /> {t('rxRoughGps', { m: formatMeters(accuracy) })}</p>}
      <p class="rx-sheet-road">
        <Icon name="navigate" size={15} />
        {road.status === 'done' && <span><b>{formatMinutes(road.timeS)}</b> {t('rxByRoad')} · {formatMeters(road.distanceM)}</span>}
        {road.status === 'looking' && <span>{t('rxRouting')}</span>}
        {road.status === 'no-route' && <span class="is-warning">{t('rxNoRoute')}</span>}
        {road.status === 'failed' && <span>{straightM != null ? t('rxStraightLine', { m: formatMeters(straightM) }) : t('rxNoDistance')}</span>}
        {road.status === 'no-position' && <span>{t('rxTurnOnLocation')}</span>}
      </p>
    </div>

    {isTampered && <p class="integrity-warning" role="alert"><Icon name="alert" size={15} /><span><b>{t('rxTampered')}</b> {t('rxTamperedShort')}</span></p>}
    <ContentFlagsNote report={report} lang={lang} />
    {report.location_flag && <p class="location-warning" role="note"><Icon name="alert" size={15} /><span><b>{t('rxCheckFirst')}</b> {report.location_flag}. {t('rxCheckFirstText')}</span></p>}

    {(report.priority_needs?.length || report.priority_pending?.length || report.people_affected > 0) ? <div class="rx-call-tags">
      <PriorityTags report={report} lang={lang} />
      {report.people_affected > 0 && <span><Icon name="users" size={14} /> {t(report.people_affected === 1 ? 'personCount' : 'peopleCount', { n: report.people_affected })}</span>}
    </div> : null}
    {report.notes && <p class="rx-sheet-notes">{report.notes}</p>}
    {isOnCall && !report.dispatch_summary && report.status === 'Verified' && report.report_type === 'SOS' && report.request_mode !== 'other' && report.reporter_kind !== 'guest' && <CallHousehold report={report} lang={lang} />}

    {report.request_mode === 'other' && report.status !== 'Resolved' && !report.dispatch_summary && <div class="rx-call-contact rx-call-victim">
      <span><Icon name="heart" size={14} /> <b>{t('victimLabel')}:</b> {report.victim_name || t('victimNoName')}</span>
      {report.victim_phone
        ? <a href={`tel:${report.victim_phone.replace(/[^+\d]/g, '')}`}><Icon name="phone" size={15} /> {t('rxCallNumber', { number: report.victim_phone })}</a>
        : <small>{t('rxNoPhoneGiven')}</small>}
    </div>}

    {(report.contact_name || report.contact_phone) && <div class="rx-call-contact">
      <span><Icon name="user" size={14} /> {report.request_mode === 'other' && <b>{t('reportedByLabel')}:</b>} {report.contact_name || t('reporter')}</span>
      {report.contact_phone
        ? <a href={`tel:${report.contact_phone.replace(/[^+\d]/g, '')}`}><Icon name="phone" size={15} /> {t('rxCall')}</a>
        : <small>{t('rxNoPhone')}</small>}
    </div>}

    {centers.length > 0 && <div class="rx-sheet-centers">
      <h4><Icon name="home" size={14} /> {t('rxNearestCenters')}</h4>
      <ul>
        {nearestCenters(centers, target).map(({ center, meters }) => <li key={center.id} class={centerLoad(center).availability === 'full' ? 'is-full' : ''}>
          <strong>{centerTitle(center)}</strong>
          <span>{t('rxFromCall', { m: formatMeters(meters) })} · {spaceText(center, t)}</span>
        </li>)}
      </ul>
    </div>}

    {actions}
    <a class="rx-sheet-google" href={directionsUrl(report)} target="_blank" rel="noreferrer">{t('rxOpenGoogle')}</a>
  </section>
}
