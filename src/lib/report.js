// Tells the database when a screen breaks (client_error, migration 0070), so a person hears about it instead of the
// user being left with a blank page and nobody knowing. Reporting never gets in the user's way: it runs in the
// background, gives up quietly, and skips what isn't a fault in the app (no signal, a release that just went out).
import { supabase } from './supabase'
import { isStaleChunk } from './chunks'

const NOT_OURS = /Failed to fetch|NetworkError|Load failed|network connection was lost|No connection\.|AbortError|operation was aborted|ResizeObserver loop|^Script error\.?$/i
const told = new Set()
let left = 20   // a broken screen can throw on every draw; one open tab reports at most 20 different errors

export function report(kind, error, extra = '') {
  try {
    const message = String(error?.message || error || '').slice(0, 500)
    if (!supabase || !message || NOT_OURS.test(message) || isStaleChunk(error) || error?.stale) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    const key = `${kind}|${message}`
    if (left <= 0 || told.has(key)) return
    told.add(key); left -= 1
    const p = {
      kind, message, stack: [String(error?.stack || ''), extra].filter(Boolean).join('\n').slice(0, 4000),
      path: window.location.pathname, release: typeof __RELEASE__ === 'string' ? __RELEASE__ : '', agent: String(navigator.userAgent || '').slice(0, 300),
    }
    Promise.resolve(supabase.rpc('client_error', { p })).catch(() => {})
  } catch { /* reporting must never break a screen */ }
}

// Errors nothing else caught: a thrown error in a click handler, a promise nobody waited on.
export function watchErrors() {
  window.addEventListener('error', (e) => { if (e.error || e.message) report('error', e.error || e.message) })
  window.addEventListener('unhandledrejection', (e) => report('promise', e.reason))
}
