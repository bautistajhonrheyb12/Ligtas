import { useEffect, useId, useRef, useState } from 'preact/hooks'
import { translate } from '../lib/i18n.js'
import { Icon } from '../lib/ui.jsx'
import {
  barangaySummaryKey,
  clearBarangaySelection,
  filterBarangays,
  isAllBarangaysSelected,
  toggleAllBarangays,
  toggleSingleBarangay,
} from '../lib/barangaySelect.js'

const ALL_SEARCH_TERMS = 'all barangays whole town lahat ng barangay buong bayan'

export function BarangaySelect({ selected = [], onChange, onOpenChange, disabled = false, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const searchRef = useRef(null)
  const panelId = useId()

  const setExpanded = (next) => {
    setOpen(next)
    onOpenChange?.(next)
  }

  useEffect(() => {
    if (!open) return undefined
    const focusTimer = setTimeout(() => searchRef.current?.focus(), 0)
    const onPointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) setExpanded(false)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setExpanded(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      clearTimeout(focusTimer)
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  useEffect(() => () => onOpenChange?.(false), [])

  const allSelected = isAllBarangaysSelected(selected)
  const summary = barangaySummaryKey(selected)
  const summaryText = summary.kind === 'none'
    ? t('adBarangaySelect')
    : summary.kind === 'all'
    ? t('adAllBarangays')
    : summary.kind === 'one'
    ? t('adBarangayOne')
    : t('adBarangaySome', { count: summary.count, total: summary.total })

  const filtered = filterBarangays(query)
  const trimmedQuery = query.trim().toLowerCase()
  const showAllOption = !trimmedQuery || ALL_SEARCH_TERMS.includes(trimmedQuery)

  const handlePanelKeyDown = (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = [...(rootRef.current?.querySelectorAll('.barangay-select-panel input, .barangay-select-panel button:not(:disabled)') ?? [])]
    const index = items.indexOf(document.activeElement)
    if (index < 0) return
    event.preventDefault()
    const next = event.key === 'ArrowDown'
      ? items[(index + 1) % items.length]
      : items[(index - 1 + items.length) % items.length]
    next?.focus()
  }

  return <div ref={rootRef} class={`barangay-select${open ? ' is-open' : ''}`}>
    <button
      ref={triggerRef}
      type="button"
      class={`barangay-select-trigger${summary.kind === 'none' ? ' is-placeholder' : ''}`}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={panelId}
      disabled={disabled}
      onClick={() => setExpanded(!open)}
    >
      <span class="barangay-select-summary">{summaryText}</span>
      <Icon name="chevron" size={16} />
    </button>

    {open && <div id={panelId} class="barangay-select-panel" onKeyDown={handlePanelKeyDown}>
      <div class="barangay-select-toolbar">
        <div class="barangay-select-search-wrap">
          <Icon name="search" size={15} />
          <input
            ref={searchRef}
            type="search"
            class="barangay-select-search"
            value={query}
            placeholder={t('adBarangaySearchPlaceholder')}
            aria-label={t('adBarangaySearchPlaceholder')}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
        <button
          type="button"
          class="barangay-select-clear"
          disabled={!selected.length}
          onClick={() => onChange(clearBarangaySelection())}
        >
          {t('adBarangayClear')}
        </button>
      </div>

      <div class="barangay-select-list" role="group" aria-label={t('adNotifyBarangays')}>
        {showAllOption && <label class={`barangay-select-option is-all${allSelected ? ' is-checked' : ''}`}>
          <input
            type="checkbox"
            checked={allSelected}
            onChange={() => onChange(toggleAllBarangays(selected))}
          />
          <span class="barangay-select-box" aria-hidden="true">{allSelected && <Icon name="check" size={13} />}</span>
          <span>{t('adAllBarangays')}</span>
        </label>}

        {filtered.map((name) => {
          const checked = selected.includes(name)
          return <label key={name} class={`barangay-select-option${checked ? ' is-checked' : ''}`}>
            <input
              type="checkbox"
              name="barangays"
              value={name}
              checked={checked}
              onChange={() => onChange(toggleSingleBarangay(selected, name))}
            />
            <span class="barangay-select-box" aria-hidden="true">{checked && <Icon name="check" size={13} />}</span>
            <span>{name}</span>
          </label>
        })}

        {!filtered.length && !showAllOption && <p class="barangay-select-empty">{t('adBarangayNoMatch')}</p>}
      </div>
    </div>}
  </div>
}
