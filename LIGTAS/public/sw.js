// LIGTAS service worker: keeps the app shell and recently viewed map tiles
// available offline. Live data (alerts, centers, reports) is cached by the app
// itself in localStorage, so Supabase requests always go to the network here.
const SHELL_CACHE = 'ligtas-shell-v1'
const TILE_CACHE = 'ligtas-tiles-v1'
const MAX_TILES = 400
const SHELL_FILES = ['/', '/manifest.webmanifest', '/LigtasLogo.webp', '/icon-192.png', '/icon-512.png', '/fonts/dm-sans-latin.woff2', '/fonts/manrope-latin.woff2', '/theme-init.js']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_FILES)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => /^ligtas-(?:shell|tiles)-v\d+$/.test(key) && ![SHELL_CACHE, TILE_CACHE].includes(key))
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

// Tiles saved before LIGTAS moved to OpenStreetMap's single address
// (tile.openstreetmap.org) are stored under a., b. or c.; they still count.
async function oldTileCopy(cache, url) {
  if (url.hostname !== 'tile.openstreetmap.org') return undefined
  for (const sub of ['a', 'b', 'c']) {
    const found = await cache.match(`https://${sub}.tile.openstreetmap.org${url.pathname}`)
    if (found) return found
  }
  return undefined
}

// Built code files (/assets/…) get new names with every LIGTAS update, so old
// ones would pile up on the phone. After each page load, the files of the
// current version (named in the page, and in the saved code files it loads)
// and of the version before it are kept; other saved /assets/ files are
// removed. Files saved while this runs are never removed, so a code file the
// new page is loading right now stays for offline use.
const ASSET_LISTS = '/__ligtas/asset-lists'
const ASSET_REF = /[\w-]+(?:\.[\w-]+)*\.(?:js|css|woff2|webp|png|jpe?g|svg)/g

async function pruneAssets(html) {
  const cache = await caches.open(SHELL_CACHE)
  const before = await cache.keys()
  const queue = [...html.matchAll(/\/assets\/([\w.-]+)/g)].map((match) => match[1])
  const entry = queue.find((name) => /^index-[\w-]+\.js$/.test(name))
  // Without the main code file's name the version is unknown: keep everything.
  if (!entry) return
  const keep = new Set()
  while (queue.length) {
    const name = queue.pop()
    if (keep.has(name)) continue
    keep.add(name)
    if (!/\.(?:js|css)$/.test(name)) continue
    let saved = await cache.match(`/assets/${name}`)
    // The main code file names every other one. On a first visit it loaded
    // before this helper took over, so it may not be saved yet: save it now
    // (the page needs it anyway), or keep everything if it cannot be read.
    if (!saved && name === entry) {
      const response = await fetch(`/assets/${name}`).catch(() => null)
      if (!response?.ok) return
      await cache.put(`/assets/${name}`, response.clone())
      saved = response
    }
    if (!saved) continue
    for (const match of (await saved.text()).matchAll(ASSET_REF)) queue.push(match[0])
  }
  const savedLists = await cache.match(ASSET_LISTS)
  const lists = savedLists ? await savedLists.json().catch(() => ({})) : {}
  const previous = lists.entry && lists.entry !== entry ? lists.current : lists.previous
  const next = { entry, current: [...keep], previous: previous ?? [] }
  await cache.put(ASSET_LISTS, new Response(JSON.stringify(next), { headers: { 'content-type': 'application/json' } }))
  const allowed = new Set([...next.current, ...next.previous])
  await Promise.all(before
    .filter((request) => {
      const { pathname } = new URL(request.url)
      return pathname.startsWith('/assets/') && !allowed.has(pathname.slice('/assets/'.length))
    })
    .map((request) => cache.delete(request)))
}

async function trimCache(name, maxEntries) {
  const cache = await caches.open(name)
  const keys = await cache.keys()
  await Promise.all(keys.slice(0, Math.max(keys.length - maxEntries, 0)).map((key) => cache.delete(key)))
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)

  // Contact cards (/contacts/*.vcf, Save contact on a hotline) open the
  // phone's add-contact screen: left to the browser, never the app shell.
  // (Offline, the app makes the card itself.)
  if (url.origin === self.location.origin && url.pathname.startsWith('/contacts/')) return

  // Page loads: try the network first so updates arrive, fall back to the cached shell.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          // Only the app page itself becomes the offline copy: an error page
          // or another file must never replace it.
          if (response.ok && (response.headers.get('content-type') ?? '').includes('text/html')) {
            const copy = response.clone()
            event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.put('/', copy)).catch(() => {}))
            event.waitUntil(response.clone().text().then(pruneAssets).catch(() => {}))
          }
          return response
        })
        .catch(async () => (await caches.match('/')) || Response.error()),
    )
    return
  }

  // Map tiles: serve the saved copy instantly and refresh it in the background.
  if (/^(?:[abc]\.)?tile\.openstreetmap\.org$/.test(url.hostname)) {
    event.respondWith(
      caches.open(TILE_CACHE).then(async (cache) => {
        const cached = (await cache.match(request)) ?? (await oldTileCopy(cache, url))
        const network = fetch(request)
          .then(async (response) => {
            if (response.ok && response.type !== 'opaque') {
              await cache.put(request, response.clone())
              await trimCache(TILE_CACHE, MAX_TILES)
            }
            return response
          })
          .catch(() => cached)
        if (cached) {
          event.waitUntil(network.catch(() => {}))
          return cached
        }
        return network
      }),
    )
    return
  }

  if (url.origin !== self.location.origin) return
  const save = (response) => {
    if (response.ok) {
      const copy = response.clone()
      caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy))
    }
    return response
  }

  // Built code files have new names with every update, so a saved copy never
  // goes stale: use it.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then((cached) => cached ?? fetch(request).then(save)))
    return
  }

  // Files that keep their name (icons, logo, fonts, the theme script, the
  // manifest): use the saved copy at once and refresh it in the background, so
  // a changed file reaches the phone by the next visit.
  if (SHELL_FILES.includes(url.pathname) || /\.(png|svg|webp|woff2)$/.test(url.pathname)) {
    const refresh = fetch(request, { cache: 'no-cache' }).then(save)
    event.respondWith(caches.match(request).then((cached) => cached ?? refresh))
    event.waitUntil(refresh.catch(() => {}))
  }
})

// ---------------------------------------------------------------------------
// Push notifications (sent by the send-push server function). They arrive even
// when LIGTAS is closed; the message is encrypted so only this phone can read it.
self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { body: event.data ? event.data.text() : '' }
  }
  const urgent = Boolean(data.urgent)
  event.waitUntil(self.registration.showNotification(data.title || 'LIGTAS', {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/badge-96.png',
    tag: data.tag || undefined,
    // A newer update about the same report replaces the older one, and still alerts.
    renotify: Boolean(data.tag),
    // SOS calls and high alerts stay on screen until they are tapped.
    requireInteraction: urgent,
    vibrate: urgent ? [300, 120, 300, 120, 300] : [200],
    timestamp: data.at || Date.now(),
    data: { url: data.url || '/' },
  }))
})

// Tapping a notification opens LIGTAS, or brings it forward if it is open.
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  let targetUrl = new URL('/', self.location.origin)
  try {
    const candidate = new URL(event.notification.data?.url || '/', self.location.origin)
    if (candidate.origin === self.location.origin) targetUrl = candidate
  } catch {
    // Malformed notification URL stays on the app origin root.
  }
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
    const open = windows.find((client) => client.url.startsWith(self.location.origin))
    if (open) {
      if ('navigate' in open && open.url !== targetUrl.href) {
        await open.navigate(targetUrl.href).catch(() => {})
      }
      return open.focus()
    }
    return self.clients.openWindow(targetUrl.href)
  }))
})
