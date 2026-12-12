import { useEffect, useRef, useState } from 'preact/hooks'
import { SmsStatusLine } from './EmergencyContacts.jsx'
import { Icon, clockTime, useDialogFocus } from '../../lib/ui.jsx'
import { rescueHotline } from '../../lib/hotlines.js'
import { GettingWorseButton, SosConversation } from '../../components/SosConversation.jsx'
import { Portal } from '../../components/Portal.jsx'
import { formatMeters, formatMinutes } from '../../lib/navigation.js'
import { useConnectionState } from '../../components/States.jsx'

// How fresh the rescuer's position is, in words (also used on the map).
export function freshnessText(freshness, t, { loading = false, tracking = false } = {}) {
  if (freshness.state === 'none') {
    if (loading) return t('trackLocating')
    if (tracking) return t('trackWaitingLocation')
    return t('trackNotShared')
  }
  return {
    live: t('trackLive'),
    stale: t('trackLastSeen', { n: freshness.minutes }),
    lost: freshness.minutes != null ? t('trackLastKnown', { n: freshness.minutes }) : t('trackNotUpdating'),
  }[freshness.state]
}

function freshnessStateClass(freshness, { loading = false, tracking = false } = {}) {
  if (freshness.state !== 'none') return freshness.state
  if (loading) return 'loading'
  if (tracking) return 'waiting'
  return 'none'
}

export const initialsOf = (name) => name.split(/\s+/).filter(Boolean).map((word) => word[0]).join('').slice(0, 2).toUpperCase()

// A team's photo, or its initials on the green circle when it has no photo or
// the photo cannot be shown (never an empty circle).
function TeamAvatar({ team, fallbackName, size = '' }) {
  const [failedUrl, setFailedUrl] = useState(null)
  const name = team?.name || fallbackName
  const photo = team?.photoUrl && team.photoUrl !== failedUrl ? team.photoUrl : null
  return <span class={`sos-track-avatar${size ? ` is-${size}` : ''}`} aria-hidden="true">
    {photo ? <img src={photo} alt="" onError={() => setFailedUrl(photo)} /> : initialsOf(name)}
  </span>
}

// More about one team coming: what LIGTAS may show the person (name, photo,
// role on this SOS, progress, arrival and when its location last came in).
function TeamDetails({ team, isPrimary, tracking, t, lang, onClose }) {
  const dialogRef = useRef(null)
  useDialogFocus(dialogRef)
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const name = team.name || t('trackRescuer')
  const freshness = isPrimary ? tracking.freshness : team.freshness
  const updatedAt = isPrimary ? tracking.position?.updated_at : team.position?.updated_at
  const route = isPrimary ? tracking.route : null
  const status = isPrimary ? t('trackStatus')[tracking.status] ?? '' : t('sosSteps')[team.step]
  const arrival = route?.durationS != null ? `${clockTime(new Date(Date.now() + route.durationS * 1000).toISOString(), lang)} (${t('trackAbout', { time: formatMinutes(route.durationS) })})` : t(route?.lastKnown ? 'trackNoEtaOld' : 'trackDetailsUnknown')
  const distance = route?.distanceM != null ? routeDistanceText(route, t) : t('trackDetailsUnknown')
  return <Portal><div class="alert-modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <section ref={dialogRef} class="alert-modal sos-team-details" role="dialog" aria-modal="true" aria-labelledby="sos-team-details-title">
      <div class="alert-modal-heading">
        <h2 id="sos-team-details-title">{t('trackDetailsTitle')}</h2>
        <button type="button" class="alert-modal-close" aria-label={t('close')} onClick={onClose}>×</button>
      </div>
      <div class="sos-team-details-who">
        <TeamAvatar team={team} fallbackName={t('trackRescuer')} size="large" />
        <div>
          <strong>{name}</strong>
          <small>{team.role === 'backup' ? t('trackRoleBackup') : t('trackRoleLead')}</small>
        </div>
      </div>
      <dl class="sos-team-details-facts">
        <div><dt>{t('trackDetailsStatus')}</dt><dd>{status}</dd></div>
        {isPrimary && <div><dt>{t('trackDetailsArrival')}</dt><dd>{arrival}</dd></div>}
        {isPrimary && <div><dt>{t('trackDetailsDistance')}</dt><dd>{distance}</dd></div>}
        <div><dt>{t('trackDetailsLocation')}</dt><dd>
          <span class={`sos-track-fresh is-${freshnessStateClass(freshness, { loading: isPrimary && tracking.locationLoading, tracking: true })}`}>{freshness.state === 'live' && <i aria-hidden="true" />}{freshnessText(freshness, t, { loading: isPrimary && tracking.locationLoading, tracking: true })}</span>
          {updatedAt && <small> {t('trackUpdatedAt', { time: clockTime(updatedAt, lang) })}</small>}
        </dd></div>
      </dl>
      <p class="sos-team-details-note">{t('trackDetailsNote')}</p>
      <a class="sos-track-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={16} /> {t('sosCall')}</a>
    </section>
  </div></Portal>
}

// The distance to the team coming: by road, or straight-line, and said to be
// from their last known position when that is not live.
function routeDistanceText(route, t) {
  const text = route.straight ? t('trackStraight', { distance: formatMeters(route.distanceM) }) : formatMeters(route.distanceM)
  return route.lastKnown ? t('trackFromLastKnown', { distance: text }) : text
}

// The connection, while it is not live: updates may be late or stopped.
const CONNECTION_LINE = { offline: 'trackOffline', serverDown: 'trackServerDown', unstable: 'trackWeak', reconnecting: 'trackReconnecting' }

// The open SOS in one line, for the bar that stays in view when the sheet is
// closed: who is coming (photo or initials), their status, distance and time
// when known, and whether updates are live. Tapping it opens the full card.
export function SosPeek({ tracking, t, onOpen }) {
  const connection = useConnectionState()
  const { mode, responder, freshness, route } = tracking
  if (mode !== 'waiting' && mode !== 'tracking') return null
  const isTracking = mode === 'tracking'
  const name = isTracking ? responder?.name || t('trackRescuer') : t('trackTitleWaiting')
  const current = tracking.timeline?.find((step) => step.current)
  const status = isTracking ? t('trackStatus')[tracking.status] ?? (current ? t('sosSteps')[current.key] : '') : t('sosPeekWaiting')
  const metrics = isTracking && route?.distanceM != null
    ? `${routeDistanceText(route, t)}${route.durationS != null ? ` · ${t('trackAbout', { time: formatMinutes(route.durationS) })}` : ''}`
    : ''
  // The connection first (updates may be stopped), then how fresh the position is.
  const isDown = Boolean(CONNECTION_LINE[connection])
  const signal = isDown
    ? { state: connection, text: t(connection === 'offline' ? 'connOffline' : connection === 'serverDown' ? 'connServerDown' : connection === 'unstable' ? 'connUnstable' : 'connReconnectingShort') }
    : isTracking ? {
      state: freshnessStateClass(freshness, { loading: tracking.locationLoading, tracking: true }),
      text: freshnessText(freshness, t, { loading: tracking.locationLoading, tracking: true }),
    } : null
  return <button type="button" class={`sos-peek is-${mode}`} aria-label={t('sosPeekOpen', { name, status })} onClick={onOpen}>
    {isTracking
      ? <TeamAvatar team={responder} fallbackName={t('trackRescuer')} size="small" />
      : <span class="sos-peek-icon" aria-hidden="true"><Icon name="sos" size={20} /></span>}
    <span class="sos-peek-text">
      <strong>{name}</strong>
      <small>{status}</small>
      {metrics && <small class="sos-peek-metrics">{metrics}</small>}
    </span>
    {signal && <span class={`sos-peek-signal is-${signal.state}`}><i aria-hidden="true" />{signal.text}</span>}
  </button>
}

// "Help is on the way": the citizen's open SOS, its seven steps and, once a
// rescuer is assigned, who is coming, how far, roughly when, and how fresh the
// position is. tracking comes from lib/useSosTracking.js. Never shows a time
// the route service did not give, nor an old position as live.
export function SosTracking({ tracking, t, lang = 'en', onUpdate = null }) {
  // The team whose details are open (its rescuer id), or null.
  const [detailsId, setDetailsId] = useState(null)
  const connection = useConnectionState()
  const { mode, timeline, responder, freshness, route, close } = tracking
  if (!mode) return null

  const labels = t('sosSteps')
  const current = timeline.find((step) => step.current)
  // Where the SOS is now: the current step, else the last one done.
  const reached = current ?? [...timeline].reverse().find((step) => step.done) ?? timeline[0]
  const stepNumber = Math.max(1, timeline.indexOf(reached) + 1)
  const stepLabel = reached ? labels[reached.key] : ''
  const title = mode === 'resolved' ? t('trackTitleResolved') : mode === 'tracking' ? t('trackTitleComing') : t('trackTitleWaiting')
  const name = responder?.name || t('trackRescuer')
  const freshOpts = { loading: Boolean(tracking.locationLoading), tracking: mode === 'tracking' }
  const freshState = freshnessStateClass(freshness, freshOpts)
  const freshText = freshnessText(freshness, t, freshOpts)
  const statusText = t('trackStatus')[tracking.status] ?? (current ? labels[current.key] : '')
  const teams = [...(responder ? [responder] : []), ...(tracking.otherTeams ?? [])]
  const detailsTeam = mode === 'tracking' ? teams.find((team) => team.rescuerId === detailsId) : null

  return <section class={`sos-track is-${mode}`} aria-labelledby="sos-track-title">
    <div class="sos-track-head">
      <span class="sos-track-icon" aria-hidden="true"><Icon name={mode === 'resolved' ? 'check' : 'sos'} size={18} /></span>
      <h2 id="sos-track-title">{title}</h2>
      {mode === 'resolved' && <button type="button" class="sos-track-close" onClick={close}>{t('close')}</button>}
    </div>
    {mode !== 'resolved' && tracking.report?.request_mode !== 'other' && tracking.report?.reporter_kind !== 'guest' && <SmsStatusLine t={t} reportId={tracking.report?.id} />}
    {tracking.report?.request_mode === 'other' && <p class="sos-track-other"><Icon name="users" size={14} /> {t('sosTrackOther')}{tracking.report.victim_name ? `: ${tracking.report.victim_name}` : ''}</p>}

    {mode === 'waiting' && (tracking.report?.status === 'Pending'
      ? <p class="sos-track-note sos-track-held" role="status"><Icon name="clock" size={15} /> {t('trackHeld')} <a href={`tel:${rescueHotline.number}`}><Icon name="phone" size={13} /> {rescueHotline.display}</a></p>
      : <p class="sos-track-note">{t('trackWaiting')}</p>)}

    {/* The team coming: tap for more about them. */}
    {mode === 'tracking' && <button type="button" class={`sos-track-rescuer is-${tracking.status ?? 'assigned'}`} aria-label={t('trackOpenDetails', { name })} onClick={() => setDetailsId(responder?.rescuerId ?? null)}>
      <TeamAvatar team={responder} fallbackName={t('trackRescuer')} />
      <span class="sos-track-who">
        <strong class="sos-track-name">{name}</strong>
        <small class="sos-track-status">{statusText}</small>
      </span>
      <span class={`sos-track-fresh is-${freshState}`}>
        {freshness.state === 'live' && <i aria-hidden="true" />}
        {(freshState === 'loading' || freshState === 'waiting') && <span class="btn-spinner" aria-hidden="true" />}
        {freshText}
      </span>
    </button>}

    {mode === 'tracking' && freshness.state === 'none' && <p class="sos-track-waiting-location" role="status"><Icon name="locate" size={14} /> {t('trackWaitingLocationNote')}</p>}
    {mode === 'tracking' && freshness.state === 'lost' && <p class="sos-track-signal" role="status"><Icon name="wifiOff" size={14} /> {t('trackSignalLost')}</p>}

    {/* Several teams on one SOS: the others coming, with their own step and freshness. */}
    {mode === 'tracking' && tracking.otherTeams?.length > 0 && <div class="sos-track-others">
      <span class="sos-track-others-title">{t('trackAlsoComing')}</span>
      <ul>
        {tracking.otherTeams.map((team) => <li key={team.rescuerId}>
          <button type="button" class="sos-track-other" aria-label={t('trackOpenDetails', { name: team.name || t('trackRescuer') })} onClick={() => setDetailsId(team.rescuerId)}>
            <TeamAvatar team={team} fallbackName={t('trackRescuer')} size="small" />
            <span class="sos-track-who"><strong>{team.name || t('trackRescuer')}</strong><small>{labels[team.step]}</small></span>
            <span class={`sos-track-fresh is-${freshnessStateClass(team.freshness, { tracking: true })}`}>{team.freshness.state === 'live' && <i aria-hidden="true" />}{freshnessText(team.freshness, t, { tracking: true })}</span>
          </button>
        </li>)}
      </ul>
    </div>}

    {/* Distance and time are only shown when they are known: never guessed. */}
    {mode === 'tracking' && route?.distanceM != null && <p class={`sos-track-metrics${route.lastKnown ? ' is-last-known' : ''}`}>
      {routeDistanceText(route, t)}{route.durationS != null && <> · {t('trackAbout', { time: formatMinutes(route.durationS) })}</>}
    </p>}

    {CONNECTION_LINE[connection] && mode !== 'resolved' && <p class={`sos-track-offline is-${connection}`} role="status"><Icon name={connection === 'serverDown' ? 'alert' : 'wifiOff'} size={14} /> {t(CONNECTION_LINE[connection])}</p>}

    {/* Small actions: the hotline stays one tap away while help is on its way,
        and more about the team coming (the card above opens the same). */}
    {mode !== 'resolved' && <div class="sos-track-actions">
      <a class="sos-track-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={16} /> {t('sosCall')}</a>
      {mode === 'tracking' && responder && <button type="button" class="sos-track-details" onClick={() => setDetailsId(responder.rescuerId)}><Icon name="info" size={16} /> {t('trackDetailsButton')}</button>}
      {/* The open-SOS window (add a note to the SOS), which the SOS button in
          the bar opened before the bar showed this summary instead. */}
      {onUpdate && <button type="button" class="sos-track-update" onClick={onUpdate}><Icon name="edit" size={16} /> {t('trackUpdateButton')}</button>}
    </div>}

    {/* The seven steps fold into one line with a bar; tap it for the full list. */}
    <details class="sos-track-progress">
      <summary>
        <span class="sos-track-progress-text">{t('trackStepOf', { n: stepNumber, total: timeline.length, step: stepLabel })}</span>
        <span class="sos-track-bar" aria-hidden="true">{timeline.map((step) => <i key={step.key} class={step.done ? 'is-done' : ''} />)}</span>
        <Icon name="chevron" size={16} />
      </summary>
      <ol class="sos-track-steps">
        {timeline.map((step) => <li key={step.key} class={`${step.done ? 'is-done' : ''}${step.current ? ' is-current' : ''}`.trim()} aria-current={step.current ? 'step' : undefined}>
          <span class="sos-track-dot" aria-hidden="true">{step.done && <Icon name="check" size={11} />}</span>
          {labels[step.key]}
        </li>)}
      </ol>
    </details>
    {/* SOS messaging: say it is getting worse, and talk with responders (nothing is required). */}
    {mode !== 'resolved' && tracking.messages && <div class="sos-track-chat">
      <GettingWorseButton onSend={tracking.sendMessage} lang={lang} />
      <SosConversation viewer="citizen" messages={tracking.messages} myId={tracking.report?.reporter_id ?? null} nameOf={(id) => (id && id === responder?.rescuerId ? responder?.name : tracking.teamName?.(id) ?? null)} onSend={tracking.sendMessage} onShareLocation={tracking.report?.request_mode === 'other' ? null : tracking.shareLocationNow} lang={lang} />
    </div>}
    <p class="sos-track-live sr-only" aria-live="polite">{mode === 'tracking' && tracking.status ? statusText : current ? t('trackNow', { step: labels[current.key] }) : ''}</p>
    {detailsTeam && <TeamDetails team={detailsTeam} isPrimary={detailsTeam.rescuerId === responder?.rescuerId} tracking={tracking} t={t} lang={lang} onClose={() => setDetailsId(null)} />}
  </section>
}
