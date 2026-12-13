import { useEffect, useState } from 'preact/hooks'
import { translate } from '../../lib/i18n.js'
import { useConfirm } from '../../components/ConfirmDialog.jsx'
import { BARANGAYS } from '../../lib/centers.js'
import { HAZARD_TYPES, incidentDateText } from '../../lib/hazardHistory.js'
import { getStaffHazardHistory, saveHazardHistoryIncident, saveHazardHistorySite } from '../../lib/supabase.js'

// Documented hazard history (admins): every place, including those without a
// pin yet and hidden ones. Admins correct places, place a pin after checking
// the spot (the next tap on the map, through onPlacing / picked), and add or
// correct incidents with their sources. Nothing here changes routing or risk.
const NEW_SITE = { name: '', barangay: '', latitude: null, longitude: null, precision: 'unplaced', coordinate_note: '', map_search: '', hidden: false, sources: [] }
const NEW_INCIDENT = { hazard_types: [], incident_date: '', incident_end: '', date_is_report: false, weather_event: '', description: '', severity: '', road_status: '', verification: 'verified', verification_note: '', sources: [{ outlet: '', title: '', published: '', url: '' }] }
const MAX_SOURCES = 12

export function HazardHistoryManager({ onSites, onPlacing, picked, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [sites, setSites] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [site, setSite] = useState(null)
  const [incident, setIncident] = useState(null)
  const [placing, setPlacing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirm, confirmDialog] = useConfirm()

  useEffect(() => {
    let alive = true
    setLoadError('')
    getStaffHazardHistory().then((list) => {
      if (!alive) return
      setSites(list)
      onSites(list)
    }, (failure) => { if (alive) setLoadError(failure.message) })
    return () => { alive = false }
  }, [attempt])
  useEffect(() => () => { onSites(null); onPlacing(false) }, [])

  // The admin tapped the map while placing a pin.
  useEffect(() => {
    if (!picked || !placing) return
    setSite((current) => current && { ...current, latitude: Number(picked.lat.toFixed(6)), longitude: Number(picked.lng.toFixed(6)), precision: current.precision === 'unplaced' ? 'exact' : current.precision })
    setPlacing(false)
    onPlacing(false)
  }, [picked])

  const togglePlacing = () => { setPlacing(!placing); onPlacing(!placing) }
  const openSite = (value) => { setSite({ ...NEW_SITE, ...value }); setIncident(null); setError(''); setNotice(''); setPlacing(false); onPlacing(false) }
  const closeSite = () => { setSite(null); setIncident(null); setPlacing(false); onPlacing(false); setError('') }
  const reload = (message) => { setNotice(message); setAttempt((value) => value + 1) }

  async function run(work, message, after) {
    setBusy(true)
    setError('')
    try {
      const id = await work()
      after?.(id)
      reload(message)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setBusy(false)
    }
  }

  const saveSite = (event) => {
    event.preventDefault()
    const { incidents: _incidents, updated_at: _updatedAt, code: _code, ...fields } = site
    run(() => saveHazardHistorySite(fields), t('adHistorySaved'), (id) => setSite((current) => current && { ...current, id }))
  }
  const removeSite = async () => {
    const sure = await confirm({
      title: t('adHistoryRemovePlace'),
      message: t('adHistoryRemovePlaceConfirm', { name: site.name }),
      confirmLabel: t('adHistoryRemovePlace'),
      cancelLabel: t('cancel'),
      tone: 'danger',
      icon: 'trash',
    })
    if (!sure) return
    run(() => saveHazardHistorySite({ id: site.id, delete: true }), t('adHistoryRemoved'), () => setSite(null))
  }
  const saveIncident = (event) => {
    event.preventDefault()
    const { code: _code, updated_at: _updatedAt, ...fields } = incident
    const sources = fields.sources.filter((source) => Object.values(source).some((value) => String(value ?? '').trim()))
    run(() => saveHazardHistoryIncident({ ...fields, site_id: site.id, sources }), t('adHistorySaved'), () => setIncident(null))
  }
  const removeIncident = async () => {
    const sure = await confirm({
      title: t('adHistoryRemoveIncident'),
      message: t('adHistoryRemoveIncidentConfirm'),
      confirmLabel: t('adHistoryRemoveIncident'),
      cancelLabel: t('cancel'),
      tone: 'danger',
      icon: 'trash',
    })
    if (!sure) return
    run(() => saveHazardHistoryIncident({ id: incident.id, delete: true }), t('adHistoryRemoved'), () => setIncident(null))
  }

  // Keep the open place in step with the reloaded list (incident changes).
  const current = site?.id ? sites?.find((item) => item.id === site.id) : null
  const incidents = current?.incidents ?? []
  const set = (setter) => (key) => (event) => {
    const value = event.currentTarget.type === 'checkbox' ? event.currentTarget.checked : event.currentTarget.value
    setter((value0) => ({ ...value0, [key]: value }))
  }
  const siteField = set(setSite)
  const incidentField = set(setIncident)
  const setSource = (index, key) => (event) => {
    const value = event.currentTarget.value
    setIncident((value0) => ({ ...value0, sources: value0.sources.map((source, i) => (i === index ? { ...source, [key]: value } : source)) }))
  }

  return <section class="history-manager" aria-labelledby="history-manager-title">
    <h3 id="history-manager-title">{t('adHistoryTitle')}</h3>
    <p class="admin-field-help">{t('adHistoryHelp')}</p>
    {notice && <p class="admin-field-help" role="status">{notice}</p>}
    {loadError && <p class="admin-inline-error" role="alert">{t('adHistoryLoadFailed')} <button type="button" class="admin-chip-button" onClick={() => setAttempt((value) => value + 1)}>{t('adHistoryRetry')}</button></p>}
    {!sites && !loadError && <p role="status">{t('adHistoryLoading')}</p>}

    {sites && !site && <>
      <ul class="history-site-list">
        {sites.map((item) => <li key={item.id}>
          <button type="button" onClick={() => openSite(item)}>
            <strong>{item.name}</strong>
            <small>{[item.code, item.barangay, t('adHistoryIncidentCount', { n: item.incidents.length })].filter(Boolean).join(' · ')}</small>
            {item.precision === 'unplaced' && <em class="history-badge is-warning">{t('adHistoryNoPin')}</em>}
            {item.precision === 'approximate' && <em class="history-badge">{t('adHistoryApproximateBadge')}</em>}
            {item.hidden && <em class="history-badge">{t('adHistoryHiddenBadge')}</em>}
          </button>
        </li>)}
      </ul>
      <button type="button" class="admin-chip-button" onClick={() => openSite({})}>{t('adHistoryAddPlace')}</button>
    </>}

    {site && !incident && <form class="history-form" onSubmit={saveSite}>
      <h4>{site.id ? site.name || t('adHistoryPlace') : t('adHistoryAddPlace')}{site.code ? ` (${site.code})` : ''}</h4>
      <label>{t('adHistoryName')}<input value={site.name} onInput={siteField('name')} required minLength={2} maxLength={160} /></label>
      <label>{t('adHistoryBarangay')}
        <select value={site.barangay ?? ''} onChange={siteField('barangay')}>
          <option value="">{t('adHistoryBarangayUnknown')}</option>
          {BARANGAYS.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <fieldset>
        <legend>{t('adHistoryPin')}</legend>
        <p class="admin-field-help">{site.latitude == null ? t('adHistoryNoPinYet') : t('adHistoryPinAt', { lat: site.latitude.toFixed(6), lng: site.longitude.toFixed(6) })}</p>
        <div class="history-form-actions">
          <button type="button" class={`admin-chip-button${placing ? ' active' : ''}`} onClick={togglePlacing} aria-pressed={placing}>{placing ? t('adHistoryCancelPlacing') : t('adHistoryPlacePin')}</button>
          {site.latitude != null && <button type="button" class="admin-chip-button" onClick={() => setSite((value) => ({ ...value, latitude: null, longitude: null, precision: 'unplaced' }))}>{t('adHistoryRemovePin')}</button>}
          {(site.map_search || site.latitude != null) && <a class="admin-chip-button" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(site.latitude != null ? `${site.latitude},${site.longitude}` : site.map_search)}`} target="_blank" rel="noreferrer noopener">{t('adHistoryOpenMaps')}</a>}
        </div>
        {placing && <p class="admin-map-hint" role="status">{t('adHistoryTapMap')}</p>}
        <label>{t('adHistoryPrecision')}
          <select value={site.precision} onChange={siteField('precision')} disabled={site.latitude == null}>
            {site.latitude == null ? <option value="unplaced">{t('adHistoryPrecisionUnplaced')}</option> : <>
              <option value="exact">{t('adHistoryPrecisionExact')}</option>
              <option value="approximate">{t('adHistoryPrecisionApproximate')}</option>
            </>}
          </select>
        </label>
      </fieldset>
      <label>{t('adHistoryCoordinateNote')}<textarea value={site.coordinate_note ?? ''} onInput={siteField('coordinate_note')} maxLength={400} rows={2} /></label>
      <label>{t('adHistoryMapSearch')}<input value={site.map_search ?? ''} onInput={siteField('map_search')} maxLength={200} /></label>
      <label class="history-check"><input type="checkbox" checked={site.hidden} onChange={siteField('hidden')} /> {t('adHistoryHide')}</label>
      {error && <p class="admin-inline-error" role="alert">{error}</p>}
      <div class="history-form-actions">
        <button type="submit" class="admin-chip-button active" disabled={busy}>{t('adHistorySave')}</button>
        <button type="button" class="admin-chip-button" onClick={closeSite}>{t('adHistoryBack')}</button>
        {site.id && incidents.length === 0 && <button type="button" class="admin-chip-button" onClick={removeSite} disabled={busy}>{t('adHistoryRemovePlace')}</button>}
      </div>
      {site.id && <section class="history-incident-list">
        <h4>{t('adHistoryIncidents')}</h4>
        {incidents.length === 0 && <p class="admin-field-help">{t('adHistoryNoIncidents')}</p>}
        <ul>
          {incidents.map((item) => <li key={item.id}>
            <span><b>{incidentDateText(item, { t, lang })}</b> · {item.hazard_types.map((type) => t('historyTypes')[type] ?? type).join(', ')}<small>{item.description}</small></span>
            <button type="button" class="admin-chip-button" onClick={() => { setError(''); setNotice(''); setIncident({ ...NEW_INCIDENT, ...item, incident_end: item.incident_end ?? '', sources: item.sources?.length ? item.sources : NEW_INCIDENT.sources }) }}>{t('adHistoryEdit')}</button>
          </li>)}
        </ul>
        <button type="button" class="admin-chip-button" onClick={() => { setError(''); setNotice(''); setIncident({ ...NEW_INCIDENT, sources: NEW_INCIDENT.sources.map((source) => ({ ...source })) }) }}>{t('adHistoryAddIncident')}</button>
      </section>}
    </form>}

    {site && incident && <form class="history-form" onSubmit={saveIncident}>
      <h4>{incident.id ? t('adHistoryEditIncident') : t('adHistoryAddIncident')} · {site.name}</h4>
      <fieldset>
        <legend>{t('adHistoryTypes')}</legend>
        {HAZARD_TYPES.map((type) => <label key={type} class="history-check"><input type="checkbox" checked={incident.hazard_types.includes(type)} onChange={(event) => {
          const on = event.currentTarget.checked
          setIncident((value) => ({ ...value, hazard_types: on ? [...value.hazard_types, type] : value.hazard_types.filter((item) => item !== type) }))
        }} /> {t('historyTypes')[type] ?? type}</label>)}
      </fieldset>
      <label>{t('adHistoryDate')}<input type="date" value={incident.incident_date ?? ''} onInput={incidentField('incident_date')} required /></label>
      <label>{t('adHistoryDateEnd')}<input type="date" value={incident.incident_end ?? ''} onInput={incidentField('incident_end')} /></label>
      <label class="history-check"><input type="checkbox" checked={incident.date_is_report} onChange={incidentField('date_is_report')} /> {t('adHistoryDateIsReport')}</label>
      <label>{t('adHistoryWhat')}<textarea value={incident.description} onInput={incidentField('description')} required minLength={3} maxLength={600} rows={3} /></label>
      <label>{t('historyWeather')}<input value={incident.weather_event ?? ''} onInput={incidentField('weather_event')} maxLength={160} /></label>
      <label>{t('historySeverity')}<input value={incident.severity ?? ''} onInput={incidentField('severity')} maxLength={160} /></label>
      <label>{t('historyRoad')}<input value={incident.road_status ?? ''} onInput={incidentField('road_status')} maxLength={160} /></label>
      <label>{t('adHistoryVerification')}
        <select value={incident.verification} onChange={incidentField('verification')}>
          <option value="verified">{t('historyVerified')}</option>
          <option value="partial">{t('historyPartial')}</option>
        </select>
      </label>
      <label>{t('adHistoryVerificationNote')}<input value={incident.verification_note ?? ''} onInput={incidentField('verification_note')} maxLength={200} /></label>
      <fieldset>
        <legend>{t('historySources')}</legend>
        {incident.sources.map((source, index) => <div class="history-source" key={index}>
          <label>{t('adHistorySourceOutlet')}<input value={source.outlet ?? ''} onInput={setSource(index, 'outlet')} maxLength={120} /></label>
          <label>{t('adHistorySourceTitle')}<input value={source.title ?? ''} onInput={setSource(index, 'title')} maxLength={240} /></label>
          <label>{t('adHistorySourcePublished')}<input value={source.published ?? ''} onInput={setSource(index, 'published')} maxLength={60} /></label>
          <label>{t('adHistorySourceUrl')}<input type="url" value={source.url ?? ''} onInput={setSource(index, 'url')} pattern="https://.+" maxLength={400} placeholder="https://" /></label>
          {incident.sources.length > 1 && <button type="button" class="admin-chip-button" onClick={() => setIncident((value) => ({ ...value, sources: value.sources.filter((_, i) => i !== index) }))}>{t('adHistoryRemoveSource')}</button>}
        </div>)}
        {incident.sources.length < MAX_SOURCES && <button type="button" class="admin-chip-button" onClick={() => setIncident((value) => ({ ...value, sources: [...value.sources, { outlet: '', title: '', published: '', url: '' }] }))}>{t('adHistoryAddSource')}</button>}
      </fieldset>
      {error && <p class="admin-inline-error" role="alert">{error}</p>}
      <div class="history-form-actions">
        <button type="submit" class="admin-chip-button active" disabled={busy || incident.hazard_types.length === 0}>{t('adHistorySave')}</button>
        <button type="button" class="admin-chip-button" onClick={() => { setIncident(null); setError('') }}>{t('adHistoryBack')}</button>
        {incident.id && <button type="button" class="admin-chip-button" onClick={removeIncident} disabled={busy}>{t('adHistoryRemoveIncident')}</button>}
      </div>
    </form>}
    {confirmDialog}
  </section>
}
