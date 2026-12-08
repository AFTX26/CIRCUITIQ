// The map and calendar on every home page (migration 0035). One list, my_work(), feeds both: for a crew lead their
// crew's work orders and the inspections they walk; for a field employee the days they are scheduled; for the office
// the company's schedule, with a switch to only what is theirs. The calendar reads by day, week or month.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { rpc, useLoad } from '../lib/db'
import { useSession } from '../lib/session'
import { todayISO } from '../lib/format'
import { WO_STATUS } from '../lib/constants'
import { SiteMap } from './SiteMap'
import { parsePlace } from './Weather'

const KIND = { work_order: ['Work order', '#1F6FEB'], work_inspection: ['Pre- or post-work inspection', '#7C3AED'], inspection: ['City inspection', '#B45309'], schedule: ['Scheduled work', '#16803C'], visit: ['Site visit', '#0E7490'], follow_up: ['Lead follow-up', '#64748B'] }
const VIEWS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month']]
const D = (iso) => new Date(`${iso}T12:00:00`)
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const addDays = (s, n) => { const d = D(s); d.setDate(d.getDate() + n); return iso(d) }
export const weekStart = (s) => addDays(s, -D(s).getDay())
export const monthGrid = (s) => { const d = D(s); const first = iso(new Date(d.getFullYear(), d.getMonth(), 1, 12)), last = iso(new Date(d.getFullYear(), d.getMonth() + 1, 0, 12)); const a = weekStart(first), b = addDays(weekStart(last), 6); const out = []; for (let x = a; x <= b; x = addDays(x, 1)) out.push(x); return { first, last, days: out } }
const fmt = (s, o) => D(s).toLocaleDateString('en-US', o)
const timeOf = (at) => (at ? new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '')
const statusOf = (x) => (x.kind === 'work_order' ? WO_STATUS[x.status]?.[0] || x.status : x.kind === 'inspection' ? { pending: 'Waiting for a result', passed: 'Passed', failed: 'Failed' }[x.status] : x.status === 'done' ? 'Done' : x.kind === 'follow_up' ? '' : 'Scheduled')

function linkFor(x, role) {
  if (role === 'crew_lead') return x.kind === 'work_order' ? `/crew/work-orders/${x.id}` : '/crew'
  if (role === 'employee') return x.job_id ? `/field/jobs/${x.job_id}` : null
  if (x.kind === 'work_order') return ['estimator'].includes(role) ? null : `/work-orders/${x.id}`
  if (x.kind === 'visit' || x.kind === 'follow_up') return ['owner', 'estimator', 'pm'].includes(role) ? `/leads/${x.lead_id}` : null
  if (x.kind === 'work_inspection' && x.work_order_id && role !== 'estimator') return `/work-orders/${x.work_order_id}`
  return x.job_id ? `/jobs/${x.job_id}` : null
}

function Item({ x, role, full }) {
  const to = linkFor(x, role), c = KIND[x.kind][1], t = timeOf(x.at)
  const body = full
    ? <><div className="row between" style={{ gap: 8 }}><strong>{t && `${t} · `}{x.title}</strong><span className="small muted">{statusOf(x)}</span></div><div>{x.sub}</div><div className="small muted">{[[x.address, x.city].filter(Boolean).join(', '), x.who].filter(Boolean).join(' · ')}</div></>
    : <><b>{t && `${t} `}{x.title}</b><span>{x.sub}</span></>
  return to ? <Link to={to} className={full ? 'wo-card' : 'cal-chip'} style={{ '--c': c }} title={`${x.title} · ${x.sub}`}>{body}</Link> : <div className={full ? 'wo-card' : 'cal-chip'} style={{ '--c': c }} title={`${x.title} · ${x.sub}`}>{body}</div>
}

export function MyWork() {
  const s = useSession(); const role = s.profile.role, office = !['crew_lead', 'employee'].includes(role), today = todayISO()
  const [view, setView] = useState(() => { try { return localStorage.getItem('ciq-cal-view') || 'week' } catch { return 'week' } })
  const [day, setDay] = useState(today), [scope, setScope] = useState('all'), [mapAll, setMapAll] = useState(false)
  const grid = monthGrid(day), ws = weekStart(day)
  const [from, to] = view === 'month' ? [grid.days[0], grid.days[grid.days.length - 1]] : view === 'week' ? [ws, addDays(ws, 6)] : [day, day]
  const { data, loading, error } = useLoad(() => rpc('my_work', { p_from: from, p_to: to }), [from, to])
  const pick = (v) => { setView(v); try { localStorage.setItem('ciq-cal-view', v) } catch { /* storage off */ } }
  const step = (n) => setDay(view === 'month' ? iso(new Date(D(day).getFullYear(), D(day).getMonth() + n, 1, 12)) : addDays(day, view === 'week' ? 7 * n : n))
  const all = (data || []).filter((x) => scope === 'all' || x.mine), on = (d) => all.filter((x) => x.d1 && x.d1 <= d && d <= x.d2)
  const undated = all.filter((x) => !x.d1 && x.active)
  const st = parsePlace(s.company?.address)?.state
  const pin = (x) => { const w = [x.address, x.city].filter(Boolean).join(', '); return !x.address ? '' : /\b[A-Z]{2}(\s+\d{5}(-\d{4})?)?$/.test(w) || !st ? w : `${w}, ${st}` }
  const shown = all.filter((x) => (mapAll ? x.active || (x.d1 <= to && x.d2 >= from) : x.active) && x.address)
  const places = Object.values(shown.reduce((m, x) => { const k = `${pin(x)}|${x.kind}`; if (!m[k]) m[k] = { key: k, address: pin(x), label: `${x.title} · ${x.sub}`, sub: [x.d1 ? fmt(x.d1, { month: 'short', day: 'numeric' }) : 'No date yet', statusOf(x)].filter(Boolean).join(' · '), to: linkFor(x, role), color: KIND[x.kind][1], n: 1 }; else { m[k].n += 1; m[k].sub = `${m[k].n} here` } return m }, {}))
  const kinds = [...new Set(all.map((x) => x.kind))]
  const head = view === 'month' ? fmt(day, { month: 'long', year: 'numeric' }) : view === 'week' ? `${fmt(ws, { month: 'short', day: 'numeric' })} to ${fmt(addDays(ws, 6), { month: 'short', day: 'numeric', year: 'numeric' })}` : fmt(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  const open = (d) => { setDay(d); pick('day') }
  return (
    <section className="card stack mywork" aria-label="Work map and schedule">
      <div className="card-head"><h2>{office ? 'Work map and schedule' : 'My work: map and schedule'}</h2>
        {office && <div className="seg" role="group" aria-label="Whose work"><button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>Everyone</button><button className={scope === 'mine' ? 'on' : ''} onClick={() => setScope('mine')}>Mine</button></div>}
      </div>
      {error ? <p className="bad">{error.message || String(error)}</p> : <>
        <SiteMap places={places} height={300} label="Map of the work" offline="The map couldn’t be reached just now. The work is on the calendar below." empty={loading && !data ? 'Loading…' : mapAll ? 'Nothing with an address in these dates.' : 'No open work with an address right now.'} />
        <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div className="cal-legend">{kinds.map((k) => <span key={k}><i style={{ background: KIND[k][1] }} />{KIND[k][0]}</span>)}</div>
          <label className="check small"><input type="checkbox" checked={mapAll} onChange={(e) => setMapAll(e.target.checked)} />Also map finished work in these dates</label>
        </div>
        <div className="row between cal-bar" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div className="row" style={{ gap: 6 }}><button className="btn small" aria-label="Earlier" onClick={() => step(-1)}>‹</button><button className="btn small" onClick={() => setDay(today)}>Today</button><button className="btn small" aria-label="Later" onClick={() => step(1)}>›</button><strong className="cal-title">{head}</strong></div>
          <div className="seg" role="group" aria-label="Calendar view">{VIEWS.map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} aria-pressed={view === k} onClick={() => pick(k)}>{l}</button>)}</div>
        </div>
        {view === 'month' && <div className="cal-month" role="grid" aria-label={head}>
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((w) => <div key={w} className="cal-dow">{w}</div>)}
          {grid.days.map((d) => { const items = on(d); return (
            <div key={d} className={`cal-cell ${d < grid.first || d > grid.last ? 'out' : ''} ${d === today ? 'today' : ''}`}>
              <button className="cal-num" onClick={() => open(d)} aria-label={`${fmt(d, { weekday: 'long', month: 'long', day: 'numeric' })}, ${items.length} item${items.length === 1 ? '' : 's'}`}>{D(d).getDate()}</button>
              <div className="cal-items">{items.slice(0, 3).map((x) => <Item key={x.kind + x.id} x={x} role={role} />)}{items.length > 3 && <button className="link-btn small" onClick={() => open(d)}>+{items.length - 3} more</button>}</div>
              {items.length > 0 && <button className="cal-dots" onClick={() => open(d)} aria-hidden="true" tabIndex={-1}>{items.slice(0, 4).map((x) => <i key={x.kind + x.id} style={{ background: KIND[x.kind][1] }} />)}</button>}
            </div>) })}
        </div>}
        {view === 'week' && <div className="cal-week">{Array.from({ length: 7 }, (_, i) => addDays(ws, i)).map((d) => { const items = on(d); return (
          <div key={d} className={`cal-col ${d === today ? 'today' : ''} ${items.length ? '' : 'empty'}`}>
            <button className="cal-colhead" onClick={() => open(d)}>{fmt(d, { weekday: 'short' })} <b>{D(d).getDate()}</b></button>
            {items.map((x) => <Item key={x.kind + x.id} x={x} role={role} />)}{!items.length && <span className="small faint">Nothing</span>}
          </div>) })}</div>}
        {view === 'day' && <div className="stack gap-s">{on(day).map((x) => <Item key={x.kind + x.id} x={x} role={role} full />)}{!on(day).length && <p className="muted" style={{ margin: 0 }}>{loading && !data ? 'Loading…' : 'Nothing on this day.'}</p>}</div>}
        {undated.length > 0 && <div className="stack gap-s"><h3 style={{ margin: 0 }}>Open, with no date yet</h3>{undated.slice(0, 12).map((x) => <Item key={x.kind + x.id} x={x} role={role} full />)}</div>}
      </>}
    </section>
  )
}
