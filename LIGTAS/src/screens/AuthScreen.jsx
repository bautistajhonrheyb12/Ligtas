import { useEffect, useRef, useState } from 'preact/hooks'
import { PhoneInput } from '../components/PhoneInput.jsx'
import { isValidMobile } from '../lib/phone.js'
import { isNetworkError, sendPasswordReset, signInWithGoogle } from '../lib/supabase.js'
import { AuthBrand, Icon, Logo, PasswordChecklist, passwordProblem } from '../lib/ui.jsx'
import { LEGAL_VERSION, privacyUrl, termsUrl } from '../lib/legal.js'
import { EmailCheck } from '../components/EmailCheck.jsx'
import { GOOGLE_CLIENT_ID, loadGoogleButton, makeNonce } from '../lib/googleSignIn.js'
import { isDarkLook } from '../lib/theme.js'
import { BARANGAYS } from '../lib/centers.js'

// Names and descriptions are in lib/i18n.js.
const roles = [
  { id: 'citizen', name: 'roleCitizen', description: 'roleCitizenText' },
  { id: 'rescuer', name: 'roleRescuer', description: 'roleRescuerText' },
  { id: 'admin', name: 'roleAdmin', description: 'roleAdminText' },
]

// One short line under the title: what the citizen gets, or who may sign in
// to a staff account.
const TAGLINES = {
  citizen: { login: 'tagCitizenLogin', signup: 'tagCitizenSignup' },
  rescuer: { login: 'tagRescuer' },
  admin: { login: 'tagAdmin' },
}

// A message to show: { key, vars } from lib/i18n.js (translated when shown, so
// it follows a language switch) or { text } as the server sent it.
const keyed = (key, vars) => ({ key, vars })
// Supabase's sign-in errors in plain words; unknown ones are shown as sent.
function signInMessage(error, mode) {
  if (error?.messageKey) return keyed(error.messageKey, error.messageVars)
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (/email rate limit exceeded|too many requests|rate limit/i.test(message)) {
    if (mode === 'signup') console.warn('Supabase limited sign-up emails. For development, turn off email confirmations in Supabase Authentication settings; for production, set up custom SMTP (SETUP.md).')
    return keyed(mode === 'signup' ? 'errTooManySignups' : 'errTooManyTries')
  }
  if (/invalid login credentials/i.test(message)) return keyed('errWrongPassword')
  if (/email not confirmed/i.test(message)) return keyed('errEmailNotConfirmed')
  if (/already (been )?registered/i.test(message)) return keyed('errAlreadyRegistered')
  // The email sender failed. Supabase answers 500 "Error sending … email",
  // which the client files as a network error; the connection is fine.
  if (/error sending .*email/i.test(message)) return keyed('errEmailSendFailed')
  if (isNetworkError(error)) return keyed('loadErrorNetwork')
  return message ? { text: message } : keyed('errSignInFailed')
}

const GoogleMark = () => <svg class="google-mark" viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
</svg>

// "Continue with Google": Google's own button, drawn by Google on this page,
// so its sign-in window names LIGTAS's address. Until it has loaded, or if it
// cannot load (no signal, blocked), LIGTAS's own button is shown and signs in
// the older way, through the Supabase address.
function GoogleSignIn({ busy, onCredential, onFallback, t, lang }) {
  const holderRef = useRef(null)
  const onCredentialRef = useRef(onCredential)
  onCredentialRef.current = onCredential
  const [status, setStatus] = useState('loading')

  useEffect(() => {
    let isActive = true
    Promise.all([loadGoogleButton(), makeNonce()])
      .then(([google, nonce]) => {
        if (!isActive || !holderRef.current) return
        holderRef.current.replaceChildren()
        google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          nonce: nonce.hashed,
          callback: (response) => onCredentialRef.current(response.credential, nonce.raw),
          context: 'signin',
          ux_mode: 'popup',
          itp_support: true,
        })
        const width = Math.round(holderRef.current.getBoundingClientRect().width)
        google.accounts.id.renderButton(holderRef.current, {
          type: 'standard',
          // Google's own dark button in the dark look.
          theme: isDarkLook() ? 'filled_black' : 'outline',
          size: 'large',
          text: 'continue_with',
          shape: 'rectangular',
          logo_alignment: 'center',
          locale: lang === 'tl' ? 'fil' : 'en',
          width: Math.max(200, Math.min(400, width)),
        })
        setStatus('ready')
      })
      .catch(() => { if (isActive) setStatus('fallback') })
    return () => { isActive = false }
  }, [lang])

  return <div class={`google-signin is-${status}${busy ? ' is-busy' : ''}`}>
    <div class="google-signin-button" ref={holderRef} />
    {status !== 'ready' && <button type="button" class="google-button" onClick={onFallback} disabled={status === 'loading' || busy}>
      {busy ? <span class="btn-spinner" aria-hidden="true" /> : <GoogleMark />}
      {busy ? t('openingGoogle') : t('continueGoogle')}
    </button>}
    {busy && status === 'ready' && <p class="google-signin-status" role="status"><span class="btn-spinner" aria-hidden="true" /> {t('signingInGoogle')}</p>}
  </div>
}

function RoleIcon({ type }) {
  return <span class="role-icon-placeholder"><img src={`/roles/${type}.png`} alt="" onError={(event) => { event.currentTarget.style.display = 'none' }} /></span>
}

export function AuthScreen({
  // The staff sign-in (#staff, or a phone staff have used): choose Citizen,
  // Rescuer or Admin. Otherwise only the citizen sign-in is offered.
  staff = false,
  role,
  mode,
  onChooseRole,
  onBack,
  onClose,
  onModeChange,
  onLogin,
  onGoogleCredential,
  authMessage,
  expiredLink = false,
  lang,
  setLang,
  t,
}) {
  // "Check your email" in place of the form: { email, reason: 'sent' |
  // 'unconfirmed' | 'expired' } (components/EmailCheck.jsx).
  const [verify, setVerify] = useState(() => (expiredLink ? { email: '', reason: 'expired' } : null))
  const emailInputRef = useRef(null)
  const leaveVerify = (nextMode) => {
    setVerify(null)
    setError(null)
    setNotice(null)
    onModeChange(nextMode)
    if (nextMode === 'signup') setTimeout(() => emailInputRef.current?.focus(), 0)
  }
  // Another sign-in screen (also through the browser's Back and Forward
  // buttons) leaves "Check your email" and the last screen's message behind.
  const shownRef = useRef({ role, mode })
  useEffect(() => {
    if (shownRef.current.role === role && shownRef.current.mode === mode) return
    shownRef.current = { role, mode }
    setVerify(null)
    setError(null)
    setNotice(null)
  }, [role, mode])
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [barangay, setBarangay] = useState('')
  const [phone, setPhone] = useState('')
  const [agreedToTerms, setAgreedToTerms] = useState(false)
  const [isSendingReset, setIsSendingReset] = useState(false)
  const [isOpeningGoogle, setIsOpeningGoogle] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  // The message sits above the form; on the long sign-up form the button is far
  // below it, so a new message is brought into view. Sent from the keyboard,
  // the field keeps focus and the phone keeps that field in view (below the
  // message), so the keyboard is closed first.
  const errorRef = useRef(null)
  useEffect(() => {
    if (!error || !errorRef.current) return
    if (mode === 'signup' && document.activeElement?.matches?.('input, textarea')) document.activeElement.blur()
    const box = errorRef.current.getBoundingClientRect()
    if (box.top >= 0 && box.bottom <= window.innerHeight) return
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    errorRef.current.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' })
  }, [error])
  const say = (message) => !message ? '' : typeof message === 'string' ? message : message.key ? t(message.key, message.vars) : message.text
  // A message shown in one language is cleared when the language changes.
  useEffect(() => { setError(null); setNotice(null) }, [lang])
  const languageButton = <button type="button" class="auth-lang" onClick={() => setLang(lang === 'en' ? 'tl' : 'en')} aria-label={t('langToggleLabel')}><Icon name="globe" size={15} /> {t('langToggle')}</button>
  const [isSubmitting, setIsSubmitting] = useState(false)

  // The choice is shown on the staff sign-in only; Citizen stays on it for a
  // phone shared with a resident.
  const visibleRoles = roles
  const selectedRole = roles.find((item) => item.id === role && (staff || item.id === 'citizen'))

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError(null)
    setNotice(null)

    if (!email || !password) {
      setError(keyed('errFillAll'))
      return
    }

    if (mode === 'signup' && password !== confirmPassword) {
      setError(keyed('errPasswordsDiffer'))
      return
    }

    if (mode === 'signup' && passwordProblem(password, lang)) {
      setError({ text: passwordProblem(password, lang) })
      return
    }

    if (mode === 'signup' && displayName.trim().length < 2) {
      setError(keyed('errEnterName'))
      return
    }

    if (mode === 'signup' && phone && !isValidMobile(phone)) {
      setError(keyed('phoneFormatHint'))
      return
    }

    if (mode === 'signup' && !agreedToTerms) {
      setError(keyed('errAgreeTerms'))
      return
    }

    setIsSubmitting(true)
    try {
      const result = await onLogin(role, email.trim(), password, mode, {
        displayName: displayName.trim(),
        barangay: barangay.trim(),
        phone,
        termsVersion: LEGAL_VERSION,
      })
      if (result?.confirmationRequired) {
        setVerify({ email: email.trim(), reason: 'sent' })
      }
    } catch (submitError) {
      // Signed up but never opened the link: the same screen, resend ready.
      if (/email not confirmed/i.test(submitError?.message ?? '') || submitError?.code === 'email_not_confirmed') {
        setVerify({ email: email.trim(), reason: 'unconfirmed' })
        return
      }
      setError(signInMessage(submitError, mode))
    } finally {
      setIsSubmitting(false)
    }
  }

  const resetPassword = async () => {
    setError(null)
    setNotice(null)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError(keyed('errResetNeedsEmail'))
      return
    }
    setIsSendingReset(true)
    try {
      await sendPasswordReset(email.trim())
      setNotice(keyed('resetLinkSent'))
    } catch (resetError) {
      setError(signInMessage(resetError, 'login'))
    } finally {
      setIsSendingReset(false)
    }
  }

  // Google's button handed over its signed token: finish signing in here.
  const finishGoogleSignIn = async (token, nonce) => {
    setError(null)
    setNotice(null)
    setIsOpeningGoogle(true)
    try {
      await onGoogleCredential(token, nonce)
    } catch (googleError) {
      setError(signInMessage(googleError, 'login'))
    } finally {
      setIsOpeningGoogle(false)
    }
  }

  // The older way (when Google's button cannot load): leaves the page for
  // Google; the app finishes signing in when it comes back.
  const continueWithGoogle = async () => {
    setError(null)
    setNotice(null)
    setIsOpeningGoogle(true)
    try {
      await signInWithGoogle()
    } catch (googleError) {
      setError(signInMessage(googleError, 'login'))
      setIsOpeningGoogle(false)
    }
  }

  if (!selectedRole) {
    return (
      <section class="auth-screen">

        <div class="auth-top">
          <button class="back-button" onClick={onClose}>
            ← {t('back')}
          </button>
          {languageButton}
        </div>

        <div class="auth-intro">

          <Logo />

          <h2>LIGTAS</h2>

          <p>
            {t('chooseAccess')}
          </p>

        </div>

        {authMessage && <div class="form-error" role="alert">{say(authMessage)}</div>}

        <div class={`role-list role-list--${visibleRoles.length}`}>

          {visibleRoles.map(item => (

            <button
              key={item.id}
              class={`role-card role-card--${item.id}`}
              onClick={() => onChooseRole(item.id)}
            >

              <div class="role-image-placeholder">
                <RoleIcon type={item.id} />
              </div>

              <div class="role-card-copy">

                <b>{t(item.name)}</b>

                <small>{t(item.description)}</small>

              </div>

              <span class="role-card-cta"><span>{t('continue')}</span><Icon name="arrow" size={18} /></span>

            </button>

          ))}

        </div>

        <p class="auth-legal">
          <a href={termsUrl} target="_blank" rel="noopener">{t('navTerms')}</a>
          <a href={privacyUrl} target="_blank" rel="noopener">{t('navPrivacy')}</a>
        </p>

      </section>
    )
  }

  return (

<section class="login-page">

<div class="login-overlay">

<div class={`login-card login-card--${selectedRole.id}`}>

<AuthBrand />
{verify ? <EmailCheck
  key={`${verify.reason}-${verify.email}`}
  t={t}
  email={verify.email}
  reason={verify.reason}
  onDifferentEmail={() => leaveVerify('signup')}
  onSignIn={() => leaveVerify('login')}
/> : <>
<h2 class="auth-title">{mode === 'signup' ? t('createAccountTitle') : t('signInAs', { role: t(selectedRole.name) })}</h2>
<p class={`auth-tagline${selectedRole.id !== 'citizen' ? ' is-restricted' : ''}`}>
  {selectedRole.id !== 'citizen' && <Icon name="shield" size={15} />}
  {t(TAGLINES[selectedRole.id][mode] ?? TAGLINES[selectedRole.id].login)}
</p>

<form onSubmit={handleSubmit}>

{error && <div class="form-error" role="alert" key={say(error)} ref={errorRef}>{say(error)}</div>}
{authMessage && <div class="form-error" role="alert" key={say(authMessage)}>{say(authMessage)}</div>}
{notice && <div class="form-notice" role="status">{say(notice)}</div>}

{mode === 'signup' && <div class="signup-details field-reveal">
  <label>
    {t('fullName')}
    <div class="input-group input-group--plain">
      <input type="text" name="name" autoComplete="name" required minLength="2" maxLength="80" placeholder={t('fullNameExample')} value={displayName} onInput={(e) => setDisplayName(e.currentTarget.value)} />
    </div>
  </label>
  <div class="signup-row">
    <label>
      {t('barangayLabel')}
      <div class="input-group input-group--plain">
        <select name="barangay" autoComplete="address-level3" value={barangay} onChange={(e) => setBarangay(e.currentTarget.value)}>
          <option value="">{lang === 'tl' ? 'Pumili ng barangay' : 'Choose a barangay'}</option>
          {BARANGAYS.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
    </label>
    <label>
      {t('mobileLabel')}
      <PhoneInput class="input-group phone-field" name="phone" title={t('phoneFormatHint')} value={phone} onChange={setPhone} />
    </label>
  </div>
  <p class="signup-help">{t('signupHelp')}</p>
</div>}

<label>

{t('emailLabel')}

<div class="input-group">

<div class="input-icon">

<img
    src="/icons/email.png" width="32" height="32"
    alt=""
/>

</div>

<input
ref={emailInputRef}
type="email"
name="email"
autoComplete={mode === 'signup' ? 'email' : 'username'}
required
placeholder={t('emailPlaceholder')}
value={email}
onInput={(e) => setEmail(e.currentTarget.value)}
/>

</div>

</label>

<label>

{t('passwordLabel')}

<div class="input-group">

<div class="input-icon">

<img
    src="/icons/lock.svg" width="26" height="26"
    alt=""
/>

</div>
<input
type={showPassword ? "text" : "password"}
name="password"
autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
required
placeholder={t('passwordPlaceholder')}
value={password}
onInput={(e) => setPassword(e.currentTarget.value)}
/>

<button
type="button"
class={`eye-button ${showPassword ? 'is-visible' : ''}`}
aria-label={showPassword ? t('hidePassword') : t('showPassword')}
aria-pressed={showPassword}
onClick={(e) => {
  e.preventDefault()
  setShowPassword(!showPassword)
}}
>

<img
    src={showPassword ? '/icons/eye.png' : '/icons/eye-off.png'} width="48" height="48"
    alt=""
/>

</button>

</div>

</label>

{mode === 'signup' && <PasswordChecklist password={password} lang={lang} />}

{mode === 'signup' && (
<label class="field-reveal">

{t('confirmPasswordLabel')}

<div class="input-group">

<div class="input-icon">

<img
    src="/icons/lock.svg" width="26" height="26"
    alt=""
/>

</div>
<input
type={showConfirmPassword ? "text" : "password"}
name="confirm-password"
autoComplete="new-password"
required
placeholder={t('confirmPasswordPlaceholder')}
value={confirmPassword}
onInput={(e) => setConfirmPassword(e.currentTarget.value)}
/>

<button
  type="button"
  class={`eye-button ${showConfirmPassword ? 'is-visible' : ''}`}
  aria-label={showConfirmPassword ? t('hideConfirmPassword') : t('showConfirmPassword')}
  aria-pressed={showConfirmPassword}
  onClick={(e) => {
    e.preventDefault()
    setShowConfirmPassword(!showConfirmPassword)
  }}
>
  <img
    src={showConfirmPassword ? '/icons/eye.png' : '/icons/eye-off.png'} width="48" height="48"
    alt=""
  />
</button>

</div>

</label>
)}

{mode === 'signup' && <label class="terms-check field-reveal">
  <input type="checkbox" name="terms" checked={agreedToTerms} onChange={(e) => setAgreedToTerms(e.currentTarget.checked)} />
  <span>{t('agreePre')}<a href={termsUrl} target="_blank" rel="noopener">{t('navTerms')}</a>{t('agreeAnd')}<a href={privacyUrl} target="_blank" rel="noopener">{t('navPrivacy')}</a>{t('agreePost')}</span>
</label>}

{mode === 'login' && <button type="button" class="forgot-password" onClick={resetPassword} disabled={isSendingReset}>

{isSendingReset ? t('sendingResetLink') : t('forgotPassword')}

</button>}

<button
type="submit"
class="login-button"
disabled={isSubmitting}
>

{isSubmitting && <span class="btn-spinner" aria-hidden="true" />}
{isSubmitting ? t('pleaseWait') : mode === 'signup' ? t('createAccount') : t('logIn')}

</button>

</form>

{selectedRole.id === "citizen" && (

<>

<div class="login-divider">

<span></span>

{t('orDivider')}

<span></span>

</div>

<GoogleSignIn busy={isOpeningGoogle} onCredential={finishGoogleSignIn} onFallback={continueWithGoogle} t={t} lang={lang} />

<p class="signup-text">

{mode === 'signup' ? t('haveAccount') : t('noAccount')}

<button
type="button"
class="signup-link"
onClick={() => { setError(null); setNotice(null); onModeChange(mode === 'signup' ? 'login' : 'signup') }}
>

{mode === 'signup' ? t('logIn') : t('signUp')}

</button>

</p>

</>

)}
</>}

<nav class="auth-switch" aria-label={t('leaveSignIn')}>
  <div class="auth-switch-boxes">
    {/* Only staff have another role to go back to. */}
    {staff && <button type="button" onClick={() => { setVerify(null); onBack() }}><Icon name="back" size={15} /> {t('changeRole')}</button>}
    <button type="button" onClick={onClose}>{t('backToHome')}</button>
  </div>
  {languageButton}
</nav>

{/* Sign-up links them in the agreement box above. */}
{mode === 'login' && <p class="auth-legal">
  <a href={termsUrl} target="_blank" rel="noopener">{t('navTerms')}</a>
  <a href={privacyUrl} target="_blank" rel="noopener">{t('navPrivacy')}</a>
</p>}

</div>

</div>

</section>

  )

}
