// Photos from a phone camera are 3 to 12 MB, and newer phones take 24 to 48 megapixels. Before upload each one is
// redrawn smaller (still plenty to see a wall box clearly), and a small copy is made to sit inside change orders,
// room photos and the signing page.
//
// Phones differ in how they will hand a photo to the page, so the photo is opened three ways in turn: the fast reader
// with the camera's rotation applied, the fast reader plain, and the ordinary <img> every browser has. Only when all
// three fail is the photo unreadable.
const viaImg = (file) => new Promise((ok, no) => {
  const url = URL.createObjectURL(file); const img = new Image()
  img.onload = () => ok({ src: img, w: img.naturalWidth, h: img.naturalHeight, done: () => URL.revokeObjectURL(url) })
  img.onerror = () => { URL.revokeObjectURL(url); no(new Error('not an image this browser can show')) }
  img.src = url
})
async function open(file) {
  if (typeof createImageBitmap === 'function') {
    for (const opts of [{ imageOrientation: 'from-image' }, undefined]) {
      try { const b = opts ? await createImageBitmap(file, opts) : await createImageBitmap(file); if (b?.width) return { src: b, w: b.width, h: b.height, done: () => b.close?.() } } catch { /* try the next way */ }
    }
  }
  return viaImg(file)
}
function scaled(src, w, h, edge) {
  const k = Math.min(1, edge / Math.max(w, h)), c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k))
  const g = c.getContext('2d'); if (!g) throw new Error('no canvas')
  g.drawImage(src, 0, 0, c.width, c.height)
  return c
}
// → { file (JPEG, longest side 1800px), thumb (data URL, longest side 420px, kept well under the size the database
// accepts) }. If the browser can't read the image at all (some HEIC files), the original goes up as it is and there
// is no small copy.
export async function preparePhoto(file) {
  let o
  try {
    o = await open(file)
    const big = scaled(o.src, o.w, o.h, 1800)
    let thumb = ''
    for (const [edge, q] of [[420, 0.6], [360, 0.5], [280, 0.45]]) { thumb = scaled(big, big.width, big.height, edge).toDataURL('image/jpeg', q); if (thumb.startsWith('data:image/') && thumb.length < 150000) break }
    if (!thumb.startsWith('data:image/jpeg') || thumb.length >= 200000) throw new Error('no small copy')
    const blob = await new Promise((ok) => big.toBlob(ok, 'image/jpeg', 0.82))
    return { file: blob ? new File([blob], `${(file.name || 'photo').replace(/\.[^.]+$/, '')}.jpg`, { type: 'image/jpeg' }) : file, thumb }
  } catch { return { file, thumb: null } } finally { try { o?.done() } catch { /* already gone */ } }
}
