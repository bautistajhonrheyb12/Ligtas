import { useState } from 'preact/hooks'
import { getReportPhotoUrl } from '../../lib/supabase.js'
import { ConfirmAction } from '../../components/ConfirmDialog.jsx'
import { Icon, LoadingCards, reportTypeStyle, timeAgo } from '../../lib/ui.jsx'
import { rescueHotline } from '../../lib/hotlines.js'
import { EmptyState, LoadError } from '../../components/States.jsx'
import { isOpenSos, sosTimeline } from '../../lib/sosTracking.js'
import { isStaleQueued, queuedReportId, requiresQueuedReview } from '../../lib/offlineQueue.js'

const statusKey = { Pending: 'statusPending', Paused: 'statusPaused', Verified: 'statusVerified', Resolved: 'statusResolved', Rejected: 'statusRejected', Cancelled: 'statusCancelled' }

function reportSteps(report, t) {
  if (report.status === 'Paused') {
    return [{ label: t('stepSent'), done: true }, { label: t('statusPaused'), done: false }]
  }
  if (report.status === 'Rejected' || report.status === 'Cancelled') {
    return [{ label: t('stepSent'), done: true }, { label: t(statusKey[report.status]), done: true, ended: report.status === 'Rejected' ? 'is-rejected' : 'is-withdrawn' }]
  }
  // An SOS uses the same seven steps as its tracking panel (lib/sosTracking.js).
  if (report.report_type === 'SOS') {
    const labels = t('sosSteps')
    return sosTimeline(report).map((step) => ({ label: labels[step.key], done: step.done }))
  }
  const verified = report.status === 'Verified' || report.status === 'Resolved'
  const responding = Boolean(report.assigned_to) || report.status === 'Resolved'
  const respondingLabel = report.response_stage === 'In progress' ? t('stepInProgress') : report.response_stage === 'On scene'
    ? t('stepOnScene')
    : report.response_stage === 'En route' ? t('stepEnRoute') : t('stepResponding')
  return [
    { label: t('stepSent'), done: true },
    { label: t('stepVerified'), done: verified },
    { label: respondingLabel, done: responding },
    { label: t('stepResolved'), done: report.status === 'Resolved' },
  ]
}


function ReportPhoto({ path, t }) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  if (url) return <a href={url} target="_blank" rel="noreferrer"><img class="my-report-photo" src={url} alt="" /></a>
  return <button type="button" class="my-report-photo-button" disabled={failed} onClick={() => getReportPhotoUrl(path).then(setUrl).catch(() => setFailed(true))}>
    <Icon name="camera" size={16} /> {t('viewPhoto')}
  </button>
}

// Asks first, so a report is never withdrawn by accident.
function WithdrawButton({ t, onWithdraw }) {
  return <ConfirmAction class="my-report-withdraw" onConfirm={onWithdraw} ask={{
    title: t('withdrawAskTitle'),
    message: t('withdrawAskText'),
    confirmLabel: t('withdrawAskButton'),
    cancelLabel: t('cancel'),
    tone: 'warning',
    icon: 'x',
  }}>
    <Icon name="x" size={14} /> {t('withdraw')}
  </ConfirmAction>
}

export function MyReports({ t, lang, reports, queued, loading, error, isOnline = true, flushingQueue = false, selectedSosId = null, onSelectSos = null, onRetry, onWithdraw, onSendQueued, onDeleteQueued }) {
  // "Others" reports show what the resident wrote, e.g. "Others: Gas leak".
  const typeName = (type, other) => {
    const name = t('types')[type] ?? type
    return type === 'Other' && other ? `${name}: ${other}` : name
  }
  const openSosCount = reports.filter(isOpenSos).length
  return <div class="citizen-panel">
    <div class="alerts-header-row"><h2>{t('myReportsTitle')}</h2><span class="severity-button">{reports.length + queued.length}</span></div>
    <LoadError error={error} onRetry={onRetry} text={t} />
    {loading && <LoadingCards label={t('loadingReports')} count={2} />}
    <div class="my-report-list">
      {queued.map((report) => {
        const style = reportTypeStyle(report.reportType)
        const isOld = isStaleQueued(report)
        const held = requiresQueuedReview(report)
        const isSos = report.reportType === 'SOS'
        return <article class={`my-report rx-tone--${style.tone} is-queued${held ? ' is-held' : ''}`} key={queuedReportId(report)}>
          <div class="my-report-top">
            <span class="my-report-icon"><Icon name={style.icon} size={18} /></span>
            <div><strong>{typeName(report.reportType, report.reportTypeOther)}</strong><small>{report.location}{report.queuedAt ? ` · ${t('queuedSavedAt', { time: timeAgo(report.queuedAt, lang).toLowerCase() })}` : ''}</small></div>
            <span class="my-report-status my-report-status--queued"><Icon name={held ? 'clock' : 'wifiOff'} size={13} /> {t(isOld ? 'statusHeld' : 'statusQueued')}</span>
          </div>
          {held && <p class="my-report-note">{t(isSos ? 'sosSavedDevice' : report.needsReview ? 'queuedNeedsReview' : 'queuedHeldNote')}</p>}
          <div class="my-report-actions">
            {held && <button type="button" class="my-report-send" disabled={!isOnline || flushingQueue} onClick={() => onSendQueued?.(report)}><Icon name="send" size={14} /> {t('queuedSendNow')}</button>}
            <ConfirmAction class="my-report-withdraw" onConfirm={() => onDeleteQueued?.(report)} ask={{
              title: t('queuedDeleteTitle'),
              message: t('queuedDeleteText'),
              confirmLabel: t('queuedDelete'),
              cancelLabel: t('cancel'),
              tone: 'warning',
              icon: 'trash',
            }}><Icon name="trash" size={14} /> {t('queuedDelete')}</ConfirmAction>
          </div>
        </article>
      })}
      {!loading && reports.map((report) => {
        const style = reportTypeStyle(report.report_type)
        const openSos = isOpenSos(report)
        const showTrackAction = openSos && onSelectSos && (openSosCount > 1 || selectedSosId !== report.id)
        const isTracked = selectedSosId === report.id
        return <article class={`my-report rx-tone--${style.tone}`} key={report.id}>
          <div class="my-report-top">
            <span class="my-report-icon"><Icon name={style.icon} size={18} /></span>
            <div><strong>{typeName(report.report_type, report.report_type_other)}</strong><small>{report.location} · {timeAgo(report.created_at, lang)}</small></div>
            <span class={`my-report-status my-report-status--${report.status.toLowerCase()}`}>{t(statusKey[report.status])}</span>
          </div>
          <ol class="report-steps">
            {reportSteps(report, t).map((step) => <li key={step.label} class={`${step.done ? 'is-done' : ''}${step.ended ? ` ${step.ended}` : ''}`}><i />{step.label}</li>)}
          </ol>
          {report.status === 'Paused' && <p class="my-report-note">{t(report.report_type === 'SOS' ? 'sosPausedText' : 'pausedReportNote')}
            {report.report_type === 'SOS' && <> <a href={`tel:${rescueHotline.number}`}>{rescueHotline.display}</a></>}
          </p>}
          {report.resolution_note && <p class="my-report-note"><b>{report.status === 'Rejected' ? t('rejectReason') : t('responderNote')}:</b> {report.resolution_note}</p>}
          {(report.photo_path || showTrackAction || (report.status === 'Pending' && report.report_type !== 'SOS')) && <div class="my-report-actions">
            {report.photo_path && <ReportPhoto path={report.photo_path} t={t} />}
            {showTrackAction && <button type="button" class="my-report-send" disabled={isTracked} onClick={() => onSelectSos(report)}>
              <Icon name="navigate" size={14} /> {t(isTracked ? 'myReportTrackingNow' : 'myReportTrackSos')}
            </button>}
            {/* An SOS is cancelled through a reviewed request on the SOS sheet. */}
            {report.status === 'Pending' && report.report_type !== 'SOS' && <WithdrawButton t={t} onWithdraw={() => onWithdraw(report)} />}
          </div>}
        </article>
      })}
      {!loading && !error && reports.length === 0 && queued.length === 0 && <EmptyState icon="file">{t('noReports')}</EmptyState>}
    </div>
  </div>
}
