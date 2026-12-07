// Reading a statement downloaded from a bank: OFX / QFX / QBO (the "Quicken" or "Web Connect" download every bank
// offers) or CSV (whose columns differ from bank to bank, so they are worked out from the header and can be corrected
// by hand). Every line comes out as { date: 'YYYY-MM-DD', amount (money in positive, money out negative), description,
// check_no, fit_id }. fit_id is the bank's own id for the line where there is one; for CSV it is built from the line
// itself, so importing a statement that overlaps an earlier one doesn't add the same line twice.

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
export function parseDate(s) {
  const t = clean(s)
  let m = /^(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})/.exec(t)                       // 2026-12-03, 20261203
  if (m && Number(m[2]) <= 12) return `${m[1]}-${m[2]}-${m[3]}`
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/.exec(t)                   // 12/3/26, 12-03-2026 (US order)
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` }
  m = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/.exec(t)                    // Dec 3, 2026
  if (m) { const i = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[1].toLowerCase()); if (i >= 0 && i % 3 === 0) return `${m[3]}-${String(i / 3 + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}` }
  return null
}
// "1,234.56", "$1,234.56", "(45.00)", "-45.00", "45.00-", "45.00 CR" -> a number, or null
export function parseAmount(s) {
  let t = clean(s); if (!t) return null
  const neg = /^\(.*\)$/.test(t) || /^-/.test(t) || /-$/.test(t) || /\bDR\b/i.test(t)
  t = t.replace(/[,$()\s]|CR|DR/gi, '').replace(/^-|-$/g, '')
  if (!/^\d*\.?\d+$/.test(t)) return null
  const n = Number(t); return neg ? -n : n
}

// ------------------------------------------------------------------------------------------------ OFX / QFX
export function parseOfx(text) {
  const tag = (blk, name) => { const m = new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(blk); return m ? clean(m[1]) : '' }
  const out = []
  for (const blk of String(text).split(/<STMTTRN>/i).slice(1)) {
    const date = parseDate(tag(blk, 'DTPOSTED')), amount = Number(tag(blk, 'TRNAMT').replace(/,/g, ''))
    if (!date || !Number.isFinite(amount) || amount === 0) continue
    const name = tag(blk, 'NAME'), memo = tag(blk, 'MEMO'), check = tag(blk, 'CHECKNUM').replace(/^0+$/, '')
    out.push({ date, amount: Math.round(amount * 100) / 100, description: clean([name, memo && memo !== name ? memo : ''].filter(Boolean).join(' · ')) || tag(blk, 'TRNTYPE'), check_no: check, fit_id: tag(blk, 'FITID') })
  }
  return withIds(out)
}

// ------------------------------------------------------------------------------------------------ CSV
export function csvRows(text) {
  const rows = []; let row = [], cell = '', q = false
  const src = String(text).replace(/^﻿/, '')
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (q) { if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++ } else q = false } else cell += c; continue }
    if (c === '"') q = true
    else if (c === ',' || c === '\t' || c === ';') { if (c === ',' || !src.includes(',')) { row.push(cell); cell = '' } else cell += c }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((x) => clean(x))) rows.push(row); row = [] }
    else cell += c
  }
  row.push(cell); if (row.some((x) => clean(x))) rows.push(row)
  return rows
}
const HEAD = {
  date: /^(transaction |trans\.? |post(ed|ing)? |effective )?date$|^date posted$|^posted$/i,
  description: /description|memo|payee|^name$|details|merchant|narrative|transaction$/i,
  amount: /^amount$|^transaction amount$|^amount \(usd\)$|^amt$/i,
  debit: /debit|withdrawal|paid out|money out|charges?$/i,
  credit: /credit|deposit|paid in|money in|payments?$/i,
  check_no: /^(check|chk|cheque)( ?(no\.?|number|#))?$|^check or slip #$|^serial( number)?$/i,
}
// Find the header row and which column is which. Returns { head (row index), cols: { date, description, amount, debit, credit, check_no } } with -1 for none.
export function detectCsv(rows) {
  for (let r = 0; r < Math.min(rows.length, 15); r++) {
    const h = rows[r].map(clean), find = (re, skip = []) => h.findIndex((x, i) => re.test(x) && !skip.includes(i))
    const date = find(HEAD.date); if (date < 0) continue
    const amount = find(HEAD.amount), debit = find(HEAD.debit, [amount]), credit = find(HEAD.credit, [amount, debit])
    if (amount < 0 && debit < 0 && credit < 0) continue
    const check_no = find(HEAD.check_no), used = [date, amount, debit, credit, check_no]
    const description = [/^(transaction )?description$/i, /description|memo|payee|^name$|merchant|narrative/i, HEAD.description].map((re) => find(re, used)).find((i) => i >= 0) ?? -1
    return { head: r, headers: h, cols: { date, description, amount, debit: amount >= 0 ? -1 : debit, credit: amount >= 0 ? -1 : credit, check_no } }
  }
  // no header at all: guess from the first row (a date, some words, a number)
  const first = rows[0] || [], date = first.findIndex((x) => parseDate(x)), amount = first.findIndex((x, i) => i !== date && parseAmount(x) != null && /\d\.\d\d\b/.test(x))
  if (date < 0 || amount < 0) return null
  const description = first.findIndex((x, i) => i !== date && i !== amount && /[A-Za-z]{3}/.test(x))
  return { head: -1, headers: first.map((_, i) => `Column ${i + 1}`), cols: { date, description, amount, debit: -1, credit: -1, check_no: -1 } }
}
// flip: the file shows money out as positive (most credit card downloads).
export function parseCsv(text, map, flip = false) {
  const rows = csvRows(text), m = map || detectCsv(rows); if (!m) return { rows: [], map: null, headers: rows[0]?.map((_, i) => `Column ${i + 1}`) || [] }
  const c = m.cols, out = []
  for (const r of rows.slice(m.head + 1)) {
    const date = parseDate(r[c.date]); if (!date) continue
    let amount = c.amount >= 0 ? parseAmount(r[c.amount]) : null
    if (amount == null && (c.debit >= 0 || c.credit >= 0)) { const d = parseAmount(r[c.debit]), k = parseAmount(r[c.credit]); amount = (k != null ? Math.abs(k) : 0) - (d != null ? Math.abs(d) : 0) }
    if (amount == null || amount === 0) continue
    out.push({ date, amount: Math.round((flip ? -amount : amount) * 100) / 100, description: clean(r[c.description]), check_no: c.check_no >= 0 ? clean(r[c.check_no]).replace(/^0+$/, '') : '', fit_id: '' })
  }
  return { rows: withIds(out), map: m, headers: m.headers }
}
// A line with no bank id gets one from itself; the nth identical line of a day is numbered, so two real $5.00 charges
// at the same store on one day both come in, and both are recognized next time.
function withIds(list) {
  const seen = new Map()
  return list.map((t) => { if (t.fit_id) return t; const k = `${t.date}|${t.amount.toFixed(2)}|${t.description.toLowerCase()}|${t.check_no}`; const n = (seen.get(k) || 0) + 1; seen.set(k, n); return { ...t, fit_id: `${k}|${n}` } })
}
export function parseStatement(name, text) {
  if (/<OFX>|<STMTTRN>/i.test(text) || /\.(ofx|qfx|qbo)$/i.test(name)) return { format: 'ofx', rows: parseOfx(text), map: null, headers: [] }
  if (/^%PDF/.test(text) || /\.pdf$/i.test(name)) throw new Error('That is a PDF statement. Download the same statement from the bank as OFX, QFX (Quicken / Web Connect) or CSV instead; reading PDFs comes with the AI step.')
  return { format: 'csv', ...parseCsv(text) }
}
