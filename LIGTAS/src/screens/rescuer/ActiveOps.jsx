import { useState } from 'preact/hooks'
import { Icon, timeAgo } from '../../lib/ui.jsx'
import { CallCard, ResponseSteps } from './CallCard.jsx'
import { EmptyState } from '../../components/States.jsx'
import { CallHousehold } from './CallHousehold.jsx'
import { translate } from '../../lib/i18n.js'

// Field notes on one call: the log so far (oldest first) and a box to add one.
// The quick notes (lib/i18n.js rxQuickNotes) are typed in the person's language.
export function FieldNotes({ call, notes, staffName, myId, canAdd, onAdd, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [text, setText] = useState('')
  // The form opens on request, so the call's next step stays near the top.
  const [isAdding, setIsAdding] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event) => {
    event.preventDefault()
    const note = text.replace(/\s+/g, ' ').trim()
    if (note.length < 2) {
      setError(t('rxNoteFirst'))
      return
    }
    setSaving(true)
    setError('')
    try {
      await onAdd(call.id, note)
      setText('')
      setIsAdding(false)
    } catch (addError) {
      setError(addError.message)
    } finally {
      setSaving(false)
    }
  }
  return <section class="rx-notes" aria-label={t('rxFieldNotes')}>
    <h4><Icon name="file" size={15} /> {t('rxFieldNotes')} <small>{notes.length ? `${notes.length}` : ''}</small></h4>
    {notes.length > 0
      ? <ol class="rx-notes-list">
        {notes.map((note) => <li key={note.id}>
          <p>{note.detail}</p>
          <small>{note.actor_id === myId ? t('you') : staffName(note.actor_id)} · {timeAgo(note.created_at, lang).toLowerCase()}</small>
        </li>)}
      </ol>
      : <p class="rx-notes-empty">{t('rxNoNotes')}</p>}
    {canAdd && !isAdding && <button type="button" class="rx-chip-button rx-notes-add" onClick={() => setIsAdding(true)}><Icon name="plus" size={15} /> {t('rxAddNote')}</button>}
    {canAdd && isAdding && <form class="rx-notes-form" onSubmit={submit}>
      <div class="rx-quick-notes">
        {t('rxQuickNotes').map((quick) => <button type="button" key={quick} onClick={() => { setText((current) => (current ? `${current}. ${quick}` : quick).slice(0, 500)); setError('') }}>{quick}</button>)}
      </div>
      <div class="rx-notes-input">
        <textarea rows="2" maxLength="500" value={text} placeholder={t('rxNotePlaceholder')} aria-label={t('rxNoteLabel')} autoFocus onInput={(event) => { setText(event.currentTarget.value); if (error) setError('') }} />
        <button type="submit" class="rx-btn rx-btn--accent" disabled={saving}>{saving ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="send" size={16} />} {t('rxSaveNote')}</button>
      </div>
      <button type="button" class="rx-link-button rx-link-button--muted" disabled={saving} onClick={() => { setIsAdding(false); setText(''); setError('') }}>{t('cancel')}</button>
      {error && <p class="rx-inline-error" role="alert"><Icon name="alert" size={14} /> {error}</p>}
    </form>}
  </section>
}

// Ongoing assignments: each with its progress, the details that matter on the
// way, the next step, and the field notes.
export function ActiveOps({ calls, loading, myId, myPosition, integrity, staffName, notesFor, sosUpdatesFor = () => undefined, corroborationFor = () => null, conversationFor = () => null, backupsFor = () => [], renderActions, onAddNote, onShowOnMap, onGoToCalls, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  if (loading) return null
  if (!calls.length) {
    return <EmptyState
      icon="navigate"
      title={t('rxNoActive')}
      action={<button type="button" class="rx-btn rx-btn--accent" onClick={onGoToCalls}><Icon name="calls" size={18} /> {t('rxSeeOpenCalls')}</button>}
    >{t('rxNoActiveText')}</EmptyState>
  }
  return <div class="rx-call-list">
    {calls.map((call) => <CallCard
      key={call.id}
      report={call}
      myId={myId}
      myPosition={myPosition}
      isTampered={integrity[call.id] === 'tampered'}
      staffName={staffName}
      onShowOnMap={onShowOnMap}
      actions={renderActions(call)}
      showSteps={false}
      sosUpdates={sosUpdatesFor(call.id)}
      corroboration={corroborationFor(call)}
      conversation={conversationFor(call)}
      backups={backupsFor(call.id)}
      lang={lang}
      footer={<>
        {!call.dispatch_summary && call.status === 'Verified' && call.report_type === 'SOS' && call.request_mode !== 'other' && call.reporter_kind !== 'guest' && <CallHousehold report={call} lang={lang} />}
        <FieldNotes call={call} notes={notesFor(call.id) ?? []} staffName={staffName} myId={myId} canAdd onAdd={onAddNote} lang={lang} />
      </>}
    >
      <div class="rx-active-progress">
        <ResponseSteps report={call} lang={lang} />
        {call.assigned_at && <small>{t('rxAcceptedRequested', { accepted: timeAgo(call.assigned_at, lang).toLowerCase(), requested: timeAgo(call.created_at, lang).toLowerCase() })}</small>}
      </div>
    </CallCard>)}
  </div>
}
