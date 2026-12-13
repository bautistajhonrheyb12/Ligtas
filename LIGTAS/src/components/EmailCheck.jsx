import { useEffect, useRef, useState } from 'preact/hooks'
import { isNetworkError, resendSignupEmail } from '../lib/supabase.js'
import { rescueHotline } from '../lib/hotlines.js'
import { Icon } from '../lib/ui.jsx'

// "Check your email": shown after sign-up (Confirm email is on in Supabase, so
// there is no session until the link is opened), when a sign-in is refused
// because the address is not confirmed yet, and when a confirmation link
// comes back expired or already used (reason 'expired', with an email box).
// Resend waits 60 s after each email, also across a reload (per address, on
// this phone only). The rescue hotline stays one tap away: an account that is
// not confirmed yet must never stand between someone and help.

const WAIT_MS = 60 * 1000
const WAIT_KEY = 'ligtas-confirm-resend'
const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
const isRateLimit = (error) => error?.status === 429 || /rate limit|security purposes|too many/i.test(error?.message ?? '')

export function clearConfirmResendWaits() {
  try {
    localStorage.removeItem(WAIT_KEY)
  } catch {
    // Ignore storage removal errors.
  }
}

function readWaits() {
  try {
    return JSON.parse(localStorage.getItem(WAIT_KEY)) ?? {}
  } catch {
    return {}
  }
}

function lastSentAt(email) {
  return email ? readWaits()[email.trim().toLowerCase()] ?? 0 : 0
}

function rememberSent(email, at) {
  try {
    const waits = { ...readWaits(), [email.trim().toLowerCase()]: at }
    const newest = Object.entries(waits).sort((a, b) => b[1] - a[1]).slice(0, 10)
    localStorage.setItem(WAIT_KEY, JSON.stringify(Object.fromEntries(newest)))
  } catch {
    // The wait then lasts only while this screen is open.
  }
}

export function EmailCheck({ t, email: givenEmail = '', reason = 'sent', onDifferentEmail, onSignIn }) {
  const expired = reason === 'expired'
  const [email, setEmail] = useState(givenEmail)
  // When the last email to this address went out: sign-up has just sent one.
  const [sentAt, setSentAt] = useState(() => {
    const justSent = reason === 'sent' && givenEmail ? Date.now() : 0
    if (justSent) rememberSent(givenEmail, justSent)
    return Math.max(justSent, lastSentAt(givenEmail))
  })
  const [now, setNow] = useState(() => Date.now())
  const [sending, setSending] = useState(false)
  const [status, setStatus] = useState(null)
  const waitLeft = Math.max(0, Math.ceil((sentAt + WAIT_MS - now) / 1000))

  useEffect(() => {
    if (!waitLeft) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [waitLeft > 0, sentAt])

  // The heading takes focus so a screen reader reads the new screen out.
  const headingRef = useRef(null)
  useEffect(() => { headingRef.current?.focus({ preventScroll: true }) }, [reason])

  const startWait = () => {
    const at = Date.now()
    rememberSent(email, at)
    setSentAt(at)
    setNow(at)
  }

  const resend = async () => {
    const address = email.trim()
    if (!isEmail(address)) {
      setStatus({ key: 'verifyNeedsEmail', isError: true })
      return
    }
    setSending(true)
    setStatus(null)
    try {
      await resendSignupEmail(address)
      startWait()
      setStatus({ key: expired ? 'verifyNewLinkSent' : 'verifySentAgain', vars: { email: address } })
    } catch (error) {
      if (isRateLimit(error)) {
        startWait()
        setStatus({ key: 'verifyWait', isError: true })
      } else {
        // A failed email sender comes back as a 500, which the client files as
        // a network error; only a real network error says "check your connection".
        const senderFailed = /error sending .*email/i.test(error?.message ?? '')
        setStatus(isNetworkError(error) && !senderFailed ? { key: 'loadErrorNetwork', isError: true } : { key: 'verifyResendFailed', isError: true })
      }
    } finally {
      setSending(false)
    }
  }

  return <div class="email-check">
    <span class="email-check-icon" aria-hidden="true"><Icon name="mail" size={28} /></span>
    <h2 ref={headingRef} tabIndex="-1">{t(expired ? 'verifyExpiredTitle' : 'verifyTitle')}</h2>
    {expired
      ? <p>{t('verifyExpiredText')}</p>
      : <p>{t(reason === 'unconfirmed' ? 'verifyUnconfirmedLead' : 'verifySentLead')} <strong class="email-check-address">{email}</strong></p>}
    {!expired && <p>{t('verifyNext')}</p>}
    <p class="email-check-tip"><Icon name="info" size={15} /><span>{t('verifySpamTip')}</span></p>
    {expired && <label class="email-check-field">
      {t('emailLabel')}
      <div class="input-group input-group--plain">
        <input type="email" name="confirm-email" autoComplete="email" required placeholder={t('emailPlaceholder')} value={email} onInput={(event) => { setEmail(event.currentTarget.value); setStatus(null) }} />
      </div>
    </label>}
    <button type="button" class="login-button email-check-resend" disabled={sending || waitLeft > 0} onClick={resend}>
      {sending && <span class="btn-spinner" aria-hidden="true" />}
      {waitLeft > 0 ? t('verifyResendIn', { s: waitLeft }) : t(expired ? 'verifySendNewLink' : 'verifyResend')}
    </button>
    <p class={`email-check-status${status?.isError ? ' is-error' : ''}`} role="status">{status ? t(status.key, status.vars) : ''}</p>
    <div class="email-check-links">
      {!expired && <button type="button" class="email-check-different" onClick={onDifferentEmail}>{t('verifyDifferentEmail')}</button>}
      <button type="button" class="email-check-signin" onClick={onSignIn}>{t(expired ? 'verifyAlreadyConfirmed' : 'verifyBackToSignIn')}</button>
    </div>
    <a class="email-check-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={16} /> {t('verifyEmergency')}</a>
  </div>
}
