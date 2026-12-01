import { useEffect, useRef, useState } from 'preact/hooks'
import { Icon, useOnlineStatus } from '../lib/ui.jsx'
import { isNetworkError, onRealtimeHealth, realtimeHealth } from '../lib/supabase.js'

// The shared connection, empty and error states, so every screen shows them
// the same way (loading uses LoadingCards in lib/ui.jsx, offline uses
// OfflineBanner). Text comes from lib/i18n.js through `text`: the screen's `t`
// from useLanguage().

// 'offline', 'connecting' (live updates not started yet), 'reconnecting'
// (they stopped for more than a few seconds) or 'live'.
export function useConnectionState() {
  const isOnline = useOnlineStatus()
  const [health, setHealth] = useState(realtimeHealth)
  const [wasLive, setWasLive] = useState(() => realtimeHealth() === 'live')
  const [dropped, setDropped] = useState(false)
  useEffect(() => onRealtimeHealth(setHealth), [])
  useEffect(() => {
    if (health === 'live') {
      setWasLive(true)
      setDropped(false)
      return undefined
    }
    // A short blip, such as a phone switching networks, is not worth a warning.
    const timer = setTimeout(() => setDropped(true), 4000)
    return () => clearTimeout(timer)
  }, [health])
  if (!isOnline) return 'offline'
  if (health === 'live' || (wasLive && !dropped)) return 'live'
  return wasLive ? 'reconnecting' : 'connecting'
}

const clock = (date) => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

// "Live", "Reconnecting…" or "Offline · last updated 3:58 PM" with a coloured
// dot. lastUpdated: when the screen's data last arrived (optional).
export function ConnectionStatus({ text, lastUpdated, as: Tag = 'span', className = '' }) {
  const state = useConnectionState()
  // Read out to screen readers only when live updates stop and when they come
  // back (going offline is read out by the offline banner), not on every refresh.
  const [announcement, setAnnouncement] = useState('')
  const previous = useRef(state)
  useEffect(() => {
    const before = previous.current
    previous.current = state
    if (state === 'reconnecting') setAnnouncement(text('connReconnecting'))
    else if (state === 'live' && (before === 'reconnecting' || before === 'offline')) setAnnouncement(text('connLive'))
  }, [state])
  const time = lastUpdated ? clock(lastUpdated) : ''
  const label = state === 'offline' ? text(time ? 'connOfflineSince' : 'connOffline', { time })
    : state === 'reconnecting' ? text('connReconnecting')
      : state === 'connecting' ? text('connConnecting')
        : text(time ? 'connLiveSince' : 'connLive', { time })
  return <>
    <Tag class={`ops-updated conn-status is-${state}${className ? ` ${className}` : ''}`}><i aria-hidden="true" /> {label}</Tag>
    <span class="sr-only" role="status">{announcement}</span>
  </>
}

// A list or panel that could not be loaded, with a way to try again. Network
// problems get a plain explanation; anything else also shows the server's message.
// title: what could not be loaded, where the panel alone does not make it clear.
export function LoadError({ error, title, onRetry, text }) {
  if (!error) return null
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false
  const network = !offline && isNetworkError(error)
  const detail = error instanceof Error ? error.message : String(error)
  return <div class="load-error" role="alert">
    <Icon name={offline || network ? 'wifiOff' : 'alert'} size={18} />
    <div class="load-error-text">
      {title && <strong>{title}</strong>}
      <p>{text(offline ? 'loadErrorOffline' : network ? 'loadErrorNetwork' : 'loadErrorGeneric')}</p>
      {!offline && !network && detail && <small>{detail}</small>}
    </div>
    {onRetry && <button type="button" class="load-error-retry" onClick={onRetry}><Icon name="refresh" size={15} /> {text('tryAgain')}</button>}
  </div>
}

// Nothing to show yet. With a title: a card with an icon (a whole list is
// empty), optionally with a button (action). Without: one muted line (a
// filter or a small section is empty).
export function EmptyState({ icon = 'check', title, children, action, as: Tag = 'div' }) {
  return <Tag class={`empty-state${title ? '' : ' is-compact'}`}>
    <span class="empty-state-icon" aria-hidden="true"><Icon name={icon} size={title ? 28 : 16} /></span>
    {title && <strong>{title}</strong>}
    {children && <p>{children}</p>}
    {action}
  </Tag>
}
