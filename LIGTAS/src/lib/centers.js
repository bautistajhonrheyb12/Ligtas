// Evacuation center details shared by every screen: whether a center is an
// official evacuation center or a temporary site, what kind of facility it is,
// and how sure we are of its capacity and map location. Estimates are always
// shown as estimates, and a capacity nobody has established is shown as
// unconfirmed, never as a number.

// Santa Maria's 24 barangays, as the evacuation center inventory names them
// ("Sto. Tomas" was formerly Tabing Bakod).
export const BARANGAYS = [
  'Bagbaguin', 'Balasing', 'Buenavista', 'Bulac', 'Camangyanan', 'Catmon', 'Caypombo', 'Caysio',
  'Guyong', 'Lalakhan', 'Mag-asawang Sapa', 'Mahabang Parang', 'Manggahan', 'Parada', 'Poblacion',
  'Pulong Buhangin', 'San Gabriel', 'San Jose Patag', 'San Vicente', 'Santa Clara', 'Santa Cruz',
  'Santo Tomas', 'Silangan', 'Tumana',
]

export const FACILITY_TYPES = ['evacuation_center', 'covered_court', 'school', 'chapel', 'barangay_hall', 'other']
export const ACCESSIBILITY_STATUSES = ['unknown', 'wheelchair_accessible', 'limited']
export const OCCUPANT_LIMIT = 100000
const FACILITY_LABELS = {
  en: { evacuation_center: 'Evacuation center', covered_court: 'Covered court', school: 'School', chapel: 'Chapel', barangay_hall: 'Barangay hall', other: 'Other facility' },
  tl: { evacuation_center: 'Evacuation center', covered_court: 'Covered court', school: 'Paaralan', chapel: 'Kapilya', barangay_hall: 'Barangay hall', other: 'Ibang pasilidad' },
}
export const facilityTypeLabel = (type, lang = 'en') => (FACILITY_LABELS[lang] ?? FACILITY_LABELS.en)[type] ?? FACILITY_LABELS.en.other

// MDRRMO guidance for estimating capacity when no official figure exists.
// These are starting points, not measured limits.
export const CAPACITY_GUIDES = [
  { id: 'court', label: 'Covered court', low: 100, high: 150 },
  { id: 'large-chapel', label: 'Larger chapel', low: 100, high: 150 },
  { id: 'small-chapel', label: 'Smaller chapel', low: 50, high: 100 },
]
export const MDRRMO_GUIDANCE = 'MDRRMO guidance'

export const isOfficial = (center) => center.classification === 'official'
// Centers saved before classification existed have none.
export const classificationOf = (center) => center.classification ?? null

// The capacity as { status, low, high }: documented (low = high = the official
// figure), estimated (a range) or unverified (no numbers).
export function centerCapacity(center) {
  const status = center.capacity_status ?? (center.capacity != null ? 'documented' : 'unverified')
  if (status === 'documented' && center.capacity != null) return { status, low: center.capacity, high: center.capacity }
  if (status === 'estimated' && center.capacity != null) return { status, low: center.capacity, high: center.capacity_max ?? center.capacity }
  return { status: 'unverified', low: null, high: null }
}

// How full a center is. With an estimate, fullness is measured against the low
// end, so a center reads "near capacity" early rather than late.
export function centerLoad(center) {
  const { status, low, high } = centerCapacity(center)
  const occupancyRecorded = Boolean(center.occupancy_updated_at)
  if (status === 'unverified') return { status, level: 'unknown', availability: center.is_open ? 'unknown' : 'closed', occupancyRecorded, percent: null, spaceLow: null, spaceHigh: null }
  const ratio = low > 0 ? center.occupants / low : null
  const spaceLow = Math.max(low - center.occupants, 0)
  const spaceHigh = Math.max(high - center.occupants, 0)
  const availability = !center.is_open ? 'closed' : !spaceHigh ? 'full' : !occupancyRecorded ? 'unknown' : ratio >= 0.85 ? 'nearFull' : 'available'
  return {
    status,
    availability,
    occupancyRecorded,
    level: { closed: 'closed', full: 'critical', nearFull: 'busy', available: 'open', unknown: 'unknown' }[availability],
    percent: ratio === null ? null : Math.min(100, Math.round(ratio * 100)),
    spaceLow,
    spaceHigh,
  }
}

export function centerAvailabilityKey(center, load = centerLoad(center)) {
  const { availability, status } = load
  if (availability === 'closed') return 'closed'
  if (availability === 'full') return status === 'estimated' ? 'capFullEstimated' : 'capFull'
  if (availability === 'nearFull') return status === 'estimated' ? 'capNearFullEstimated' : 'capNearFull'
  if (availability === 'available') return status === 'estimated' ? 'capAvailableEstimated' : 'capOpen'
  return status === 'unverified' ? 'capUnknown' : 'capOccupancyUnknown'
}

export const hasPin = (center) => {
  if (!center || center.latitude == null || center.longitude == null) return false
  const lat = Number(center.latitude)
  const lng = Number(center.longitude)
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
    && !(lat === 0 && lng === 0)
}
export const locationStatusOf = (center) => center?.location_status ?? (hasPin(center) ? 'unconfirmed' : 'unknown')
export const isConfirmedCenter = (center) => hasPin(center) && locationStatusOf(center) === 'confirmed'
export const canNavigateToCenter = (center) => isConfirmedCenter(center) && Boolean(center.is_open) && centerLoad(center).availability !== 'full'

// Many facilities share a generic name ("Covered Court"), so lists add the
// barangay unless the name already says it.
export function centerTitle(center) {
  const barangay = center.barangay
  if (!barangay) return center.name
  const plain = (text) => text.toLowerCase().replace(/^sta\.?\s/, 'santa ').replace(/^sto\.?\s/, 'santo ')
  const name = center.name.toLowerCase().replace(/\bsta\.?\s/g, 'santa ').replace(/\bsto\.?\s/g, 'santo ')
  return name.includes(plain(barangay)) ? center.name : `${center.name}, ${barangay}`
}

// The same facility: same barangay and the same name ignoring case, spaces and
// punctuation (the database refuses these too).
const nameKey = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '')
export function findDuplicate(centers, { id, name, barangay }) {
  return centers.find((center) => center.id !== id && nameKey(center.name) === nameKey(name) && (center.barangay ?? '') === (barangay ?? '')) ?? null
}

// Phone numbers as written ("0961-074-1391 / 0931-725-9296"), for tap-to-call.
export function contactNumbers(center) {
  return (center.contact_numbers ?? '').split(/\s*[/,;]\s*/).map((text) => text.trim()).filter(Boolean)
    .map((text) => ({ text, tel: text.replace(/[^\d+]/g, '') }))
    .filter((number) => number.tel.length >= 7)
}

// Counts for summaries; estimated and documented capacity are kept apart.
export function centerSummary(centers) {
  const sum = { total: centers.length, official: 0, temporary: 0, unclassified: 0, open: 0, onMap: 0, pinConfirmed: 0, needsLocation: 0,
    documented: { count: 0, capacity: 0 }, estimated: { count: 0, low: 0, high: 0 }, unverified: 0, sheltered: 0 }
  for (const center of centers) {
    const kind = classificationOf(center)
    if (kind === 'official') sum.official++
    else if (kind === 'temporary') sum.temporary++
    else sum.unclassified++
    if (center.is_open) sum.open++
    if (hasPin(center)) sum.onMap++
    else sum.needsLocation++
    if (locationStatusOf(center) === 'confirmed') sum.pinConfirmed++
    const { status, low, high } = centerCapacity(center)
    if (status === 'documented') { sum.documented.count++; sum.documented.capacity += low }
    else if (status === 'estimated') { sum.estimated.count++; sum.estimated.low += low; sum.estimated.high += high }
    else sum.unverified++
    sum.sheltered += center.occupants ?? 0
  }
  return sum
}

export const formatRange = (low, high) => (low === high ? low.toLocaleString() : `${low.toLocaleString()}–${high.toLocaleString()}`)

// An address as people read it. Addresses copied from Google Maps can start
// with a plus code ("RXQG+VRH, Santa Maria, Bulacan"): the code is split off
// (shown separately, for Google Maps), "Brgy" leftovers and the postcode are
// dropped, and the barangay is added when the address does not name it.
const LEADING_PLUS_CODE = /^\s*([23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3})\s*,?\s*/i
const plainName = (text) => text.toLowerCase().replace(/\bsta\.?\s/g, 'santa ').replace(/\bsto\.?\s/g, 'santo ')
export function addressParts(center) {
  const location = center.location ?? ''
  const match = location.match(LEADING_PLUS_CODE)
  const plusCode = match ? match[1].toUpperCase() : null
  let text = (match ? location.slice(match[0].length) : location)
    .replace(/\s*\bBrgy\.?\s*(?=,|$)/gi, '')
    .replace(/,\s*\d{4}\s+Bulacan\b/i, ', Bulacan')
    .replace(/\s*,\s*(?=,)/g, '')
    .replace(/^[\s,]+|[\s,]+$/g, '')
  const meaningful = text.replace(/santa maria|sta\.? maria|bulacan|[\s,]/gi, '')
  const barangay = center.barangay
  if (!meaningful) text = [barangay, 'Santa Maria, Bulacan'].filter(Boolean).join(', ')
  else {
    if (barangay && !plainName(text).includes(plainName(barangay))) {
      const town = text.search(/,\s*(santa|sta\.?)\s+maria\b/i)
      text = town >= 0 ? `${text.slice(0, town)}, ${barangay}${text.slice(town)}` : `${text}, ${barangay}`
    }
    if (!/(santa|sta\.?)\s+maria/i.test(text)) text += ', Santa Maria'
  }
  return { plusCode, text }
}

// A Google Maps link for checking or finding a center: its pin, else its plus code.
export function googleMapsUrl(center) {
  if (hasPin(center)) return `https://www.google.com/maps/search/?api=1&query=${center.latitude},${center.longitude}`
  const { plusCode } = addressParts(center)
  return plusCode ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${plusCode} Santa Maria, Bulacan`)}` : null
}
