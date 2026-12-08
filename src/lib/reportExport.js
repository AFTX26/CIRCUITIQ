// Financial reports as files: a PDF laid out like an accountant's statement, and an Excel workbook with real numbers
// (so they can be summed) in accounting format. A report is described once and both writers read the same description:
//   { company, title, subtitle, basis, columns: [{ label, num, width }], rows: [{ kind, cells, indent }] }
// kind: 'section' (a heading), 'row', 'total' (single rule above), 'grand' (rule above, double rule below), 'gap'.
// Both libraries are loaded only when someone exports.
const acct = (v) => { const n = Number(v); if (!Number.isFinite(n)) return ''; const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); return n < 0 ? `(${s})` : s }
const show = (c, col) => (c == null || c === '' ? '' : col.num ? (col.pct ? `${(Number(c) * 100).toFixed(1)}%` : acct(c)) : String(c))
const stamp = () => new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const fileName = (r, ext) => `${[r.company, r.title, r.subtitle].filter(Boolean).join(' - ').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 110)}.${ext}`
function save(bytes, type, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type })); const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export async function reportPdf(r, { download = true } = {}) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib')
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const wide = r.columns.length > 5, W = wide ? 792 : 612, H = wide ? 612 : 792, M = 48, ink = rgb(0.09, 0.11, 0.16), soft = rgb(0.38, 0.42, 0.5), rule = rgb(0.75, 0.78, 0.83), band = rgb(0.95, 0.96, 0.98)
  // column widths: the given weights shared across the page; text columns take the slack
  const wsum = r.columns.reduce((t, c) => t + (c.width || (c.num ? 1 : 2.4)), 0), widths = r.columns.map((c) => (W - 2 * M) * (c.width || (c.num ? 1 : 2.4)) / wsum)
  const xs = widths.reduce((a, w) => [...a, a[a.length - 1] + w], [M])
  // WinAnsi only: anything the standard font can't draw is swapped for a close plain character
  const clean = (t) => String(t).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
  const fit = (t, f, size, w) => { let s = clean(t); if (f.widthOfTextAtSize(s, size) <= w) return s; while (s.length > 1 && f.widthOfTextAtSize(`${s}...`, size) > w) s = s.slice(0, -1); return `${s}...` }
  let page, y
  const head = () => {
    page = doc.addPage([W, H]); y = H - M
    const center = (t, f, size, color = ink) => { const s = clean(t); page.drawText(s, { x: (W - f.widthOfTextAtSize(s, size)) / 2, y, size, font: f, color }); y -= size + 5 }
    center(r.company || '', bold, 14); center(r.title, bold, 12); if (r.subtitle) center(r.subtitle, font, 10, soft)
    y -= 8; page.drawRectangle({ x: M, y: y - 5, width: W - 2 * M, height: 18, color: band })
    r.columns.forEach((c, i) => { const s = fit(c.label, bold, 9, widths[i] - 8); page.drawText(s, { x: c.num ? xs[i + 1] - 4 - bold.widthOfTextAtSize(s, 9) : xs[i] + 4, y, size: 9, font: bold, color: ink }) })
    y -= 20
  }
  head()
  for (const row of r.rows) {
    const need = row.kind === 'gap' ? 8 : row.kind === 'grand' ? 24 : 16
    if (y - need < M + 24) head()
    if (row.kind === 'gap') { y -= 8; continue }
    const f = row.kind === 'row' ? font : bold, size = row.kind === 'section' ? 10.5 : 10
    if (row.kind === 'section') y -= 4
    if (row.kind === 'total' || row.kind === 'grand') r.columns.forEach((c, i) => { if (c.num && row.cells[i] !== '' && row.cells[i] != null) page.drawLine({ start: { x: xs[i] + 10, y: y + size + 1 }, end: { x: xs[i + 1] - 2, y: y + size + 1 }, thickness: 0.7, color: ink }) })
    r.columns.forEach((c, i) => {
      const raw = row.cells[i]; if (raw == null || raw === '') return
      const pad = i === 0 ? 4 + (row.indent || (row.kind === 'row' ? 1 : 0)) * 12 : 4, s = fit(show(raw, c), f, size, widths[i] - pad - 4)
      page.drawText(s, { x: c.num ? xs[i + 1] - 4 - f.widthOfTextAtSize(s, size) : xs[i] + pad, y, size, font: f, color: c.num && Number(raw) < 0 ? rgb(0.7, 0.14, 0.09) : ink })
    })
    if (row.kind === 'grand') { r.columns.forEach((c, i) => { if (c.num && row.cells[i] !== '' && row.cells[i] != null) for (const d of [3, 5.2]) page.drawLine({ start: { x: xs[i] + 10, y: y - d }, end: { x: xs[i + 1] - 2, y: y - d }, thickness: 0.7, color: ink }) }); y -= 6 }
    y -= size + 6
  }
  const pages = doc.getPages(), when = stamp()
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: M - 6 }, end: { x: W - M, y: M - 6 }, thickness: 0.5, color: rule })
    p.drawText(clean(`${r.basis || 'Accrual basis'} · Printed ${when}`), { x: M, y: M - 20, size: 8, font, color: soft })
    const s = `Page ${i + 1} of ${pages.length}`; p.drawText(s, { x: W - M - font.widthOfTextAtSize(s, 8), y: M - 20, size: 8, font, color: soft })
  })
  doc.setTitle(`${r.title}${r.subtitle ? ` - ${r.subtitle}` : ''}`); doc.setAuthor(r.company || 'CircuitIQ'); doc.setCreator('CircuitIQ')
  const bytes = await doc.save(); if (download) save(bytes, 'application/pdf', fileName(r, 'pdf')); return bytes
}

function sheet(wb, r) {
  const ws = wb.addWorksheet((r.sheet || r.title).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31), { views: [{ state: 'frozen', ySplit: 5 }], pageSetup: { orientation: r.columns.length > 5 ? 'landscape' : 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 } } })
  const last = r.columns.length
  ws.columns = r.columns.map((c) => ({ width: c.num ? 17 : Math.max(18, Math.round((c.width || 2.4) * 16)) }))
  ;[[r.company || '', 14, true], [r.title, 12, true], [r.subtitle || '', 10, false]].forEach(([text, size, b], i) => { ws.mergeCells(i + 1, 1, i + 1, last); const c = ws.getCell(i + 1, 1); c.value = text; c.font = { size, bold: b, color: i === 2 ? { argb: 'FF5A667B' } : undefined }; c.alignment = { horizontal: 'center' } })
  const hr = ws.getRow(5); r.columns.forEach((c, i) => { const cell = hr.getCell(i + 1); cell.value = c.label; cell.font = { bold: true }; cell.alignment = { horizontal: c.num ? 'right' : 'left' }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F3F8' } }; cell.border = { bottom: { style: 'thin' } } })
  let n = 6
  for (const row of r.rows) {
    if (row.kind === 'gap') { n += 1; continue }
    const xr = ws.getRow(n); const b = row.kind !== 'row'
    r.columns.forEach((c, i) => {
      const raw = row.cells[i], cell = xr.getCell(i + 1); if (raw == null || raw === '') return
      if (c.num) { cell.value = Number(raw); cell.numFmt = c.pct ? '0.0%' : '#,##0.00;[Red](#,##0.00);-'; cell.alignment = { horizontal: 'right' } } else { cell.value = String(raw); cell.alignment = { indent: i === 0 ? (row.indent || (row.kind === 'row' ? 1 : 0)) : 0 } }
      cell.font = { bold: b, size: row.kind === 'section' ? 11.5 : 11 }
      if (c.num && row.kind === 'total') cell.border = { top: { style: 'thin' } }
      if (c.num && row.kind === 'grand') cell.border = { top: { style: 'thin' }, bottom: { style: 'double' } }
    })
    n += 1
  }
  ws.getCell(n + 1, 1).value = `${r.basis || 'Accrual basis'} · Printed ${stamp()}`; ws.getCell(n + 1, 1).font = { size: 9, italic: true, color: { argb: 'FF5A667B' } }
  ws.headerFooter.oddFooter = '&L&8CircuitIQ&R&8Page &P of &N'
}
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
async function workbook() { const mod = await import('exceljs'); const ExcelJS = mod.default || mod; const wb = new ExcelJS.Workbook(); wb.creator = 'CircuitIQ'; wb.created = new Date(); return wb }

export async function reportXlsx(r, { download = true } = {}) {
  const wb = await workbook(); sheet(wb, r)
  const bytes = await wb.xlsx.writeBuffer(); if (download) save(bytes, XLSX, fileName(r, 'xlsx')); return bytes
}

// Several reports in one workbook, a sheet each: the package an accountant asks for at year end.
export async function reportsXlsx(list, { company = '', title, subtitle = '', download = true } = {}) {
  const wb = await workbook(); list.forEach((r) => sheet(wb, { company, ...r }))
  const bytes = await wb.xlsx.writeBuffer(); if (download) save(bytes, XLSX, fileName({ company, title, subtitle }, 'xlsx')); return bytes
}

// The same report as a plain CSV, for importing into a payroll or accounting service: one header row, raw numbers.
export function reportCsv(r, { download = true } = {}) {
  const cell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  const text = [r.columns.map((c) => cell(c.label)).join(','), ...r.rows.filter((x) => x.kind === 'row').map((x) => x.cells.map((v, i) => cell(r.columns[i].num && v !== '' && v != null ? Number(v).toFixed(2) : v)).join(','))].join('\r\n')
  if (download) save(`﻿${text}`, 'text/csv;charset=utf-8', fileName(r, 'csv')); return text
}
