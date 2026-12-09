// Master Schedule: the week (or one day) for every crew and in-house employee, with the work that still needs a
// crew or a date listed at the left and the selected work order's details at the right. The calendar itself is the
// same one as on the home page (CrewTimeline): drag to move or reassign, with the same conflict warnings.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { db, q, rpc, useLoad } from '../lib/db'
import { useSession } from '../lib/session'
import { todayISO, fmtDate } from '../lib/format'
import { addDays, fmt, weekStart } from '../lib/cal'
import { CREW_PHASES, WO_STATUS } from '../lib/constants'
import { PageHead } from '../components/forms'
import { Icon, Pill } from '../components/ui'
import { CrewTimeline } from '../components/CrewTimeline'

const OPEN = ['sent', 'date_proposed', 'accepted']

export function MasterSchedule() {
  const s = useSession(); const today = todayISO()
  const [day, setDay] = useState(today), [view, setView] = useState('week')
  const ws = weekStart(day), from = view === 'week' ? ws : day, days = view === 'week' ? 7 : 1
  const { data } = useLoad(async () => {
    const [wos, phases, jobs, crews] = await Promise.all([
      q(db('work_orders').select('id, number, phase, status, crew_id, job_id, job_name, city, scheduled_start, proposed_start, target_start, target_end').in('status', OPEN)),
      q(db('job_phases').select('job_id, phase, ready')), q(db('job_directory').select('id, number, name, city, status')), q(db('crews').select('id, name')),
    ])
    const all = await q(db('work_orders').select('job_id, phase').neq('status', 'void'))
    const calls = (await rpc('service_list').catch(() => []) || []).filter((c) => c.status === 'new')
    return { wos, phases, jobs, crews, all, calls }
  }, [])
  const job = Object.fromEntries((data?.jobs || []).map((j) => [j.id, j])), crew = Object.fromEntries((data?.crews || []).map((c) => [c.id, c.name]))
  const ready = (data?.phases || []).filter((p) => p.ready && job[p.job_id] && !['closed', 'canceled'].includes(job[p.job_id].status) && !data.all.some((w) => w.job_id === p.job_id && w.phase === p.phase))
  const noDate = (data?.wos || []).filter((w) => !w.scheduled_start)
  const head = view === 'week' ? `${fmt(ws, { month: 'short', day: 'numeric' })} – ${fmt(addDays(ws, 6), { month: 'short', day: 'numeric', year: 'numeric' })}` : fmt(day, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })
  const calls = data?.calls || []
  const n = ready.length + noDate.length + calls.length
  return (
    <div className="stack msched">
      <PageHead title="Master Schedule" sub="Every crew and in-house employee. Drag a work order to another day to move it, or onto another crew to give it to them.">
        <Link className="btn primary" to="/work-orders">{Icon.plus}Assign work</Link>
      </PageHead>
      <div className="row between cal-bar" style={{ flexWrap: 'wrap', gap: 8 }}>
        <div className="row" style={{ gap: 6 }}><button className="btn" onClick={() => setDay(today)}>Today</button><button className="btn" aria-label="Earlier" onClick={() => setDay(addDays(day, view === 'week' ? -7 : -1))}>‹</button><button className="btn" aria-label="Later" onClick={() => setDay(addDays(day, view === 'week' ? 7 : 1))}>›</button><strong className="cal-title">{head}</strong></div>
        <div className="seg" role="group" aria-label="Calendar view">{[['day', 'Day'], ['week', 'Week']].map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>)}</div>
      </div>
      <div className="msched-body">
        <aside className="card msched-un" aria-label="Unassigned work">
          <div className="card-head"><h2>Unassigned work</h2><span className={`delta ${n ? 'warn' : 'good'}`}>{n}</span></div>
          {!data ? <p className="muted">Loading…</p> : !n ? <p className="muted">Every ready house has a work order, every open work order has a date, and every service call is scheduled.</p> : <>
            {ready.map((p) => (
              <Link key={p.job_id + p.phase} to={`/jobs/${p.job_id}`} className="un-card"><b>{job[p.job_id].name} – {CREW_PHASES[p.phase]}</b><span className="small muted">J-{job[p.job_id].number}{job[p.job_id].city ? ` · ${job[p.job_id].city}` : ''}</span>
                <span className="row between"><span className="delta warn">Ready, no work order</span><span className="small">Create it ›</span></span></Link>))}
            {noDate.map((w) => (
              <Link key={w.id} to={`/work-orders/${w.id}`} className="un-card"><b>{w.job_name} – {CREW_PHASES[w.phase] || w.phase}</b><span className="small muted">WO-{w.number} · {crew[w.crew_id] || 'No crew'}{w.city ? ` · ${w.city}` : ''}</span>
                <span className="small muted">{w.proposed_start ? `Crew offers ${fmtDate(w.proposed_start)}` : w.target_start ? `Target ${fmtDate(w.target_start)}${w.target_end && w.target_end !== w.target_start ? ` to ${fmtDate(w.target_end)}` : ''}` : 'No target dates'}</span>
                <span className="row between"><Pill color={WO_STATUS[w.status]?.[1]}>{WO_STATUS[w.status]?.[0] || w.status}</Pill><span className="small">{w.status === 'date_proposed' ? 'Confirm the date ›' : w.status === 'accepted' ? 'Put it on the calendar ›' : 'Waiting on the crew ›'}</span></span></Link>))}
            {calls.map((c) => (
              <Link key={c.id} to={`/service/${c.id}`} className="un-card"><b>SC-{c.number} {c.kind === 'warranty' ? 'Warranty' : 'Service'} call</b><span className="small muted">{[c.customer || c.contact_name, c.city].filter(Boolean).join(' · ')}</span>
                <span className="small muted">{c.problem.length > 70 ? `${c.problem.slice(0, 69)}…` : c.problem}</span>
                <span className="row between"><span className={`delta ${c.urgent ? 'bad' : 'warn'}`}>{c.urgent ? 'Urgent' : c.scheduled_for ? 'No one assigned' : c.assigned ? 'No date' : 'No date or person'}</span><span className="small">Schedule it ›</span></span></Link>))}
          </>}
        </aside>
        <div className="card msched-cal"><CrewTimeline from={from} days={days} canEdit={s.is('owner', 'pm', 'scheduler')} side /></div>
      </div>
    </div>
  )
}
