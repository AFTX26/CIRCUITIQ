// Photos from a phone camera are 3 to 12 MB. Before upload each one is redrawn smaller (still plenty to see a wall
// box clearly), and a small copy is made to sit inside change orders and the signing page.
async function draw(file, edge, quality) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const k = Math.min(1, edge / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k)
  const c = document.createElement('canvas'); c.width = w; c.height = h
  c.getContext('2d').drawImage(bmp, 0, 0, w, h); bmp.close?.()
  return { canvas: c, quality }
}
// → { file (JPEG, longest side 1800px), thumb (data URL, longest side 420px) }. If the browser can't read the image
// (some HEIC files), the original goes up as it is and there is no small copy.
export async function preparePhoto(file) {
  try {
    const big = await draw(file, 1800, 0.82)
    const blob = await new Promise((ok) => big.canvas.toBlob(ok, 'image/jpeg', big.quality))
    const small = await draw(file, 420, 0.6)
    return { file: new File([blob], `${(file.name || 'photo').replace(/\.[^.]+$/, '')}.jpg`, { type: 'image/jpeg' }), thumb: small.canvas.toDataURL('image/jpeg', small.quality) }
  } catch { return { file, thumb: null } }
}
