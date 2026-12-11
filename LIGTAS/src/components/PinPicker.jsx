import { useEffect, useId, useRef } from 'preact/hooks'
import L from 'leaflet'
import { createLigtasMap, isRoughFix, removeLigtasMap, watchMapSize, zoomForAccuracy } from '../lib/map.js'
import { isInsideSantaMaria } from '../lib/santaMaria.js'

// Small map for choosing a location: tap to place the pin, drag to fine-tune.
// Pins can only be placed inside Santa Maria; a tap or drag outside calls
// onOutside so the form can say why nothing happened.
export function PinPicker({ t, position, onChange, onOutside }) {
  const hintId = useId()
  const mapRef = useRef(null)
  const mapInstanceRef = useRef(null)
  const markerRef = useRef(null)
  const circleRef = useRef(null)
  const onChangeRef = useRef(onChange)
  const onOutsideRef = useRef(onOutside)
  onChangeRef.current = onChange
  onOutsideRef.current = onOutside

  const selectPoint = ({ lat, lng }) => {
    if (!isInsideSantaMaria(lat, lng)) {
      onOutsideRef.current?.()
      return false
    }
    onChangeRef.current({ latitude: lat, longitude: lng })
    return true
  }

  useEffect(() => {
    const map = createLigtasMap(mapRef.current, position ? [position.latitude, position.longitude] : null, 16)
    map.on('click', (event) => selectPoint(event.latlng))
    const pickFromKeyboard = (event) => {
      if (event.key !== 'Enter' || event.target !== mapRef.current) return
      event.preventDefault()
      selectPoint(map.getCenter())
    }
    mapRef.current.addEventListener('keydown', pickFromKeyboard)
    const container = mapRef.current
    mapInstanceRef.current = map
    const stopWatching = watchMapSize(map, mapRef.current)
    return () => {
      stopWatching()
      container.removeEventListener('keydown', pickFromKeyboard)
      markerRef.current = null
      circleRef.current = null
      mapInstanceRef.current = null
      removeLigtasMap(map)
    }
  }, [])

  useEffect(() => {
    const map = mapInstanceRef.current
    if (!map) return
    circleRef.current?.remove()
    circleRef.current = null
    if (!position) {
      markerRef.current?.remove()
      markerRef.current = null
      return
    }
    const latLng = [position.latitude, position.longitude]
    const isGps = position.source === 'gps' && position.accuracy
    if (isGps && !isRoughFix(position.accuracy)) {
      circleRef.current = L.circle(latLng, { radius: position.accuracy, color: '#2f78b7', weight: 1, opacity: 0.5, fillColor: '#2f78b7', fillOpacity: 0.06, interactive: false }).addTo(map)
    }
    if (markerRef.current) {
      markerRef.current.setLatLng(latLng)
    } else {
      markerRef.current = L.marker(latLng, {
        draggable: true,
        keyboard: false,
        icon: L.divIcon({ className: 'pin-marker', html: '<span></span>', iconSize: [30, 38], iconAnchor: [15, 36] }),
      }).addTo(map)
      markerRef.current.on('dragstart', (event) => { event.target.startLatLng = event.target.getLatLng() })
      markerRef.current.on('dragend', (event) => {
        if (!selectPoint(event.target.getLatLng())) event.target.setLatLng(event.target.startLatLng)
      })
    }
    // A rough GPS fix is not zoomed down to one street.
    map.setView(latLng, isGps ? zoomForAccuracy(position.accuracy) : Math.max(map.getZoom(), 16))
  }, [position])

  return <div class="pin-picker-frame">
    <div class="pin-picker" ref={mapRef} tabIndex={0} role="region" aria-label={t('pinPickerMap')} aria-describedby={hintId} />
    <span class="pin-picker-reticle" aria-hidden="true" />
    <span class="pin-picker-keyboard-hint sr-only" id={hintId}>{t('pinPickerKeyboard')}</span>
  </div>
}
