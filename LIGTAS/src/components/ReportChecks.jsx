import { Icon, clockTime } from '../lib/ui.jsx'
import { translate } from '../lib/i18n.js'

// What staff should check before acting on a report (admin and rescuer
// cards). The database sets content_flags (report checks migration); they
// never hide or refuse a report, they only say what to look at.
export function ContentFlagsNote({ report, lang = 'en' }) {
  const t = (key) => translate(lang, key)
  const labels = t('contentFlagLabels')
  const found = (report.content_flags ?? []).map((flag) => labels[flag]).filter(Boolean)
  if (!found.length) return null
  return <p class="content-flags-note" role="note">
    <Icon name="alert" size={15} /><span><b>{t('checkFirst')}</b> {found.join('; ')}.</span>
  </p>
}

// Where a report's photo came from: the camera just before sending, or the
// phone's gallery (accepted, but not proof it was taken there and then).
export function PhotoSourceNote({ report, lang = 'en' }) {
  if (!report.photo_path || !report.photo_source) return null
  const isCamera = report.photo_source === 'camera'
  return <p class={`photo-source-note is-${report.photo_source}`}>
    <Icon name={isCamera ? 'camera' : 'info'} size={14} />
    {isCamera
      ? translate(lang, 'photoSourceCamera', { time: clockTime(report.photo_taken_at ?? report.created_at, lang) })
      : translate(lang, 'photoSourceGallery')}
  </p>
}
