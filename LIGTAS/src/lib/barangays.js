// Inventory display names vary across official and local records.
export function barangayKey(name) {
  const key = (name ?? '').trim().toLowerCase()
    .replace(/^(?:brgy|barangay)(?:\.\s*|\s+)/, '')
    .replace(/^sta(?:\.\s*|\s+)/, 'santa')
    .replace(/[^a-z]/g, '')
  if (key === 'santotomas' || key === 'stotomas' || key === 'tabingbakod') return 'tabingbakod'
  return key
}
