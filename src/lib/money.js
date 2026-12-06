// Money and number input rules shared by estimates, budgets, pay apps and fees (QA audit Oct 13, 2026: QA-010, QA-011).
//   round2: to the cent, half away from zero, without binary-float slips (1.005 → 1.01, -1.005 → -1.01), matching
//           PostgreSQL's round(numeric, 2).
//   cents / fromCents: integer cents for sums that must add up exactly.
//   parseNum: strict number from what a person typed ("$1,234.50", "(500)" = -500); NaN when it isn't a number.
//   parsePct: a percent box ("20", "20%", " 8.25 % "), checked against a range; returns { value, error }.

export function round2(n) {
  const x = Number(n)
  if (!Number.isFinite(x)) return 0
  const a = Math.round(Number((Math.abs(x) * 100).toPrecision(15))) / 100
  return x < 0 && a !== 0 ? -a : a
}
export const cents = (n) => Math.round(Number((Number(n) * 100 || 0).toPrecision(15)))
export const fromCents = (c) => (c === 0 ? 0 : c / 100)
// Sum money values to the cent with no float drift.
export const sumMoney = (list, f = (x) => x) => fromCents(list.reduce((a, x) => a + cents(round2(f(x))), 0))

const NUM_RE = /^[-+]?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/
export function parseNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN
  let s = String(v ?? '').trim()
  if (!s) return NaN
  let neg = false
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim() }
  s = s.replace(/^\$/, '').replace(/^-\s*\$/, '-').replace(/\s+/g, '')
  if (s.startsWith('-$')) s = `-${s.slice(2)}`
  if (!NUM_RE.test(s) || s === '' || s === '-' || s === '+' || s === '.') return NaN
  const n = Number(s.replace(/,/g, ''))
  if (!Number.isFinite(n)) return NaN
  return neg ? -n : n
}

export function parsePct(v, { min = 0, max = 100, label = 'Percent' } = {}) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= min && v <= max ? { value: v, error: '' } : { value: NaN, error: `${label} must be between ${min} and ${max}.` }
  const s = String(v ?? '').trim().replace(/\s*%\s*$/, '')
  if (s === '') return { value: 0, error: '' }
  const n = parseNum(s)
  if (!Number.isFinite(n)) return { value: NaN, error: `${label} must be a number, like 20 or 8.25.` }
  if (n < min || n > max) return { value: NaN, error: `${label} must be between ${min} and ${max}.` }
  return { value: n, error: '' }
}
