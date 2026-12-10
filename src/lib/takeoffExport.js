// The plan set with the takeoff drawn on it (brought over from MyDeskCRM): every mark in its item's color with its
// measurement, and a legend per sheet. Suggestions waiting for review aren't drawn. Returns the PDF as a File.
import { fileUrl } from './db'
import { accepted, centroid, fmtFeet, fmtQty, measure, quantity, totals } from './takeoff.js'

const hex = (c, rgb) => { const n = parseInt(String(c || '#1F6FEB').slice(1), 16); return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255) }
// Helvetica only knows Latin-1 (WinAnsi); swap anything else so a label never stops the export.
const latin = (s) => String(s ?? '').replace(/[−–—]/g, '-').replace(/[·•]/g, '|').replace(/[‘’′]/g, "'").replace(/[“”″]/g, '"').replace(/[^\x20-\x7E\xA0-\xFF]/g, '')

export async function markedPdf({ file, sheets, marks: all, items, pdfjs, ink: inkAll = [] }) {
  const marks = accepted(all)
  const res = await fetch(await fileUrl(file.path, 600))
  if (!res.ok) throw new Error('Couldn’t download the plans.')
  const bytes = new Uint8Array(await res.arrayBuffer())
  const [lib, P] = await Promise.all([pdfjs(), import('pdf-lib')])
  const src = await lib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise
  const out = await P.PDFDocument.load(bytes, { ignoreEncryption: true })
  const font = await out.embedFont(P.StandardFonts.Helvetica), bold = await out.embedFont(P.StandardFonts.HelveticaBold)
  const itemById = Object.fromEntries(items.map((i) => [i.id, i]))
  const pages = out.getPages(), white = P.rgb(1, 1, 1), ink = P.rgb(0.1, 0.12, 0.16)
  let drawn = 0
  for (const sheet of sheets.filter((s) => s.file_path === file.path && s.id)) {
    const sm = marks.filter((m) => m.sheet_id === sheet.id && itemById[m.item_id]), page = pages[sheet.page - 1]
    const si = inkAll.filter((k) => k.sheet_id === sheet.id)
    if ((!sm.length && !si.length) || !page) continue
    const pg = await src.getPage(sheet.page), vp = pg.getViewport({ scale: 1 })
    const big = Math.max(vp.width, vp.height), to = (p) => vp.convertToPdfPoint(p[0], p[1]), rot = P.degrees(((pg.rotate ?? 0) % 360 + 360) % 360)
    const path = (pts, close) => pts.map((p, i) => { const [x, y] = to(p); return `${i ? 'L' : 'M'}${x.toFixed(2)} ${(-y).toFixed(2)}` }).join(' ') + (close ? ' Z' : '')
    const fs = Math.max(7, big / 170), lw = Math.max(1, big / 1400), rad = Math.max(3, big / 360)
    const text = (s, p, { size = fs, color = ink, f = font, center = true } = {}) => {
      const t = latin(s), w = f.widthOfTextAtSize(t, size); const [x, y] = to(center ? [p[0] - w / 2, p[1] + size * 0.35] : [p[0], p[1] + size * 0.35])
      page.drawText(t, { x, y, size, font: f, color, rotate: rot })
    }
    const halo = (s, p, color) => { const w = font.widthOfTextAtSize(latin(s), fs) + fs * 0.6
      page.drawSvgPath(path([[p[0] - w / 2, p[1] - fs * 0.7], [p[0] + w / 2, p[1] - fs * 0.7], [p[0] + w / 2, p[1] + fs * 0.7], [p[0] - w / 2, p[1] + fs * 0.7]], true), { x: 0, y: 0, color: white, opacity: 0.85 }); text(s, p, { color }) }
    for (const m of [...sm.filter((x) => x.kind === 'area'), ...sm.filter((x) => x.kind !== 'area')]) {
      const c = hex(itemById[m.item_id].color, P.rgb), v = measure(m, sheet)
      if (m.kind === 'count') { m.points.forEach((p) => { const [x, y] = to(p); page.drawCircle({ x, y, size: rad, color: c, opacity: 0.85, borderColor: white, borderWidth: lw * 0.8 }) }); continue }
      if (m.kind === 'area') {
        page.drawSvgPath(path(m.points, true), { x: 0, y: 0, color: c, opacity: m.deduct ? 0.08 : 0.22, borderColor: c, borderWidth: lw, borderOpacity: 0.95, ...(m.deduct ? { borderDashArray: [lw * 4, lw * 3] } : {}) })
        if (v) halo(`${m.deduct ? '- ' : ''}${Math.round(Math.abs(v.sf)).toLocaleString('en-US')} SF`, centroid(m.points), c)
      } else {
        page.drawSvgPath(path(m.points, false), { x: 0, y: 0, borderColor: c, borderWidth: lw * 1.4, borderOpacity: 0.95, borderLineCap: P.LineCapStyle.Round })
        const k = Math.max(0, Math.floor((m.points.length - 2) / 2)), a = m.points[k], b = m.points[k + 1] || a
        if (v) halo(fmtFeet(v.lf), [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - fs], c)
      }
    }
    // Markup: pen and highlighter strokes, then notes.
    for (const k of si.filter((x) => x.kind !== 'note')) page.drawSvgPath(path(k.points, false), { x: 0, y: 0, borderColor: hex(k.color, P.rgb), borderWidth: big / (k.kind === 'highlight' ? 90 : 700), borderOpacity: k.kind === 'highlight' ? 0.35 : 1, borderLineCap: P.LineCapStyle.Round })
    for (const k of si.filter((x) => x.kind === 'note')) { const nf = big / 70, t = latin(k.body.length > 44 ? `${k.body.slice(0, 43)}...` : k.body), w = bold.widthOfTextAtSize(t, nf) + nf, [x, y] = k.points[0]
      page.drawSvgPath(path([[x, y - nf * 1.1], [x + w, y - nf * 1.1], [x + w, y + nf * 0.5], [x, y + nf * 0.5]], true), { x: 0, y: 0, color: P.rgb(1, 0.98, 0.92), opacity: 0.95, borderColor: hex(k.color, P.rgb), borderWidth: nf * 0.08 })
      text(t, [x + nf * 0.5, y - nf * 0.35], { size: nf, color: hex(k.color, P.rgb), f: bold, center: false }) }
    if (!sm.length) { drawn++; continue }
    // Legend: what's on this sheet, top left of the page as it's shown.
    const t = totals(sm, [sheet], items)
    const rows = items.filter((i) => t[i.id]?.marks).map((i) => ({ i, q: t[i.id].sheetResults[sheet.id] || quantity(i, { count: 0, lf: 0, sf: 0 }) }))
    const lh = fs * 1.5, pad = fs * 0.8, lines = rows.map(({ i, q }) => `${i.name}: ${fmtQty(q.qty, q.unit)}`)
    const head = `Takeoff  ${sheet.sheet_no || `Page ${sheet.page}`}  ${sheet.scale ? String(sheet.scale_label).replace(/ \(from the sheet\)$/, '') : 'no scale'}`
    const bw = Math.max(bold.widthOfTextAtSize(latin(head), fs), ...lines.map((l) => font.widthOfTextAtSize(latin(l), fs) + fs * 1.6)) + pad * 2, bh = lh * (rows.length + 1) + pad * 1.5, x0 = big / 60, y0 = big / 60
    page.drawSvgPath(path([[x0, y0], [x0 + bw, y0], [x0 + bw, y0 + bh], [x0, y0 + bh]], true), { x: 0, y: 0, color: white, opacity: 0.92, borderColor: ink, borderWidth: lw * 0.7 })
    text(head, [x0 + pad, y0 + pad + lh * 0.4], { f: bold, center: false })
    rows.forEach(({ i }, k) => { const cy = y0 + pad + lh * (k + 1.4); const [x, y] = to([x0 + pad + fs * 0.45, cy]); page.drawCircle({ x, y, size: fs * 0.42, color: hex(i.color, P.rgb) }); text(lines[k], [x0 + pad + fs * 1.4, cy], { center: false }) })
    drawn++
  }
  if (!drawn) throw new Error('Nothing is measured or marked up on this plan set yet.')
  const name = `${String(file.name || 'Plans').replace(/\.pdf$/i, '')} - takeoff ${new Date().toISOString().slice(0, 10)}.pdf`
  return new File([await out.save()], name, { type: 'application/pdf' })
}
