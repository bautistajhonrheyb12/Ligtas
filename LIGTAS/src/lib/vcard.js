// Contact cards (.vcf) for the official hotlines, so people can save them on
// their phone. Made from lib/hotlines.js only: vite.config.js writes one file
// per hotline to /contacts/ at build time, and the app links to it (or, when
// offline, builds the same card in the browser). Opening a card starts the
// phone's own "add contact" screen; LIGTAS never learns whether it was saved.

const ORG = 'Municipality of Santa Maria, Bulacan'

export const contactSlug = (line) => line.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

export const contactPath = (line) => `/contacts/${contactSlug(line)}.vcf`

// vCard 3.0 text values: escape \ , ; and line breaks.
const text = (value) => String(value).replace(/\\/g, '\\\\').replace(/,/g, '\\,').replace(/;/g, '\\;').replace(/\r?\n/g, '\\n')

export function contactCard(line) {
  const name = /Santa Maria/.test(line.name) ? line.name : `${line.name} (Santa Maria)`
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${text(name)}`,
    `N:${text(name)};;;;`,
    `ORG:${text(ORG)}`,
    `TEL;TYPE=CELL,VOICE:${line.number}`,
    `NOTE:${text(`${line.description}. Official hotline listed in LIGTAS.`)}`,
    'END:VCARD',
    '',
  ].join('\r\n')
}
