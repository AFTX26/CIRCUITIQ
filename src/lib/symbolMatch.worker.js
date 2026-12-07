// Runs "Find all like this" (symbolMatch.js) off the main thread so the plans stay responsive while it looks.
import { findLike, inkFromRGBA } from './symbolMatch.js'

self.onmessage = (e) => {
  try {
    const { rgba, ...o } = e.data
    const ink = o.ink || inkFromRGBA(rgba, o.w, o.h)
    const res = findLike({ ...o, ink })
    self.postMessage({ ok: true, ...res })
  } catch (err) {
    self.postMessage({ ok: false, error: String(err?.message || err) })
  }
}
