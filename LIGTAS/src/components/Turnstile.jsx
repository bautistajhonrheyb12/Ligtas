import { useEffect, useRef } from 'preact/hooks'

// Cloudflare Turnstile, the bot check on an SOS sent without an account. It
// usually passes without the person doing anything. Its script loads only when
// a guest opens the SOS form. The site key comes from VITE_TURNSTILE_SITE_KEY;
// without one there is no check (the SOS is then marked as not checked).
//
// onToken(token) when Cloudflare has an answer; onTrouble() when the check
// cannot run (blocked, offline, expired). Neither ever stops the SOS.
export const turnstileSiteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY || ''

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
let loading = null
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (loading) return loading
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT
    script.async = true
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('Turnstile did not start')))
    script.onerror = () => { loading = null; reject(new Error('Turnstile could not load')) }
    document.head.append(script)
  })
  return loading
}

export function Turnstile({ lang = 'en', onToken, onTrouble, onExpired }) {
  const boxRef = useRef(null)
  const onTokenRef = useRef(onToken)
  const onTroubleRef = useRef(onTrouble)
  const onExpiredRef = useRef(onExpired)
  onTokenRef.current = onToken
  onTroubleRef.current = onTrouble
  onExpiredRef.current = onExpired

  useEffect(() => {
    if (!turnstileSiteKey) return undefined
    let widgetId = null
    let alive = true
    loadTurnstile()
      .then((turnstile) => {
        if (!alive || !boxRef.current) return
        widgetId = turnstile.render(boxRef.current, {
          sitekey: turnstileSiteKey,
          action: 'guest-sos',
          appearance: 'interaction-only',
          size: 'flexible',
          theme: ({ dark: 'dark', light: 'light' })[document.documentElement.dataset.theme] ?? 'auto',
          language: lang === 'tl' ? 'tl' : 'en',
          callback: (token) => onTokenRef.current?.(token),
          'error-callback': () => { onTroubleRef.current?.(); return true },
          'expired-callback': () => {
            if (onExpiredRef.current) onExpiredRef.current()
            else onTroubleRef.current?.()
            if (widgetId !== null) {
              try { window.turnstile?.reset(widgetId) } catch { /* ignore */ }
            }
          },
          'unsupported-callback': () => onTroubleRef.current?.(),
        })
      })
      .catch(() => onTroubleRef.current?.())
    return () => {
      alive = false
      if (widgetId !== null) {
        try { window.turnstile?.remove(widgetId) } catch { /* already gone */ }
      }
    }
  }, [])

  if (!turnstileSiteKey) return null
  return <div class="turnstile-box" ref={boxRef} />
}
