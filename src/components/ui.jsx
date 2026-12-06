import { Link } from 'react-router-dom'
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'

/* ---------- icons ---------- */
const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }
export const Icon = {
  home: <svg viewBox="0 0 20 20" {...P}><path d="M3 9.5 10 4l7 5.5V16a1 1 0 0 1-1 1h-3.5v-4.5h-5V17H4a1 1 0 0 1-1-1z" /></svg>,
  leads: <svg viewBox="0 0 20 20" {...P}><circle cx="8" cy="7" r="3" /><path d="M2.5 16.5c.6-2.8 2.9-4.5 5.5-4.5s4.9 1.7 5.5 4.5M14 4.5a3 3 0 0 1 0 5.6M15.5 12.4c1.2.7 2 2 2.3 4.1" /></svg>,
  clients: <svg viewBox="0 0 20 20" {...P}><path d="M3 17V8.5L10 4l7 4.5V17M7.5 17v-5h5v5M2 17h16" /></svg>,
  plus: <svg viewBox="0 0 20 20" {...P} strokeWidth="2"><path d="M10 4v12M4 10h12" /></svg>,
  users: <svg viewBox="0 0 20 20" {...P}><circle cx="10" cy="7" r="3.2" /><path d="M3.5 17c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" /></svg>,
  builder: <svg viewBox="0 0 20 20" {...P}><path d="M3 17h14M5 17V7l5-3 5 3v10M8.5 10h3M8.5 13h3" /></svg>,
  status: <svg viewBox="0 0 20 20" {...P}><rect x="3" y="4" width="14" height="3" rx="1.5" /><rect x="3" y="8.5" width="10" height="3" rx="1.5" /><rect x="3" y="13" width="6" height="3" rx="1.5" /></svg>,
  settings: <svg viewBox="0 0 20 20" {...P}><circle cx="10" cy="10" r="2.6" /><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" /></svg>,
  account: <svg viewBox="0 0 20 20" {...P}><circle cx="10" cy="10" r="7.5" /><circle cx="10" cy="8.5" r="2.5" /><path d="M5.5 15.5c1-1.8 2.6-2.7 4.5-2.7s3.5.9 4.5 2.7" /></svg>,
  search: <svg viewBox="0 0 20 20" {...P}><circle cx="9" cy="9" r="5.5" /><path d="m13.2 13.2 4 4" /></svg>,
  note: <svg viewBox="0 0 20 20" {...P}><path d="M4 3.5h12v9l-4 4H4z" /><path d="M12 16.5v-4h4M7 7.5h6M7 10.5h4" /></svg>,
  status2: <svg viewBox="0 0 20 20" {...P}><path d="M3 10h11M10 6l4 4-4 4" /></svg>,
  file: <svg viewBox="0 0 20 20" {...P}><path d="M5 2.5h7l3 3v12H5z" /><path d="M12 2.5v3h3" /></svg>,
  spark: <svg viewBox="0 0 20 20" {...P}><path d="M10 3v4M10 13v4M3 10h4M13 10h4" /></svg>,
  edit: <svg viewBox="0 0 20 20" {...P}><path d="m13 3.5 3.5 3.5L7 16.5H3.5V13z" /></svg>,
  trash: <svg viewBox="0 0 20 20" {...P}><path d="M4 6h12M8 6V4h4v2M6 6l.7 10.5h6.6L14 6" /></svg>,
  open: <svg viewBox="0 0 20 20" {...P}><path d="M11 3.5h5.5V9M16.5 3.5 9 11M14 12v4.5H3.5V6H8" /></svg>,
  download: <svg viewBox="0 0 20 20" {...P}><path d="M10 3v10M6 9l4 4 4-4M4 16.5h12" /></svg>,
  menu: <svg viewBox="0 0 20 20" {...P} strokeWidth="2"><path d="M3 5h14M3 10h14M3 15h14" /></svg>,
  close: <svg viewBox="0 0 20 20" {...P} strokeWidth="2"><path d="m5 5 10 10M15 5 5 15" /></svg>,
  up: <svg viewBox="0 0 20 20" {...P}><path d="m5 12 5-5 5 5" /></svg>,
  down: <svg viewBox="0 0 20 20" {...P}><path d="m5 8 5 5 5-5" /></svg>,
  estimate: <svg viewBox="0 0 20 20" {...P}><rect x="4" y="2.5" width="12" height="15" rx="1.5" /><path d="M7 6h6M7 9.5h6M7 13h3" /></svg>,
  converted: <svg viewBox="0 0 20 20" {...P}><path d="m4.5 10.5 3.5 3.5 7.5-8" /></svg>,
  copy: <svg viewBox="0 0 20 20" {...P}><rect x="6.5" y="6.5" width="10" height="10" rx="1.5" /><path d="M13.5 6.5v-3h-10v10h3" /></svg>,
  calendar: <svg viewBox="0 0 20 20" {...P}><rect x="3" y="4.5" width="14" height="12.5" rx="2" /><path d="M3 8.5h14M7 2.5v4M13 2.5v4" /></svg>,
  history: <svg viewBox="0 0 20 20" {...P}><path d="M3.5 10a6.5 6.5 0 1 0 2-4.7M3.5 3.5v3h3" /><path d="M10 6.5V10l2.5 1.5" /></svg>,
  save: <svg viewBox="0 0 20 20" {...P}><path d="M4 3.5h9.5L16.5 6.5v10H4z" /><path d="M7 3.5v4h6v-4M7 16.5v-5h6v5" /></svg>,
  send: <svg viewBox="0 0 20 20" {...P}><path d="M17 3 9 11M17 3l-5 14-3-6-6-3z" /></svg>,
  dots: <svg viewBox="0 0 20 20" fill="currentColor"><circle cx="4.5" cy="10" r="1.6" /><circle cx="10" cy="10" r="1.6" /><circle cx="15.5" cy="10" r="1.6" /></svg>,
  chat: <svg viewBox="0 0 20 20" {...P}><path d="M3.5 5.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-3.5 3v-3h0a2 2 0 0 1-2-2z" /><path d="M7 7.5h6M7 10h4" /></svg>,
  bell: <svg viewBox="0 0 20 20" {...P}><path d="M5 14V9a5 5 0 0 1 10 0v5l1.5 1.5h-13zM8.3 17.5a1.9 1.9 0 0 0 3.4 0" /></svg>,
  chart: <svg viewBox="0 0 20 20" {...P}><path d="M3.5 16.5h13M6 13.5v-4M10 13.5v-8M14 13.5V8" /></svg>,
  folder: <svg viewBox="0 0 20 20" {...P}><path d="M2.5 5.5a1 1 0 0 1 1-1h4l1.5 2h7.5a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z" /></svg>,
  camera: <svg viewBox="0 0 20 20" {...P}><path d="M3 7a1 1 0 0 1 1-1h2.5l1.2-1.8h4.6L13.5 6H16a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" /><circle cx="10" cy="10.8" r="3" /></svg>,
  image: <svg viewBox="0 0 20 20" {...P}><rect x="3" y="4" width="14" height="12" rx="1.5" /><circle cx="7.5" cy="8.5" r="1.4" /><path d="m3.5 14.5 4-4 3 3 2-2 4 4" /></svg>,
  fees: <svg viewBox="0 0 20 20" {...P}><circle cx="10" cy="10" r="7.5" /><path d="M12.6 7.4c-.5-.8-1.5-1.2-2.6-1.2-1.4 0-2.5.7-2.5 1.8 0 2.6 5.2 1.3 5.2 4 0 1.1-1.1 1.9-2.7 1.9-1.2 0-2.2-.5-2.7-1.3M10 4.8v1.4M10 13.9v1.3" /></svg>,
  help: <svg viewBox="0 0 20 20" {...P}><circle cx="10" cy="10" r="7.5" /><path d="M7.8 7.7a2.3 2.3 0 0 1 4.4.9c0 1.6-2.2 1.9-2.2 3.3M10 14.4v.1" /></svg>,
  lock: <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>,
  sun: <svg viewBox="0 0 20 20" {...P}><circle cx="10" cy="10" r="3.4" /><path d="M10 2.5v1.8M10 15.7v1.8M2.5 10h1.8M15.7 10h1.8M4.7 4.7 6 6M14 14l1.3 1.3M4.7 15.3 6 14M14 6l1.3-1.3" /></svg>,
  moon: <svg viewBox="0 0 20 20" {...P}><path d="M16.5 12.2A6.8 6.8 0 0 1 7.8 3.5a6.8 6.8 0 1 0 8.7 8.7z" /></svg>,
  hardhat: <svg viewBox="0 0 20 20" {...P}><path d="M3 14.5h14M4.5 14.5V12a5.5 5.5 0 0 1 11 0v2.5M8.5 6.8V5h3v1.8M10 6.5v4" /></svg>,
  flag: <svg viewBox="0 0 20 20" {...P}><path d="M5 17V3.5M5 4h9l-2 3.5 2 3.5H5" /></svg>,
  mic: <svg viewBox="0 0 20 20" {...P}><rect x="7.5" y="2.5" width="5" height="10" rx="2.5" /><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" /></svg>,
  phone: <svg viewBox="0 0 20 20" {...P}><path d="M6.6 3H4.5A1.5 1.5 0 0 0 3 4.6C3.3 11.3 8.7 16.7 15.4 17a1.5 1.5 0 0 0 1.6-1.5v-2.1a1 1 0 0 0-.8-1l-2.6-.6a1 1 0 0 0-1 .3l-1 1.1a10 10 0 0 1-4.8-4.8l1.1-1a1 1 0 0 0 .3-1l-.6-2.6a1 1 0 0 0-1-.8z" /></svg>,
  mail: <svg viewBox="0 0 20 20" {...P}><rect x="2.5" y="4.5" width="15" height="11" rx="1.8" /><path d="m3 5.5 7 5.5 7-5.5" /></svg>,
  sms: <svg viewBox="0 0 20 20" {...P}><path d="M4 4h12a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 14h-6l-4 3v-3H4a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 4 4z" /><path d="M6.5 9h.01M10 9h.01M13.5 9h.01" /></svg>,
  form: <svg viewBox="0 0 20 20" {...P}><rect x="3.5" y="2.5" width="13" height="15" rx="1.5" /><path d="M6.5 6.5h7M6.5 9.5h7M6.5 12.5h4" /></svg>,
  link: <svg viewBox="0 0 20 20" {...P}><path d="M8.5 11.5a3.2 3.2 0 0 0 4.6 0l2.5-2.5a3.2 3.2 0 0 0-4.6-4.6l-1 1M11.5 8.5a3.2 3.2 0 0 0-4.6 0L4.4 11a3.2 3.2 0 0 0 4.6 4.6l1-1" /></svg>,
  meet: <svg viewBox="0 0 20 20" {...P}><circle cx="6.5" cy="7" r="2.3" /><circle cx="13.5" cy="7" r="2.3" /><path d="M2.5 16c.4-2.4 2-3.8 4-3.8s3.6 1.4 4 3.8M9.5 16c.4-2.4 2-3.8 4-3.8s3.6 1.4 4 3.8" /></svg>,
  receipt: <svg viewBox="0 0 20 20" {...P}><path d="M5 2.5h10v15l-2-1.3-1.7 1.3L10 16.2l-1.3 1.3L7 16.2l-2 1.3z" /><path d="M7.5 6.5h5M7.5 9.5h5M7.5 12.5h3" /></svg>,
  trend: <svg viewBox="0 0 20 20" {...P}><path d="M3 16.5h14M3.5 13l4-4.5 3 2.5 5.5-6" /><path d="M12.5 5h3.5v3.5" /></svg>,
}

// The CircuitIQ mark: a rounded board outline with three nodes joined by traces.
export function LogoMark({ size = 28 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" stroke="#2DB4F3" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="6" y="6" width="52" height="52" rx="11" />
      <circle cx="22" cy="22" r="4.5" /><circle cx="22" cy="42" r="4.5" /><circle cx="43" cy="32" r="4.5" />
      <path d="M26.5 22H33v20h-6.5M33 32h5.5" />
    </svg>
  )
}
// "CIRCUIT" takes the colour of whatever it sits on; "IQ" is always the brand cyan.
export function Wordmark({ size = 26, name = 'CircuitIQ' }) {
  return <span className="wordmark" role="img" aria-label={name}><LogoMark size={size} /><span aria-hidden="true">CIRCUIT<b>IQ</b></span></span>
}
// Logo, tagline and (on the sign-in page) the pitch, on the brand's dark navy.
export function BrandHead({ pitch = false }) {
  return (
    <header className="brandhead">
      <Wordmark size={34} />
      <div className="tag">Electrical contractor management software</div>
      {pitch && <><hr /><p className="pitch">Power Your Business. Amplify Your Growth.</p><p className="sub">One platform. Every connection. Complete control.</p></>}
    </header>
  )
}

/* ---------- status / builder ---------- */
// A clear way back from a page opened out of a record (budget, pay app, estimate, contract, work order).
export function BackLink({ to, children }) {
  return (
    <Link to={to} className="back-btn">
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" /></svg>
      {children}
    </Link>
  )
}

export function StatusPill({ status }) {
  if (!status) return <span className="pill" style={{ '--c': '#8A94A6' }}>No status</span>
  return <span className="pill" style={{ '--c': status.color }}>{status.name}</span>
}
export function Pill({ color = '#5A667B', children }) {
  return <span className="pill" style={{ '--c': color }}>{children}</span>
}

/* ---------- toast ---------- */
const ToastCtx = createContext(() => {})
export function ToastProvider({ children }) {
  const [items, setItems] = useState([])
  const push = useCallback((msg, kind) => {
    const id = Math.random().toString(36).slice(2)
    setItems((x) => [...x, { id, msg, kind }])
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === 'bad' ? 6500 : 3200)
  }, [])
  useEffect(() => { showNote = push; return () => { showNote = null } }, [push])
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <DialogHost />
      <div className="toasts" aria-live="polite">{items.map((t) => <div key={t.id} className={`toast ${t.kind === 'bad' ? 'bad' : ''}`}>{t.msg}</div>)}</div>
    </ToastCtx.Provider>
  )
}
export const useToast = () => useContext(ToastCtx)

/* ---------- modal ---------- */
// Open dialogs, newest last: only the top one answers Escape and keeps Tab inside it.
const openModals = []
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
const ModalCtx = createContext(null)
// dirty: the form has changes that aren't saved. Escape, a tap outside, the × and <CancelButton> then ask
// "Discard your changes?" before closing.
export function Modal({ title, onClose, children, footer, wide, dirty }) {
  const ref = useRef(null)
  const me = useRef({}).current
  const [asking, setAsking] = useState(false)
  const latest = useRef(null)
  latest.current = { onClose, dirty }
  const requestClose = useCallback(() => {
    const { onClose: close, dirty: d } = latest.current
    if (!close) return
    if (d) setAsking(true); else close()
  }, [])
  useEffect(() => {
    const opener = document.activeElement
    openModals.push(me)
    const onKey = (e) => {
      if (openModals[openModals.length - 1] !== me || !ref.current) return
      if (e.key === 'Escape') { e.stopPropagation(); requestClose(); return }
      if (e.key !== 'Tab') return
      // Keep Tab and Shift+Tab inside the dialog.
      const els = [...ref.current.querySelectorAll(FOCUSABLE)].filter((el) => el.getClientRects().length)
      if (!els.length) { e.preventDefault(); ref.current.focus(); return }
      const first = els[0], last = els[els.length - 1], at = document.activeElement
      if (e.shiftKey && (at === first || at === ref.current || !ref.current.contains(at))) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && (at === last || !ref.current.contains(at))) { e.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey)
    const t = setTimeout(() => {
      const el = ref.current?.querySelector('[autofocus], .mb input:not([type=checkbox]):not([type=radio]):not([type=file]), .mb textarea, .mb select')
      if (el) el.focus(); else ref.current?.focus()
    }, 30)
    return () => {
      document.removeEventListener('keydown', onKey); clearTimeout(t)
      const i = openModals.indexOf(me); if (i >= 0) openModals.splice(i, 1)
      // Back to whatever opened the dialog, so keyboard and screen-reader users don't land at the top of the page.
      if (opener && opener !== document.body && document.contains(opener)) { try { opener.focus({ preventScroll: true }) } catch { /* gone */ } }
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <ModalCtx.Provider value={requestClose}>
      <div className="mback" onMouseDown={(e) => { if (e.target === e.currentTarget) requestClose() }}>
        <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
          <div className="mh"><h2>{title}</h2><button className="icon-btn" onClick={requestClose} aria-label="Close">{Icon.close}</button></div>
          <div className="mb">{children}</div>
          {footer && <div className="mf">{footer}</div>}
        </div>
        {asking && (
          <Modal title="Discard your changes?" onClose={() => setAsking(false)} footer={<>
            <button className="btn ghost" onClick={() => setAsking(false)} autoFocus>Keep editing</button>
            <button className="btn danger" onClick={() => { setAsking(false); latest.current.onClose?.() }}>Discard</button>
          </>}>
            <p className="muted" style={{ margin: 0 }}>What you entered here hasn’t been saved.</p>
          </Modal>
        )}
      </div>
    </ModalCtx.Provider>
  )
}
// A Cancel button for a dialog's footer that asks first when the form has unsaved changes.
export function CancelButton({ children = 'Cancel', className = 'btn ghost' }) {
  const requestClose = useContext(ModalCtx)
  return <button type="button" className={className} onClick={() => requestClose?.()}>{children}</button>
}

export function Confirm({ title, message, confirmLabel, danger, onConfirm, onClose }) {
  const [busy, setBusy] = useState(false)
  return (
    <Modal title={title} onClose={onClose} footer={<>
      <button className="btn ghost" onClick={onClose}>Cancel</button>
      <button className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy} onClick={async () => { setBusy(true); try { await onConfirm() } finally { setBusy(false) } }}>{confirmLabel}</button>
    </>}>
      <p className="muted">{message}</p>
    </Modal>
  )
}

// The app's own "are you sure?" and "type a name" boxes, in place of the browser's confirm() and prompt(). They can be
// called from anywhere, even outside a screen:
//   if (!(await askConfirm({ title: 'Cancel this request?', message: '…', confirmLabel: 'Cancel request', danger: true }))) return
//   const name = await askText({ title: 'Name the allowance', placeholder: 'Lighting allowance' })   // null if canceled
let showDialog = null, dialogSeq = 0
export function askConfirm({ title = 'Are you sure?', message = '', confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}) {
  if (!showDialog) return Promise.resolve(window.confirm([title, message].filter(Boolean).join('\n\n')))
  return new Promise((resolve) => showDialog({ kind: 'confirm', title, message, confirmLabel, cancelLabel, danger, resolve }))
}
export function askText({ title, message = '', label = '', placeholder = '', confirmLabel = 'OK', initial = '' } = {}) {
  if (!showDialog) return Promise.resolve(window.prompt(title, initial))
  return new Promise((resolve) => showDialog({ kind: 'text', title, message, label, placeholder, confirmLabel, initial, resolve }))
}
export const useConfirm = () => askConfirm
// A message that needs no answer, as a toast (the browser's alert only if the app isn't running).
let showNote = null
export function tell(msg, kind = 'bad') { if (showNote) showNote(msg, kind); else window.alert(msg) }

function DialogHost() {
  const [queue, setQueue] = useState([])
  const [text, setText] = useState('')
  useEffect(() => {
    showDialog = (d) => setQueue((q) => [...q, { ...d, id: ++dialogSeq }])
    return () => { showDialog = null }
  }, [])
  const d = queue[0]
  useEffect(() => { if (d?.kind === 'text') setText(d.initial || '') }, [d])
  if (!d) return null
  const done = (v) => { setQueue((q) => q.slice(1)); d.resolve(v) }
  const no = () => done(d.kind === 'text' ? null : false)
  const ok = () => done(d.kind === 'text' ? text : true)
  return (
    <Modal key={d.id} title={d.title} onClose={no} footer={<>
      <button className="btn ghost" onClick={no}>{d.cancelLabel || 'Cancel'}</button>
      <button className={`btn ${d.danger ? 'danger' : 'primary'}`} onClick={ok} autoFocus={d.kind !== 'text'}>{d.confirmLabel}</button>
    </>}>
      {d.message && <p className="muted" style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{d.message}</p>}
      {d.kind === 'text' && <Field label={d.label || d.title}><input className="input" value={text} placeholder={d.placeholder} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') ok() }} /></Field>}
    </Modal>
  )
}

// Something you click that isn't a button or link (a card, a list row): reachable with Tab, and Enter or Space opens
// it too. Spread it on the element: <article {...clickable(() => open(x))}>. Buttons and links inside still do their
// own thing. A table row keeps its row role (row: true).
export function clickable(fn, { label, row = false } = {}) {
  return {
    tabIndex: 0, ...(row ? {} : { role: 'button' }), ...(label ? { 'aria-label': label } : {}),
    onClick: (e) => { if (e.target === e.currentTarget || !e.target.closest('button, a, input, select, textarea, label')) fn(e) },
    onKeyDown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); fn(e) } },
  }
}

/* ---------- form bits ---------- */
export function Field({ label, hint, children, span2 }) {
  return <label className={`field ${span2 ? 'span2' : ''}`}><span>{label}{hint && <> <em className="hint">{hint}</em></>}</span>{children}</label>
}

export function Empty({ title, children, action }) {
  return <div className="empty">{title && <h2>{title}</h2>}<p>{children}</p>{action}</div>
}

export function CopyLink({ link, label = 'Invite link', multiline }) {
  const toast = useToast()
  const ref = useRef(null)
  return (
    <div className="copy-link">
      {multiline ? <textarea className="input mono" readOnly value={link} ref={ref} onFocus={(e) => e.target.select()} aria-label={label} rows={multiline} />
        : <input className="input" readOnly value={link} ref={ref} onFocus={(e) => e.target.select()} aria-label={label} />}
      <button className="btn" type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(link); toast(multiline ? 'Copied' : 'Link copied') } catch { ref.current?.select(); toast('Press Ctrl+C or ⌘C to copy') }
      }}>{Icon.copy}Copy</button>
    </div>
  )
}
