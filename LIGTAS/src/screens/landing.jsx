import { Icon } from '../lib/ui.jsx'

// The three hero slides, in order. Their text is in lib/i18n.js (landingSlides).
export const slides = [{ type: 'welcome' }, { type: 'map' }, { type: 'alerts' }]

function Pin({ x, y, label }) {
  return <div class="pin" style={{ left: `${x}%`, top: `${y}%` }}><span>{label}</span></div>
}

function MapPhoto({ alt }) {
  return <div class="map-photo-slot">
    <img src="/Map-index.webp" alt={alt} width="548" height="336" decoding="async" onError={(event) => { event.currentTarget.style.display = 'none' }} />
  </div>
}

export function IconPlaceholder({ name, label = 'Icon' }) {
  return <span class="asset-icon-placeholder"><span>{label}</span><img src={`/${name}.png`} alt="" onError={(event) => { event.currentTarget.style.display = 'none' }} /></span>
}


export function Illustration({ type, t }) {
  if (type === 'map') return <div class="map-visual" aria-hidden="true">
    <MapPhoto alt={t('artMapAlt')} />
    <span class="map-scan" />
    <span class="map-ping map-ping--high" style={{ left: '67%', top: '34%' }} />
    <span class="map-ping map-ping--medium" style={{ left: '24%', top: '64%' }} />
    <span class="map-ping map-ping--info" style={{ left: '86%', top: '22%' }} />
    <div class="flood-card"><strong>{t('artFloodWarning')}</strong><span>Brgy. Santa Maria · Tungkong Mangga Rd, Bulacan</span></div>
  </div>
  if (type === 'alerts') return <div class="alert-visual" aria-hidden="true">
    <div class="bell"><svg viewBox="0 0 24 24"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></div>
    <div class="alert-panel">

      <div class="alert-row"><i>☁</i><div><b>{t('artHeavyRain')}</b><span>Santa Maria, Bulacan<br/>{t('artToday')}</span></div></div>
      <hr />
      <div class="alert-row"><i><Icon name="droplet" size={14} /></i><div><b>{t('artFloodWarning')}</b><span>Santa Maria, Bulacan<br/>{t('artToday')}</span></div></div>
    </div>
  </div>
  return <div class="island-visual" aria-hidden="true">
    <div class="cloud cloud-one" /><div class="cloud cloud-two" />
    <div class="island"><span class="tree t1"/><span class="tree t2"/><span class="tree t3"/><span class="tree t4"/><span class="house h1"/><span class="house h2"/><Pin x={35} y={42} label=""/><Pin x={67} y={66} label=""/><Pin x={75} y={35} label=""/></div>
  </div>
}
