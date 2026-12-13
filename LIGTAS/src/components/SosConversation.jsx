import { useEffect, useState } from 'preact/hooks'
import { getReportPhotoUrl, isNetworkError } from '../lib/supabase.js'
import { translate } from '../lib/i18n.js'
import { Icon, timeAgo } from '../lib/ui.jsx'

// The conversation on an open SOS (sos-messages migration), for the person who
// sent it (viewer 'citizen') and for responders (viewer 'staff'). Nothing in
// it is ever required before help comes. Folded until there is a message.
//
// messages: oldest first. onSend(kind, body, photoFile) returns a promise.
// nameOf(senderId, role): how to name a responder.

const MAX = 500

function MessagePhoto({ path, lang }) {
  const t = (key) => translate(lang, key)
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  if (url) return <a class="sos-chat-photo" href={url} target="_blank" rel="noreferrer"><img src={url} alt={t('chatPhotoAlt')} /></a>
  return <button type="button" class="sos-chat-photo-button" disabled={failed} onClick={() => getReportPhotoUrl(path).then(setUrl).catch(() => setFailed(true))}>
    <Icon name="camera" size={14} /> {failed ? t('chatPhotoUnavailable') : t('chatViewPhoto')}
  </button>
}

// toReporter: an SOS sent for someone else, where the citizen writing is the
// one who reported it, not the person in danger (staff see it said so).
export function SosConversation({ messages = [], viewer = 'staff', canSend = true, myId = null, nameOf = () => null, onSend, onShareLocation, toReporter = false, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(null)
  const isCitizen = viewer === 'citizen'
  // Folded until there is a message; opens when one arrives. Its contents are
  // only drawn while open, so nothing hidden sits under the card below.
  const [open, setOpen] = useState(messages.length > 0)
  useEffect(() => { if (messages.length > 0) setOpen(true) }, [messages.length])
  const fromOthers = messages.filter((message) => message.sender_id !== myId)
  // What a responder asked for and the person has not answered since.
  const lastOwn = [...messages].reverse().find((message) => message.sender_role === 'citizen')
  const pending = (kind) => isCitizen && messages.some((message) => message.kind === kind && (!lastOwn || new Date(message.created_at) > new Date(lastOwn.created_at)))

  const send = async (kind, body, photoFile = null) => {
    const clean = body.replace(/\s+/g, ' ').trim()
    if (!clean) {
      setStatus({ key: 'chatWriteFirst', isError: true })
      return false
    }
    setBusy(true)
    setStatus(null)
    try {
      await onSend(kind, clean.slice(0, MAX), photoFile)
      setStatus({ key: 'chatSent' })
      return true
    } catch (error) {
      setStatus(isNetworkError(error) ? { key: 'chatOffline', isError: true } : { text: error.message, isError: true })
      return false
    } finally {
      setBusy(false)
    }
  }
  const submit = async (event) => {
    event.preventDefault()
    if (await send('text', text)) setText('')
  }
  const shareLocation = async () => {
    if (busy) return
    setBusy(true)
    setStatus(null)
    try {
      await onShareLocation?.()
    } catch (error) {
      setStatus(isNetworkError(error) ? { key: 'chatOffline', isError: true } : { text: error.message, isError: true })
      setBusy(false)
      return
    }
    setBusy(false)
    await send('location', t('chatLocationShared'))
  }
  const sendPhoto = async (event) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || busy) return
    if (!file.type.startsWith('image/')) {
      setStatus({ text: t('photoNotImage'), isError: true })
      return
    }
    if (file.size > 20 * 1024 * 1024) {
      setStatus({ text: t('avatarTooLarge'), isError: true })
      return
    }
    await send('photo', t('chatPhotoBody'), file)
  }

  const label = (message) => {
    if (myId && message.sender_id === myId) return t('chatYou')
    if (message.sender_role === 'citizen') return t(toReporter ? 'chatReporter' : 'chatPerson')
    if (message.sender_role === 'admin') return t('chatOperations')
    return nameOf(message.sender_id, message.sender_role) || t('chatRescuer')
  }

  return <details class={`sos-chat is-${viewer}`} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary><Icon name="send" size={14} /> {messages.length ? t('chatTitleCount', { n: messages.length }) : t(isCitizen ? 'chatTitleCitizen' : toReporter ? 'chatTitleReporter' : 'chatTitleStaff')}{fromOthers.length > 0 && !isCitizen && fromOthers.some((m) => m.kind === 'escalation') && <b class="sos-chat-worse-tag">{t('chatWorseTag')}</b>}</summary>
    {open && messages.length > 0 && <ol class="sos-chat-list" aria-live="polite">
      {messages.map((message) => <li key={message.id} class={`is-${message.sender_role} is-${message.kind}${myId && message.sender_id === myId ? ' is-mine' : ''}`}>
        <small>{label(message)} · {timeAgo(message.created_at, lang).toLowerCase()}</small>
        {message.kind === 'safe' ? <p><Icon name="check" size={14} /> {t('chatMarkedSafe')}</p> : <p>{message.body}</p>}
        {message.photo_path && !isCitizen && <MessagePhoto path={message.photo_path} lang={lang} />}
      </li>)}
    </ol>}
    {open && canSend && <>
      {isCitizen && (pending('location_request') || pending('photo_request')) && <div class="sos-chat-asked">
        {pending('location_request') && onShareLocation && <button type="button" class="sos-chat-share-location" disabled={busy} onClick={shareLocation}><Icon name="locate" size={15} /> {t('chatShareLocation')}</button>}
        {pending('photo_request') && <label class="sos-chat-photo-input"><Icon name="camera" size={15} /> {t('chatSendPhoto')}<input type="file" accept="image/*" capture="environment" disabled={busy} onChange={sendPhoto} /></label>}
      </div>}
      {!isCitizen && <div class="sos-chat-quick" role="group" aria-label={t('chatQuickLabel')}>
        {t('chatQuick').map((line) => <button type="button" key={line} disabled={busy} onClick={() => send('quick', line)}>{line}</button>)}
        <button type="button" disabled={busy} onClick={() => send('location_request', t('chatAskLocation'))}><Icon name="locate" size={13} /> {t('chatAskLocationButton')}</button>
        <button type="button" disabled={busy} onClick={() => send('photo_request', t('chatAskPhoto'))}><Icon name="camera" size={13} /> {t('chatAskPhotoButton')}</button>
      </div>}
      <form class="sos-chat-form" onSubmit={submit}>
        <textarea rows="2" maxLength={MAX} value={text} aria-label={t('chatLabel')} placeholder={t(isCitizen ? 'chatPlaceholderCitizen' : 'chatPlaceholderStaff')} onInput={(event) => { setText(event.currentTarget.value); setStatus(null) }} />
        <button type="submit" class="sos-chat-send" disabled={busy}>{busy ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="send" size={16} />} {t('chatSend')}</button>
      </form>
      <p class={`sos-chat-status${status?.isError ? ' is-error' : ''}`} role="status">{status ? (status.key ? t(status.key) : status.text) : ''}</p>
    </>}
  </details>
}

// For responders: the person tapped "I'm safe" on this open SOS (the latest
// 'safe' line in the conversation). The SOS is not closed by it.
export function SafeNote({ messages = [], lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const safe = [...messages].reverse().find((message) => message.kind === 'safe')
  if (!safe) return null
  // Anything the person sent after it (getting worse, a new update) wins.
  const later = messages.some((message) => message.sender_role === 'citizen' && message.kind !== 'safe' && new Date(message.created_at) > new Date(safe.created_at))
  return <p class={`sos-safe-note${later ? ' is-stale' : ''}`} role="note">
    <Icon name="check" size={15} />
    <span><b>{t('safeNoteTitle', { time: timeAgo(safe.created_at, lang).toLowerCase() })}</b> {t(later ? 'safeNoteLater' : 'safeNoteText')}</span>
  </p>
}

// "My situation is getting worse": one tap, for the person, outside the fold.
export function GettingWorseButton({ onSend, lang = 'en' }) {
  const t = (key) => translate(lang, key)
  const [state, setState] = useState('idle')
  const press = async () => {
    setState('busy')
    try {
      await onSend('escalation', t('chatWorseBody'))
      setState('sent')
    } catch {
      setState('failed')
    }
  }
  return <div class="sos-worse">
    <button type="button" class="sos-chat-worse" disabled={state === 'busy'} onClick={press}><Icon name="alert" size={16} /> {t('chatWorse')}</button>
    {state === 'sent' && <small role="status">{t('chatWorseSent')}</small>}
    {state === 'failed' && <small role="alert" class="is-error">{t('chatWorseFailed')}</small>}
  </div>
}
