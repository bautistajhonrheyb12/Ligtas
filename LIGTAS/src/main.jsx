import { render } from 'preact'
import './fonts.css'
import './tokens.css'
import './index.css'
import { App } from './app.jsx'
import { OfflineNotice } from './components/OfflineNotice.jsx'
// Loaded first so the browser's one-time install offer is caught.
import './lib/install.js'

// The offline notice sits beside the app so it shows on every screen.
render(<><App /><OfflineNotice /></>, document.getElementById('app'))

// Offline support only in production builds; in development it would cache stale code.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
