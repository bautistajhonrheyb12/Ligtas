import { Icon } from '../lib/ui.jsx'
import { translate } from '../lib/i18n.js'

// Whether an SOS was sent with or without an account, for rescuers and
// admins. For information only: it never changes the priority or the order of
// calls. A guest SOS whose bot check did not pass says so (staff may want to
// call first); it still goes out like any other SOS.
// An SOS sent for someone else gets a second label: the person in danger is
// not the one who sent it (their details are shown apart on the card).
export function SosKindBadge({ report, lang = 'en' }) {
  if (report.report_type !== 'SOS') return null
  const t = (key) => translate(lang, key)
  const other = report.request_mode === 'other' && <span class="sos-kind sos-kind--other" title={t('sosKindOtherTitle')}>
    <Icon name="users" size={11} />
    {t('sosKindOther')}
  </span>
  if (!report.reporter_kind) return other || null
  const isGuest = report.reporter_kind === 'guest'
  const unchecked = isGuest && report.guest_check && report.guest_check !== 'passed'
  return <>
    <span class={`sos-kind sos-kind--${isGuest ? 'guest' : 'citizen'}`} title={t(isGuest ? 'sosKindGuestTitle' : 'sosKindCitizenTitle')}>
      <Icon name={isGuest ? 'user' : 'shield'} size={11} />
      {t(isGuest ? 'sosKindGuest' : 'sosKindCitizen')}
      {unchecked && <em>· {t('sosKindUnchecked')}</em>}
    </span>
    {other}
  </>
}
