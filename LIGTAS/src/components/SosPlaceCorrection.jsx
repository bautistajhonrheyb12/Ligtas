import { useRef, useState } from 'preact/hooks'
import { PinPicker } from './PinPicker.jsx'
import { translate } from '../lib/i18n.js'
import { nationalEmergency } from '../lib/hotlines.js'
import { correctSosLocation } from '../lib/supabase.js'
import { Icon, timeAgo } from '../lib/ui.jsx'

// "Change the place" on an open SOS: the reporter of an SOS for someone else,
// the team on the call, or an admin moves the pin or updates the landmark.
// The database decides who may change it, keeps the first place sent and every
// change, and tells the teams on the call (SOS location corrections migration).
export function SosPlaceCorrection({ report, lang = 'en', onChanged }) {
  const t = (key, vars) => translate(lang, key, vars)
  const [open, setOpen] = useState(false)
  const [pin, setPin] = useState(null)
  const [place, setPlace] = useState('')
  const [reason, setReason] = useState('')
  const [outside, setOutside] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(null)
  const inFlight = useRef(false)

  if (report.report_type !== 'SOS' || (report.status !== 'Pending' && report.status !== 'Verified')) return null

  const start = () => {
    // The emergency's place, never the reporter's live position.
    const latitude = report.corrected_latitude ?? report.sentLatitude ?? report.latitude
    const longitude = report.corrected_longitude ?? report.sentLongitude ?? report.longitude
    setPin(latitude != null && longitude != null ? { latitude, longitude } : null)
    setPlace(report.corrected_location || report.location || '')
    setReason('')
    setOutside(false)
    setStatus(null)
    setOpen(true)
  }

  const save = async () => {
    if (inFlight.current) return
    if (!pin && !place.trim()) {
      setStatus({ error: true, text: t('sosOtherWhereNeeded') })
      return
    }
    inFlight.current = true
    setBusy(true)
    setStatus(null)
    try {
      const result = await correctSosLocation({
        sosId: report.id, latitude: pin?.latitude ?? null, longitude: pin?.longitude ?? null, place, reason,
      })
      setStatus({ error: false, text: t(result?.changed ? 'sosPlaceSaved' : 'sosPlaceUnchanged') })
      if (result?.changed) {
        setOpen(false)
        onChanged?.(result)
      }
    } catch (failure) {
      const outsideArea = /outside Santa Maria/i.test(failure?.message ?? '')
      setStatus({ error: true, text: t(outsideArea ? 'sosOtherOutside' : 'sosPlaceFailed') })
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <div class="sos-place-correction">
    {report.location_corrected_at && <p class="section-hint"><Icon name="pin" size={13} /> {t('sosPlaceCorrected', { time: timeAgo(report.location_corrected_at, lang) })}</p>}
    {!open && <div class="sos-track-actions">
      <button type="button" class="sos-track-update" onClick={start}><Icon name="pin" size={15} /> {t('sosPlaceChange')}</button>
    </div>}
    {open && <>
      <div class="guest-pin-map sos-pin-map">
        <PinPicker t={t} position={pin} onChange={(next) => { setPin(next); setOutside(false); setStatus(null) }} onOutside={() => setOutside(true)} />
        <p class={`section-hint${outside ? ' is-error' : ''}`} role={outside ? 'alert' : undefined}>
          {outside
            ? <>{t('sosOtherOutside')} <a href={`tel:${nationalEmergency.number}`}><Icon name="phone" size={13} /> {t('sosCall911')}</a></>
            : t('sosPlaceHint')}
        </p>
      </div>
      <label class="sos-note">{t('sosPlaceText')}
        {/* Enter must not send the surrounding SOS update form. */}
        <input class="sos-update-input" type="text" maxLength="200" value={place} onInput={(event) => setPlace(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }} disabled={busy} />
      </label>
      <label class="sos-note">{t('sosPlaceReason')}
        <textarea class="sos-update-input" rows="2" maxLength="300" value={reason} onInput={(event) => setReason(event.currentTarget.value)} disabled={busy} />
      </label>
      <div class="sos-track-actions">
        <button type="button" class="sos-track-update" onClick={() => { setOpen(false); setStatus(null) }} disabled={busy}>{t('cancel')}</button>
        <button type="button" class="sos-update-send" onClick={save} disabled={busy}>
          {busy ? <span class="btn-spinner" aria-hidden="true" /> : <Icon name="check" size={15} />}
          {t('sosPlaceSave')}
        </button>
      </div>
    </>}
    {status && <p class={`sos-update-status${status.error ? ' is-error' : ''}`} role={status.error ? 'alert' : 'status'}>{status.text}</p>}
  </div>
}
