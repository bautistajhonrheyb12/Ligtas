import { useEffect, useId, useRef, useState } from 'preact/hooks'
import { useDialogFocus } from '../../lib/ui.jsx'
import { addMapPoint, saveEvacuationCenter } from '../../lib/supabase.js'
import { PinPicker } from '../../components/PinPicker.jsx'
import { Portal } from '../../components/Portal.jsx'
import { ACCESSIBILITY_STATUSES, BARANGAYS, CAPACITY_GUIDES, FACILITY_TYPES, MDRRMO_GUIDANCE, OCCUPANT_LIMIT, centerCapacity, facilityTypeLabel, findDuplicate } from '../../lib/centers.js'
import { parseMapLocation } from '../../lib/pluscode.js'
import { isInsideSantaMaria } from '../../lib/santaMaria.js'
import { translate } from '../../lib/i18n.js'

function Modal({ title, eyebrow, onClose, children, wide = false, closeLabel = 'Close' }) {
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    const closeOnEscape = (event) => { if (event.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [])

  const dialogRef = useRef(null)
  useDialogFocus(dialogRef)
  return <Portal><div class="alert-modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) onCloseRef.current() }}>
    <section ref={dialogRef} class={`alert-modal${wide ? ' admin-modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div class="alert-modal-heading">
        <div><span class="ops-eyebrow">{eyebrow}</span><h2 id={titleId}>{title}</h2></div>
        <button type="button" class="alert-modal-close" aria-label={closeLabel} onClick={() => onCloseRef.current()}>×</button>
      </div>
      {children}
    </section>
  </div></Portal>
}

// The choices; their wording is in i18n.js (centerOfficialLong, adCapModes…).
const CLASSIFICATIONS = [
  ['official', 'centerOfficialLong', 'adClassOfficialHelp'],
  ['temporary', 'centerTemporaryLong', 'adClassTemporaryHelp'],
]
const CAPACITY_MODES = ['documented', 'estimated', 'unverified']
// Saved with the pin as where its position came from, so kept in English.
const PIN_BY_ADMIN = 'Placed by an admin'
const PIN_FROM_SUGGESTION = 'Suggested spot from map data, placed by an admin'

// Adds or edits an evacuation center: what it is (official or temporary), its
// capacity (official, estimated or not confirmed), its map pin and whether the
// pin was checked on site, and where the record comes from.
export function CenterForm({ center, centers = [], initialPosition = null, onClose, onSaved, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const startPin = center?.latitude != null ? { latitude: center.latitude, longitude: center.longitude } : initialPosition
  const [position, setPosition] = useState(startPin)
  const [pinConfirmed, setPinConfirmed] = useState(center?.location_status === 'confirmed')
  const [locationSource, setLocationSource] = useState(center?.location_source ?? (initialPosition ? PIN_BY_ADMIN : ''))
  const [classification, setClassification] = useState(center?.classification ?? '')
  const startCapacity = centerCapacity(center ?? { capacity: null, capacity_status: 'unverified' })
  const [capacityMode, setCapacityMode] = useState(center ? startCapacity.status : '')
  const [capacityLow, setCapacityLow] = useState(startCapacity.low ?? '')
  const [capacityHigh, setCapacityHigh] = useState(startCapacity.status === 'estimated' ? startCapacity.high : '')
  const [capacitySource, setCapacitySource] = useState(center?.capacity_source ?? '')
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  // Set for a few seconds after a tap outside Santa Maria on the pin map.
  const [pinOutside, setPinOutside] = useState(0)
  const suggestion = center?.suggested_latitude != null ? { latitude: center.suggested_latitude, longitude: center.suggested_longitude } : null
  const capModes = t('adCapModes')
  const capModeHelp = t('adCapModeHelp')
  const guideLabels = t('adGuideLabels')

  useEffect(() => {
    if (!pinOutside) return undefined
    const timer = setTimeout(() => setPinOutside(0), 4000)
    return () => clearTimeout(timer)
  }, [pinOutside])

  // A pin that moves has not been checked on site.
  const movePin = (next, source) => {
    setPinOutside(0)
    setPosition(next)
    setPinConfirmed(false)
    setLocationSource(next ? source : '')
    setPlaceMessage(null)
  }

  // A plus code or coordinates pasted from Google Maps.
  // Read straight from the box when pressed, so a paste followed at once by
  // Enter is never missed.
  const placeInputRef = useRef(null)
  const [placeMessage, setPlaceMessage] = useState(null)
  const placeFromText = () => {
    const found = parseMapLocation(placeInputRef.current?.value, lang)
    if (found.error) {
      setPlaceMessage({ tone: 'error', text: found.error })
      return
    }
    if (!isInsideSantaMaria(found.latitude, found.longitude)) {
      setPlaceMessage({ tone: 'error', text: found.code ? t('adPlaceOutsidePlus') : t('adPlaceOutsideSpot') })
      return
    }
    movePin({ latitude: found.latitude, longitude: found.longitude }, `Placed by an admin from Google Maps (${found.label})`)
    if (placeInputRef.current) placeInputRef.current.value = ''
    setPlaceMessage({ tone: 'done', text: t('adPinPlacedFrom', { label: found.code ? t('adPlusLabel', { code: found.code }) : t('adCoordsLabel') }) })
  }

  // The source is saved with the center, so it stays in English.
  const applyGuide = (guide) => {
    setCapacityMode('estimated')
    setCapacityLow(guide.low)
    setCapacityHigh(guide.high)
    setCapacitySource(`${MDRRMO_GUIDANCE}: ${guide.label.toLowerCase()}, about ${guide.low}–${guide.high} people`)
  }

  const submit = async (event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = form.get('name').trim()
    const barangay = form.get('barangay')
    const occupants = Number(form.get('occupants'))
    const low = Number(capacityLow)
    const high = Number(capacityHigh)
    const problem = !classification ? t('adCenterNeedClass')
      : !barangay ? t('adCenterNeedBarangay')
        : !form.get('facilityType') ? t('adCenterNeedFacility')
        : !capacityMode ? t('adCenterNeedCapMode')
          : capacityMode === 'documented' && !(low >= 1) ? t('adCenterNeedCapacity')
            : capacityMode === 'estimated' && !(low >= 1 && high >= low) ? t('adCenterNeedRange')
              : capacityMode === 'estimated' && !capacitySource.trim() ? t('adCenterNeedSource')
                : findDuplicate(centers, { id: center?.id, name, barangay }) ? t('adCenterDuplicate', { name, barangay })
                  : ''
    if (problem) {
      setError(problem)
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const saved = await saveEvacuationCenter({
        id: center?.id,
        name,
        location: form.get('location').trim(),
        barangay,
        classification,
        facilityType: form.get('facilityType'),
        facilities: form.get('facilities').trim(),
        accessibilityStatus: form.get('accessibilityStatus'),
        accessibilityNotes: form.get('accessibilityNotes').trim(),
        contactNumbers: form.get('contactNumbers').trim(),
        latitude: position?.latitude ?? null,
        longitude: position?.longitude ?? null,
        locationStatus: position ? (pinConfirmed ? 'confirmed' : 'unconfirmed') : 'unknown',
        locationSource: position ? locationSource || PIN_BY_ADMIN : '',
        capacityStatus: capacityMode,
        capacity: capacityMode === 'unverified' ? null : low,
        capacityMax: capacityMode === 'estimated' ? high : null,
        capacitySource: capacityMode === 'unverified' ? '' : capacitySource.trim(),
        occupants,
        isOpen: form.get('isOpen') === 'on',
        source: form.get('source').trim(),
        remarks: form.get('remarks').trim(),
        verificationNotes: form.get('verificationNotes').trim(),
      })
      onSaved(saved)
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setIsSaving(false)
    }
  }

  return <Modal title={center ? t('adEditCenterTitle') : t('adAddCenterTitle')} eyebrow={t('adEvacCenters')} onClose={onClose} closeLabel={t('close')} wide>
    <form class="center-compose" onSubmit={submit}>
      <section class="center-compose-section">
        <h3><span>1</span> {t('adCenterStep1')}</h3>
        <div class="center-compose-grid">
          <label class="is-wide">{t('adOfficialName')}<input name="name" required minLength="2" maxLength="120" defaultValue={center?.name ?? ''} placeholder={t('adOfficialNameExample')} /></label>
          <label>{t('adBarangay')}<select name="barangay" required defaultValue={center?.barangay ?? ''}>
            <option value="" disabled>{t('adChoose')}</option>
            {BARANGAYS.map((name) => <option value={name} key={name}>{name}</option>)}
          </select></label>
          <label>{t('adFacilityType')}<select name="facilityType" required defaultValue={center?.facility_type ?? ''}>
            <option value="" disabled>{t('adChoose')}</option>
            {FACILITY_TYPES.map((type) => <option value={type} key={type}>{facilityTypeLabel(type, lang)}</option>)}
          </select></label>
          <label class="is-wide">{t('adAddress')}<input name="location" required minLength="2" maxLength="160" defaultValue={center?.location ?? ''} placeholder={t('adAddressExample')} /></label>
          <label class="is-wide">{t('adContactNumbers')} <small class="admin-field-help">{t('adContactHelp')}</small><input name="contactNumbers" maxLength="120" defaultValue={center?.contact_numbers ?? ''} placeholder={t('adContactExample')} /></label>
          <label class="is-wide">{t('detailFacilities')}<textarea name="facilities" rows="2" maxLength="600" defaultValue={center?.facilities ?? ''} /></label>
          <label>{t('detailAccessibility')}<select name="accessibilityStatus" defaultValue={center?.accessibility_status ?? 'unknown'}>
            {ACCESSIBILITY_STATUSES.map((status) => <option value={status} key={status}>{t('centerAccessibility')[status]}</option>)}
          </select></label>
          <label>{t('adAccessibilityNotes')}<textarea name="accessibilityNotes" rows="2" maxLength="600" defaultValue={center?.accessibility_notes ?? ''} /></label>
        </div>
        <fieldset class="center-choice-group">
          <legend>{t('adClassification')}</legend>
          <div class="center-choices">
            {CLASSIFICATIONS.map(([value, labelKey, helpKey]) => <label class={`center-choice is-${value}${classification === value ? ' is-selected' : ''}`} key={value}>
              <input type="radio" name="classification" value={value} checked={classification === value} onChange={() => setClassification(value)} required />
              <strong>{t(labelKey)}</strong><small>{t(helpKey)}</small>
            </label>)}
          </div>
        </fieldset>
      </section>

      <section class="center-compose-section">
        <h3><span>2</span> {t('adCapacity')}</h3>
        <fieldset class="center-choice-group">
          <legend>{t('adCapHow')}</legend>
          <div class="center-choices is-three">
            {CAPACITY_MODES.map((value) => <label class={`center-choice${capacityMode === value ? ' is-selected' : ''}`} key={value}>
              <input type="radio" name="capacityStatus" value={value} checked={capacityMode === value} onChange={() => setCapacityMode(value)} required />
              <strong>{capModes[value]}</strong><small>{capModeHelp[value]}</small>
            </label>)}
          </div>
        </fieldset>
        {capacityMode === 'documented' && <div class="center-compose-grid field-reveal">
          <label>{t('adRegisteredCap')}<input type="number" min="1" max="100000" required value={capacityLow} onInput={(event) => setCapacityLow(event.currentTarget.value)} /></label>
          <label>{t('adSource')} <small class="admin-field-help">{t('adOptional')}</small><input maxLength="200" value={capacitySource} onInput={(event) => setCapacitySource(event.currentTarget.value)} placeholder={t('adSourceExample')} /></label>
        </div>}
        {capacityMode === 'estimated' && <div class="center-estimate field-reveal">
          <div class="center-guides">
            <span>{t('adMdrrmoGuide')}</span>
            {CAPACITY_GUIDES.map((guide) => <button type="button" key={guide.id} class={Number(capacityLow) === guide.low && Number(capacityHigh) === guide.high && capacitySource.includes(guide.label.toLowerCase()) ? 'is-selected' : ''} onClick={() => applyGuide(guide)}>{guideLabels[guide.id] ?? guide.label} · {guide.low}–{guide.high}</button>)}
          </div>
          <div class="center-compose-grid">
            <label>{t('adFromPeople')}<input type="number" min="1" max="100000" required value={capacityLow} onInput={(event) => setCapacityLow(event.currentTarget.value)} /></label>
            <label>{t('adToPeople')}<input type="number" min="1" max="100000" required value={capacityHigh} onInput={(event) => setCapacityHigh(event.currentTarget.value)} /></label>
            <label class="is-wide">{t('adEstimateSource')}<input maxLength="200" required value={capacitySource} onInput={(event) => setCapacitySource(event.currentTarget.value)} placeholder={t('adEstimateSourceExample')} /></label>
          </div>
          <p class="admin-field-help">{t('adSizeMatters')}</p>
        </div>}
        {capacityMode === 'unverified' && <p class="center-compose-note field-reveal">{t('adNoNumberShown')}</p>}
        <div class="center-compose-grid">
          {!center && <label>{t('adPeopleHereNow')}<input name="occupants" type="number" required min="0" max={OCCUPANT_LIMIT} /></label>}
          {center && <small class="admin-field-help">{t('adEditHeadcountOnCard')}</small>}
          <label class="check-row center-open-check"><input type="checkbox" name="isOpen" defaultChecked={center?.is_open ?? true} /> {t('adOpenCheck')}</label>
        </div>
      </section>

      <section class="center-compose-section">
        <h3><span>3</span> {t('adMapLocation')}</h3>
        <div class="center-place-from">
          <label for="center-place-input">{t('adPlaceFromGoogle')} <small class="admin-field-help">{t('adPlaceFromGoogleHelp')}</small></label>
          <div class="center-place-row">
            <input
              id="center-place-input"
              ref={placeInputRef}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); placeFromText() } }}
              placeholder={t('adPlacePlaceholder')}
              autoComplete="off"
              spellcheck={false}
            />
            <button type="button" class="secondary-action" onClick={placeFromText}>{t('adPlacePin')}</button>
          </div>
          {placeMessage && <small class={`center-place-message is-${placeMessage.tone}`} role={placeMessage.tone === 'error' ? 'alert' : 'status'}>{placeMessage.text}</small>}
        </div>
        {!position && suggestion && <div class="center-suggestion">
          <span><strong>{t('adSuggestionTitle')}</strong> {t('adSuggestionText', { coords: `${suggestion.latitude.toFixed(5)}, ${suggestion.longitude.toFixed(5)}` })}</span>
          <button type="button" class="secondary-action" onClick={() => movePin(suggestion, PIN_FROM_SUGGESTION)}>{t('adPlacePinThere')}</button>
        </div>}
        <div class="admin-pin-field">
          <span>{t('adPin')} {pinOutside
            ? <small class="pin-outside" role="status">{t('adPinOutside')}</small>
            : <small>{position ? `${position.latitude.toFixed(5)}, ${position.longitude.toFixed(5)}${locationSource ? ` · ${locationSource}` : ''}` : t('adNoPin')}</small>}</span>
          <PinPicker t={t} position={position} onChange={(next) => movePin(next, PIN_BY_ADMIN)} onOutside={() => setPinOutside((count) => count + 1)} />
        </div>
        {position && <div class="center-pin-actions">
          <label class="check-row"><input type="checkbox" checked={pinConfirmed} onChange={(event) => setPinConfirmed(event.currentTarget.checked)} /> {t('adPinCheckedBox')}</label>
          <button type="button" class="inline-link" onClick={() => movePin(null, '')}>{t('adRemovePin')}</button>
        </div>}
      </section>

      <section class="center-compose-section">
        <h3><span>4</span> {t('adRecord')}</h3>
        <div class="center-compose-grid">
          <label class="is-wide">{t('adRecordSource')}<input name="source" maxLength="200" defaultValue={center?.source ?? ''} placeholder={t('adRecordSourceExample')} /></label>
          <label class="is-wide">{t('adRemarks')} <small class="admin-field-help">{t('adRemarksHelp')}</small><textarea name="remarks" rows="2" maxLength="600" defaultValue={center?.remarks ?? ''} /></label>
          <label class="is-wide">{t('adStillChecking')} <small class="admin-field-help">{t('adAdminsOnly')}</small><textarea name="verificationNotes" rows="3" maxLength="800" defaultValue={center?.verification_notes ?? ''} /></label>
        </div>
      </section>

      {error && <p class="form-error" role="alert" key={error}>{error}</p>}
      <div class="center-compose-actions">
        <button type="button" class="alert-cancel-button" onClick={onClose}>{t('cancel')}</button>
        <button type="submit" class="add-alert-button" disabled={isSaving}>{isSaving && <span class="btn-spinner" aria-hidden="true" />}{center ? t('adSaveChanges') : t('adAddCenter')}</button>
      </div>
    </form>
  </Modal>
}

const SEVERITY_LEVELS = ['High', 'Medium', 'Low']
const SEVERITY_KEYS = { High: 'sevHigh', Medium: 'sevMedium', Low: 'sevLow' }

export function PointForm({ pointType, position, onClose, onSaved, lang = 'en' }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  // "Other info" must say what it is about ("Other, please specify"); the text
  // is the point's description, shown wherever the point is.
  const isOther = pointType === 'Other info'
  const [specifyError, setSpecifyError] = useState('')
  const typeName = t('adPointTypes')[pointType] ?? pointType

  const submit = async (event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const description = form.get('description').replace(/\s+/g, ' ').trim()
    if (isOther && description.length < 3) {
      setSpecifyError(t('adSpecifyNeeded'))
      event.currentTarget.elements.description.focus()
      return
    }
    setSpecifyError('')
    setIsSaving(true)
    setError('')
    try {
      const saved = await addMapPoint({
        name: form.get('name').trim(),
        pointType,
        severity: form.get('severity'),
        description: description || null,
        latitude: position.latitude,
        longitude: position.longitude,
      })
      onSaved(saved)
    } catch (saveError) {
      setError(saveError.message)
    } finally {
      setIsSaving(false)
    }
  }

  return <Modal title={t('adNewPoint', { type: typeName.toLowerCase() })} eyebrow={`${position.latitude.toFixed(5)}, ${position.longitude.toFixed(5)}`} onClose={onClose} closeLabel={t('close')}>
    <form class="alert-form" onSubmit={submit}>
      <label>{t('adName')}<input name="name" required minLength="2" maxLength="120" defaultValue={t('adPointDefaultNames')[pointType]} autoFocus /></label>
      {/* Preact ignores defaultValue on a select, so the default option is marked selected. */}
      <label>{t('adSeverity')}<select name="severity">{SEVERITY_LEVELS.map((level) => <option key={level} value={level} selected={level === (pointType === 'Danger zone' ? 'High' : 'Medium')}>{t(SEVERITY_KEYS[level])}</option>)}</select></label>
      {isOther
        ? <label class={specifyError ? 'has-error' : ''}>{t('adOtherSpecify')}
          <textarea name="description" rows="3" required maxLength="300" placeholder={t('adOtherSpecifyExample')} aria-invalid={specifyError ? true : undefined} aria-describedby={specifyError ? 'point-specify-error' : undefined} onInput={() => specifyError && setSpecifyError('')} />
          {specifyError && <small id="point-specify-error" class="field-error" role="alert">{specifyError}</small>}
        </label>
        : <label>{t('adPublicDetails')}<textarea name="description" rows="3" maxLength="300" placeholder={t('adPublicDetailsExample')} /></label>}
      {error && <p class="form-error" role="alert" key={error}>{error}</p>}
      <div class="alert-form-actions">
        <button type="button" class="alert-cancel-button" onClick={onClose}>{t('cancel')}</button>
        <button type="submit" class="add-alert-button" disabled={isSaving}>{isSaving && <span class="btn-spinner" aria-hidden="true" />}{t('adSavePoint')}</button>
      </div>
    </form>
  </Modal>
}

export { Modal }
