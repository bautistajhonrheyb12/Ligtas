import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'
import { hotlines } from './src/lib/hotlines.js'
import { contactCard, contactPath } from './src/lib/vcard.js'

// The hotlines' contact cards (/contacts/*.vcf), made from src/lib/hotlines.js
// so they can never differ from the numbers shown in the app.
function contactCards() {
  const files = () => new Map(hotlines.map((line) => [contactPath(line), contactCard(line)]))
  return {
    name: 'ligtas-contact-cards',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const card = files().get((request.url ?? '').split('?')[0])
        if (!card) return next()
        response.setHeader('Content-Type', 'text/vcard; charset=utf-8')
        response.end(card)
      })
    },
    generateBundle() {
      for (const [path, card] of files()) this.emitFile({ type: 'asset', fileName: path.slice(1), source: card })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [preact(), contactCards()],
  // Keep standard max-width/min-width media queries in production CSS so older
  // Android OEM browsers and mobile WebViews never drop responsive rules.
  build: {
    cssTarget: ['chrome90', 'safari15', 'firefox90'],
  },
})
