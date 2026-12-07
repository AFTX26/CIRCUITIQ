// The crew board: who is scheduled where over the next two weeks, what's waiting on the office, and which houses
// are ready with no work order yet.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { db, q, rpc, useLoad } from '../lib/db'
import { Loading, PageHead, Status } from '../components/forms'
import { Icon } from '../components/ui'
import { CREW_PHASES, WO_PHASES, WO_STATUS } from '../lib/constants'
import { fmtDate, todayISO } from '../lib/format'

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const monday = (d) => { const x = new Date(d); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); x.setHours(0, 0, 0, 0); return x }

export function Board() {
  const [start, setStart] = useState(() => monday(new Date()))
  useEffect(() => { rpc('wo_expire_due').catch(() => {}) }, [])
  const { data, loading, error } = useLoad(async () => {
    const [wos, crews, phases, jobs] = await Promise.all([
      q(db('work_orders').select('id, number, phase, status, crew_id, job_id, address, job_name, scheduled_start, scheduled_end, target_start, proposed_start, expires_at').neq('status', 'void')),
      q(db('crews').select('id, name, status').neq('status', 'inactive').order('name')), q(db('job_phases').select('job_id, phase, ready, expected_ready')), q(db('job_directory').select('id, number, name, address, status')),
    ])
    return { wos, crews, phases, jobs }
  }, [])
  if (loading || error) return <Loading error={error} />
  const days = Array.from({ length: 14 }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return d })
  const today = todayISO()
  const shift = (n) => setStart((s) => { const d = new Date(s); d.setDate(d.getDate() + n); return d })
  const sched = data.wos.filter((w) => w.scheduled_start)
  const job = Object.fromEntries(data.jobs.map((j) => [j.id, j]))
  const openJob = (id) => job[id] && !['closed', 'canceled'].includes(job[id].status)
  const unassigned = data.phases.filter((p) => p.ready && openJob(p.job_id) && !data.wos.some((w) => w.job_id === p.job_id && w.phase === p.phase))
  const upcoming = data.phases.filter((p) => !p.ready && p.expected_ready && openJob(p.job_id)).sort((a, b) => a.expected_ready.localeCompare(b.expected_ready))
  const groups = [
    ['Dates to confirm', data.wos.filter((w) => w.status === 'date_proposed'), (w) => `Crew offers ${fmtDate(w.proposed_start)}`],
    ['Declined or no answer', data.wos.filter((w) => ['declined', 'expired'].includes(w.status)), () => 'Send again or reassign'],
    ['Accepted, needs a date', data.wos.filter((w) => w.status === 'accepted'), () => 'Put it on the calendar'],
    ['Complete, waiting for approval', data.wos.filter((w) => w.status === 'complete'), () => 'Review and approve'],
    ['Waiting on the crew', data.wos.filter((w) => w.status === 'sent'), (w) => `Answer due ${new Date(w.expires_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric' })}`],
  ].filter((g) => g[1].length)
  const crewName = Object.fromEntries(data.crews.map((c) => [c.id, c.name]))
  return (
    <div className="stack">
      <PageHead title="Crew board" sub="Two weeks of scheduled work, and what needs you.">
        <button className="btn small" onClick={() => shift(-7)}>‹ Earlier</button><button className="btn small" onClick={() => setStart(monday(new Date()))}>This week</button><button className="btn small" onClick={() => shift(7)}>Later ›</button>
      </PageHead>
      {groups.length > 0 && <div className="grid3">{groups.map(([title, list, note]) => (
        <div className="card" key={title}><h3 style={{ marginBottom: 8 }}>{title} <span className="muted">{list.length}</span></h3>
          {list.map((w) => <Link key={w.id} to={`/work-orders/${w.id}`} className="wo-chip" style={{ '--c': WO_STATUS[w.status][1], whiteSpace: 'normal' }}>WO-{w.number} {WO_PHASES[w.phase]} · {w.address || w.job_name}<div style={{ fontWeight: 400 }}>{crewName[w.crew_id]} · {note(w)}</div></Link>)}
        </div>))}</div>}
      <div className="board" style={{ '--days': 14 }}>
        <div className="b-row b-head"><div className="b-name">Crew</div>{days.map((d) => <div key={iso(d)} className={`b-cell ${iso(d) === today ? 'today' : ''}`}>{d.toLocaleDateString('en-US', { weekday: 'short' })}<br />{d.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' })}</div>)}</div>
        {data.crews.map((c) => (
          <div className="b-row" key={c.id}>
            <div className="b-name"><Link to={`/crews/${c.id}`}>{c.name}</Link>{c.status === 'onboarding' && <div className="small warn">Onboarding</div>}</div>
            {days.map((d) => { const k = iso(d); const here = sched.filter((w) => w.crew_id === c.id && w.scheduled_start <= k && (w.scheduled_end || w.scheduled_start) >= k)
              return <div key={k} className={`b-cell ${k === today ? 'today' : ''} ${[0, 6].includes(d.getDay()) ? 'wkend' : ''}`}>{here.map((w) => <Link key={w.id} to={`/work-orders/${w.id}`} className="wo-chip" style={{ '--c': WO_STATUS[w.status][1] }} title={`WO-${w.number} ${w.address}`}>{WO_PHASES[w.phase]} · {w.address || w.job_name}</Link>)}</div> })}
          </div>
        ))}
        {!data.crews.length && <div className="empty">Add crews under Crews to see them here.</div>}
      </div>
      <div className="grid2">
        <div className="card"><h2 style={{ marginBottom: 8 }}>Ready, no work order</h2>
          {!unassigned.length ? <p className="muted">Every ready house has a work order.</p> : unassigned.map((p) => <div key={p.job_id + p.phase} className="row between" style={{ padding: '6px 0' }}><span><strong>J-{job[p.job_id].number}</strong> {job[p.job_id].name} · {CREW_PHASES[p.phase]}</span><Link className="btn small" to={`/jobs/${p.job_id}`}>{Icon.plus}Work order</Link></div>)}
        </div>
        <div className="card"><h2 style={{ marginBottom: 8 }}>Coming ready</h2>
          {!upcoming.length ? <p className="muted">Set an expected-ready date on a job’s phase to plan capacity here.</p> : upcoming.slice(0, 20).map((p) => <div key={p.job_id + p.phase} className="row between" style={{ padding: '6px 0' }}><Link to={`/jobs/${p.job_id}`}>J-{job[p.job_id].number} {job[p.job_id].name} · {CREW_PHASES[p.phase]}</Link><span className={p.expected_ready < today ? 'bad' : 'muted'}>{fmtDate(p.expected_ready)}</span></div>)}
        </div>
      </div>
      <p className="small faint">Legend: {['sent', 'scheduled', 'complete', 'rework'].map((k) => <span key={k} style={{ marginRight: 10 }}><Status map={WO_STATUS} value={k} /></span>)}</p>
    </div>
  )
}
