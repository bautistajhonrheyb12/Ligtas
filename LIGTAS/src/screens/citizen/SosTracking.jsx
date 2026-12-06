import { useState } from 'preact/hooks'
import { Icon } from '../../lib/ui.jsx'
import { rescueHotline } from '../../lib/hotlines.js'
import { GettingWorseButton, SosConversation } from '../../components/SosConversation.jsx'
import { formatMeters, formatMinutes } from '../../lib/navigation.js'

// How fresh the rescuer's position is, in words (also used on the map).
export function freshnessText(freshness, t) {
  return {
    live: t('trackLive'),
    stale: t('trackLastSeen', { n: freshness.minutes }),
    lost: t('trackNotUpdating'),
    none: t('trackNotShared'),
  }[freshness.state]
}

export const initialsOf = (name) => name.split(/\s+/).filter(Boolean).map((word) => word[0]).join('').slice(0, 2).toUpperCase()

// "Help is on the way": the citizen's open SOS, its seven steps and, once a
// rescuer is assigned, who is coming, how far, roughly when, and how fresh the
// position is. tracking comes from lib/useSosTracking.js. Never shows a time
// the route service did not give, nor an old position as live.
export function SosTracking({ tracking, t, lang = 'en' }) {
  const [photoFailed, setPhotoFailed] = useState(false)
  const { mode, timeline, responder, freshness, route, offline, close } = tracking
  if (!mode) return null

  const labels = t('sosSteps')
  const current = timeline.find((step) => step.current)
  const title = mode === 'resolved' ? t('trackTitleResolved') : mode === 'tracking' ? t('trackTitleComing') : t('trackTitleWaiting')
  const name = responder?.name || t('trackRescuer')
  const initials = initialsOf(name)
  const freshText = freshnessText(freshness, t)

  return <section class={`sos-track is-${mode}`} aria-labelledby="sos-track-title">
    <div class="sos-track-head">
      <span class="sos-track-icon" aria-hidden="true"><Icon name={mode === 'resolved' ? 'check' : 'sos'} size={18} /></span>
      <h2 id="sos-track-title">{title}</h2>
      {mode === 'resolved' && <button type="button" class="sos-track-close" onClick={close}>{t('close')}</button>}
    </div>

    {mode === 'waiting' && <p class="sos-track-note">{t('trackWaiting')}</p>}

    {mode === 'tracking' && <div class="sos-track-rescuer">
      <span class="sos-track-avatar" aria-hidden="true">
        {responder?.photoUrl && !photoFailed ? <img src={responder.photoUrl} alt="" onError={() => setPhotoFailed(true)} /> : initials}
      </span>
      <span class="sos-track-who">
        <strong class="sos-track-name">{name}</strong>
        <small>{current ? labels[current.key] : ''}</small>
      </span>
      <span class={`sos-track-fresh is-${freshness.state}`}>{freshness.state === 'live' && <i aria-hidden="true" />}{freshText}</span>
    </div>}

    {/* Several teams on one SOS: the others coming, with their own step and freshness. */}
    {mode === 'tracking' && tracking.otherTeams?.length > 0 && <div class="sos-track-others">
      <span class="sos-track-others-title">{t('trackAlsoComing')}</span>
      <ul>
        {tracking.otherTeams.map((team) => <li key={team.rescuerId}>
          <span class="sos-track-avatar is-small" aria-hidden="true">{initialsOf(team.name || t('trackRescuer'))}</span>
          <span class="sos-track-who"><strong>{team.name || t('trackRescuer')}</strong><small>{labels[team.step]}</small></span>
          <span class={`sos-track-fresh is-${team.freshness.state}`}>{team.freshness.state === 'live' && <i aria-hidden="true" />}{freshnessText(team.freshness, t)}</span>
        </li>)}
      </ul>
    </div>}

    {mode === 'tracking' && route && <p class="sos-track-metrics">
      {route.straight
        ? t('trackStraight', { distance: formatMeters(route.distanceM) })
        : <>{formatMeters(route.distanceM)}{route.durationS != null && <> · {t('trackAbout', { time: formatMinutes(route.durationS) })}</>}</>}
    </p>}

    {offline && mode !== 'resolved' && <p class="sos-track-offline" role="status"><Icon name="wifiOff" size={14} /> {t('trackOffline')}</p>}

    {/* The hotline stays one tap away while help is on its way. */}
    {mode !== 'resolved' && <a class="sos-track-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={16} /> {t('sosCall')}</a>}

    <ol class="sos-track-steps">
      {timeline.map((step) => <li key={step.key} class={`${step.done ? 'is-done' : ''}${step.current ? ' is-current' : ''}`.trim()} aria-current={step.current ? 'step' : undefined}>
        <span class="sos-track-dot" aria-hidden="true">{step.done && <Icon name="check" size={11} />}</span>
        {labels[step.key]}
      </li>)}
    </ol>
    {/* SOS messaging: say it is getting worse, and talk with responders (nothing is required). */}
    {mode !== 'resolved' && tracking.messages && <div class="sos-track-chat">
      <GettingWorseButton onSend={tracking.sendMessage} lang={lang} />
      <SosConversation viewer="citizen" messages={tracking.messages} myId={tracking.report?.reporter_id ?? null} nameOf={(id) => (id && id === responder?.rescuerId ? responder?.name : tracking.teamName?.(id) ?? null)} onSend={tracking.sendMessage} onShareLocation={tracking.shareLocationNow} lang={lang} />
    </div>}
    <p class="sos-track-live sr-only" aria-live="polite">{current ? t('trackNow', { step: labels[current.key] }) : ''}</p>
  </section>
}
