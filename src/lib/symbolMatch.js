// "Find all like this" (Aaron, Oct 18, 2026): find every copy of a plan symbol (a ceiling fan, a can light, an outlet) on
// a sheet from one that was clicked. Runs in the browser, no AI: the page is drawn at a fixed resolution and the symbol
// is compared with every spot of the sheet by normalized cross-correlation (NCC), turned every 10° and mirrored.
//   1. coarse pass: a rotation- and mirror-proof fingerprint of the symbol (how much ink sits at each distance from its
//      center) picks the spots worth a closer look
//   2. each of those is compared with the symbol at every angle, both ways round, at the coarse size, to drop the rest
//   3. what's left is compared at every angle at the finer size, the best angles fine-tuned to a few degrees; that NCC
//      (0-1) is the match's confidence
// The comparison only looks at the symbol's own lines and just around them, so a ceiling grid or a wall drawn through
// a symbol doesn't hide it. On the Castillo electrical sheet (1296 x 864 pt) it finds all 7 ceiling fans from any one of
// them, in well under a second.
// Spots in the title block, inside a box the person ruled out, in a symbol legend (a symbol in a ruled table row), or
// already counted are left out. Pure functions on a grayscale "ink" image (0 = paper, 1 = black), so it runs in a Web
// Worker and in Node tests alike. Everything going in and out is in PDF points (y down), like the marks.

// The title block: right edge and bottom strip (same rule as comparing plan revisions).
export const TITLE_BLOCK = { x: 0.86, y: 0.93 }

// Ink from RGBA pixels (canvas getImageData): 0 for white paper, 1 for black.
export function inkFromRGBA(data, w, h) {
  const out = new Float32Array(w * h)
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const a = data[p + 3] / 255
    const lum = (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 255000
    out[i] = (1 - lum) * a
  }
  return out
}

// Average k × k blocks (area downsampling).
export function shrink(img, w, h, k) {
  const W = Math.floor(w / k), H = Math.floor(h / k), out = new Float32Array(W * H), n = k * k
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0
    for (let dy = 0; dy < k; dy++) { const row = (y * k + dy) * w + x * k; for (let dx = 0; dx < k; dx++) s += img[row + dx] }
    out[y * W + x] = s / n
  }
  return { img: out, w: W, h: H }
}

// Offsets of a disk of radius r (pixels), with each one's ring (distance rounded down).
function disk(r, w) {
  const off = [], dx = [], dy = [], ring = []
  const r2 = r * r
  for (let y = -Math.floor(r); y <= r; y++) for (let x = -Math.floor(r); x <= r; x++) {
    const d2 = x * x + y * y
    if (d2 > r2) continue
    off.push(y * w + x); dx.push(x); dy.push(y); ring.push(Math.min(Math.floor(Math.sqrt(d2)), Math.floor(r)))
  }
  return { off: Int32Array.from(off), dx: Float32Array.from(dx), dy: Float32Array.from(dy), ring: Int32Array.from(ring), n: off.length, rings: Math.floor(r) + 1 }
}

// Bilinear sample (0 outside the image).
function sample(img, w, h, x, y) {
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return 0
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1)
  const fx = x - x0, fy = y - y0
  const a = img[y0 * w + x0], b = img[y0 * w + x1], c = img[y1 * w + x0], d = img[y1 * w + x1]
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}

// The symbol around (cx, cy), turned by `deg` and mirrored if `flip`, as zero-mean unit values over the disk, kept to
// the symbol's own lines and a couple of pixels around them (`near`: ink grown by 2 px). Lines drawn through the symbol
// elsewhere in the box (a ceiling grid, a wall) then don't spoil the match; a crowded spot still does. null if blank.
function maskedTemplate(img, near, w, h, cx, cy, D, deg, flip) {
  const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180)
  const off = [], val = []
  for (let k = 0; k < D.n; k++) {
    const u = flip ? -D.dx[k] : D.dx[k], v = D.dy[k], x = cx + c * u - s * v, y = cy + s * u + c * v
    if (sample(near, w, h, x, y) < 0.5) continue
    off.push(D.off[k]); val.push(sample(img, w, h, x, y))
  }
  if (off.length < 12) return null
  const t = Float32Array.from(val), raw = Float32Array.from(val), n = t.length
  let m = 0; for (let k = 0; k < n; k++) m += t[k]; m /= n
  let q = 0; for (let k = 0; k < n; k++) { t[k] -= m; q += t[k] * t[k] }
  if (q < 1e-6) return null
  const inv = 1 / Math.sqrt(q); for (let k = 0; k < n; k++) t[k] *= inv
  let r2 = 0; for (let k = 0; k < n; k++) r2 += raw[k] * raw[k]
  return { off: Int32Array.from(off), t, n, raw, r2 }
}
// How much of the symbol's ink is there at pixel p (1 = all of it). NCC alone can rate a part of a symbol highly (just
// the ring of a fan); a match has to have nearly all of the symbol's lines.
function inkThere(img, p, M) {
  let s = 0
  for (let k = 0; k < M.n; k++) s += M.raw[k] * Math.min(1, img[p + M.off[k]])
  return M.r2 > 0 ? s / M.r2 : 0
}
// Every k-th pixel of a masked template (a quick first look), normalized again.
function thin(M, k) {
  if (!M) return null
  const off = [], val = []
  for (let i = 0; i < M.n; i += k) { off.push(M.off[i]); val.push(M.t[i]) }
  const t = Float32Array.from(val), n = t.length
  let m = 0; for (let i = 0; i < n; i++) m += t[i]; m /= n
  let q = 0; for (let i = 0; i < n; i++) { t[i] -= m; q += t[i] * t[i] }
  if (q < 1e-9) return null
  const inv = 1 / Math.sqrt(q); for (let i = 0; i < n; i++) t[i] *= inv
  return { off: Int32Array.from(off), t, n }
}
function nccMasked(img, p, M) {
  let st = 0, s = 0, s2 = 0
  const { off, t, n } = M
  for (let k = 0; k < n; k++) { const v = img[p + off[k]]; st += t[k] * v; s += v; s2 += v * v }
  const vr = s2 - s * s / n
  return vr > 1e-6 ? st / Math.sqrt(vr) : 0
}
// Ink grown by r pixels (1 where there's ink within r).
export function grown(img, w, h, r, cut = 0.3) {
  const a = new Float32Array(w * h), b = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    let last = -1e9
    for (let x = 0; x < w; x++) { if (img[y * w + x] > cut) last = x; if (x - last <= r) a[y * w + x] = 1 }
    last = 1e9
    for (let x = w - 1; x >= 0; x--) { if (img[y * w + x] > cut) last = x; if (last - x <= r) a[y * w + x] = 1 }
  }
  for (let x = 0; x < w; x++) {
    let last = -1e9
    for (let y = 0; y < h; y++) { if (a[y * w + x]) last = y; if (y - last <= r) b[y * w + x] = 1 }
    last = 1e9
    for (let y = h - 1; y >= 0; y--) { if (a[y * w + x]) last = y; if (last - y <= r) b[y * w + x] = 1 }
  }
  return b
}

// How much ink sits in each ring around a point: the same however the symbol is turned or mirrored.
function rings(img, p, D, out) {
  out.fill(0)
  for (let k = 0; k < D.n; k++) out[D.ring[k]] += img[p + D.off[k]]
  return out
}
function corr(a, b) {
  const n = a.length
  let ma = 0, mb = 0
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i] }
  ma /= n; mb /= n
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y }
  return aa > 1e-9 && bb > 1e-9 ? ab / Math.sqrt(aa * bb) : 0
}

// A symbol in a legend (or a schedule) sits in a ruled table row: a long ruled line just above it and just below it,
// and a column line beside it between those two. A symbol out on the plan rarely has all three.
export function inLegendRow(ink, w, h, ppt, x, y, box) {
  const cx = Math.round(x * ppt), cy = Math.round(y * ppt), r = box * ppt
  const near = Math.round(r * 0.4), reach = Math.round(Math.max(r * 0.85, 24 * ppt))
  const span = Math.round(Math.max(box * 3.2, 60) * ppt), from = Math.max(0, cx - span), to = Math.min(w - 1, cx + span)
  // the row nearest the symbol (searching outward) with a run of ink at least `span` long through the symbol's column
  const rowLine = (y0, y1, dir) => {
    for (let k = 0; k <= y1 - y0; k++) {
      const yy = dir > 0 ? y0 + k : y1 - k
      if (yy < 0 || yy >= h) continue
      let run = 0, best = 0, covers = false, startsBefore = false
      for (let xx = from; xx <= to; xx++) {
        if (ink[yy * w + xx] > 0.45) { if (!run) startsBefore = xx <= cx; run++; if (xx >= cx && startsBefore) covers = true }
        else { if (covers) best = Math.max(best, run); run = 0; covers = false }
      }
      if (covers) best = Math.max(best, run)
      if (best >= span) return yy
    }
    return -1
  }
  const top = rowLine(cy - reach, cy - near, -1), bot = top < 0 ? -1 : rowLine(cy + near, cy + reach, 1)
  if (top < 0 || bot < 0) return false
  const y0 = top + 3, y1 = bot - 3
  if (y1 - y0 < 4) return false
  const column = (xx) => { let n = 0; for (let yy = y0; yy <= y1; yy++) if (ink[yy * w + xx] > 0.45) n++; return n >= (y1 - y0 + 1) * 0.9 }
  const lo = Math.round(r * 0.4), hi = Math.round(r * 1.6)
  for (let d = lo; d <= hi; d++) if ((cx - d >= 0 && column(cx - d)) || (cx + d < w && column(cx + d))) return true
  return false
}

/**
 * Find the symbol at `at` everywhere on the sheet.
 * @param {object} o
 * @param {Float32Array} o.ink   ink image of the whole page, `ppt` pixels per PDF point (2 is plenty)
 * @param {number} o.w           image width (pixels)
 * @param {number} o.h           image height
 * @param {number} o.ppt         pixels per point
 * @param {number[]} o.at        [x, y] the clicked symbol's center, in points
 * @param {number} o.box         size of the square around the symbol, in points (~36)
 * @param {object[]} [o.exclude] boxes to leave out {x, y, w, h} in points
 * @param {number[][]} [o.skip]  points already counted
 * @param {number} [o.minScore]  lowest confidence kept (0-1)
 * @param {number} [o.step]      rotation step in degrees (0 = no turning)
 * @param {boolean} [o.mirror]   also look for the mirror image
 * @param {boolean} [o.titleBlock] leave out the title block
 * @returns {{ matches: {x, y, score, angle, flip}[], skipped: {titleBlock, excluded, legend, counted}, ms }}
 */
export function findLike(o) {
  const t0 = Date.now()
  const { ink, w, h, ppt, at, box } = o
  const minScore = o.minScore ?? 0.55, step = o.step ?? 10, mirror = o.mirror !== false
  const W = w / ppt, H = h / ppt
  // Two levels, sized to the box so the time doesn't depend much on it: "mid" with about 16 px from the symbol's center
  // to the edge of the box (1 px per point for a 36-point box; never finer than the image), and "coarse" with about 8.
  const kMid = Math.max(1, Math.round(box * ppt / 40)), mid = kMid > 1 ? shrink(ink, w, h, kMid) : { img: ink, w, h }
  const mppt = ppt / kMid
  const kC = Math.max(2, Math.round(box * mppt / 2 / 8))
  const co = shrink(mid.img, mid.w, mid.h, kC), cppt = mppt / kC
  const rC = Math.max(4, box * cppt / 2), rM = Math.max(6, box * mppt / 2)
  const DC = disk(rC, co.w), DM = disk(rM, mid.w)
  const angles = []
  for (const flip of mirror ? [false, true] : [false]) for (let a = 0; a < 360; a += step || 360) angles.push({ a, flip })

  // the symbol's fingerprint and its turned copies (coarse) - from the clicked spot
  const ax = at[0] * cppt, ay = at[1] * cppt
  const nearC = grown(co.img, co.w, co.h, 1, 0.15)
  const tplC = angles.map(({ a, flip }) => maskedTemplate(co.img, nearC, co.w, co.h, ax, ay, DC, a, flip))
  if (!tplC[0]) return { matches: [], skipped: { titleBlock: 0, excluded: 0, legend: 0, counted: 0 }, ms: Date.now() - t0, blank: true }
  const ref = new Float32Array(DC.rings)
  for (let k = 0; k < DC.n; k++) ref[DC.ring[k]] += sample(co.img, co.w, co.h, ax + DC.dx[k], ay + DC.dy[k])
  let refSum = 0; for (const v of ref) refSum += v

  // Left out from the start: the title block and boxes the person ruled out.
  const zones = [...(o.titleBlock !== false ? [{ x: W * TITLE_BLOCK.x, y: 0, w: W, h: H }, { x: 0, y: H * TITLE_BLOCK.y, w: W, h: H }] : []), ...(o.exclude || [])]
  const ruledOut = (x, y) => zones.some((z) => x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h)

  // 1. coarse: spots with about the same amount of ink, spread the same way from the center
  const ringMin = 0.5, dens = [0.5, 3], slack = 0.15
  const R = Math.ceil(rC), buf = new Float32Array(DC.rings)
  const score1 = new Float32Array(co.w * co.h)
  for (let y = R; y < co.h - R; y++) for (let x = R; x < co.w - R; x++) {
    const p = y * co.w + x
    if (co.img[p] === 0 && co.img[p + 1] === 0 && co.img[p - 1] === 0 && co.img[p + co.w] === 0 && co.img[p - co.w] === 0) {
      // a blank center: only worth a look if the symbol's center is blank too
      if (ref[0] > 0.05 * (refSum / DC.rings)) continue
    }
    rings(co.img, p, DC, buf)
    let s = 0; for (const v of buf) s += v
    if (s < refSum * dens[0] || s > refSum * dens[1]) continue
    const c = corr(buf, ref)
    if (c > ringMin) score1[p] = c
  }
  // local peaks
  const cands = []
  const nr = 1
  for (let y = R; y < co.h - R; y++) for (let x = R; x < co.w - R; x++) {
    const p = y * co.w + x, v = score1[p]
    if (!v) continue
    let peak = true
    for (let dy = -nr; dy <= nr && peak; dy++) for (let dx = -nr; dx <= nr; dx++) { if ((dy || dx) && score1[p + dy * co.w + dx] > v) { peak = false; break } }
    if (peak && !ruledOut(x / cppt, y / cppt)) cands.push({ x, y, v })
  }
  cands.sort((a, b) => b.v - a.v)
  const top = cands.slice(0, 20000)

  const tA = Date.now()
  // 2. each spot against the symbol at every angle (coarse): only to see whether it's worth a closer look (at this size the
  // best angle isn't reliable when lines cross the symbol)
  const found = []
  const at0 = new Float32Array(tplC.length)
  for (const c of top) {
    // every angle at the spot itself, then the four best a pixel either way
    const p0 = c.y * co.w + c.x
    for (let i = 0; i < tplC.length; i++) at0[i] = tplC[i] ? nccMasked(co.img, p0, tplC[i]) : -1
    const first = [...at0.keys()].sort((a, b) => at0[b] - at0[a]).slice(0, 4)
    if (at0[first[0]] < minScore - slack - 0.05) continue
    let best = at0[first[0]], bx = c.x, by = c.y
    for (const i of first) {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = c.x + dx, y = c.y + dy
        if (!(dx || dy) || x < R || y < R || x >= co.w - R || y >= co.h - R) continue
        const s = nccMasked(co.img, y * co.w + x, tplC[i]); if (s > best) { best = s; bx = x; by = y }
      }
    }
    if (best >= minScore - slack) found.push({ x: bx / cppt, y: by / cppt, coarse: best })
  }
  // spots that are really the same one
  found.sort((p, q) => q.coarse - p.coarse)
  const spots = []
  for (const f of found) if (!spots.some((k) => Math.abs(k.x - f.x) < 1.5 / cppt && Math.abs(k.y - f.y) < 1.5 / cppt)) spots.push(f)

  const tB = Date.now()
  // 3. each spot at the mid level against every angle; the best fine-tuned; that NCC is the score
  const RM = Math.ceil(rM)
  const near = grown(mid.img, mid.w, mid.h, 2)
  const tplCache = new Map()
  const tplM = (a, flip) => { const k = `${a}:${flip}`; if (!tplCache.has(k)) tplCache.set(k, maskedTemplate(mid.img, near, mid.w, mid.h, at[0] * mppt, at[1] * mppt, DM, a, flip)); return tplCache.get(k) }
  const inside = (x, y) => x >= RM && y >= RM && x < mid.w - RM && y < mid.h - RM
  const quick = angles.map(({ a, flip }) => { const t = tplM(a, flip); return t && thin(t, Math.max(2, Math.round(t.n / 80))) })
  // a coarse pixel is kC mid pixels and a spot can be a coarse pixel off: look kC either way
  const g = kC, offs = []
  for (let d = -g; d <= g; d++) offs.push(d)
  const out = [], tops = []
  for (const f of spots) {
    const cx = Math.round(f.x * mppt), cy = Math.round(f.y * mppt)
    // a quick look at every angle (about 80 of the symbol's pixels), then the three best in full (±2 px)
    tops.length = 0
    for (let i = 0; i < angles.length; i++) {
      const t = quick[i]; if (!t) continue
      let b = -1, qx = cx, qy = cy
      for (const dy of offs) for (const dx of offs) {
        const x = cx + dx, y = cy + dy
        if (!inside(x, y)) continue
        const s = nccMasked(mid.img, y * mid.w + x, t); if (s > b) { b = s; qx = x; qy = y }
      }
      tops.push([b, i, qx, qy])
    }
    tops.sort((p, q) => q[0] - p[0])
    if (!tops.length || tops[0][0] < minScore - 0.2) continue
    let best = -1, bx = 0, by = 0, ba = 0, bf = false
    for (const [, i, qx, qy] of tops.slice(0, 3)) {
      const { a, flip } = angles[i], t = tplM(a, flip)
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const x = qx + dx, y = qy + dy
        if (!inside(x, y)) continue
        const s = nccMasked(mid.img, y * mid.w + x, t)
        if (s > best) { best = s; bx = x; by = y; ba = a; bf = flip }
      }
    }
    if (best < minScore - 0.1) continue
    // thin lines (fan blades) only line up within a few degrees: half a step either way, then a quarter
    if (step) for (const d of [step / 2, step / 4]) {
      const a0 = ba, x0 = bx, y0 = by
      for (const ang of [a0 - d, a0 + d]) {
        const a = ((ang % 360) + 360) % 360, t = tplM(a, bf); if (!t) continue
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const x = x0 + dx, y = y0 + dy
          if (!inside(x, y)) continue
          const s = nccMasked(mid.img, y * mid.w + x, t)
          if (s > best) { best = s; bx = x; by = y; ba = a }
        }
      }
    }
    // the confidence: the NCC, held down when part of the symbol is missing there (less than 80% of its ink)
    const there = inkThere(mid.img, by * mid.w + bx, tplM(ba, bf))
    const score = best * Math.max(0, Math.min(1, (there - 0.4) / 0.4))
    if (score >= minScore) out.push({ x: bx / mppt, y: by / mppt, score: Math.min(1, score), ncc: best, there, angle: ((Math.round(ba) % 360) + 360) % 360, flip: bf })
  }

  // one per symbol: the best of any that overlap
  out.sort((p, q) => q.score - p.score)
  const kept = [], gap = box * 0.6
  for (const m of out) if (!kept.some((k) => Math.hypot(k.x - m.x, k.y - m.y) < gap)) kept.push(m)

  // leave out the title block, ruled-out boxes, legends and what's already counted
  const skipped = { titleBlock: 0, excluded: 0, legend: 0, counted: 0 }
  const inBox = (m, z) => m.x >= z.x && m.x <= z.x + z.w && m.y >= z.y && m.y <= z.y + z.h
  const matches = []
  for (const m of kept) {
    if (o.titleBlock !== false && (m.x > W * TITLE_BLOCK.x || m.y > H * TITLE_BLOCK.y)) { skipped.titleBlock++; continue }
    if ((o.exclude || []).some((z) => inBox(m, z))) { skipped.excluded++; continue }
    if ((o.skip || []).some((p) => Math.hypot(p[0] - m.x, p[1] - m.y) < box * 0.5)) { skipped.counted++; continue }
    if (o.legend !== false && inLegendRow(ink, w, h, ppt, m.x, m.y, box)) { skipped.legend++; continue }
    matches.push({ x: Math.round(m.x * 100) / 100, y: Math.round(m.y * 100) / 100, score: Math.round(m.score * 1000) / 1000, angle: m.angle, flip: m.flip, ncc: m.ncc, there: m.there })
  }
  return { matches, skipped, ms: Date.now() - t0, candidates: top.length, spots: spots.length, stages: [tA - t0, tB - tA, Date.now() - tB] }
}

