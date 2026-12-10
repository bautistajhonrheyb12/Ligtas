import { useRef, useState } from 'preact/hooks'
import { getReportPhotoUrl } from '../../lib/supabase.js'
import { useAcknowledgeOnView } from '../../lib/useAcknowledgeOnView.js'
import { Icon, clockTime, distanceKm, formatDistance, reportTypeLabel, reportTypeStyle, timeAgo } from '../../lib/ui.jsx'
import { PriorityTags, hasPriority } from '../../components/PriorityTags.jsx'
import { RESPONSE_STEPS, backupStageLabel, outcomeLabel, priorityLabel, responseStep, stepLabel } from '../../lib/rescue.js'
import { translate } from '../../lib/i18n.js'
import { ContentFlagsNote, PhotoSourceNote } from '../../components/ReportChecks.jsx'
import { SafeNote, SosConversation } from '../../components/SosConversation.jsx'
import { SosKindBadge } from '../../components/SosKind.jsx'
import { SosPlaceCorrection } from '../../components/SosPlaceCorrection.jsx'
import { SosOutcomeControls } from '../../components/SosOutcomeControls.jsx'
import { verificationLabel } from '../../lib/verification.js'

// One call as rescuers see it in the queues: what, where, who is involved,
// how far, who has it and how far along it is, then the actions.

export function CallPhoto({ path, lang = 'en' }) {
  const t = (key) => translate(lang, key)
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  if (url) return <a class="rx-call-photo" href={url} target="_blank" rel="noreferrer"><img src={url} alt={t('rxPhotoAlt')} /></a>
  return <button type="button" class="rx-chip-button" disabled={failed} onClick={() => getReportPhotoUrl(path).then(setUrl).catch(() => setFailed(true))}>
    <Icon name="camera" size={15} /> {failed ? t('rxPhotoUnavailable') : t('rxViewPhoto')}
  </button>
}

// Pending → Accepted → En route → On scene → Resolved, the current step marked.
export function ResponseSteps({ report, compact = false, lang = 'en' }) {
  const current = RESPONSE_STEPS.findIndex((step) => step.id === responseStep(report))
  return <ol class={`rx-steps${compact ? ' is-compact' : ''}`} aria-label={translate(lang, 'rxProgress', { step: stepLabel(RESPONSE_STEPS[current].id, lang) })}>
    {RESPONSE_STEPS.map((step, index) => <li key={step.id} class={index < current ? 'is-done' : index === current ? 'is-current' : ''} aria-current={index === current ? 'step' : undefined}>
      <i aria-hidden="true">{index < current ? <Icon name="check" size={11} /> : null}</i>
      <span>{stepLabel(step.id, lang)}</span>
    </li>)}
  </ol>
}

// children: shown above the actions; footer: below them (field notes).
// sosUpdates: the person's updates to this open SOS (oldest first).
// corroboration: { people, others } for the same incident (lib/clusters.js).
// conversation: { messages, canSend, onSend } on an open SOS once the
// messaging migration is applied (it then replaces the updates box).
export function CallCard({ report, myId, myPosition, isTampered, staffName, onShowOnMap, actions, showSteps = true, children, footer, sosUpdates = [], corroboration = null, conversation = null, backups = [], lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const type = reportTypeStyle(report.report_type)
  const isResolved = report.status === 'Resolved'
  const isMine = myId && report.assigned_to === myId
  const distance = myPosition && report.latitude != null && !report.dispatch_summary ? distanceKm(myPosition, report) : null
  // An open SOS on screen for 2 s tells the person a responder has seen it.
  const cardRef = useRef(null)
  useAcknowledgeOnView(cardRef, report)
  return <article ref={cardRef} class={`rx-call rx-tone--${type.tone}${isResolved ? ' is-resolved' : ''}${report.priority === 'Critical' && !isResolved ? ' is-critical' : ''}${hasPriority(report) || report.vulnerable_people ? ' is-priority-household' : ''}`} data-call-id={report.id}>
    <div class="rx-call-top">
      <span class="rx-type-icon"><Icon name={type.icon} size={22} /></span>
      <div class="rx-call-title">
        <strong>{reportTypeLabel(report, lang)} {!isResolved && (() => { const label = verificationLabel(report, { isTampered }); return <span class={`verify-label is-${label}`}>{t('verifyLabels')[label]}</span> })()} <SosKindBadge report={report} lang={lang} /></strong>
        <span><Icon name="clock" size={13} /> {timeAgo(report.created_at, lang)}{report.report_type === 'SOS' && <> ({clockTime(report.created_at, lang)})</>}{distance != null && <> · <Icon name="navigate" size={12} /> {formatDistance(distance)}</>}</span>
      </div>
      {isResolved
        ? <span class="rx-status rx-status--resolved">{stepLabel('resolved', lang)}</span>
        : report.priority !== 'Normal' && <span class={`rx-priority rx-priority--${report.priority.toLowerCase()}`}>{priorityLabel(report.priority, lang)}</span>}
    </div>
    <p class="rx-call-location">
      <Icon name="pin" size={18} /><span>{report.location}</span>
      {report.isLive && !isResolved && <b class="rx-live-badge" title={t('rxLiveTitle')}>{t('rxLive')}</b>}
      {report.latitude != null && !isResolved && onShowOnMap && <button type="button" class="rx-map-link" onClick={() => onShowOnMap(report)}><Icon name="map" size={14} /> {t('showOnMap')}</button>}
    </p>
    {isTampered && !isResolved && <p class="integrity-warning" role="alert">
      <Icon name="alert" size={15} /><span><b>{t('rxTampered')}</b> {t('rxTamperedText')}</span>
    </p>}
    {report.location_flag && !isResolved && <p class="location-warning" role="note">
      <Icon name="alert" size={15} /><span><b>{t('rxCheckFirst')}</b> {report.location_flag}. {t('rxCheckFirstText')}</span>
    </p>}
    {(report.people_affected > 0 || report.vulnerable_people || hasPriority(report)) && <div class="rx-call-tags">
      <PriorityTags report={report} lang={lang} />
      {report.people_affected > 0 && <span><Icon name="users" size={14} /> {t(report.people_affected === 1 ? 'personCount' : 'peopleCount', { n: report.people_affected })}</span>}
      {report.vulnerable_people && !report.priority_needs?.length && <span class="is-vulnerable"><Icon name="heart" size={14} /> {t('rxVulnerable')}</span>}
    </div>}
    {!isResolved && <ContentFlagsNote report={report} lang={lang} />}
    {!isResolved && corroboration?.people >= 2 && (() => {
      // Another team already on a report of the same incident: avoid sending two.
      const otherTeam = corroboration.others.find((other) => other.status === 'Verified' && other.assigned_to && other.assigned_to !== report.assigned_to)?.assigned_to
      return <p class="corroboration-note"><Icon name="users" size={14} /><span>{t('rxReportedBy', { n: corroboration.people })}{otherTeam && <> · <b>{t('rxTeamOnOther', { name: otherTeam === myId ? t('you') : staffName(otherTeam) })}</b></>}</span></p>
    })()}
    {report.repeat_of && !isResolved && <p class="rx-sos-repeat" role="note">
      <Icon name="alert" size={15} /><span><b>{t('rxRepeatSos')}</b> {t('rxRepeatSosText')}</span>
    </p>}
    {report.notes && <p class="rx-call-notes">{report.notes}</p>}
    {!isResolved && conversation && <SafeNote messages={conversation.messages} lang={lang} />}
    {!isResolved && conversation && <SosConversation viewer="staff" messages={conversation.messages} canSend={conversation.canSend} myId={myId} nameOf={(id) => staffName(id)} onSend={conversation.onSend} toReporter={report.request_mode === 'other'} lang={lang} />}
    {!isResolved && !report.dispatch_summary && !conversation && sosUpdates?.length > 0 && <section class="rx-sos-updates" aria-label={t('rxSosUpdates')}>
      <h4><Icon name="user" size={14} /> {t('rxSosUpdates')}</h4>
      <ol>
        {[...sosUpdates].reverse().slice(0, 3).map((update) => <li key={update.id}>
          <p>{update.detail}</p>
          <small>{t('rxFromPerson')} · {timeAgo(update.created_at, lang).toLowerCase()}</small>
        </li>)}
      </ol>
    </section>}
    {report.request_mode === 'other' && !isResolved && !report.dispatch_summary && <div class="rx-call-contact rx-call-victim">
      <span><Icon name="heart" size={14} /> <b>{t('victimLabel')}:</b> {report.victim_name || t('victimNoName')}</span>
      {report.victim_phone
        ? <a href={`tel:${report.victim_phone.replace(/[^+\d]/g, '')}`}><Icon name="phone" size={15} /> {t('rxCallNumber', { number: report.victim_phone })}</a>
        : <small>{t('rxNoPhoneGiven')}</small>}
    </div>}
    {(report.contact_name || report.contact_phone) && !isResolved && <div class="rx-call-contact">
      <span><Icon name="user" size={14} /> {report.request_mode === 'other' && <b>{t('reportedByLabel')}:</b>} {report.contact_name || t('reporter')}</span>
      {report.contact_phone
        ? <a href={`tel:${report.contact_phone.replace(/[^+\d]/g, '')}`}><Icon name="phone" size={15} /> {t('rxCallNumber', { number: report.contact_phone })}</a>
        : <small>{t('rxNoPhoneGiven')}</small>}
    </div>}
    {/* The team on an open SOS can correct where it is, e.g. once on scene. */}
    {report.report_type === 'SOS' && report.status === 'Verified' && !report.dispatch_summary && <SosPlaceCorrection key={`place:${report.id}`} report={report} lang={lang} />}
    {/* The lead team reviews a reporter's cancel or "person is safe" request. */}
    {report.report_type === 'SOS' && report.status === 'Verified' && isMine && <SosOutcomeControls key={`outcome:${report.id}`} report={report} lang={lang} viewer="rescuer" />}
    {report.photo_path && <CallPhoto path={report.photo_path} lang={lang} />}
    <PhotoSourceNote report={report} lang={lang} />
    {report.assigned_to && !isResolved && <p class={`rx-assignment${isMine ? ' is-mine' : ''}`}>
      <Icon name="user" size={14} /> {backups.length > 0 && <>{t('rxLeadLabel')} </>}{isMine ? t('you') : staffName(report.assigned_to)}{report.assigned_at ? ` · ${t('rxAcceptedAgo', { time: timeAgo(report.assigned_at, lang).toLowerCase() })}` : ''}
    </p>}
    {/* Several teams on one SOS: the backup teams an admin sent, with their own stage. */}
    {backups.length > 0 && !isResolved && <p class={`rx-backups${backups.some((team) => team.rescuer_id === myId) ? ' is-mine' : ''}`}>
      <Icon name="users" size={14} /> <span>{t('rxWithBackup')} {backups.map((team, index) => <span key={team.rescuer_id}>{index ? ', ' : ''}<b>{team.rescuer_id === myId ? t('rxYouBackup') : staffName(team.rescuer_id)}</b> ({backupStageLabel(team.stage, lang).toLowerCase()})</span>)}</span>
    </p>}
    {showSteps && !isResolved && report.assigned_to && <ResponseSteps report={report} compact lang={lang} />}
    {isResolved && (report.resolution_outcome || report.resolution_note) && <p class="rx-resolution">
      {report.resolution_outcome && <b class="rx-outcome">{outcomeLabel(report.resolution_outcome, lang)}</b>}
      {report.resolution_note && <span>{report.resolution_note}</span>}
    </p>}
    {children}
    {!isResolved && report.dispatch_summary && <p class="rx-call-notes">{t('rxDispatchPrivate')}</p>}
    {actions}
    {footer}
  </article>
}
