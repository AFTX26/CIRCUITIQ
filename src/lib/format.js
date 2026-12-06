// A date-only value ("2026-10-17") is a calendar day, not midnight UTC: read it as a local date so it doesn't show
// as the day before in US time zones.
const asDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(+v.slice(0, 4), +v.slice(5, 7) - 1, +v.slice(8, 10)) : new Date(v))
export const fmtDate = (iso) => iso ? asDate(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''
export const fmtDateTime = (iso) => iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
export function rel(iso) {
  if (!iso) return ''
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`
  return fmtDate(iso)
}
export function fmtPhone(p) {
  const d = String(p || '').replace(/\D/g, '')
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`
  if (d.length === 11 && d[0] === '1') return `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`
  return p || ''
}
// File sizes: 1 KB = 1,024 bytes everywhere. An empty file shows 0 KB; anything else at least 1 KB.
export const fmtSize = (b) => { const n = Number(b) || 0; return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n <= 0 ? '0 KB' : `${Math.max(1, Math.round(n / 1024))} KB` }
// Never "$∞" or "$NaN", and never "-$0" / "-$0.00": anything that shows as zero at `d` decimals is zero.
const fin = (n, d) => { const x = Number(n); return !Number.isFinite(x) || Math.abs(x) < 0.5 / 10 ** d ? 0 : x }
export const money = (n) => fin(n, 0).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
export const money2 = (n) => fin(n, 2).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 })
export const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()
export const safeFileName = (n) => String(n).normalize('NFKD').replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '_').slice(-120) || 'file'

// An email as typed or pasted: look-alike dashes from documents and email signatures (non-breaking hyphen, en/em dash,
// minus) become a plain hyphen, and spaces go (a pasted address often carries one). Browsers' own email check refused
// those dashes after the @, so email boxes are plain text boxes and use this instead.
export const cleanEmail = (v) => String(v ?? '').replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-').replace(/[\s\u00A0\u200B]+/g, '')

// "Today" is the builder's day, in the time zone set in Settings › Schedules and alerts (Central time until it's known,
// and for anyone whose company hasn't picked one). The signed-in session sets it (lib/session.jsx); everything that
// needs today's date, or the day a timestamp fell on, asks here instead of assuming Central time or the device's zone.
export const DEFAULT_TZ = 'America/Chicago'
let appTz = DEFAULT_TZ
export function setAppTimeZone(z) {
  try { if (z && z !== appTz) { new Intl.DateTimeFormat('en-US', { timeZone: z }); appTz = z } else if (!z) appTz = DEFAULT_TZ } catch { appTz = DEFAULT_TZ }
}
export const appTimeZone = () => appTz
// "2026-10-18" for now (or for the moment given), in the builder's time zone.
export const todayISO = (now = new Date()) => new Date(now).toLocaleDateString('en-CA', { timeZone: appTz })
// The calendar day a value falls on: a date-only value stays as it is; a timestamp becomes the builder's day.
export const dayISO = (v) => (!v ? '' : String(v).length <= 10 ? String(v) : new Date(v).toLocaleDateString('en-CA', { timeZone: appTz }))
