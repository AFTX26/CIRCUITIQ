import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

// __RELEASE__ tells which deploy the app came from (Netlify sets COMMIT_REF during builds).
// The service worker keeps the app's own files on the phone so it opens with no signal. It is written at build
// time with the list of files and the release, so each deploy replaces the last. Big libraries used only in the
// office (PDF reader, spreadsheet writer, maps) are fetched when needed, not kept.
const REL = (process.env.COMMIT_REF || String(Date.now())).slice(0, 12)
const sw = (files) => `const V = 'ciq-${REL}', FILES = ${JSON.stringify(files)}
self.addEventListener('install', (e) => e.waitUntil((async () => { const c = await caches.open(V); await c.add(new Request('/index.html', { cache: 'reload' })); await Promise.allSettled(FILES.map((u) => c.add(u))); self.skipWaiting() })()))
self.addEventListener('activate', (e) => e.waitUntil((async () => { for (const k of await caches.keys()) if (k !== V && k.startsWith('ciq-')) await caches.delete(k); await self.clients.claim() })()))
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url)
  if (r.method !== 'GET' || u.origin !== self.location.origin || u.pathname === '/sw.js') return
  if (r.mode === 'navigate') { e.respondWith((async () => { try { const net = await fetch(r); if (net.ok) (await caches.open(V)).put('/index.html', net.clone()); return net } catch { return (await caches.match('/index.html')) || Response.error() } })()); return }
  if (u.pathname.startsWith('/assets/') || /\\.(png|svg|webmanifest)$/.test(u.pathname)) e.respondWith((async () => { const hit = await caches.match(r); if (hit) return hit; const net = await fetch(r); if (net.ok) (await caches.open(V)).put(r, net.clone()); return net })())
})
`
const offlinePlugin = { name: 'ciq-offline', apply: 'build', generateBundle(_, bundle) {
  const files = Object.keys(bundle).filter((f) => /\.(js|css)$/.test(f) && !/pdf|exceljs|leaflet/.test(f)).map((f) => '/' + f).concat(['/manifest.webmanifest', '/icon-192.png', '/favicon.svg'])
  this.emitFile({ type: 'asset', fileName: 'sw.js', source: sw(files) })
} }

export default defineConfig({
  plugins: [react(), offlinePlugin],
  // VISUAL=1 (qa/visual only): swap the Supabase client for one that talks to the local test database.
  resolve: process.env.VISUAL ? { alias: [{ find: /^(\.\.?\/)+(lib\/)?supabase$/, replacement: path.resolve('qa/visual/browserSupabase.js') }] } : {},
  define: { __RELEASE__: JSON.stringify((process.env.COMMIT_REF || 'dev').slice(0, 7)) },
})
