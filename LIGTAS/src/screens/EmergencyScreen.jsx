import { useEffect, useState } from 'preact/hooks'
import { hotlines, nationalEmergency, rescueHotline } from '../lib/hotlines.js'
import { Icon, Logo } from '../lib/ui.jsx'
import { InstallButton } from '../components/PhoneSetup.jsx'
import { useInstallMode } from '../lib/install.js'

// The emergency screen (#emergency), opened from the home-screen shortcut
// ("Emergency" when the LIGTAS icon is held). It shows at once, before the
// sign-in is checked: calling never waits. "Send an SOS" only opens the SOS
// form, where the person still confirms; nothing is sent from here.
//   state: 'checking' (sign-in not known yet), 'citizen', 'staff' or 'signedOut'
export function EmergencyScreen({ t, lang, onToggleLang, state, onSos, onSignIn, onOpenApp }) {
  const [isOnline, setIsOnline] = useState(() => navigator.onLine !== false)
  useEffect(() => {
    const update = () => setIsOnline(navigator.onLine !== false)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  const others = [...hotlines.filter((line) => line !== rescueHotline), nationalEmergency]

  return <main class="site emergency-site">
    <header class="emergency-top">
      <button type="button" class="emergency-brand" onClick={onOpenApp} aria-label={t('emOpenApp')}><Logo small /><span>LIGTAS</span></button>
      <button type="button" class="lang-toggle" onClick={onToggleLang} aria-label={t('langToggleLabel')}><Icon name="globe" size={16} /><span>{t('langToggle')}</span></button>
    </header>
    <section class="emergency-main" aria-labelledby="emergency-title">
      <h1 id="emergency-title">{t('emTitle')}</h1>
      <p class="emergency-lead">{t('emText')}</p>
      <a class="emergency-call" href={`tel:${rescueHotline.number}`}>
        <Icon name="phone" size={30} />
        <span><strong>{t('emCallRescue')}</strong><small>{rescueHotline.display}</small></span>
      </a>
      {!isOnline && <p class="emergency-offline" role="status"><Icon name="wifiOff" size={16} /> {t('emOffline')}</p>}
      {state === 'staff'
        ? <p class="emergency-note">{t('emStaffNote')}</p>
        : <>
          <button type="button" class="emergency-sos" onClick={onSos} disabled={state === 'checking'}>
            {state === 'checking' ? <><span class="btn-spinner" aria-hidden="true" /> {t('emChecking')}</> : <><Icon name="sos" size={22} /> {t('emSendSos')}</>}
          </button>
          <p class="emergency-note">{state === 'signedOut' ? t('emSosSignedOut') : t('emSosNote')}</p>
          {state === 'signedOut' && <button type="button" class="emergency-link" onClick={onSignIn}>{t('emSignIn')}</button>}
        </>}
      <h2 class="emergency-lines-title">{t('emOtherLines')}</h2>
      <ul class="emergency-lines">
        {others.map((line) => <li key={line.number}>
          <a href={`tel:${line.number}`}><Icon name="phone" size={16} /><span><strong>{line.name}</strong><small>{line.display}</small></span></a>
        </li>)}
      </ul>
      <button type="button" class="emergency-open" onClick={onOpenApp}>{t('emOpenApp')}</button>
    </section>
  </main>
}

// "Quick access in an emergency": how to put LIGTAS on the home screen and
// reach the Emergency shortcut (Prepare tab). iPhones do not show shortcuts
// for web apps, so they are told to open LIGTAS and tap SOS instead.
export function QuickAccessCard({ t, lang }) {
  const mode = useInstallMode()
  if (mode === 'none') return null
  const text = mode === 'installed' ? t('quickInstalled') : mode === 'ios' ? t('quickTextIos') : t('quickText')
  return <div class="quick-access">
    <h3><Icon name="sos" size={16} /> {t('quickTitle')}</h3>
    <p>{text}</p>
    <div class="quick-access-actions">
      {mode !== 'installed' && <InstallButton lang={lang} class="quick-access-install" />}
      <a class="quick-access-open" href="#emergency">{t('quickOpen')}</a>
    </div>
  </div>
}
