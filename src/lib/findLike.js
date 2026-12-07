// "Find all like this" in the takeoff (Oct 18, 2026): draws the sheet at a fixed resolution (2 pixels per PDF point,
// whatever the zoom), then looks for the clicked symbol in a Web Worker (symbolMatch.js) so the page doesn't freeze.
// Results are points in PDF points with a confidence (0-1), ready to save as suggested marks.
import { findLike, inkFromRGBA } from './symbolMatch.js'

const MAX_SIDE = 4096          // big sheets are drawn a little coarser so the image stays a sensible size
const pageCache = new Map()   // `${docKey}:${page}` -> { rgba, w, h, ppt }: the last sheet looked at (up to ~45 MB)

async function pageImage(doc, docKey, pageIndex) {
  const key = `${docKey}:${pageIndex}`
  if (pageCache.has(key)) return pageCache.get(key)
  const page = await doc.getPage(pageIndex + 1)
  const vp1 = page.getViewport({ scale: 1 })
  const ppt = Math.min(2, MAX_SIDE / Math.max(vp1.width, vp1.height))
  const vp = page.getViewport({ scale: ppt })
  const c = document.createElement('canvas')
  c.width = Math.floor(vp.width); c.height = Math.floor(vp.height)
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height)
  await page.render({ canvasContext: ctx, viewport: vp }).promise
  const img = { rgba: ctx.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height, ppt }
  pageCache.set(key, img)
  while (pageCache.size > 1) pageCache.delete(pageCache.keys().next().value)
  return img
}

function inWorker(msg) {
  return new Promise((resolve, reject) => {
    let w
    try { w = new Worker(new URL('./symbolMatch.worker.js', import.meta.url), { type: 'module' }) } catch (e) { reject(e); return }
    w.onmessage = (e) => { w.terminate(); if (e.data?.ok) resolve(e.data); else reject(new Error(e.data?.error || 'The search stopped.')) }
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'The search stopped.')) }
    w.postMessage(msg, [msg.rgba.buffer])
  })
}

// opts: { at: [x, y], box, exclude: [{x, y, w, h}], skip: [[x, y]], minScore }
// Returns { matches: [{ x, y, score }], skipped, ms (whole thing), matchMs (the search alone) }.
export async function findOnSheet(doc, docKey, sheet, opts) {
  const t0 = performance.now()
  const img = await pageImage(doc, docKey, sheet.page_index)
  const msg = { rgba: img.rgba.slice(), w: img.w, h: img.h, ppt: img.ppt, at: opts.at, box: opts.box, exclude: opts.exclude || [], skip: opts.skip || [], minScore: opts.minScore ?? 0.55 }
  let res
  try { res = await inWorker(msg) } catch {
    // no module workers (very old browser): run it here
    res = findLike({ ...msg, rgba: undefined, ink: inkFromRGBA(img.rgba, img.w, img.h) })
  }
  return { ...res, matchMs: res.ms, ms: Math.round(performance.now() - t0) }
}
