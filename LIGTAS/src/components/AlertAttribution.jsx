const labels = {
  en: { authority: 'Issued by', source: 'Source', correction: 'Correction', all_clear: 'All-clear' },
  tl: { authority: 'Inilabas ng', source: 'Pinagmulan', correction: 'Pagwawasto', all_clear: 'Tapos na ang babala' },
}

export function AlertAttribution({ alert, lang }) {
  const t = labels[lang] ?? labels.en
  if (!alert.authority && !alert.sourceName && alert.kind === 'advisory') return null
  return <p class="admin-field-help">
    {t[alert.kind] && <><strong>{t[alert.kind]}</strong>{(alert.authority || alert.sourceName) && ' · '}</>}
    {alert.authority && <>{t.authority} {alert.authority}{alert.sourceName && ' · '}</>}
    {alert.sourceName && <>{t.source} {/^https:\/\/[^\s]+$/i.test(alert.sourceUrl ?? '')
      ? <a href={alert.sourceUrl} target="_blank" rel="noreferrer">{alert.sourceName}</a>
      : alert.sourceName}</>}
  </p>
}
