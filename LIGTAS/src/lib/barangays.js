// Inventory display names vary across official and local records.
export function barangayKey(name) {
  const key = (name ?? '').toLowerCase().replace(/[^a-z]/g, '')
  if (key === 'santotomas' || key === 'stotomas' || key === 'tabingbakod') return 'tabingbakod'
  return key
}
