import { reportPdf, reportXlsx } from '../src/lib/reportExport.js'
import fs from 'node:fs'
import { PDFDocument } from 'pdf-lib'
import ExcelJS from 'exceljs'
const acc = (n) => Array.from({ length: n }, (_, i) => ({ kind: 'row', cells: [`${5000 + i * 10} Account number ${i + 1} — with a “long” name that keeps going and going past the column`, 1234.56 * (i + 1) * (i % 7 === 3 ? -1 : 1), 0.031 * (i + 1)] }))
const r = { company: 'Sample Electric, LLC', title: 'Profit and Loss', subtitle: 'Jan 1, 2026 through Dec 8, 2026', columns: [{ label: 'Account', width: 3.4 }, { label: 'Amount', num: true }, { label: '% of income', num: true, pct: true, width: 0.8 }],
  rows: [{ kind: 'section', cells: ['Income', '', ''] }, ...acc(3), { kind: 'total', cells: ['Total income', 24426.19, 1] }, { kind: 'gap' }, { kind: 'section', cells: ['Job costs', '', ''] }, ...acc(60), { kind: 'total', cells: ['Total job costs', 30186.4, 1.236] }, { kind: 'grand', cells: ['Net profit', -5760.21, -0.236] }] }
const pdf = await reportPdf(r, { download: false }); fs.writeFileSync('/tmp/rep.pdf', pdf); const d = await PDFDocument.load(pdf); console.log('pdf pages', d.getPageCount(), 'title', d.getTitle())
const wide = { ...r, title: 'Accounts Receivable Aging', columns: [{ label: 'Customer', width: 2.6 }, { label: 'Number' }, { label: 'Due' }, ...['Not due yet', '1 to 30', '31 to 60', '61 to 90', 'Over 90'].map((label) => ({ label, num: true })), { label: 'Total', num: true }], rows: [{ kind: 'row', indent: 0, cells: ['Bluebonnet Homes · Lot 22', 'INV-4', 'Nov 20, 2026', '', 6850, '', '', '', 6850] }, { kind: 'grand', cells: ['Total', '', '', 0, 6850, 0, 0, 0, 6850] }] }
fs.writeFileSync('/tmp/rep-wide.pdf', await reportPdf(wide, { download: false }))
const x = await reportXlsx(r, { download: false }); fs.writeFileSync('/tmp/rep.xlsx', Buffer.from(x)); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x); const ws = wb.worksheets[0]
console.log('xlsx', ws.name, '|', ws.getCell('A1').value, '|', ws.getCell('A2').value, '|', ws.getCell('A5').value, ws.getCell('B5').value, '|', ws.getCell('A7').value, typeof ws.getCell('B7').value, ws.getCell('B7').numFmt, '| rows', ws.rowCount)
