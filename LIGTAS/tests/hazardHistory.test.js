import assert from 'node:assert/strict'
import test from 'node:test'
import { filterOptions, filterSites, groupByPoint, historyPopupHtml, incidentDateText } from '../src/lib/hazardHistory.js'

const source = [{ outlet: 'Test News', title: 'Test', url: 'https://example.com/a' }]
const sites = [
  { code: 'SM-LOC-002', name: 'Barangay Tumana', barangay: 'Tumana', latitude: 14.8119, longitude: 120.9722, precision: 'approximate', incidents: [
    { code: 'SM-INC-028', hazard_types: ['Flood'], incident_date: '2026-08-29', verification: 'partial', description: 'One of 7 barangays reported flooded.', sources: source },
    { code: 'SM-INC-001', hazard_types: ['Flood'], incident_date: '2011-07-30', verification: 'verified', description: 'Tumana flooded.', sources: source },
  ] },
  { code: 'SM-LOC-003', name: 'Macaiban Road', barangay: 'San Jose Patag', latitude: 14.8262, longitude: 120.9809, precision: 'approximate', incidents: [
    { code: 'SM-INC-004', hazard_types: ['Impassable road / bridge'], incident_date: '2018-07-17', verification: 'verified', description: 'Not accessible to light vehicles.', sources: source },
  ] },
  { code: 'SM-LOC-004', name: 'Sitio Gulod', barangay: 'San Jose Patag', latitude: 14.8262, longitude: 120.9809, precision: 'approximate', incidents: [
    { code: 'SM-INC-006', hazard_types: ['Landslide / rockslide'], incident_date: '2018-11-30', verification: 'verified', description: 'Boulders fell <b>on a house</b>.', sources: source },
  ] },
  { code: 'SM-LOC-010', name: 'Bagbaguin', barangay: 'Bagbaguin', latitude: 14.8175, longitude: 120.956, precision: 'approximate', incidents: [
    { code: 'SM-INC-002', hazard_types: ['Flood'], incident_date: '2015-07-10', date_is_report: true, verification: 'verified', description: 'Families evacuated.', sources: source },
  ] },
]
const t = (key, vars) => ({ historyDateReported: `reported ${vars?.date}`, historyTypes: { Flood: 'Flood' } })[key] ?? key

test('filters keep only matching incidents and drop places left empty', () => {
  assert.deepEqual(filterSites(sites, { type: 'Landslide / rockslide' }).map((site) => site.code), ['SM-LOC-004'])
  assert.deepEqual(filterSites(sites, { barangay: 'San Jose Patag' }).map((site) => site.code), ['SM-LOC-003', 'SM-LOC-004'])
  assert.deepEqual(filterSites(sites, { verification: 'partial' }).map((site) => site.code), ['SM-LOC-002'])
  const tumana2011 = filterSites(sites, { year: '2011' })
  assert.deepEqual(tumana2011.map((site) => site.incidents.map((incident) => incident.code)), [['SM-INC-001']])
  // A date known only from the news report still counts in its year.
  assert.deepEqual(filterSites(sites, { year: 2015 }).map((site) => site.code), ['SM-LOC-010'])
  assert.equal(filterSites(sites, { type: 'Flood', barangay: 'Bagbaguin', year: '2026' }).length, 0)
  assert.equal(filterSites(sites, {}).length, 4)
})

test('filter choices come from the records; years newest first', () => {
  const options = filterOptions(sites)
  assert.deepEqual(options.years, [2026, 2018, 2015, 2011])
  assert.deepEqual(options.types, ['Flood', 'Impassable road / bridge', 'Landslide / rockslide'])
  assert.deepEqual(options.barangays, ['Bagbaguin', 'San Jose Patag', 'Tumana'])
  assert.deepEqual(options.verifications, ['verified', 'partial'])
})

test('places at the same point share one pin; places without a pin are left out', () => {
  const pins = groupByPoint([...sites, { code: 'SM-LOC-011', latitude: null, longitude: null, precision: 'unplaced', incidents: [] }])
  assert.equal(pins.length, 3)
  const shared = pins.find((pin) => pin.sites.length === 2)
  assert.deepEqual(shared.sites.map((site) => site.code), ['SM-LOC-003', 'SM-LOC-004'])
  assert.equal(shared.count, 2)
  assert.equal(shared.precision, 'approximate')
  assert.equal(pins.find((pin) => pin.sites[0].code === 'SM-LOC-002').group, 'water')
})

test('dates read as the day, a range, or the date of the report', () => {
  assert.match(incidentDateText({ incident_date: '2011-07-30' }, { t }), /30.*Jul.*2011|Jul.*30.*2011/)
  assert.match(incidentDateText({ incident_date: '2020-11-13', incident_end: '2020-11-14' }, { t }), / – /)
  assert.match(incidentDateText({ incident_date: '2015-07-10', date_is_report: true }, { t }), /^reported /)
})

test('the panel always carries the notice and escapes record text', () => {
  const html = historyPopupHtml(groupByPoint(sites).find((pin) => pin.sites.length === 2), { t })
  assert.match(html, /historyNotice/)
  assert.ok(!html.includes('<b>on a house</b>'))
  assert.match(html, /&lt;b&gt;on a house&lt;\/b&gt;/)
  assert.match(html, /href="https:\/\/example.com\/a" target="_blank" rel="noreferrer noopener"/)
})

test('source links allow https:// only and render unsafe schemes as plain text (AUD-55)', () => {
  const badSites = [{
    code: 'SM-LOC-999',
    name: 'Test Spot',
    barangay: 'Poblacion',
    latitude: 14.8186,
    longitude: 120.9572,
    precision: 'exact',
    incidents: [{
      code: 'SM-INC-999',
      hazard_types: ['Flood'],
      incident_date: '2026-01-01',
      verification: 'verified',
      description: 'Water rose.',
      sources: [
        { outlet: 'BadOutlet', title: 'Bad', url: 'javascript:alert(1)' },
        { outlet: 'PlainHttp', title: 'Plain', url: 'http://example.com' },
        { outlet: 'SafeHttps', title: 'Good', url: 'https://example.org/report' },
      ],
    }],
  }]
  const [pin] = groupByPoint(badSites)
  const html = historyPopupHtml(pin, { t })
  assert.doesNotMatch(html, /javascript:alert/)
  assert.doesNotMatch(html, /href="http:\/\/example\.com"/)
  assert.match(html, /BadOutlet, PlainHttp/)
  assert.match(html, /href="https:\/\/example\.org\/report"/)
})
