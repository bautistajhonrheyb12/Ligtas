import { useEffect, useState } from 'preact/hooks'
import { getAdminSafeCheckins } from '../../lib/supabase.js'
import { countByBarangay, safeListRows } from '../../lib/safeList.js'
import { Icon, timeAgo } from '../../lib/ui.jsx'
import { translate } from '../../lib/i18n.js'
import { Modal } from './AdminForms.jsx'

// Who marked themselves safe in the last 3 days (marked-safe-lists migration),
// opened from the Dashboard's "Marked safe" card. Names, barangays and times
// only: no locations or phone numbers. refreshKey reloads it when check-ins change.
export function SafeList({ lang = 'en', onClose, refreshKey = 0 }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [state, setState] = useState({ status: 'loading', entries: [], error: '' })
  const [query, setQuery] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let current = true
    getAdminSafeCheckins()
      .then((entries) => { if (current) setState({ status: 'ready', entries, error: '' }) })
      .catch((error) => { if (current) setState((previous) => ({ status: 'failed', entries: previous.entries, error: error.message })) })
    return () => { current = false }
  }, [refreshKey, attempt])

  const { status, entries } = state
  const rows = safeListRows(entries, { query, t })
  const counts = countByBarangay(entries)
  const residents = entries.filter((entry) => entry.kind === 'resident').length
  const confirmed = entries.length - residents

  return <Modal title={t('adSafeTitle')} eyebrow={t('adSafeEyebrow')} onClose={onClose} closeLabel={t('close')}>
    <div class="safe-list-panel" aria-busy={status === 'loading'}>
      <p class="safe-list-note">{t('adSafeIntro')}</p>
      {status === 'loading' && !entries.length && <p class="safe-list-note"><span class="btn-spinner" aria-hidden="true" /> {t('adSafeLoading')}</p>}
      {status === 'failed' && <p class="admin-inline-error" role="alert">{state.error} <button type="button" class="admin-chip-button" onClick={() => setAttempt((value) => value + 1)}>{t('adSafeRetry')}</button></p>}
      {status === 'ready' && !entries.length && <p class="safe-list-empty">{t('adSafeNone')}</p>}
      {entries.length > 0 && <>
        <p class="safe-list-total" role="status">{confirmed ? t('adSafeTotalBoth', { residents, confirmed }) : t('adSafeTotal', { residents })}</p>
        <h3 class="safe-list-heading">{t('adSafeByBarangay')}</h3>
        <ul class="safe-list-counts">
          {counts.map((count) => <li key={count.barangay ?? '-'}><b>{count.people}</b> {count.barangay ?? t('adSafeNoBarangay')}</li>)}
        </ul>
        <label class="safe-list-search">
          <span>{t('adSafeSearch')}</span>
          <input type="search" value={query} placeholder={t('adSafeSearchHint')} onInput={(event) => setQuery(event.currentTarget.value)} />
        </label>
        {rows.length === 0 && <p class="safe-list-empty">{t('adSafeNoMatch')}</p>}
        <ul class="safe-list">
          {rows.map((row) => <li key={`${row.kind}:${row.id}`}>
            <span class="safe-list-icon" aria-hidden="true"><Icon name="check" size={15} /></span>
            <span class="safe-list-who">
              <strong>{row.name}</strong>
              <small>{row.barangay ?? t('adSafeNoBarangay')} · {timeAgo(row.at, lang)}</small>
            </span>
            {row.open_sos && <span class="safe-tag is-sos">{t('adSafeSosOpen')}</span>}
            {row.kind === 'third_party' && <span class="safe-tag is-team">{t('adSafeConfirmed')}</span>}
          </li>)}
        </ul>
        <p class="safe-list-note">{t('adSafeHouseholdNote')}</p>
      </>}
    </div>
  </Modal>
}
