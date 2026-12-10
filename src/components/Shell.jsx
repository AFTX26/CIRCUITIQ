// The frame around every signed-in screen: the office rail and top bar, or the phone-first portal for crews and
// field employees. Notifications and the account menu live here.
import { CompanyMenu } from './Companies'
import { MyInspections } from '../pages/Inspections'
import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { Icon, Wordmark } from './ui'
import { FormModal } from './forms'
import { useSession } from '../lib/session'
import { db, q, rpc, useLoad } from '../lib/db'
import { rel } from '../lib/format'
import { APP_SHORT, ROLES } from '../lib/constants'

const NAV = [
  ['/', 'Dashboard', Icon.home, ['owner', 'estimator', 'pm', 'scheduler', 'accounting']],
  ['/ask', 'Ask CircuitIQ', Icon.spark, ['owner', 'estimator', 'pm', 'scheduler', 'accounting']],
  ['sect', 'Sales'],
  ['/leads', 'Leads', Icon.leads, ['owner', 'estimator', 'pm']],
  ['/customers', 'Customers', Icon.builder, ['owner', 'estimator', 'pm', 'scheduler', 'accounting']],
  ['/messages', 'Messages', Icon.send, ['owner', 'estimator', 'pm', 'scheduler', 'accounting']],
  ['/estimates', 'Estimates', Icon.estimate, ['owner', 'estimator', 'pm', 'accounting']],
  ['/signatures', 'Out for signature', Icon.edit, ['owner', 'estimator', 'pm', 'accounting']],
  ['sect', 'Operations'],
  ['/jobs', 'Jobs', Icon.clients, ['owner', 'estimator', 'pm', 'scheduler', 'accounting']],
  ['/schedule', 'Master schedule', Icon.calendar, ['owner', 'pm', 'scheduler', 'accounting']],
  ['/board', 'Crew board', Icon.calendar, ['owner', 'pm', 'scheduler', 'accounting']],
  ['/work-orders', 'Work orders', Icon.hardhat, ['owner', 'pm', 'scheduler', 'accounting']],
  ['/change-orders', 'Change orders', Icon.file, ['owner', 'estimator', 'pm', 'accounting']],
  ['/inspections', 'Inspections', Icon.estimate, ['owner', 'estimator', 'pm', 'scheduler', 'accounting']],
  ['/service', 'Service calls', Icon.hardhat, ['owner', 'pm', 'scheduler', 'accounting']],
  ['/purchasing', 'Purchasing', Icon.file, ['owner', 'pm', 'scheduler', 'accounting']],
  ['/inventory', 'Inventory', Icon.file, ['owner', 'pm', 'scheduler', 'accounting']],
  ['/safety', 'Safety and quality', Icon.hardhat, ['owner', 'pm', 'scheduler', 'accounting']],
  ['/renewals', 'Licenses and permits', Icon.file, ['owner', 'pm', 'scheduler', 'accounting']],
  ['/crews', 'Crews', Icon.users, ['owner', 'pm', 'scheduler', 'accounting']],
  ['/time', 'Employees', Icon.history, ['owner', 'pm', 'scheduler', 'accounting']],
  ['/locations', 'Who’s where', Icon.users, ['owner', 'pm', 'scheduler']],
  ['sect', 'Money'],
  ['/payables', 'Crew pay', Icon.fees, ['owner', 'pm', 'accounting']],
  ['/billing', 'Billing', Icon.receipt, ['owner', 'pm', 'accounting']],
  ['/financials', 'Financials', Icon.chart, ['owner', 'pm', 'accounting']],
  ['sect', ''],
  ['/settings', 'Settings', Icon.settings, ['owner']],
]

function useOutside(ref, close) {
  useEffect(() => {
    const on = (e) => { if (ref.current && !ref.current.contains(e.target)) close() }
    document.addEventListener('mousedown', on)
    return () => document.removeEventListener('mousedown', on)
  }, [ref, close])
}

// Find anything from the top bar: jobs, customers, leads, estimates and work orders this person may open. Ctrl or ⌘ K jumps to it.
const esc = (t) => t.replace(/[,()%*\\]/g, ' ').replace(/\s+/g, ' ').trim()
function Search({ can }) {
  const [term, setTerm] = useState(''); const [hits, setHits] = useState(null); const [open, setOpen] = useState(false); const [at, setAt] = useState(0)
  const ref = useRef(null); const input = useRef(null); const nav = useNavigate()
  useOutside(ref, () => setOpen(false))
  useEffect(() => {
    const on = (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen(true); input.current?.focus() } }
    window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on)
  }, [])
  useEffect(() => {
    const t = esc(term); if (t.length < 2) { setHits(null); return undefined }
    let live = true
    const timer = setTimeout(async () => {
      const like = `%${t}%`; const any = (...cols) => cols.map((c) => `${c}.ilike.${like}`).join(',')
      const run = (ok, query, map) => (ok ? q(query).then((rows) => rows.map(map)).catch(() => []) : Promise.resolve([]))
      const out = (await Promise.all([
        run(can('/jobs'), db('jobs').select('id, number, name, address, city').or(any('name', 'address', 'lot', 'subdivision')).limit(6), (r) => ({ to: `/jobs/${r.id}`, kind: 'Job', label: `J-${r.number} ${r.name}`, sub: [r.address, r.city].filter(Boolean).join(', ') })),
        run(can('/customers'), db('customers').select('id, name, kind').ilike('name', like).limit(5), (r) => ({ to: `/customers/${r.id}`, kind: 'Customer', label: r.name, sub: r.kind })),
        run(can('/leads'), db('leads').select('id, title, address, city').is('closed_at', null).or(any('title', 'address')).limit(5), (r) => ({ to: `/leads/${r.id}`, kind: 'Lead', label: r.title, sub: [r.address, r.city].filter(Boolean).join(', ') })),
        run(can('/estimates'), db('estimates').select('id, name, version, status').ilike('name', like).order('created_at', { ascending: false }).limit(5), (r) => ({ to: `/estimates/${r.id}`, kind: 'Estimate', label: `${r.name} v${r.version}`, sub: r.status })),
        run(can('/work-orders'), db('work_orders').select('id, number, phase, job_name, address').or(any('job_name', 'address', 'builder_name')).order('created_at', { ascending: false }).limit(6), (r) => ({ to: `/work-orders/${r.id}`, kind: 'Work order', label: `WO-${r.number} ${r.job_name || ''}`, sub: [r.phase, r.address].filter(Boolean).join(' · ') })),
      ])).flat()
      if (live) { setHits(out); setAt(0) }
    }, 220)
    return () => { live = false; clearTimeout(timer) }
  }, [term])   // eslint-disable-line react-hooks/exhaustive-deps
  const go = (h) => { setOpen(false); setTerm(''); input.current?.blur(); nav(h.to) }
  const key = (e) => {
    if (e.key === 'Escape') { setOpen(false); input.current?.blur() }
    if (!hits?.length) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => (i + 1) % hits.length) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => (i - 1 + hits.length) % hits.length) }
    if (e.key === 'Enter') { e.preventDefault(); go(hits[at]) }
  }
  return (
    <div className={`gsearch ${open ? 'on' : ''}`} ref={ref} role="search">
      <button type="button" className="icon-btn gsearch-btn" aria-label="Search" onClick={() => { setOpen(true); setTimeout(() => input.current?.focus(), 0) }}>{Icon.search}</button>
      <label className="gsearch-box">{Icon.search}
        <input ref={input} value={term} placeholder="Search jobs, customers, work orders…" aria-label="Search everything" onFocus={() => setOpen(true)} onChange={(e) => { setTerm(e.target.value); setOpen(true) }} onKeyDown={key} />
        <kbd>Ctrl K</kbd>
      </label>
      {open && hits && (
        <div className="pop gsearch-pop" style={{ color: 'var(--ink)' }}>
          {!hits.length && <p className="muted" style={{ padding: 14, margin: 0 }}>Nothing matches “{term.trim()}”.</p>}
          {hits.map((h, i) => (
            <a key={h.to} href={h.to} className={`item ${i === at ? 'at' : ''}`} onMouseEnter={() => setAt(i)} onClick={(e) => { e.preventDefault(); go(h) }}>
              <span className="pill">{h.kind}</span><span className="grow"><strong>{h.label}</strong>{h.sub && <span className="small muted"> · {h.sub}</span>}</span>
            </a>))}
        </div>)}
    </div>
  )
}

function Bell() {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  const nav = useNavigate()
  useOutside(ref, () => setOpen(false))
  const { data, reload } = useLoad(() => q(db('notifications').select('*').order('created_at', { ascending: false }).limit(30)), [])
  useEffect(() => { const t = setInterval(reload, 60000); return () => clearInterval(t) }, [reload])
  const unread = (data || []).filter((n) => !n.read_at)
  const go = async (n) => {
    setOpen(false)
    if (!n.read_at) { await db('notifications').update({ read_at: new Date().toISOString() }).eq('id', n.id); reload() }
    if (n.link) nav(n.link)
  }
  const allRead = async () => { await db('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null); reload() }
  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button className="icon-btn" aria-label={`Notifications${unread.length ? `, ${unread.length} unread` : ''}`} onClick={() => setOpen((o) => !o)}>{Icon.bell}{unread.length > 0 && <span className="dot-badge" />}</button>
      {open && (
        <div className="pop" style={{ color: 'var(--ink)' }}>
          <div className="row between" style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)' }}><strong>Notifications</strong>{unread.length > 0 && <button className="link-btn small" onClick={allRead}>Mark all read</button>}</div>
          {!data?.length && <p className="muted" style={{ padding: 14, margin: 0 }}>Nothing yet.</p>}
          {(data || []).map((n) => (
            <a key={n.id} href={n.link || '#'} className={`item ${n.read_at ? '' : 'unread'}`} onClick={(e) => { e.preventDefault(); go(n) }}>
              <div style={{ fontWeight: 600 }}>{n.title}</div>{n.body && <div className="small muted">{n.body}</div>}<div className="small faint">{rel(n.created_at)}</div>
            </a>
          ))}
        </div>
      )}
    </div>
  )
}

// How this person hears about things besides the bell: email, text, or neither (profile_notify_set, migration 0013).
export function NotifyPrefs({ onClose }) {
  const s = useSession()
  return (
    <FormModal title="Notifications" onClose={onClose} initial={{ notify_email: s.profile.notify_email, notify_sms: s.profile.notify_sms, phone: s.profile.phone || '' }}
      onSave={async (v) => { await rpc('profile_notify_set', { p_email: !!v.notify_email, p_sms: !!v.notify_sms, p_phone: v.phone || '' }); await s.reload() }}
      fields={[{ key: 'notify_email', label: `Email me at ${s.user.email}`, type: 'checkbox' }, { key: 'notify_sms', label: 'Text me', type: 'checkbox' },
        { key: 'phone', label: 'Mobile number', type: 'tel', hint: 'needed for texts' }]}>
      <p className="muted" style={{ marginTop: 0 }}>Everything also shows under the bell in the app. Choose how else you want to hear about new work orders, approvals and payments.</p>
      <p className="small muted" style={{ marginTop: 0 }}>By ticking “Text me” you agree to get text messages from {s.company?.name || 'your company'} at the number below about work orders, schedules, approvals and payments. Message frequency varies. Message and data rates may apply. Reply STOP to opt out, HELP for help. Texts are optional; untick the box any time to stop them.</p>
    </FormModal>
  )
}

function Account() {
  const s = useSession()
  const [open, setOpen] = useState(false)
  const [prefs, setPrefs] = useState(false)
  const ref = useRef(null)
  useOutside(ref, () => setOpen(false))
  const theme = () => {
    const cur = document.documentElement.dataset.theme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    const next = cur === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    try { localStorage.setItem('ecs-theme', next) } catch { /* storage off */ }
  }
  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button className="icon-btn who" aria-label="Account" onClick={() => setOpen((o) => !o)}>{Icon.account}
        <span className="who-text"><strong>{s.profile?.full_name || s.user?.email}</strong><small>{ROLES[s.role]}</small></span></button>
      {open && (
        <div className="pop" style={{ width: 250, color: 'var(--ink)' }}>
          <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--line)' }}><strong>{s.profile?.full_name || s.user?.email}</strong><div className="small muted">{ROLES[s.role]}</div><div className="small faint">{s.user?.email}</div></div>
          <CompanyMenu />
          <button className="item link-btn" style={{ width: '100%', textAlign: 'left', color: 'var(--ink)' }} onClick={() => { setOpen(false); setPrefs(true) }}>Notifications</button>
          <button className="item link-btn" style={{ width: '100%', textAlign: 'left', color: 'var(--ink)' }} onClick={theme}>Switch light / dark</button>
          <button className="item link-btn" style={{ width: '100%', textAlign: 'left', color: 'var(--ink)' }} onClick={s.signOut}>Sign out</button>
        </div>
      )}
      {prefs && <NotifyPrefs onClose={() => setPrefs(false)} />}
    </div>
  )
}

export function OfficeShell({ children }) {
  const s = useSession()
  const [open, setOpen] = useState(false)
  const loc = useLocation()
  useEffect(() => { setOpen(false) }, [loc.pathname])
  // iPad and desktop: the menu can be folded to icons or opened to full names; the choice is remembered on this device
  const [fold, setFold] = useState(() => { try { return localStorage.getItem('ciq-rail') || '' } catch { return '' } })
  const flip = () => { const wide = !!window.matchMedia?.('(min-width: 1201px)')?.matches; const now = fold ? (fold === 'slim' ? 'wide' : 'slim') : (wide ? 'slim' : 'wide'); setFold(now); try { localStorage.setItem('ciq-rail', now) } catch { /* storage off */ } }
  const items = NAV.filter((n) => n[0] === 'sect' || n[3].includes(s.role))
  // drop section labels with nothing under them
  const shown = items.filter((n, i) => n[0] !== 'sect' || (items[i + 1] && items[i + 1][0] !== 'sect'))
  // Phones get a tab bar: the four places this role goes most, and More for the rest (the same menu as the rail).
  const quick = ['/', '/jobs', '/work-orders', '/leads', '/customers', '/estimates'].map((to) => items.find((n) => n[0] === to)).filter(Boolean).slice(0, 4)
  const short = { '/': 'Home', '/work-orders': 'Work' }
  return (
    <div className={`shell ${fold ? `rail-${fold}` : ''}`}>
      {open && <div className="rail-scrim" onClick={() => setOpen(false)} />}
      <nav className={`rail ${open ? 'open' : ''}`} aria-label="Main">
        <div className="brand"><Wordmark name={APP_SHORT} /><div className="co">{s.company?.name}</div></div>
        {shown.map((n, i) => n[0] === 'sect' ? <div className="sect" key={`s${i}`}>{n[1]}</div>
          : <NavLink key={n[0]} to={n[0]} end={n[0] === '/'}>{n[2]}{n[1]}</NavLink>)}
        <button type="button" className="rail-fold" onClick={flip} aria-label="Fold or open the menu">{Icon.menu}<span>Fold menu</span></button>
      </nav>
      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" aria-label="Menu" onClick={() => setOpen(true)}>{Icon.menu}</button>
          <Link to="/" className="topbar-brand" aria-label="Dashboard"><Wordmark size={22} name={APP_SHORT} /></Link>
          <Search can={(to) => items.some((n) => n[0] === to)} />
          <div className="grow" />
          <Bell /><Account />
        </header>
        <main className="page"><MyInspections />{children}</main>
      </div>
      <nav className="tabbar office-tabs" aria-label="Quick">
        <div>{quick.map((n) => <NavLink key={n[0]} to={n[0]} end={n[0] === '/'}>{n[2]}{short[n[0]] || n[1]}</NavLink>)}
          <button type="button" className={open ? 'active' : ''} onClick={() => setOpen(true)}>{Icon.menu}More</button></div>
      </nav>
    </div>
  )
}

export function PortalShell({ tabs, children }) {
  const s = useSession()
  return (
    <div className="portal">
      <header className="portal-top">
        <Link to={tabs[0][0]} style={{ color: '#fff' }}><strong>{s.company?.name}</strong></Link>
        <div className="row" style={{ gap: 2 }}><Bell /><Account /></div>
      </header>
      <main className="portal-body"><MyInspections />{children}</main>
      <nav className="tabbar" aria-label="Main"><div>{tabs.map(([to, label, icon]) => <NavLink key={to} to={to} end>{icon}{label}</NavLink>)}</div></nav>
    </div>
  )
}
