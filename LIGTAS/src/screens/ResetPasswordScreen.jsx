import { useState } from 'preact/hooks'
import { isNetworkError, signOutOtherDevices, updatePassword } from '../lib/supabase.js'
import { AuthBrand, Icon, PasswordChecklist, passwordProblem } from '../lib/ui.jsx'

// Shown after someone opens the password reset link from their email.
export function ResetPasswordScreen({ onDone, onCancel, lang, setLang, t }) {
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  // { key } from lib/i18n.js, or { text } as the server sent it.
  const [error, setError] = useState(null)
  const [isSaving, setIsSaving] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [isSaved, setIsSaved] = useState(false)
  const [revokeWarning, setRevokeWarning] = useState('')
  const say = (message) => !message ? '' : message.key ? t(message.key) : message.text

  const submit = async (event) => {
    event.preventDefault()
    if (isSaving || isCancelling) return
    setError(null)
    setRevokeWarning('')
    if (passwordProblem(password, lang)) {
      setError({ text: passwordProblem(password, lang) })
      return
    }
    if (password !== confirmPassword) {
      setError({ key: 'errPasswordsDiffer' })
      return
    }
    setIsSaving(true)
    try {
      await updatePassword(password)
      try {
        await signOutOtherDevices()
      } catch (revokeError) {
        setRevokeWarning(revokeError.message)
      }
      setIsSaved(true)
    } catch (saveError) {
      setError(isNetworkError(saveError) ? { key: 'loadErrorNetwork' } : { text: saveError.message })
    } finally {
      setIsSaving(false)
    }
  }

  const cancel = async () => {
    setIsCancelling(true)
    setError(null)
    try {
      await onCancel()
    } catch (cancelError) {
      setError({ text: cancelError.message })
    } finally {
      setIsCancelling(false)
    }
  }

  return <section class="login-page">
    <div class="login-overlay">
      <div class="login-card">
        <AuthBrand />
        <h2 class="auth-title">{isSaved ? t('passwordChangedTitle') : t('newPasswordTitle')}</h2>
        <p class="auth-tagline">{isSaved ? t('passwordSavedText') : t('newPasswordText')}</p>

        {isSaved
          ? <>
            {revokeWarning && <p class="form-error" role="status">{revokeWarning}</p>}
            <button type="button" class="login-button" onClick={onDone}>{t('continue')} →</button>
          </>
          : <form onSubmit={submit}>
            {error && <div class="form-error" role="alert" key={say(error)}>{say(error)}</div>}
            <label>
              {t('newPasswordLabel')}
              <div class="input-group">
                <div class="input-icon"><img src="/icons/lock.svg" width="26" height="26" alt="" /></div>
                <input type={showPassword ? 'text' : 'password'} name="new-password" autoComplete="new-password" required minLength="8" maxLength="72" placeholder={t('newPasswordPlaceholder')} value={password} onInput={(event) => setPassword(event.currentTarget.value)} />
                <button type="button" class={`eye-button ${showPassword ? 'is-visible' : ''}`} aria-label={showPassword ? t('hidePassword') : t('showPassword')} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>
                  <img src={showPassword ? '/icons/eye.png' : '/icons/eye-off.png'} width="48" height="48" alt="" />
                </button>
              </div>
            </label>
            <PasswordChecklist password={password} lang={lang} />
            <label>
              {t('confirmPasswordLabel')}
              <div class="input-group">
                <div class="input-icon"><img src="/icons/lock.svg" width="26" height="26" alt="" /></div>
                <input type={showPassword ? 'text' : 'password'} name="confirm-password" autoComplete="new-password" required placeholder={t('typeAgain')} value={confirmPassword} onInput={(event) => setConfirmPassword(event.currentTarget.value)} />
              </div>
            </label>
            <button type="submit" class="login-button" disabled={isSaving || isCancelling}>
              {isSaving && <span class="btn-spinner" aria-hidden="true" />}
              {isSaving ? t('saving') : t('saveNewPassword')}
            </button>
          </form>}

        <nav class="auth-switch" aria-label={t('leave')}>
          {!isSaved && <button type="button" onClick={cancel} disabled={isSaving || isCancelling}>{t('cancelSignOut')}</button>}
          <button type="button" class="auth-lang" onClick={() => setLang(lang === 'en' ? 'tl' : 'en')} aria-label={t('langToggleLabel')}><Icon name="globe" size={15} /> {t('langToggle')}</button>
        </nav>
      </div>
    </div>
  </section>
}
