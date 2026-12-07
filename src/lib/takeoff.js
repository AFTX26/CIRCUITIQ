// Plan takeoff math: scales, feet-and-inches, measuring shapes, item factors (wall height, roof pitch, slab depth,
// waste) and totals. Points are [x, y] in PDF points on the page as displayed (72 per inch at 100%); a sheet's scale is
// real feet per PDF point, so zoom never changes a measurement.
import { round2 } from './money.js'

// ------------------------------------------------------------------------------------------------ scales
const arch = (label, inchesPerFoot) => ({ label, kind: 'Architectural', scale: 1 / (inchesPerFoot * 72) })
const eng = (n) => ({ label: `1" = ${n}'`, kind: 'Engineering', scale: n / 72 })
export const SCALES = [
  arch('1/16" = 1\'-0"', 1 / 16), arch('3/32" = 1\'-0"', 3 / 32), arch('1/8" = 1\'-0"', 1 / 8), arch('3/16" = 1\'-0"', 3 / 16),
  arch('1/4" = 1\'-0"', 1 / 4), arch('3/8" = 1\'-0"', 3 / 8), arch('1/2" = 1\'-0"', 1 / 2), arch('3/4" = 1\'-0"', 3 / 4),
  arch('1" = 1\'-0"', 1), arch('1-1/2" = 1\'-0"', 1.5), arch('3" = 1\'-0"', 3),
  eng(10), eng(20), eng(30), eng(40), eng(50), eng(60), eng(100),
]
export const scaleByLabel = (l) => SCALES.find((s) => s.label === l) || null

// Find a scale written on the sheet ("SCALE: 1/4" = 1'-0"", "1" = 20'-0"").
export function findScaleInText(text) {
  const t = String(text || '').replace(/[″“”]/g, '"').replace(/[′‘’]/g, "'").replace(/\s+/g, ' ')
  const a = /(\d+(?:\s*-\s*\d+\/\d+|\/\d+)?|\d+\s+\d+\/\d+)\s*"\s*=\s*1\s*'\s*-?\s*0?\s*"?/i.exec(t)
  if (a) {
    const v = a[1].replace(/\s*-\s*/, ' ').trim()
    const inches = v.includes(' ') ? Number(v.split(' ')[0]) + frac(v.split(' ')[1]) : frac(v)
    const hit = SCALES.find((s) => s.kind === 'Architectural' && Math.abs(1 / (s.scale * 72) - inches) < 1e-6)
    if (hit) return hit
  }
  const e = /1\s*"\s*=\s*(\d{1,3})\s*'/.exec(t)
  if (e) return SCALES.find((s) => s.label === `1" = ${Number(e[1])}'`) || null
  return null
}
// Every different scale written on the sheet, in the order they appear (a plan sheet with details says more than one).
export function allScalesInText(text) {
  const t = String(text || '').replace(/[″“”]/g, '"').replace(/[′‘’]/g, "'").replace(/\s+/g, ' ')
  const out = []
  const re = /(?:(\d+(?:\s*-\s*\d+\/\d+|\/\d+)?|\d+\s+\d+\/\d+)\s*"\s*=\s*1\s*'\s*-?\s*0?\s*"?)|(?:1\s*"\s*=\s*\d{1,3}\s*')/gi
  let m
  while ((m = re.exec(t))) { const sc = findScaleInText(m[0]); if (sc && !out.includes(sc)) out.push(sc) }
  return out
}
function frac(s) { const m = /^(\d+)\/(\d+)$/.exec(String(s).trim()); return m ? Number(m[1]) / Number(m[2]) : Number(s) || 0 }

// Paper sizes (in points) and whether a page looks like a reduced print, where a written scale won't measure right.
const PAPER = [['24 × 36 (Arch D)', 24, 36], ['30 × 42', 30, 42], ['36 × 48 (Arch E)', 36, 48], ['22 × 34 (ANSI D)', 22, 34], ['18 × 24 (Arch C)', 18, 24],
  ['17 × 22 (ANSI C)', 17, 22], ['11 × 17', 11, 17], ['8.5 × 11', 8.5, 11], ['8.5 × 14', 8.5, 14], ['12 × 18 (Arch B)', 12, 18]]
export function paperOf(w, h) {
  const a = Math.min(w, h) / 72, b = Math.max(w, h) / 72
  const hit = PAPER.find(([, x, y]) => Math.abs(a - x) < 0.3 && Math.abs(b - y) < 0.3)
  return { name: hit ? hit[0] : `${a.toFixed(1)} × ${b.toFixed(1)} in`, small: b < 23, inches: [a, b] }
}

// ------------------------------------------------------------------------------------------------ feet and inches
export function fmtFeet(ft, { decimals = false } = {}) {
  if (!Number.isFinite(ft)) return '—'
  if (decimals) return `${ft.toLocaleString('en-US', { maximumFractionDigits: 2 })}'`
  const neg = ft < 0; let a = Math.abs(ft)
  let f = Math.floor(a), i = Math.round((a - f) * 12 * 4) / 4
  if (i >= 12) { f += 1; i = 0 }
  const inch = i ? `${Number.isInteger(i) ? i : i.toFixed(2).replace(/0+$/, '')}"` : ''
  return `${neg ? '-' : ''}${f.toLocaleString('en-US')}'${inch ? ` ${inch}` : ''}`
}
// "12' 6"", "12'6", "12-6", "12 6", "12.5", "150" (feet), "6\"" (inches) -> feet
// A leading minus applies to the whole length: -1' 6" is -1.5 feet.
export function parseFeet(s) {
  let t = String(s ?? '').trim().replace(/[″“”]/g, '"').replace(/[′‘’−–]/g, (c) => (c === '−' || c === '–' ? '-' : "'"))
  if (!t) return null
  const neg = /^-/.test(t)
  if (neg) t = t.slice(1).trim()
  const v = feetOf(t)
  return v == null ? null : neg ? (v === 0 ? 0 : -v) : v
}
function feetOf(t) {
  let m = /^(\d+(?:\.\d+)?)\s*'\s*-?\s*(\d+(?:\.\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+)?\s*"?$/.exec(t)
  if (m) return Number(m[1]) + (m[2] ? inchesOf(m[2]) / 12 : 0)
  m = /^(\d+(?:\.\d+)?)\s*"$/.exec(t)
  if (m) return Number(m[1]) / 12
  m = /^(\d+)[\s-]+(\d+(?:\.\d+)?)$/.exec(t)
  if (m) return Number(m[1]) + Number(m[2]) / 12
  m = /^\d+(?:\.\d+)?$/.exec(t)
  if (m) return Number(t)
  return null
}
function inchesOf(s) { const p = String(s).trim().split(/\s+/); return p.reduce((a, x) => a + frac(x), 0) }

// ------------------------------------------------------------------------------------------------ geometry
export const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1])
export const pathLength = (pts, closed = false) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0) + (closed && pts.length > 2 ? dist(pts[pts.length - 1], pts[0]) : 0)
export function polyArea(pts) {
  let s = 0
  for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; s += x1 * y2 - x2 * y1 }
  return Math.abs(s) / 2
}
export const centroid = (pts) => {
  const a = polyArea(pts)
  if (a < 1e-9) return pts.reduce((c, p) => [c[0] + p[0] / pts.length, c[1] + p[1] / pts.length], [0, 0])
  let cx = 0, cy = 0, s = 0
  for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; const f = x1 * y2 - x2 * y1; cx += (x1 + x2) * f; cy += (y1 + y2) * f; s += f }
  return [cx / (3 * s), cy / (3 * s)]
}
// Hold Shift: keep the new segment at 0, 45 or 90 degrees from the last point.
export function constrain(from, to) {
  const dx = to[0] - from[0], dy = to[1] - from[1], len = Math.hypot(dx, dy)
  const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
  return [from[0] + Math.cos(ang) * len, from[1] + Math.sin(ang) * len]
}
// Snap to an existing point within `tol` (in page points).
export function snap(p, candidates, tol) {
  let best = null, bd = tol
  for (const c of candidates) { const d = dist(p, c); if (d <= bd) { bd = d; best = c } }
  return best ? [best[0], best[1]] : p
}
const inside = (p, z) => p[0] >= z.x && p[0] <= z.x + z.w && p[1] >= z.y && p[1] <= z.y + z.h

// The scale that applies to a mark: a detail zone it starts in, else the sheet's.
export function scaleFor(sheet, pts) {
  const z = (sheet?.zones || []).find((z) => z.scale > 0 && pts?.[0] && inside(pts[0], z))
  return z ? Number(z.scale) : Number(sheet?.scale) || 0
}

// What one mark measures: { count } or { lf } or { sf } (area marks also report their perimeter). null = no scale yet.
export function measure(mark, sheet) {
  const pts = mark.points || []
  if (mark.kind === 'count') return { count: pts.length }
  const s = scaleFor(sheet, pts)
  if (!s) return null
  if (mark.kind === 'area') return { sf: polyArea(pts) * s * s * (mark.deduct ? -1 : 1), lf: pathLength(pts, true) * s }
  return { lf: pathLength(pts, false) * s }
}

// ------------------------------------------------------------------------------------------------ items and totals
export const KINDS = {
  count: { label: 'Count', unit: 'EA', verb: 'Click each one' },
  area: { label: 'Area', unit: 'SF', verb: 'Click the corners, double-click to finish' },
  length: { label: 'Distance', unit: 'LF', verb: 'Click the start and the end' },
  perimeter: { label: 'Perimeter', unit: 'LF', verb: 'Click along it, double-click to finish' },
}
export const COLORS = ['#1F6FEB', '#D92D20', '#16A34A', '#F79009', '#7A5AF8', '#0E9384', '#DD2590', '#B54708', '#475467', '#2E90FA', '#66C61C', '#E62E05']
export const pitchFactor = (rise) => Math.sqrt(1 + (Number(rise) / 12) ** 2)
// A piece's own pitch as people write it ("8/12"), and its area along the slope.
export const fmtPitch = (p) => (Number(p) > 0 ? `${Number(p)}/12` : '')
export function pieceSF(mark, sheet) {
  const v = measure(mark, sheet); if (!v || mark.kind !== 'area') return null
  return Math.abs(v.sf) * (Number(mark.pitch) > 0 ? pitchFactor(mark.pitch) : 1)
}
export const codeFor = (name) => String(name || '').toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40)

// An item's quantity from its raw total: count EA; length LF (x wall height = SF); area SF (x roof pitch = roof SF,
// x depth = CY, or squares, rounded up like roof squares on an estimate); then waste (never below 0).
// When deducted areas are bigger than the areas measured, the quantity is 0 and `warn` says why.
const ceilUp = (v) => Math.ceil(Number(v.toPrecision(15)))
export function quantity(item, raw) {
  const f = item?.factors || {}
  const waste = 1 + Math.max(0, Number(f.waste) || 0) / 100
  const r2 = round2
  if (item.kind === 'count') return { qty: ceilUp((raw.count || 0) * waste), unit: 'EA', raw: raw.count || 0, rawUnit: 'EA' }
  if (item.kind === 'area') {
    const sf = raw.sf || 0
    let v = Math.max(0, sf), unit = 'SF'
    if (Number(f.pitch) > 0) v *= pitchFactor(f.pitch)
    if (Number(f.depth) > 0) { v = v * Number(f.depth) / 12 / 27; unit = 'CY' }
    else if (f.unit === 'SQ') { v /= 100; unit = 'SQ' }
    const qty = unit === 'SQ' ? ceilUp(v * waste) : r2(v * waste)
    return { qty, unit, raw: r2(sf), rawUnit: 'SF', ...(sf < 0 ? { warn: 'The areas taken out are bigger than the areas measured. Check the deductions.' } : {}) }
  }
  const lf = raw.lf || 0
  // A beam or footing: length × width × depth (inches) = cubic yards.
  if (Number(f.width) > 0 && Number(f.depth) > 0) return { qty: r2(lf * Number(f.width) / 12 * Number(f.depth) / 12 / 27 * waste), unit: 'CY', raw: r2(lf), rawUnit: 'LF' }
  if (Number(f.height) > 0) return { qty: r2(lf * Number(f.height) * waste), unit: 'SF', raw: r2(lf), rawUnit: 'LF' }
  return { qty: r2(lf * waste), unit: 'LF', raw: r2(lf), rawUnit: 'LF' }
}
export function describeFactors(item) {
  const f = item?.factors || {}, out = []
  if (item.kind !== 'count' && item.kind !== 'area' && Number(f.width) > 0 && Number(f.depth) > 0) out.push(`${f.width}" × ${f.depth}" → CY`)
  else if (item.kind !== 'count' && item.kind !== 'area' && Number(f.height) > 0) out.push(`× ${f.height}' high`)
  if (item.kind === 'area' && Number(f.pitch) > 0) out.push(`${f.pitch}:12 pitch`)
  if (item.kind === 'area' && Number(f.depth) > 0) out.push(`${f.depth}" deep`)
  if (item.kind === 'area' && f.unit === 'SQ' && !(Number(f.depth) > 0)) out.push('in squares')
  if (Number(f.waste) > 0) out.push(`+${f.waste}% waste`)
  return out.join(', ')
}

// Suggested marks (Find all like this, Oct 18, 2026: phase 1 of AI-assisted takeoff) wait for someone to accept them: they
// show on the plan but never count in totals, exports, revision changes or estimates until accepted.
export const isSuggested = (m) => m?.status === 'suggested'
export const accepted = (marks) => (marks || []).filter((m) => !isSuggested(m))

// Totals per item over the marks given: raw sums, the quantity, per sheet, and how many marks lack a scale. Marks on a
// sheet of a replaced plan set (superseded) and suggestions not yet accepted are left out.
export function totals(marks, sheets, items) {
  const sheetById = Object.fromEntries((sheets || []).map((s) => [s.id, s]))
  const out = {}
  for (const it of items || []) out[it.id] = { item: it, raw: { count: 0, lf: 0, sf: 0 }, bySheet: {}, unscaled: 0, marks: 0 }
  for (const m of marks || []) {
    const t = out[m.item_id]; if (!t || isSuggested(m)) continue
    // A sheet replaced by a newer revision keeps its marks for reference; they don't count.
    if (sheetById[m.sheet_id]?.superseded) continue
    const v = measure(m, sheetById[m.sheet_id])
    t.marks++
    if (!v) { t.unscaled++; continue }
    // A piece with its own roof pitch counts its sloped area (in place of the item's pitch).
    const sf = (v.sf || 0) * (m.kind === 'area' && Number(m.pitch) > 0 ? pitchFactor(m.pitch) / pitchFactor(Number(t.item.factors?.pitch) || 0) : 1)
    const add = (o) => { o.count = (o.count || 0) + (v.count || 0); o.lf = (o.lf || 0) + (m.kind === 'area' ? 0 : v.lf || 0); o.sf = (o.sf || 0) + sf }
    add(t.raw); add(t.bySheet[m.sheet_id] ||= { count: 0, lf: 0, sf: 0 })
  }
  for (const t of Object.values(out)) {
    t.result = quantity(t.item, t.raw)
    t.sheetResults = Object.fromEntries(Object.entries(t.bySheet).map(([k, r]) => [k, quantity(t.item, r)]))
  }
  return out
}
export const fmtQty = (n, unit) => `${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: unit === 'EA' ? 0 : 2 })} ${unit}`

// ------------------------------------------------------------------------------------------------ sheet labels
// Disciplines by sheet-number prefix.
const DISC = { A: 'Architectural', S: 'Structural', E: 'Electrical', P: 'Plumbing', M: 'Mechanical', C: 'Civil', L: 'Landscape', G: 'General', T: 'Title', F: 'Framing', I: 'Interiors', D: 'Demolition', K: 'Kitchen' }
export const disciplineOf = (no) => DISC[String(no || '').trim().toUpperCase().match(/^[A-Z]/)?.[0]] || ''
const SHEET_NO = /^(?:[A-Z]{1,3}[-.]?\d{1,3}(?:\.\d{1,2})?[A-Z]?)$/
const NOT_TITLE = /^(scale|date|drawn|checked|sheet|project|job|no\.?|rev|revision|issued|owner|address|of\b|page|by\b|title|description|seal|for construction|preliminary)/i
// Suggest the sheet number and title from the page's text, looking at the title block (right side and bottom).
// items: [{ str, x, y, h }] in page points (y down).
export function suggestLabel(items, w, h) {
  const inBlock = (t) => t.x > w * 0.68 || t.y > h * 0.8
  const words = (items || []).map((t) => ({ ...t, str: String(t.str || '').trim() })).filter((t) => t.str && inBlock(t))
  const nos = words.filter((t) => SHEET_NO.test(t.str.replace(/\s/g, ''))).sort((a, b) => b.h - a.h || b.y - a.y)
  const sheet_no = nos[0]?.str.replace(/\s/g, '') || ''
  const titles = words.filter((t) => /[A-Za-z]{3}/.test(t.str) && t.str.length >= 4 && t.str.length <= 60 && !NOT_TITLE.test(t.str) && t.str !== sheet_no && !/^\d|@|www\.|\.com|\(\d{3}\)|\d{3}-\d{4}/.test(t.str))
    .sort((a, b) => b.h - a.h || b.y - a.y)
  const title = titles[0]?.str.replace(/\s+/g, ' ') || ''
  return { sheet_no, title: title && title === title.toUpperCase() ? title.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : title, discipline: disciplineOf(sheet_no) }
}

// ------------------------------------------------------------------------------------------------ files
// Marked-up copies the takeoff saves go here, and aren't offered as plan sets themselves.
export const MARKUP_PLACE = { folder: 'Plans & drawings', subfolder: 'Takeoff markups' }
export const isMarkup = (f) => f?.folder === MARKUP_PLACE.folder && f?.subfolder === MARKUP_PLACE.subfolder
const PLAN_FOLDERS = ['', 'Plans & drawings', 'Lot & survey']
export const isPlanPdf = (f) => (f?.content_type === 'application/pdf' || /\.pdf$/i.test(f?.name || '')) && !isMarkup(f) && PLAN_FOLDERS.includes(f?.folder || '')

// A starter list a builder can add in one click, then rename, recolor or adjust.
export const STARTER_ITEMS = [
  ['Slab', 'area', '#475467', { depth: 4 }], ['Living area', 'area', '#1F6FEB', {}], ['Garage & porches', 'area', '#0E9384', {}],
  ['Roof', 'area', '#B54708', { pitch: 6, unit: 'SQ', waste: 10 }], ['Tile flooring', 'area', '#7A5AF8', { waste: 10 }], ['Carpet', 'area', '#DD2590', { waste: 10 }],
  ['Driveway & flatwork', 'area', '#66C61C', { depth: 4 }], ['Sod', 'area', '#16A34A', { waste: 5 }],
  ['Exterior walls', 'perimeter', '#D92D20', { height: 9 }], ['Interior walls', 'perimeter', '#F79009', { height: 9 }], ['Gutters', 'perimeter', '#2E90FA', {}],
  ['Fence', 'perimeter', '#B54708', {}], ['Headers & beams', 'length', '#E62E05', {}],
  ['Toilets', 'count', '#1F6FEB', {}], ['Sinks', 'count', '#0E9384', {}], ['Can lights', 'count', '#F79009', {}], ['Outlets', 'count', '#D92D20', {}],
  ['Windows', 'count', '#2E90FA', {}], ['Exterior doors', 'count', '#7A5AF8', {}], ['Interior doors', 'count', '#DD2590', {}],
].map(([name, kind, color, factors], i) => ({ name, kind, color, factors, code: codeFor(name), sort: (i + 1) * 10 }))

// Factors that apply to a kind of item (what the item editor shows).
export const FACTOR_FIELDS = {
  count: [['waste', 'Extra %', 'e.g. 5 for spares']],
  area: [['pitch', 'Roof pitch (rise per 12)', 'e.g. 6 for a 6:12 roof; counts the slope'], ['depth', 'Depth (inches)', 'gives cubic yards, e.g. 4 for a slab'], ['waste', 'Waste %', 'e.g. 10']],
  length: [['height', 'Height (feet)', 'gives wall SF, e.g. 9'], ['width', 'Width (inches)', 'with depth gives CY, e.g. 12 for a beam'], ['depth', 'Depth (inches)', 'with width gives CY, e.g. 18'], ['waste', 'Waste %', 'e.g. 5']],
  perimeter: [['height', 'Height (feet)', 'gives wall SF, e.g. 9'], ['width', 'Width (inches)', 'with depth gives CY, e.g. 16 for a footing'], ['depth', 'Depth (inches)', 'with width gives CY, e.g. 18'], ['waste', 'Waste %', 'e.g. 5']],
}
export function cleanFactors(kind, f) {
  const out = {}
  for (const [k] of FACTOR_FIELDS[kind] || []) { const n = Number(f?.[k]); if (Number.isFinite(n) && n > 0) out[k] = Math.min(n, k === 'waste' ? 200 : 999) }
  if (kind === 'area' && f?.unit === 'SQ' && !out.depth) out.unit = 'SQ'
  return out
}
export const byPlanFolder = (a, b) => (b.folder === 'Plans & drawings') - (a.folder === 'Plans & drawings')

// ------------------------------------------------------------------------------------------------ estimate lines
// How an estimate line or project size is measured on the plans: measure = { kind, factors } (template or set in the
// takeoff). The unit it gives, and a short description ("Perimeter × 10' high", "Count").
export const unitOfMeasure = (m) => quantity({ kind: m?.kind || 'count', factors: m?.factors || {} }, { count: 0, lf: 0, sf: 0 }).unit
export const describeMeasure = (m) => (m?.kind ? [KINDS[m.kind]?.label, describeFactors({ kind: m.kind, factors: m.factors || {} })].filter(Boolean).join(' · ') : '')
