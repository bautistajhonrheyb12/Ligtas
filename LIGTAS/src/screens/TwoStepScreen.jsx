import { useEffect, useState } from 'preact/hooks'
import { isNetworkError, startTwoStepSetup, verifyTwoStepCode } from '../lib/supabase.js'
import { AuthBrand, Icon } from '../lib/ui.jsx'

// A message to show: { key } from lib/i18n.js or { text } as the server sent it.
const messageFor = (error, wrongCodeKey) => {
  const text = error instanceof Error ? error.message : String(error ?? '')
  if (isNetworkError(error)) return { key: 'loadErrorNetwork' }
  if (wrongCodeKey && /invalid|expired/i.test(text)) return { key: wrongCodeKey }
  return { text }
}

// Shown to admins after their password. The first time, it links an
// authenticator app; every sign-in after that asks for the app's code.
export function TwoStepScreen({ mode, onVerified, onCancel, lang, setLang, t }) {
  const [setup, setSetup] = useState(null)
  const [setupError, setSetupError] = useState(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState(null)
  const [isVerifying, setIsVerifying] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [copied, setCopied] = useState(false)
  const say = (message) => !message ? '' : message.key ? t(message.key) : message.text

  const loadSetup = () => {
    setSetupError(null)
    startTwoStepSetup().then(setSetup).catch((loadError) => setSetupError(messageFor(loadError)))
  }

  useEffect(() => { if (mode === 'enroll') loadSetup() }, [mode])

  const submit = async (event) => {
    event.preventDefault()
    if (isVerifying || isCancelling) return
    setError(null)
    if (!/^\d{6}$/.test(code)) {
      setError({ key: 'twoStepCodeNeeded' })
      return
    }
    setIsVerifying(true)
    try {
      await verifyTwoStepCode(code, setup?.factorId)
      await onVerified()
    } catch (verifyError) {
      setError(messageFor(verifyError, 'twoStepWrongCode'))
      setCode('')
    } finally {
      setIsVerifying(false)
    }
  }

  const cancel = async () => {
    setIsCancelling(true)
    setError(null)
    try {
      await onCancel()
    } catch (cancelError) {
      setError(messageFor(cancelError))
    } finally {
      setIsCancelling(false)
    }
  }

  const copyKey = async () => {
    try {
      await navigator.clipboard.writeText(setup.secret)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setShowKey(true)
    }
  }

  const isEnroll = mode === 'enroll'
  const codeForm = <form onSubmit={submit}>
    {error && <div class="form-error" role="alert" key={say(error)}>{say(error)}</div>}
    <label>
      {t('twoStepCodeLabel')}
      <div class="input-group input-group--plain">
        <input
          class="two-step-code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength="6"
          required
          autoFocus={!isEnroll}
          placeholder="123456"
          value={code}
          onInput={(event) => setCode(event.currentTarget.value.replace(/\D/g, '').slice(0, 6))}
        />
      </div>
    </label>
    <button type="submit" class="login-button" disabled={isVerifying || isCancelling || (isEnroll && !setup)}>
      {isVerifying && <span class="btn-spinner" aria-hidden="true" />}
      {isVerifying ? t('checking') : isEnroll ? t('twoStepTurnOn') : t('twoStepConfirm')}
    </button>
  </form>

  return <section class="login-page">
    <div class="login-overlay">
      <div class="login-card two-step-card">
        <AuthBrand />
        <h2 class="auth-title">{isEnroll ? t('twoStepSetupTitle') : t('twoStepTitle')}</h2>
        <p class="auth-tagline">{isEnroll ? t('twoStepSetupText') : t('twoStepText')}</p>

        {isEnroll && <ol class="two-step-steps">
          <li>{t('twoStepInstall')}</li>
          <li>
            {t('twoStepScan')}
            <div class="two-step-qr">
              {setup && <img src={setup.qrCode} alt={t('twoStepQrAlt')} width="180" height="180" />}
              {!setup && !setupError && <span class="btn-spinner" aria-hidden="true" />}
              {setupError && <div class="two-step-qr-error"><p role="alert">{say(setupError)}</p><button type="button" class="back-role" onClick={loadSetup}>{t('tryAgain')}</button></div>}
            </div>
            {setup && <div class="two-step-key">
              {showKey
                ? <code>{setup.secret}</code>
                : <button type="button" class="signup-link" onClick={() => setShowKey(true)}>{t('twoStepShowKey')}</button>}
              {showKey && <button type="button" class="signup-link" onClick={copyKey}>{copied ? t('copied') : t('copyKey')}</button>}
            </div>}
          </li>
          <li>{t('twoStepEnterCode')}</li>
        </ol>}

        {codeForm}

        <p class="two-step-help">{isEnroll ? t('twoStepSetupHelp') : t('twoStepHelp')}</p>
        <nav class="auth-switch" aria-label={t('leave')}>
          <button type="button" onClick={cancel} disabled={isVerifying || isCancelling}>{t('cancelSignOut')}</button>
          <button type="button" class="auth-lang" onClick={() => setLang(lang === 'en' ? 'tl' : 'en')} aria-label={t('langToggleLabel')}><Icon name="globe" size={15} /> {t('langToggle')}</button>
        </nav>
      </div>
    </div>
  </section>
}
