import { useEffect, useRef, useState } from 'preact/hooks'
import { Icon, useOnlineStatus } from '../lib/ui.jsx'
import { translate } from '../lib/i18n.js'
import { rescueHotline } from '../lib/hotlines.js'
import { useRequestHealth } from './States.jsx'

// The connection notice, rendered once next to the app (main.jsx):
//   * offline (the phone has no connection) or serverDown (online, but the
//     LIGTAS server is not answering): a notice at the top that says what still
//     works and gives the rescue number, which folds into a small chip by
//     itself after a few seconds (or with Hide) so it never sits over the map;
//   * unstable (requests failing or very slow): the chip only;
//   * a short "Back online" when the connection returns.
// Tapping the chip opens the notice again. A screen with its own indicator in
// the header (ConnectionChip) hides the floating chip while it is on screen.
// The app says who is looking (setOfflineAudience) so the notice can say what
// still works for them; the language follows <html lang>, which every
// screen's useLanguage() keeps up to date.

let audience = 'public'
const listeners = new Set()

// 'citizen', 'rescuer', 'admin' or 'public' (not signed in).
export function setOfflineAudience(value) {
  if (value === audience) return
  audience = value
  listeners.forEach((listener) => listener(value))
}

function useAudience() {
  const [value, setValue] = useState(audience)
  useEffect(() => {
    listeners.add(setValue)
    return () => listeners.delete(setValue)
  }, [])
  return value
}

// Header chips on screen, and requests to open the notice from one.
let headerChips = 0
const chipListeners = new Set()
const openListeners = new Set()
const announceChips = () => chipListeners.forEach((listener) => listener(headerChips))

function useHeaderChips() {
  const [count, setCount] = useState(headerChips)
  useEffect(() => {
    chipListeners.add(setCount)
    setCount(headerChips)
    return () => chipListeners.delete(setCount)
  }, [])
  return count
}

export function showConnectionDetails() {
  openListeners.forEach((listener) => listener())
}

const pageLanguage = () => (document.documentElement.lang === 'fil' ? 'tl' : 'en')

function usePageLanguage() {
  const [lang, setLang] = useState(pageLanguage)
  useEffect(() => {
    const observer = new MutationObserver(() => setLang(pageLanguage()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
    // The app may have set the language before this started watching.
    setLang(pageLanguage())
    return () => observer.disconnect()
  }, [])
  return lang
}

// What is wrong with the connection, if anything: 'offline', 'serverDown',
// 'unstable' or null.
export function useConnectionProblem() {
  const isOnline = useOnlineStatus()
  const requests = useRequestHealth()
  if (!isOnline) return 'offline'
  if (requests === 'down') return 'serverDown'
  if (requests === 'unstable') return 'unstable'
  return null
}

const DETAIL = {
  offline: { citizen: 'offlineNoticeCitizen', rescuer: 'offlineNoticeRescuer', admin: 'offlineNoticeAdmin', public: 'offlineNoticePublic' },
  serverDown: { citizen: 'serverNoticeCitizen', rescuer: 'serverNoticeRescuer', admin: 'serverNoticeAdmin', public: 'serverNoticePublic' },
  unstable: { citizen: 'weakNoticeCitizen', rescuer: 'weakNoticeStaff', admin: 'weakNoticeStaff', public: 'weakNoticePublic' },
}
const TITLE = { offline: 'offlineNoticeTitle', serverDown: 'serverNoticeTitle', unstable: 'weakNoticeTitle' }
const CHIP = { offline: 'offlineNoticeChip', serverDown: 'serverNoticeChip', unstable: 'weakNoticeChip' }
const SHOW = { offline: 'offlineNoticeShow', serverDown: 'serverNoticeShow', unstable: 'weakNoticeShow' }
const ICON = { offline: 'wifiOff', serverDown: 'alert', unstable: 'wifiOff' }
// Below the screen's header, so the notice never sits over its buttons
// (profile, language, full screen): the top of the screen when no header is in
// view. Measured while something is shown, and again on resize and scroll.
const HEADERS = '.ops-header, .rx-header, .topbar, .app-gate-bar'
function useHeaderClearance(isShown) {
  const [top, setTop] = useState(null)
  useEffect(() => {
    if (!isShown) return undefined
    const measure = () => {
      const header = [...document.querySelectorAll(HEADERS)].find((element) => {
        const box = element.getBoundingClientRect()
        return box.height > 0 && box.top < 40 && box.bottom > 0 && box.bottom < window.innerHeight * 0.4
      })
      setTop(header ? Math.ceil(header.getBoundingClientRect().bottom) + 8 : null)
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, { passive: true, capture: true })
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, { capture: true })
    }
  }, [isShown])
  return top == null ? undefined : { '--offline-notice-top': `${top}px` }
}

const BACK_ONLINE_MS = 4000
// Long enough to read; then the notice steps aside as a chip.
export const AUTO_FOLD_MS = 10000

export function OfflineNotice() {
  const problem = useConnectionProblem()
  const who = useAudience()
  const lang = usePageLanguage()
  const chipsInHeader = useHeaderChips()
  const t = (key, vars) => translate(lang, key, vars)
  // Folded into a small chip; opens again on the next drop (or from the chip).
  const [folded, setFolded] = useState(true)
  const [backOnline, setBackOnline] = useState(false)
  const previous = useRef(null)
  const boxRef = useRef(null)
  const placement = useHeaderClearance(Boolean(problem) || backOnline)

  useEffect(() => {
    const before = previous.current
    previous.current = problem
    if (problem === 'offline' || problem === 'serverDown') {
      setBackOnline(false)
      // A new problem opens the notice; it folds by itself.
      if (before !== problem) setFolded(false)
      return undefined
    }
    if (problem === 'unstable') {
      setFolded(true)
      setBackOnline(false)
      return undefined
    }
    if (before !== 'offline' && before !== 'serverDown') return undefined
    setBackOnline(true)
    const timer = setTimeout(() => setBackOnline(false), BACK_ONLINE_MS)
    return () => clearTimeout(timer)
  }, [problem])

  useEffect(() => {
    if (folded || !problem) return undefined
    const timer = setTimeout(() => setFolded(true), AUTO_FOLD_MS)
    return () => clearTimeout(timer)
  }, [folded, problem])

  useEffect(() => {
    const open = () => setFolded(false)
    openListeners.add(open)
    return () => openListeners.delete(open)
  }, [])

  // Toasts move down below the notice instead of covering it.
  useEffect(() => {
    const root = document.documentElement
    const box = boxRef.current
    if (!box) {
      root.style.removeProperty('--offline-notice-space')
      return undefined
    }
    // The toasts' own top is 14 px: start them 8 px below the notice's bottom
    // (its place in the layout, not mid-way through its slide-in animation).
    const update = () => root.style.setProperty('--offline-notice-space', `${Math.max(0, box.offsetTop + box.offsetHeight - 6)}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(box)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--offline-notice-space')
    }
  }, [problem, backOnline, folded, who, chipsInHeader])

  if (!problem) {
    if (!backOnline) return null
    // Admin pages already show connection status beside the page title.
    if (who === 'admin') return <span class="sr-only" role="status">{t('offlineNoticeBack')}</span>
    return <div ref={boxRef} class="offline-notice is-back" role="status" style={placement}>
      <Icon name="check" size={16} /> <strong>{t('offlineNoticeBack')}</strong>
    </div>
  }

  if (folded) {
    // The screen's header shows the chip instead.
    if (chipsInHeader > 0) return null
    return <button ref={boxRef} type="button" class={`offline-notice is-folded is-${problem}`} style={placement} onClick={() => setFolded(false)} aria-label={t(SHOW[problem])} aria-expanded="false">
      <Icon name={ICON[problem]} size={15} /> <strong>{t(CHIP[problem])}</strong>
    </button>
  }

  const showCall = who === 'citizen' || who === 'public'
  return <div ref={boxRef} class={`offline-notice is-${problem}`} role="alert" style={placement}>
    <span class="offline-notice-icon" aria-hidden="true"><Icon name={ICON[problem]} size={20} /></span>
    <div class="offline-notice-text">
      <strong>{t(TITLE[problem])}</strong>
      <p>{t(DETAIL[problem][who] ?? DETAIL[problem].public)}</p>
      {showCall && <a class="offline-notice-call" href={`tel:${rescueHotline.number}`}><Icon name="phone" size={15} /> {t('offlineNoticeCall')}</a>}
    </div>
    <button type="button" class="offline-notice-hide" onClick={() => setFolded(true)} aria-expanded="true">{t('offlineNoticeHide')}</button>
  </div>
}

// The connection in a screen's header: nothing while all is well, a small
// chip while offline, the server is not answering, the connection is weak or
// live updates are reconnecting. Tapping it opens the notice with details.
// text: the screen's t(); state: from useConnectionState().
export function ConnectionChip({ state, text }) {
  useEffect(() => {
    headerChips += 1
    announceChips()
    return () => {
      headerChips -= 1
      announceChips()
    }
  }, [])
  const shown = { offline: 'offlineNoticeChip', serverDown: 'serverNoticeChip', unstable: 'weakNoticeChip', reconnecting: 'connReconnectingShort' }[state]
  if (!shown) return null
  if (state === 'reconnecting') {
    return <span class="conn-chip is-reconnecting" role="status"><span class="conn-chip-dot" aria-hidden="true" /><span>{text(shown)}</span></span>
  }
  return <button type="button" class={`conn-chip is-${state}`} onClick={showConnectionDetails} aria-label={text(SHOW[state])}>
    <Icon name={ICON[state]} size={14} />
    <span>{text(shown)}</span>
  </button>
}
