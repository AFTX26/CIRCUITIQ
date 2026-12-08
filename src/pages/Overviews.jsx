// Two company-wide lists built from what each job already holds: every change order, and every city inspection.
// The work itself (send, approve, record a result) still happens on the job; these pages show where everything stands.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { db, q, useLoad } from '../lib/db'
import { CO_STATUS } from '../lib/constants'
import { fmtDate, money, money2, todayISO, dayISO } from '../lib/format'
import { Loading, PageHead, Status, Tabs } from '../components/forms'
import { Icon } from '../components/ui'

const Stat = ({ icon, tone, k, v, s }) => <div className="tile stat fin row-tile"><span className={`chip-ic ${tone}`} aria-hidden="true">{icon}</span><div className="grow"><div className="k">{k}</div><div className="v">{v}</div><div className="s">{s}</div></div></div>
const sum = (rows, key = 'amount') => rows.reduce((n, r) => n + (Number(r[key]) || 0), 0)
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`

export function ChangeOrdersAll() {
  const nav = useNavigate(); const [tab, setTab] = useState('all')
  const { data, loading, error } = useLoad(async () => {
    const [cos, jobs] = await Promise.all([q(db('change_orders').select('id, job_id, number, title, description, amount, status, approved_at, approved_by_name, created_at, completed_at').order('created_at', { ascending: false })), q(db('job_directory').select('id, number, name, customer_name'))])
    return { cos, jobs }
  }, [])
  if (loading || error) return <Loading error={error} />
  const job = Object.fromEntries(data.jobs.map((j) => [j.id, j])), live = data.cos.filter((c) => c.status !== 'void')
  const by = (st) => live.filter((c) => c.status === st), waiting = [...by('draft'), ...by('sent')], month = todayISO().slice(0, 7)
  const okMonth = by('approved').filter((c) => c.approved_at && dayISO(c.approved_at).startsWith(month))
  const days = by('approved').filter((c) => c.approved_at).map((c) => (new Date(c.approved_at) - new Date(c.created_at)) / 864e5), avg = days.length ? days.reduce((a, b) => a + b, 0) / days.length : null
  const shown = tab === 'all' ? live : by(tab)
  const perJob = Object.values(live.reduce((m, c) => { const r = (m[c.job_id] ||= { id: c.job_id, n: 0, ok: 0, wait: 0 }); if (c.status === 'declined') return m; r.n += 1; r[c.status === 'approved' ? 'ok' : 'wait'] += Number(c.amount) || 0; return m }, {})).filter((r) => r.n).sort((a, b) => b.ok + b.wait - a.ok - a.wait)
  return (
    <div className="stack">
      <PageHead title="Change Orders" sub="Every change order across the company. Open one to send it for signature, approve it or close it out on its job." />
      <div className="tiles">
        <Stat icon={Icon.history} tone="amber" k="Pending" v={money2(sum(waiting))} s={`${plural(waiting.length, 'change order')} drafted or out for signature`} />
        <Stat icon={Icon.estimate} tone="green" k="Approved this month" v={money2(sum(okMonth))} s={`${plural(okMonth.length, 'change order')} added to contracts`} />
        <Stat icon={Icon.file} tone="blue" k="Out for signature" v={by('sent').length} s={`${by('draft').length} still in draft`} />
        <Stat icon={Icon.chart} tone="violet" k="Average approval" v={avg == null ? '—' : `${avg.toFixed(1)} days`} s="From written to approved" />
      </div>
      <Tabs tabs={[['all', `All (${live.length})`], ['draft', `Draft (${by('draft').length})`], ['sent', `Awaiting approval (${by('sent').length})`], ['approved', `Approved (${by('approved').length})`], ['declined', `Declined (${by('declined').length})`]]} value={tab} onChange={setTab} />
      <div className="card">{!shown.length ? <p className="muted" style={{ margin: 0 }}>{live.length ? 'None in this group.' : 'No change orders yet. Write one from a job’s Change orders tab.'}</p> : (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Change order</th><th>Job</th><th>Scope</th><th className="num">Amount</th><th>Written</th><th>Approved</th><th>Status</th></tr></thead>
          <tbody>{shown.map((c) => (
            <tr key={c.id} className="click" onClick={() => nav(`/jobs/${c.job_id}?tab=changes`)}><td><Link to={`/jobs/${c.job_id}?tab=changes`} onClick={(e) => e.stopPropagation()}><b>CO-{c.number}</b></Link></td>
              <td>{job[c.job_id] ? <>J-{job[c.job_id].number} {job[c.job_id].name}<div className="small muted">{job[c.job_id].customer_name}</div></> : ''}</td><td><b>{c.title}</b>{c.description && <div className="small muted clamp2">{c.description}</div>}</td>
              <td className="num">{money2(c.amount)}</td><td>{fmtDate(dayISO(c.created_at))}</td><td>{c.approved_at ? <>{fmtDate(dayISO(c.approved_at))}{c.approved_by_name && <div className="small muted">{c.approved_by_name}</div>}</> : '—'}</td>
              <td><Status map={CO_STATUS} value={c.status} />{c.completed_at && <div className="small good">Closed out</div>}</td></tr>))}</tbody></table></div>)}</div>
      {perJob.length > 0 && <div className="card"><div className="card-head"><h2>Change order value by job</h2></div>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Job</th><th className="num">Change orders</th><th className="num">Approved</th><th className="num">Pending</th><th className="num">Total</th></tr></thead>
          <tbody>{perJob.map((r) => <tr key={r.id}><td><Link to={`/jobs/${r.id}?tab=changes`}>{job[r.id] ? `J-${job[r.id].number} ${job[r.id].name}` : 'Job'}</Link></td><td className="num">{r.n}</td><td className="num">{money(r.ok)}</td><td className="num">{money(r.wait)}</td><td className="num"><b>{money(r.ok + r.wait)}</b></td></tr>)}</tbody>
          <tfoot><tr><td>Total</td><td className="num">{perJob.reduce((n, r) => n + r.n, 0)}</td><td className="num">{money(perJob.reduce((n, r) => n + r.ok, 0))}</td><td className="num">{money(perJob.reduce((n, r) => n + r.wait, 0))}</td><td className="num">{money(perJob.reduce((n, r) => n + r.ok + r.wait, 0))}</td></tr></tfoot></table></div></div>}
    </div>
  )
}

const KIND = { underground: 'Underground', rough: 'Rough-in', service: 'Service', trim: 'Trim', final: 'Final', other: 'Other' }
const RESULT = { pending: ['Scheduled', '#1F6FEB'], passed: ['Passed', '#16803C'], failed: ['Failed', '#B42318'], late: ['Awaiting result', '#B45309'] }

export function InspectionsAll() {
  const nav = useNavigate(); const [tab, setTab] = useState('open'); const today = todayISO()
  const { data, loading, error } = useLoad(async () => {
    const [insp, jobs] = await Promise.all([q(db('inspections').select('id, job_id, kind, scheduled_for, result, result_on, inspector, notes').order('scheduled_for', { ascending: false })), q(db('job_directory').select('id, number, name, city, customer_name'))])
    return { insp, jobs }
  }, [])
  if (loading || error) return <Loading error={error} />
  const job = Object.fromEntries(data.jobs.map((j) => [j.id, j]))
  const all = data.insp.map((i) => ({ ...i, state: i.result === 'pending' || !i.result ? (i.scheduled_for && i.scheduled_for < today ? 'late' : 'pending') : i.result }))
  const st = (...x) => all.filter((i) => x.includes(i.state)), done = st('passed', 'failed')
  // first-pass rate: of the inspections with a result, how many jobs' first try of each kind passed
  const firsts = Object.values(done.slice().sort((a, b) => (a.result_on || a.scheduled_for || '').localeCompare(b.result_on || b.scheduled_for || '')).reduce((m, i) => { m[`${i.job_id}|${i.kind}`] ||= i; return m }, {}))
  const rate = firsts.length ? Math.round(100 * firsts.filter((i) => i.state === 'passed').length / firsts.length) : null
  // a failed inspection is still open until the same kind passes on that job
  const toFix = st('failed').filter((f) => !all.some((p) => p.state === 'passed' && p.job_id === f.job_id && p.kind === f.kind && (p.result_on || '') >= (f.result_on || '')))
  const shown = (tab === 'open' ? [...st('late'), ...st('pending')].sort((a, b) => (a.scheduled_for || '9').localeCompare(b.scheduled_for || '9')) : tab === 'fix' ? toFix : tab === 'done' ? done : all)
  return (
    <div className="stack">
      <PageHead title="Inspections" sub="City inspections across every job. Schedule one or record its result from the job’s Schedule tab." />
      <div className="tiles">
        <Stat icon={Icon.calendar} tone="blue" k="Scheduled" v={st('pending').length} s="Inspections coming up" />
        <Stat icon={Icon.history} tone="amber" k="Awaiting result" v={st('late').length} s="The date has passed with no result recorded" />
        <Stat icon={Icon.hardhat} tone="red" k="Corrective actions" v={toFix.length} s="Failed and not yet re-inspected" />
        <Stat icon={Icon.chart} tone="green" k="First-pass rate" v={rate == null ? '—' : `${rate}%`} s={firsts.length ? `${firsts.filter((i) => i.state === 'passed').length} of ${firsts.length} passed the first time` : 'No results recorded yet'} />
      </div>
      <Tabs tabs={[['open', `Scheduled (${st('pending').length + st('late').length})`], ['fix', `Deficiencies (${toFix.length})`], ['done', `Completed (${done.length})`], ['all', `All (${all.length})`]]} value={tab} onChange={setTab} />
      <div className="card">{!shown.length ? <p className="muted" style={{ margin: 0 }}>{all.length ? 'None in this group.' : 'No inspections yet. Add one from a job’s Schedule tab.'}</p> : (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Job</th><th>Inspection</th><th>Scheduled</th><th>Inspector</th><th>Result</th><th>Notes</th></tr></thead>
          <tbody>{shown.map((i) => (
            <tr key={i.id} className="click" onClick={() => nav(`/jobs/${i.job_id}?tab=schedule`)}><td><Link to={`/jobs/${i.job_id}?tab=schedule`} onClick={(e) => e.stopPropagation()}><b>{job[i.job_id] ? `J-${job[i.job_id].number} ${job[i.job_id].name}` : 'Job'}</b></Link><div className="small muted">{[job[i.job_id]?.customer_name, job[i.job_id]?.city].filter(Boolean).join(' · ')}</div></td>
              <td>{KIND[i.kind] || i.kind}</td><td>{i.scheduled_for ? fmtDate(i.scheduled_for) : 'No date'}</td><td>{i.inspector || '—'}</td>
              <td><Status map={RESULT} value={i.state} />{i.result_on && <div className="small muted">{fmtDate(i.result_on)}</div>}</td><td className="small muted clamp2">{i.notes}</td></tr>))}</tbody></table></div>)}</div>
    </div>
  )
}
