// The first screen for office staff. Money figures appear only for roles that see money (the database decides).
import { Link } from 'react-router-dom'
import { rpc, useLoad } from '../lib/db'
import { money, money2 } from '../lib/format'
import { JOB_STATUS, WO_STATUS } from '../lib/constants'
import { Loading, PageHead } from '../components/forms'
import { Pill } from '../components/ui'
import { useSession } from '../lib/session'

const Kpi = ({ k, v, s, to, alert }) => {
  const body = <><div className="k">{k}</div><div className="v">{v}</div>{s && <div className="s">{s}</div>}</>
  return to ? <Link className={`kpi ${alert ? 'alert' : ''}`} to={to}>{body}</Link> : <div className={`kpi ${alert ? 'alert' : ''}`}>{body}</div>
}

export function Dashboard() {
  const s = useSession()
  const { data: d, loading, error } = useLoad(() => rpc('dashboard'), [])
  const { data: demo } = useLoad(() => rpc('demo_status'), [])
  const owner = s.profile.role === 'owner'
  const empty = d && !Object.keys(d.jobs_by_status || {}).length && !(d.leads_by_stage || []).some((x) => x.count > 0)
  if (loading || error) return <Loading error={error} />
  const todo = [
    ['Ready, no work order', d.ready_unassigned, '/board'], ['Waiting for approval', d.awaiting_approval, '/work-orders?status=complete'],
    ['Dates to confirm', d.dates_to_confirm, '/work-orders?status=date_proposed'], ['Declined or no answer', d.no_answer, '/work-orders?status=declined,expired'],
    ['Extras requested', d.extras_requested, '/work-orders?status=scheduled,complete,rework'], ['Documents to review', d.docs_to_review, '/crews'], ['Active crews blocked', d.crews_blocked, '/crews'],
  ].filter((x) => x[1] != null)
  return (
    <div className="stack">
      <PageHead title={`Good to see you, ${(s.profile.full_name || '').split(' ')[0] || 'there'}`} sub={s.company.name} />
      {demo?.loaded && <div className="callout warn">You’re looking at <strong>sample data</strong>: {demo.jobs} houses and {demo.crews} crews.{owner ? <> Remove it under <Link to="/settings?tab=sample">Settings</Link> before entering real work.</> : ' The owner can remove it under Settings.'}</div>}
      {owner && demo && !demo.loaded && empty && <div className="callout">Nothing here yet. <Link to="/settings?tab=sample">Load sample data</Link> to see the system with houses, crews and work orders in it, or start with a customer and a lead.</div>}
      {d.backlog != null && (
        <div className="grid3">
          <Kpi k="Backlog" v={money(d.backlog)} s="Contract not yet billed, open jobs" to="/jobs" />
          <Kpi k="Receivables" v={money(d.receivables)} s="Billed and unpaid" to="/billing" />
          <Kpi k="Crew pay due" v={money(d.crew_pay_due)} s="Approved work not yet paid" to="/payables" />
        </div>
      )}
      {todo.length > 0 && <div className="grid4">{todo.map(([k, v, to]) => <Kpi key={k} k={k} v={v} to={to} alert={v > 0} />)}</div>}
      {d.over_budget?.length > 0 && (
        <div className="callout warn"><strong>Over budget:</strong> {d.over_budget.map((j, i) => <span key={j.job_id}>{i > 0 && ', '}<Link to={`/jobs/${j.job_id}`}>J-{j.number} {j.name}</Link> ({money(j.cost)} against {money(j.budget)})</span>)}</div>
      )}
      <div className="grid2">
        <div className="card"><div className="card-head"><h2>Jobs by status</h2><Link to="/jobs">All jobs</Link></div>
          {Object.keys(JOB_STATUS).filter((k) => d.jobs_by_status[k]).map((k) => <div className="row between" key={k} style={{ padding: '5px 0' }}><Pill color={JOB_STATUS[k][1]}>{JOB_STATUS[k][0]}</Pill><strong>{d.jobs_by_status[k]}</strong></div>)}
          {!Object.keys(d.jobs_by_status).length && <p className="muted">No jobs yet.</p>}
        </div>
        {d.wo_by_status ? (
          <div className="card"><div className="card-head"><h2>Work orders</h2><Link to="/work-orders">All work orders</Link></div>
            {Object.keys(WO_STATUS).filter((k) => d.wo_by_status[k]).map((k) => <div className="row between" key={k} style={{ padding: '5px 0' }}><Pill color={WO_STATUS[k][1]}>{WO_STATUS[k][0]}</Pill><strong>{d.wo_by_status[k]}</strong></div>)}
            {!Object.keys(d.wo_by_status).length && <p className="muted">No work orders yet.</p>}
          </div>
        ) : <span />}
        <div className="card"><div className="card-head"><h2>Leads in the pipeline</h2>{s.is('owner', 'estimator', 'pm') && <Link to="/leads">Pipeline</Link>}</div>
          {d.leads_by_stage.map((x) => <div className="row between" key={x.stage} style={{ padding: '5px 0' }}><Pill color={x.color}>{x.stage}</Pill><span><strong>{x.count}</strong> <span className="muted small">{x.value > 0 ? money(x.value) : ''}</span></span></div>)}
        </div>
        {d.margin_by_customer?.length > 0 && (
          <div className="card"><h2 style={{ marginBottom: 10 }}>Margin by customer</h2>
            <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Customer</th><th className="num">Jobs</th><th className="num">Contract</th><th className="num">Cost</th><th className="num">Margin</th></tr></thead>
              <tbody>{d.margin_by_customer.map((m) => <tr key={m.customer}><td>{m.customer}</td><td className="num">{m.jobs}</td><td className="num">{money(m.contract)}</td><td className="num">{money(m.cost)}</td>
                <td className={`num ${m.margin < 0 ? 'bad' : ''}`}>{money2(m.margin)} ({m.margin_pct}%)</td></tr>)}</tbody></table></div>
            <p className="small faint" style={{ marginTop: 8 }}>Cost includes work orders the crews have accepted but not finished.</p>
          </div>
        )}
      </div>
    </div>
  )
}
