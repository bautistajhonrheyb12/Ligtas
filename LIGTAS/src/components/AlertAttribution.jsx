const labels = {
  en: { authority: 'Issued by', source: 'Source', correction: 'Correction', all_clear: 'All-clear' },
  tl: { authority: 'Inilabas ng', source: 'Pinagmulan', correction: 'Pagwawasto', all_clear: 'Tapos na ang babala' },
}

export function AlertAttribution({ alert, lang }) {
  const t = labels[lang] ?? labels.en
  const hasSafeUrl = /^https:\/\/[^\s]+$/i.test(alert.sourceUrl ?? '')
  const hasSource = Boolean(alert.sourceName || hasSafeUrl)
  if (!alert.authority && !hasSource && alert.kind === 'advisory') return null
  return <p class="admin-field-help">
    {t[alert.kind] && <><strong>{t[alert.kind]}</strong>{(alert.authority || hasSource) && ' · '}</>}
    {alert.authority && <>{t.authority} {alert.authority}{hasSource && ' · '}</>}
    {hasSource && <>{t.source} {hasSafeUrl
      ? <a href={alert.sourceUrl} target="_blank" rel="noreferrer">{alert.sourceName || alert.sourceUrl}</a>
      : alert.sourceName}</>}
  </p>
}
