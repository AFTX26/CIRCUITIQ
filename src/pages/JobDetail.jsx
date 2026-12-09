// One job. What shows depends on the role: the scheduler works readiness, work orders, permits and inspections;
// money (contract, costs, billing) shows only to the roles that may see it.
import { JobSelections } from './Select'
import { SendLink } from '../components/SendLink'
import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act, uploadFile, openFile, removeFile } from '../lib/db'
import { Crud, FormModal, History, Loading, Status, Tabs, cell } from '../components/forms'
import { BackLink, CopyLink, Icon, Pill, askConfirm, askText, useToast } from '../components/ui'
import { MaterialSheet } from './Materials'
import { useSession } from '../lib/session'
import { DoneForm, Walkthrough } from './Walkthrough'
import { Contracts, JobEstimate, JobSchedule } from './JobWork'
import { JobBillingSchedule } from './BillingSchedule'
import { startPo } from './Purchasing'
import { CO_STATUS, CREW_PHASES, WO_PHASES, INV_STATUS, JOB_STATUS, PHASES, WO_STATUS } from '../lib/constants'
import { fmtDate, fmtDateTime, fmtSize, money, money2 } from '../lib/format'
import { jobFields, sqftFields } from './Jobs'

export function JobDetail() {
  const { id } = useParams(); const s = useSession()
  const [sp] = useSearchParams()
  const [tab, setTab] = useState(sp.get('tab') || 'overview'); const [tick, setTick] = useState(0)
  const money = s.is('owner', 'estimator', 'pm', 'accounting'); const seesWo = s.is('owner', 'pm', 'scheduler', 'accounting')
  const { data, loading, error, reload } = useLoad(async () => {
    const [dir, job, phases, wos, crews, customers, people] = await Promise.all([
      q(db('job_directory').select('*').eq('id', id).maybeSingle()),
      money ? q(db('jobs').select('*').eq('id', id).maybeSingle()) : null,
      q(db('job_phases').select('*').eq('job_id', id)),
      seesWo ? q(db('work_orders').select('id, number, phase, status, crew_id, total_amount, scheduled_start, scheduled_end, target_start, revision').eq('job_id', id).order('number')) : [],
      seesWo ? q(db('crews').select('id, name, phases, status').order('name')) : [],
      q(db('customers').select('id, name').order('name')), q(db('profiles').select('id, full_name, email').in('role', ['owner', 'pm']).eq('active', true)),
    ])
    return { dir, job, phases, wos, crews, customers, people }
  }, [id, tick])
  if (loading || error) return <Loading error={error} />
  if (!data.dir) return <div className="empty"><h2>Job not found</h2></div>
  const j = { ...data.dir, ...(data.job || {}) }
  const tabs = [['overview', 'Overview'], money && ['estimate', 'Estimate'], money && ['contracts', 'Contracts'], seesWo && ['schedule', 'Schedule'], s.is('owner', 'pm', 'accounting') && ['costs', 'Costs'], ['permits', 'Permits and inspections'],
    ['walk', 'Plans and walkthrough'], ['materials', 'Materials'], s.is('owner', 'estimator', 'pm', 'accounting') && ['changes', 'Change orders'], s.is('owner', 'pm', 'accounting') && ['billing', 'Billing'], ['files', 'Files and field'], ['history', 'History']].filter(Boolean)
  const bump = () => { reload(); setTick((t) => t + 1) }
  return (
    <div className="stack">
      <div><BackLink to="/jobs">Jobs</BackLink>
        <div className="page-head" style={{ marginBottom: 0 }}>
          <div><h1>J-{j.number} {j.name}</h1><p>{j.customer_name}{j.address && ` · ${[j.address, j.city].filter(Boolean).join(', ')}`}{j.lot && ` · Lot ${j.lot}`} · <Status map={JOB_STATUS} value={j.status} /></p></div>
          <div className="row job-acts">
            {s.is('owner', 'pm', 'scheduler') && <button className="btn" onClick={() => setTab('schedule')}>{Icon.plus}Create work order</button>}
            {s.is('owner', 'pm', 'accounting') && <Link className="btn" to="/financials?tab=bills">{Icon.receipt}Log cost</Link>}
            {s.is('owner', 'pm', 'accounting') && <button className="btn primary" onClick={() => setTab('billing')}>{Icon.fees}Bill customer</button>}
          </div>
        </div>
      </div>
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'overview' && <JobSummary j={j} data={data} tick={tick} go={setTab} showNext />}
      {tab === 'overview' && <Overview j={j} data={data} reload={bump} />}
      {tab === 'estimate' && <JobEstimate j={j} />}
      {tab === 'contracts' && <Contracts job={j} />}
      {tab === 'schedule' && <JobSchedule j={j} data={data} reload={bump} go={setTab} />}
      {tab === 'costs' && <Costs j={j} />}
      {tab === 'permits' && <Permits j={j} wos={data.wos} />}
      {tab === 'walk' && <Walkthrough jobId={j.id} />}
      {tab === 'materials' && <MaterialSheet jobId={j.id} />}
      {tab === 'changes' && <JobSelections j={j} can={s.is('owner', 'pm', 'estimator')} onChange={bump} />}
      {tab === 'changes' && <ChangeOrders j={j} reload={bump} />}
      {tab === 'billing' && <JobBilling j={j} />}
      {tab === 'files' && <Files j={j} />}
      {tab === 'history' && <Notes j={j} />}
    </div>
  )
}

// The top of every job: the money in four figures, where the job is in its life, and what to do next.
const LIFE = [['pre_construction', 'Pre-construction'], ['rough_in', 'Rough-in'], ['trim', 'Trim'], ['final', 'Final'], ['closed', 'Closeout']]
function JobSummary({ j, data, tick, go, showNext }) {
  const s = useSession(); const seesMoney = s.is('owner', 'pm', 'accounting')
  const { data: cost } = useLoad(() => (seesMoney ? rpc('job_costing', { p_job: j.id }).then((r) => (Array.isArray(r) ? r[0] : r)).catch(() => null) : Promise.resolve(null)), [j.id, tick])
  const at = LIFE.findIndex(([k]) => k === j.status), canceled = j.status === 'canceled'
  const n = (v) => Number(v) || 0, contract = n(cost?.contract_amount), billed = n(cost?.billed), spent = n(cost?.actual_total), margin = contract - spent
  const pct = (a, b) => (b ? Math.round(1000 * a / b) / 10 : 0)
  const crewName = Object.fromEntries((data.crews || []).map((c) => [c.id, c.name]))
  const next = [
    ...data.phases.filter((p) => p.ready && CREW_PHASES[p.phase] && !data.wos.some((w) => w.phase === p.phase && w.status !== 'void')).map((p) => ({ tone: 'warn', label: `Create the ${CREW_PHASES[p.phase].toLowerCase()} work order`, sub: 'The house is ready and no crew is assigned', tag: 'Schedule', on: () => go('overview') })),
    ...data.wos.filter((w) => w.status === 'date_proposed').map((w) => ({ tone: 'warn', label: `Confirm the date for WO-${w.number}`, sub: `${crewName[w.crew_id] || 'The crew'} offered a different date`, tag: 'Schedule', to: `/work-orders/${w.id}` })),
    ...data.wos.filter((w) => w.status === 'accepted' && !w.scheduled_start).map((w) => ({ tone: 'warn', label: `Put WO-${w.number} on the calendar`, sub: `${crewName[w.crew_id] || 'The crew'} accepted it`, tag: 'Schedule', to: `/work-orders/${w.id}` })),
    ...data.wos.filter((w) => w.status === 'complete').map((w) => ({ tone: 'bad', label: `Review and approve WO-${w.number}`, sub: `${crewName[w.crew_id] || 'The crew'} marked it complete`, tag: 'Approval', to: `/work-orders/${w.id}` })),
    ...(cost && contract > 0 && billed < contract && ['trim', 'final', 'closed'].includes(j.status) ? [{ tone: 'info', label: 'Bill the customer', sub: `${money2(contract - billed)} of the contract is not billed yet`, tag: 'Billing', on: () => go('billing') }] : []),
    ...(cost?.over_budget ? [{ tone: 'bad', label: 'Costs are over the budget', sub: `${money2(spent)} spent against a budget of ${money2(n(cost.budget_total))}`, tag: 'Costs', on: () => go('costs') }] : []),
  ]
  return (
    <div className="stack job-sum">
      {cost && <div className="tiles">
        <div className="tile stat fin"><span className="chip-ic blue" aria-hidden="true">{Icon.estimate}</span><div className="grow"><div className="k">Contract amount</div><div className="v">{money2(contract)}</div><div className="s">{n(cost.sqft) ? `${n(cost.sqft).toLocaleString()} sq ft under roof` : 'From the signed estimate'}</div></div></div>
        <div className="tile stat fin"><span className="chip-ic green" aria-hidden="true">{Icon.receipt}</span><div className="grow"><div className="k">Billed to date</div><div className="v">{money2(billed)}</div><div className="s">{pct(billed, contract)}% of contract</div><div className="pctbar solo"><div className="bar"><i style={{ width: `${Math.min(100, pct(billed, contract))}%` }} /></div></div></div></div>
        <div className="tile stat fin"><span className={`chip-ic ${cost.over_budget ? 'red' : 'amber'}`} aria-hidden="true">{Icon.hardhat}</span><div className="grow"><div className="k">Cost to date</div><div className="v">{money2(spent)}</div><div className="s">{pct(spent, contract)}% of contract{n(cost.budget_total) ? ` · budget ${money(n(cost.budget_total))}` : ''}</div></div></div>
        <div className="tile stat fin"><span className={`chip-ic ${margin < 0 ? 'red' : 'violet'}`} aria-hidden="true">{Icon.chart}</span><div className="grow"><div className="k">Margin so far</div><div className={`v ${margin < 0 ? 'bad' : 'good'}`}>{contract ? `${pct(margin, contract)}%` : '—'}</div><div className="s">{margin < 0 ? `-${money2(Math.abs(margin))}` : money2(margin)} of the contract after costs to date</div></div></div>
      </div>}
      <div className="card life" role="list" aria-label="Project lifecycle">
        <strong className="life-h">Project lifecycle</strong>
        {LIFE.map(([k, label], i) => { const state = canceled ? 'todo' : i < at ? 'done' : i === at ? (k === 'closed' ? 'done' : 'now') : 'todo'; return (
          <div key={k} role="listitem" className={`life-step ${state}`}><i aria-hidden="true">{state === 'done' ? '✓' : ''}</i><b>{label}</b><span>{state === 'done' ? 'Completed' : state === 'now' ? 'In progress' : 'Not started'}</span></div>) })}
        {canceled && <span className="delta bad">Canceled</span>}
      </div>
      {showNext && next.length > 0 && <section className="card"><div className="card-head"><h2>Next actions</h2><span className="delta warn">{next.length}</span></div>
        <ul className="waiting act">{next.map((x) => { const body = <><i className={`dot ${x.tone}`} /><span><b>{x.label}</b><span className="small muted" style={{ display: 'block' }}>{x.sub}</span></span><em className={`delta ${x.tone}`}>{x.tag}</em><i className="go" aria-hidden="true">›</i></>
          return <li key={x.label}>{x.to ? <Link to={x.to}>{body}</Link> : <a href="#next" onClick={(e) => { e.preventDefault(); x.on() }}>{body}</a>}</li> })}</ul></section>}
    </div>
  )
}

function Overview({ j, data, reload }) {
  const s = useSession(); const toast = useToast(); const nav = useNavigate()
  const [edit, setEdit] = useState(false); const [revise, setRevise] = useState(false); const [woFor, setWoFor] = useState(null); const [sqftEdit, setSqftEdit] = useState(false)
  const canEdit = s.is('owner', 'pm'); const canWo = s.is('owner', 'pm', 'scheduler')
  const crewName = Object.fromEntries(data.crews.map((c) => [c.id, c.name]))
  const fields = [...jobFields(data.customers, data.people), { key: 'status', label: 'Status', type: 'select', required: true, options: JOB_STATUS }, { key: 'notes', label: 'Notes', type: 'textarea' }]
  const setReady = (p, patch) => act(toast, () => q(db('job_phases').update(patch).eq('id', p.id))).then((ok) => ok && reload())
  return (
    <div className="stack">
      <div className="grid2">
        <div className="card">
          <div className="card-head"><h2>Job</h2>{canEdit && data.job && <button className="btn small" onClick={() => setEdit(true)}>{Icon.edit}Edit</button>}</div>
          <dl className="kv">
            <dt>Customer</dt><dd>{j.customer_name || '—'}</dd><dt>Plan</dt><dd>{j.plan_name || '—'}</dd><dt>Subdivision / lot</dt><dd>{[j.subdivision, j.lot].filter(Boolean).join(' / ') || '—'}</dd>
            {data.job && <><dt>Contract</dt><dd>{money2(j.contract_amount)}</dd><dt>Billing</dt><dd>{j.billing_method === 'pay_app' ? 'Pay applications' : 'Invoices'}{Number(j.retainage_pct) > 0 && `, ${j.retainage_pct}% retainage`}</dd>
              <dt>Start</dt><dd>{fmtDate(j.start_date) || '—'}</dd>{j.estimate_id && <><dt>Estimate</dt><dd><Link to={`/estimates/${j.estimate_id}`}>Open the signed estimate</Link></dd></>}</>}
          </dl>
          {j.notes && <p className="muted" style={{ marginTop: 10, whiteSpace: 'pre-wrap' }}>{j.notes}</p>}
        </div>
        <div className="card">
          <div className="card-head"><h2>Square feet under roof</h2>
            {canEdit && data.job && (j.sqft_locked_at ? <button className="btn small" onClick={() => setRevise(true)}>Revise square footage</button> : <button className="btn small" onClick={() => setSqftEdit(true)}>{Icon.edit}Edit</button>)}</div>
          <div className="pay-big">{Number(j.sqft_under_roof).toLocaleString()} <span className="muted" style={{ fontSize: 15 }}>sq ft</span></div>
          {data.job && <p className="muted small">Living {Number(j.sqft_living).toLocaleString()} · Garage {Number(j.sqft_garage).toLocaleString()} · Porches {Number(j.sqft_porch).toLocaleString()} · Patios {Number(j.sqft_patio).toLocaleString()} · Other {Number(j.sqft_other).toLocaleString()}</p>}
          <p className="small" style={{ margin: 0 }}>{j.sqft_locked_at ? <><span className="tag">{Icon.lock} Locked {fmtDate(j.sqft_locked_at)}</span> <span className="muted">because a work order was issued. A revision re-prices the open work orders and sends them back to the crew.</span></>
            : <span className="muted">Crew pay is this number times the crew’s rate. It locks when the first work order is issued.</span>}</p>
        </div>
      </div>
      <div className="grid2">
        {['rough', 'trim'].map((ph) => {
          const p = data.phases.find((x) => x.phase === ph); const wo = data.wos.filter((w) => w.phase === ph && w.status !== 'void').slice(-1)[0]
          if (!p) return null
          return (
            <div className="card stack" key={ph}>
              <div className="row between"><h2>{CREW_PHASES[ph]}</h2>{p.ready ? <Pill color="#16803C">Ready{p.ready_at ? ` since ${fmtDate(p.ready_at)}` : ''}</Pill> : <Pill>Not ready</Pill>}</div>
              {canWo && <div className="row">
                <label className="check"><input type="checkbox" checked={p.ready} onChange={(e) => setReady(p, { ready: e.target.checked })} />House is ready for {CREW_PHASES[ph].toLowerCase()}</label>
                {!p.ready && <label className="row small muted">Expected <input type="date" className="input tight" style={{ width: 150 }} value={p.expected_ready || ''} onChange={(e) => setReady(p, { expected_ready: e.target.value || null })} /></label>}
              </div>}
              <p className="small muted" style={{ margin: 0 }}>{ph === 'rough' ? 'Ready when framing is complete.' : 'Ready when paint is complete.'} A work order can be sent to a crew only once the house is ready.</p>
              {wo ? <Link className="wo-card" style={{ '--c': WO_STATUS[wo.status][1] }} to={`/work-orders/${wo.id}`}>
                <div className="row between"><strong>WO-{wo.number} · {crewName[wo.crew_id]}</strong><Status map={WO_STATUS} value={wo.status} /></div>
                <div className="small muted">{wo.scheduled_start ? `Scheduled ${fmtDate(wo.scheduled_start)}` : wo.target_start ? `Target ${fmtDate(wo.target_start)}` : 'No date yet'}{` · ${money2(wo.total_amount)}`}</div>
              </Link> : data.wos !== undefined && canWo ? <button className="btn" onClick={() => setWoFor(ph)}>{Icon.plus}Create {CREW_PHASES[ph].toLowerCase()} work order</button> : <p className="muted small">No work order yet.</p>}
            </div>
          )
        })}
      </div>
      {edit && <FormModal title="Edit job" wide fields={fields} initial={j} onClose={() => setEdit(false)} onSave={async (v) => { await q(db('jobs').update(v).eq('id', j.id)); reload() }} />}
      {sqftEdit && <FormModal title="Square feet under roof" fields={sqftFields} initial={j} onClose={() => setSqftEdit(false)} onSave={async (v) => { await q(db('jobs').update(v).eq('id', j.id)); reload() }}>
        <p className="muted small" style={{ margin: 0 }}>{s.company.sqft_definition}</p></FormModal>}
      {revise && <FormModal title="Revise square footage" saveLabel="Revise" fields={[...sqftFields, { key: 'reason', label: 'Why it changed', required: true, span2: true, placeholder: 'Plan revision B added a bonus room' }]} initial={j} onClose={() => setRevise(false)}
        onSave={async (v) => { const n = await rpc('job_revise_sqft', { p_job: j.id, p_living: v.sqft_living, p_garage: v.sqft_garage, p_porch: v.sqft_porch, p_patio: v.sqft_patio, p_other: v.sqft_other, p_reason: v.reason }); toast(n ? `${n} work order${n > 1 ? 's' : ''} revised and sent back to the crew` : 'Square footage revised'); reload() }}>
        <div className="callout warn">Work orders that aren’t completed yet are re-priced at the new square footage. Any the crew has already seen go back to the crew to accept again. Completed and paid work orders don’t change.</div></FormModal>}
      {woFor && <FormModal title={`New ${CREW_PHASES[woFor].toLowerCase()} work order`} saveLabel="Create work order" onClose={() => setWoFor(null)}
        fields={[{ key: 'crew_id', label: 'Crew', type: 'select', required: true, options: data.crews.filter((c) => c.status !== 'inactive' && c.phases.includes(woFor)).map((c) => [c.id, c.status === 'active' ? c.name : `${c.name} (onboarding)`]) },
          { key: 'target_start', label: 'Target start', type: 'date' }, { key: 'target_end', label: 'Target finish', type: 'date' }, { key: 'scope', label: 'Scope and notes for the crew', type: 'textarea', rows: 4 }]}
        onSave={async (v) => { const wid = await rpc('wo_create', { p_job: j.id, p_crew: v.crew_id, p_phase: woFor, p_target_start: v.target_start, p_target_end: v.target_end, p_scope: v.scope }); nav(`/work-orders/${wid}`) }}>
        <p className="muted small" style={{ margin: 0 }}>Pay is calculated: {Number(j.sqft_under_roof).toLocaleString()} sq ft × the crew’s {CREW_PHASES[woFor].toLowerCase()} rate. The address, builder and plan are copied from the job.</p></FormModal>}
    </div>
  )
}

function Costs({ j }) {
  const [tick, setTick] = useState(0)
  const { data, loading, error } = useLoad(async () => {
    const [sum, phases, codes, lines, po] = await Promise.all([rpc('job_costing', { p_job: j.id }), rpc('job_cost_by_phase', { p_job: j.id }), q(db('cost_codes').select('id, code, name').eq('active', true).order('code')), q(db('job_budget_lines').select('labor_amount, sub_amount, material_amount, other_amount').eq('job_id', j.id)), rpc('job_po_committed', { p_job: j.id }).catch(() => [])])
    return { c: sum[0], phases, codes, lines, po: po[0] || null }
  }, [j.id, tick])
  if (loading || error) return <Loading error={error} />
  const { c, phases, codes } = data; const code = Object.fromEntries(codes.map((x) => [x.id, `${x.code} ${x.name}`])); const codeOpts = codes.map((x) => [x.id, `${x.code} ${x.name}`])
  const n = (v) => Number(v) || 0, bud = (k) => data.lines.reduce((t, l) => t + n(l[k]), 0), onOrder = n(data.po?.committed)
  // by kind of cost: what was budgeted, what is promised to crews but not yet approved, what has been spent,
  // and a forecast that assumes the rest of the budget gets used (or the overrun stands if it is already past it)
  // labor is one line: a house budgeted as in-house labor is often done by a crew instead, and the two stand in for each other
  const kinds = [['Labor', `In-house ${money2(n(c.actual_labor))} from the time clock · crews ${money2(n(c.actual_sub))} approved; accepted work orders are committed`, bud('labor_amount') + bud('sub_amount'), n(c.committed_sub), n(c.actual_labor) + n(c.actual_sub)],
    ['Materials', onOrder ? `Bills and receipts coded to this job · ${money2(onOrder)} on ${data.po.orders} purchase order${data.po.orders === 1 ? '' : 's'} not billed yet` : 'Bills and receipts coded to this job', bud('material_amount'), onOrder, n(c.actual_material)], ['Other', 'Permits, fees, equipment and anything else', bud('other_amount'), 0, n(c.actual_other)]]
    .map(([name, sub, budget, committed, actual]) => { const toGo = Math.max(0, budget - committed - actual), forecast = committed + actual + toGo; return { name, sub, budget, committed, actual, toGo, forecast, variance: budget - forecast } })
  const tot = (k) => kinds.reduce((t, r) => t + r[k], 0), contract = n(c.contract_amount), forecast = tot('forecast'), profit = contract - forecast, pc = (a, b) => (b ? Math.round(1000 * a / b) / 10 : 0)
  const neg = (v) => (v < 0 ? `-${money2(Math.abs(v))}` : money2(v))
  const Fig = ({ icon, tone, k, v, sub, bad }) => <div className="tile stat fin row-tile"><span className={`chip-ic ${tone}`} aria-hidden="true">{icon}</span><div className="grow"><div className="k">{k}</div><div className={`v ${bad ? 'bad' : ''}`}>{v}</div><div className="s">{sub}</div></div></div>
  return (
    <div className="stack">
      <div className="tiles six cost-six">
        <Fig icon={Icon.estimate} tone="green" k="Contract" v={money2(contract)} sub="With approved change orders" />
        <Fig icon={Icon.file} tone="blue" k="Budget" v={money2(tot('budget'))} sub={tot('budget') ? `${pc(tot('budget'), contract)}% of contract` : 'No budget lines yet'} />
        <Fig icon={Icon.hardhat} tone={c.over_budget ? 'red' : 'amber'} k="Actual cost" v={money2(tot('actual'))} sub={`${money2(tot('committed'))} more committed to crews${onOrder ? ' and on order' : ''}`} bad={c.over_budget} />
        <Fig icon={Icon.receipt} tone="amber" k="Forecast cost" v={money2(forecast)} sub={tot('toGo') ? `${money2(tot('toGo'))} of budget still to spend` : 'Nothing left in the budget'} />
        <Fig icon={Icon.chart} tone={profit < 0 ? 'red' : 'green'} k="Projected profit" v={neg(profit)} sub="Contract less forecast cost" bad={profit < 0} />
        <Fig icon={Icon.fees} tone={profit < 0 ? 'red' : 'violet'} k="Projected margin" v={contract ? `${pc(profit, contract)}%` : '—'} sub={`Billed ${money2(c.billed)} · received ${money2(c.received)}`} bad={profit < 0} />
      </div>
      {c.over_budget && <div className="callout warn">This job’s cost has passed its budget.</div>}
      <div className="card"><div className="card-head"><h2>Budget by kind of cost</h2><span className="small muted">Cost per sq ft {money2(c.cost_per_sqft)} · price per sq ft {money2(c.price_per_sqft)}</span></div>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Cost</th><th className="num">Budget</th><th className="num">Committed</th><th className="num">Actual</th><th className="num">Estimate to complete</th><th className="num">Forecast final</th><th className="num">Variance</th></tr></thead>
          <tbody>{kinds.map((r) => <tr key={r.name}><td><b>{r.name}</b><div className="small muted">{r.sub}</div></td><td className="num">{money2(r.budget)}</td><td className="num">{money2(r.committed)}</td><td className="num">{money2(r.actual)}</td><td className="num">{money2(r.toGo)}</td><td className="num">{money2(r.forecast)}</td>
            <td className="num"><span className={`delta ${r.variance < 0 ? 'bad' : 'good'}`}>{r.variance < 0 ? `Over ${money2(-r.variance)}` : r.budget ? 'On budget' : 'No budget'}</span></td></tr>)}</tbody>
          <tfoot><tr><td>Total</td><td className="num">{money2(tot('budget'))}</td><td className="num">{money2(tot('committed'))}</td><td className="num">{money2(tot('actual'))}</td><td className="num">{money2(tot('toGo'))}</td><td className="num">{money2(forecast)}</td><td className="num">{tot('variance') < 0 ? `Over ${money2(-tot('variance'))}` : ''}</td></tr></tfoot></table></div>
        <p className="small faint" style={{ marginBottom: 0 }}>The forecast assumes the rest of each budget gets spent; where a cost has already passed its budget, the overrun is carried into the forecast.</p></div>
      <h2 style={{ margin: 0 }}>By phase</h2>
      <div className="tbl-wrap"><table className="tbl">
        <thead><tr><th>Phase</th><th className="num">Budget</th><th className="num">In-house labor</th><th className="num">Crews, approved</th><th className="num">Crews, committed</th><th className="num">Material</th><th className="num">Other</th><th className="num">Left</th></tr></thead>
        <tbody>{phases.filter((p) => ['budget', 'actual_labor', 'actual_sub', 'committed_sub', 'actual_material', 'actual_other'].some((k) => Number(p[k]) !== 0)).map((p) => {
          const used = Number(p.actual_labor) + Number(p.actual_sub) + Number(p.committed_sub) + Number(p.actual_material) + Number(p.actual_other)
          return <tr key={p.phase}><td>{PHASES[p.phase]}</td><td className="num">{money2(p.budget)}</td><td className="num">{money2(p.actual_labor)}</td><td className="num">{money2(p.actual_sub)}</td><td className="num">{money2(p.committed_sub)}</td>
            <td className="num">{money2(p.actual_material)}</td><td className="num">{money2(p.actual_other)}</td><td className={`num ${p.budget - used < 0 ? 'bad' : ''}`}>{money2(p.budget - used)}</td></tr>
        })}</tbody>
      </table></div>
      <p className="small faint">In-house labor comes from the time clock ({Number(c.labor_hours).toFixed(2)} hours). Crew cost comes from work orders: approved ones as actual, accepted and scheduled ones as committed. <Link to={`/financials?tab=reports&period=all&job=${j.id}`}>Profit and loss for this job</Link></p>
      <Crud title="Budget" table="job_budget_lines" where={(b) => b.eq('job_id', j.id)} order="phase" asc noun="budget line" base={{ job_id: j.id }} onChange={() => setTick((t) => t + 1)}
        fields={[{ key: 'description', label: 'Description', span2: true }, { key: 'phase', label: 'Phase', type: 'select', required: true, options: PHASES, default: 'rough' }, { key: 'cost_code_id', label: 'Cost code', type: 'select', options: codeOpts },
          { key: 'sub_amount', label: 'Subcontract crews', type: 'money' }, { key: 'labor_amount', label: 'In-house labor', type: 'money' }, { key: 'material_amount', label: 'Material', type: 'money' }, { key: 'other_amount', label: 'Other', type: 'money' }]}
        columns={[{ label: 'Phase', render: (r) => PHASES[r.phase] }, { label: 'Description', render: (r) => r.description || code[r.cost_code_id] || '' }, { label: 'Crews', num: true, render: cell.money('sub_amount') }, { label: 'In-house labor', num: true, render: cell.money('labor_amount') },
          { label: 'Material', num: true, render: cell.money('material_amount') }, { label: 'Other', num: true, render: cell.money('other_amount') }]} />
      <Crud title="Costs entered" table="job_costs" where={(b) => b.eq('job_id', j.id)} order="cost_date" noun="cost" addLabel="Add cost" base={{ job_id: j.id }} onChange={() => setTick((t) => t + 1)}
        empty="Material and other costs entered by hand show here."
        fields={[{ key: 'cost_date', label: 'Date', type: 'date', required: true, default: new Date().toISOString().slice(0, 10) }, { key: 'amount', label: 'Amount', type: 'money', required: true }, { key: 'vendor', label: 'Vendor' },
          { key: 'kind', label: 'Kind', type: 'select', required: true, default: 'material', options: { material: 'Material', other: 'Other' } }, { key: 'phase', label: 'Phase', type: 'select', required: true, options: PHASES, default: 'rough' },
          { key: 'cost_code_id', label: 'Cost code', type: 'select', options: codeOpts }, { key: 'description', label: 'Description', span2: true }]}
        columns={[{ label: 'Date', render: cell.date('cost_date') }, { key: 'vendor', label: 'Vendor' }, { key: 'description', label: 'Description' }, { label: 'Phase', render: (r) => PHASES[r.phase] }, { label: 'Amount', num: true, render: cell.money('amount') }]} />
    </div>
  )
}

function Permits({ j, wos }) {
  const s = useSession(); const can = s.is('owner', 'pm', 'scheduler')
  const woOpts = (wos || []).filter((w) => w.status !== 'void').map((w) => [w.id, `WO-${w.number} ${WO_PHASES[w.phase]}`]); const woName = Object.fromEntries(woOpts)
  const PST = { not_applied: 'Not applied', applied: 'Applied', issued: 'Issued', closed: 'Closed' }
  const KINDS = { underground: 'Underground', rough: 'Rough', service: 'Service', trim: 'Trim', final: 'Final', other: 'Other' }
  const RES = { pending: ['Pending', '#5A667B'], passed: ['Passed', '#16803C'], failed: ['Failed', '#B42318'] }
  return (
    <div className="stack">
      <Crud title="Permits" table="permits" where={(b) => b.eq('job_id', j.id)} order="applied_on" noun="permit" canWrite={can} base={{ job_id: j.id }}
        fields={[{ key: 'kind', label: 'Permit', required: true, default: 'Electrical' }, { key: 'number', label: 'Number' }, { key: 'authority', label: 'Authority', placeholder: 'City or county' },
          { key: 'status', label: 'Status', type: 'select', required: true, options: PST, default: 'not_applied' }, { key: 'applied_on', label: 'Applied', type: 'date' }, { key: 'issued_on', label: 'Issued', type: 'date' }, { key: 'expires_on', label: 'Expires', type: 'date', hint: 'shows under Licenses and permits, with reminders' }, { key: 'fee', label: 'Fee', type: 'money' }, { key: 'notes', label: 'Notes', type: 'textarea' }]}
        columns={[{ key: 'kind', label: 'Permit' }, { key: 'number', label: 'Number' }, { key: 'authority', label: 'Authority' }, { label: 'Status', render: (r) => PST[r.status] }, { label: 'Applied', render: cell.date('applied_on') }, { label: 'Issued', render: cell.date('issued_on') }, { label: 'Expires', render: cell.date('expires_on') }]} />
      <Crud title="Inspections" table="inspections" where={(b) => b.eq('job_id', j.id)} order="created_at" noun="inspection" canWrite={can} base={{ job_id: j.id }}
        empty="Record each inspection and its result. A passed inspection linked to a work order releases that order’s holdback."
        fields={[{ key: 'kind', label: 'Inspection', type: 'select', required: true, options: KINDS, default: 'rough' }, { key: 'work_order_id', label: 'For work order', type: 'select', options: woOpts }, { key: 'scheduled_for', label: 'Scheduled for', type: 'date' },
          { key: 'result', label: 'Result', type: 'select', required: true, options: RES, default: 'pending' }, { key: 'result_on', label: 'Result date', type: 'date' }, { key: 'inspector', label: 'Inspector' }, { key: 'notes', label: 'Notes', type: 'textarea' }]}
        columns={[{ label: 'Inspection', render: (r) => KINDS[r.kind] }, { label: 'Work order', render: (r) => woName[r.work_order_id] || '' }, { label: 'Scheduled', render: cell.date('scheduled_for') }, { label: 'Result', render: cell.pill('result', RES) }, { label: 'Result date', render: cell.date('result_on') }, { key: 'notes', label: 'Notes' }]} />
    </div>
  )
}

function ChangeOrders({ j, reload }) {
  const s = useSession(); const toast = useToast(); const [link, setLink] = useState(null); const [tick, setTick] = useState(0)
  const can = s.is('owner', 'pm', 'estimator')
  const done = () => { setTick((t) => t + 1); reload() }
  const send = async (r) => { await act(toast, async () => { const token = await rpc('change_order_send', { p_id: r.id }); setLink(`${window.location.origin}/sign/${token}`); setTick((t) => t + 1) }) }
  const approve = async (r) => {
    const by = await askText({ title: 'Approve without the signing link', message: 'Use this when the customer approved another way (signed on paper, email). It’s added to the contract now.', label: 'Who approved it for the customer', confirmLabel: 'Approve' })
    if (by == null) return
    if (await act(toast, () => rpc('change_order_approve', { p_id: r.id, p_approved_by: by }), 'Change order approved')) done()
  }
  const voidIt = async (r) => {
    if (!(await askConfirm({ title: 'Void this change order?', message: r.status === 'approved' ? 'Its amount comes back out of the contract.' : '', confirmLabel: 'Void', danger: true }))) return
    if (await act(toast, () => q(db('change_orders').update({ status: 'void' }).eq('id', r.id)), 'Voided')) done()
  }
  return (
    <div className="stack">
      {link && <div className="card"><h2>Signing link</h2><p className="muted small">Send this to the customer. When they sign, the contract and the schedule of values update by themselves.</p><CopyLink link={link} label="Change order link" /><SendLink link={link} /></div>}
      <Crud title="Change orders" table="change_orders" where={(b) => b.eq('job_id', j.id)} order="number" asc noun="change order" canWrite={can} canDelete={false} base={{ job_id: j.id }} reloadKey={tick}
        fields={[{ key: 'title', label: 'Title', required: true, span2: true }, { key: 'amount', label: 'Amount', type: 'money', hint: 'negative for a credit' }, { key: 'description', label: 'What changes', type: 'textarea', rows: 4 }]}
        beforeSave={(v, row) => { if (row?.id && !['draft', 'sent'].includes(row.status)) throw new Error('This change order was decided; it can only be voided.'); return v }}
        columns={[{ label: 'No.', render: (r) => `CO ${r.number}` }, { key: 'title', label: 'Title' }, { label: 'Amount', num: true, render: cell.money('amount') }, { label: 'Status', render: (r) => (r.status === 'approved' && r.completed_at ? <Pill color="#16803C">Complete</Pill> : cell.pill('status', CO_STATUS)(r)) },
          { label: 'Decided', render: (r) => (r.approved_at ? `${fmtDate(r.approved_at)} by ${r.approved_by_name}` : r.approved_by_name || '') }]}
        rowActions={(r) => can && <>
          {['draft', 'sent'].includes(r.status) && <button className="btn small" onClick={() => send(r)}>{Icon.send}{r.status === 'sent' ? 'New link' : 'Send for signature'}</button>}{' '}
          {['draft', 'sent'].includes(r.status) && s.is('owner', 'pm') && <button className="btn small" onClick={() => approve(r)}>Approve</button>}{' '}
          {r.status !== 'void' && s.is('owner', 'pm') && <button className="btn small ghost" onClick={() => voidIt(r)}>Void</button>}</>} />
      <CoLines j={j} tick={tick} done={done} />
    </div>
  )
}

// Each change order item by item: what, where, the photo taken when it was asked for and, once the customer has
// approved it, the photo of it finished. With every item photographed it is marked complete, and the completion
// report (before and after, a link the customer can open) comes from here.
function CoLines({ j, tick, done }) {
  const s = useSession(); const toast = useToast(); const [fix, setFix] = useState(null); const [report, setReport] = useState(null)
  const { data } = useLoad(async () => {
    const cos = await q(db('change_orders').select('id, number, title, status, completed_at, completed_by_name').eq('job_id', j.id).in('status', ['draft', 'sent', 'approved']).order('number'))
    const lines = cos.length ? await q(db('change_order_lines').select('*').in('change_order_id', cos.map((c) => c.id)).order('position')) : []
    return cos.map((c) => ({ ...c, completed_by: c.completed_by_name, lines: lines.filter((l) => l.change_order_id === c.id)
      .map((l) => ({ ...l, before: l.photo_thumb, after: l.done_thumb, after_path: l.done_path, done_by: l.done_name, mine: l.done_by === s.user?.id })) })).filter((c) => c.lines.length)
  }, [j.id, tick])
  if (!data?.length) return null
  const office = s.is('owner', 'estimator', 'pm', 'scheduler')
  const complete = async (c) => { if (await act(toast, () => rpc('change_order_complete', { p_id: c.id }), 'Change order closed out')) done() }
  const reopen = async (c) => {
    if (!(await askConfirm({ title: `Reopen change order ${c.number}?`, message: 'Its finished photos can be replaced again, and any completion report link stops working.', confirmLabel: 'Reopen' }))) return
    if (await act(toast, () => rpc('change_order_reopen', { p_id: c.id }), 'Reopened')) { setReport(null); done() }
  }
  const makeReport = (c) => act(toast, async () => { const token = await rpc('change_order_report', { p_id: c.id }); setReport({ id: c.id, link: `${window.location.origin}/sign/${token}` }) })
  return <>{data.map((c) => { const left = c.lines.filter((l) => !l.after).length, approved = c.status === 'approved'; return (
    <div className="card" key={c.id}>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}><h2 style={{ margin: 0 }}>CO {c.number}: {c.title}</h2>
        {c.completed_at ? <Pill color="#16803C">Complete</Pill> : approved ? <Pill color="#B45309">{c.lines.length - left} of {c.lines.length} finished</Pill> : <Pill>Waiting on approval</Pill>}</div>
      <p className="small muted" style={{ margin: '4px 0 0' }}>{c.completed_at ? `Closed out ${fmtDate(c.completed_at)} by ${c.completed_by}.` : approved ? 'Approved. Each item needs a photo of it finished; the crew can take them from the plan, or add them here.' : 'The customer sees these items, with the photos, on the signing page.'}</p>
      <div className="colines">{c.lines.map((l) => <div className={`coline ${approved ? 'two' : ''}`} key={l.id}>
        <div className="shots">{l.before ? <img src={l.before} alt="Before" /> : <span className="ph">No photo</span>}
          {approved && (l.after ? <img src={l.after} alt="Finished" role="button" tabIndex={0} onClick={() => setFix({ co: c, line: l })} onKeyDown={(e) => e.key === 'Enter' && setFix({ co: c, line: l })} style={{ cursor: 'pointer' }} />
            : <button type="button" className="ph add" onClick={() => setFix({ co: c, line: l })}>{Icon.camera}<span>Add the finished photo</span></button>)}</div>
        <div><b>{l.position}. {l.description}{Number(l.qty) > 1 ? ` × ${Number(l.qty)}` : ''}</b>{l.location && <div className="small">{l.location}</div>}{l.note && <div className="small muted">{l.note}</div>}
          {l.after && <div className="small faint">Finished photo by {l.done_by}, {fmtDate(l.done_at)}{l.done_note ? `: ${l.done_note}` : ''}</div>}</div>
        <div className="amt">{money2(l.amount)}</div></div>)}</div>
      {approved && <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
        {!c.completed_at && <button className="btn good" disabled={left > 0} title={left > 0 ? 'Every item needs its finished photo first' : ''} onClick={() => complete(c)}>Mark complete</button>}
        {c.completed_at && s.is('owner', 'pm', 'estimator', 'accounting') && <button className="btn primary" onClick={() => makeReport(c)}>{Icon.send}Completion report</button>}
        {c.completed_at && s.is('owner', 'pm') && <button className="btn ghost" onClick={() => reopen(c)}>Reopen</button>}</div>}
      {report?.id === c.id && <div style={{ marginTop: 12 }}><p className="muted small" style={{ margin: '0 0 6px' }}>Every item before and after. Send this link to the customer, or <a href={report.link} target="_blank" rel="noreferrer">open it</a> to print.</p><CopyLink link={report.link} label="Completion report link" /></div>}
    </div>) })}
    {fix && <DoneForm co={fix.co} line={fix.line} folder={`${s.company.id}/jobs/${j.id}/walk`} office={office} onClose={() => setFix(null)} onSaved={done} />}</>
}

function JobBilling({ j }) {
  const toast = useToast(); const nav = useNavigate(); const [tick, setTick] = useState(0); const [add, setAdd] = useState(false)
  const { data, loading, error } = useLoad(async () => {
    const [invoices, apps, sov] = await Promise.all([q(db('invoices').select('*').eq('job_id', j.id).order('number', { ascending: false })), q(db('pay_apps').select('*').eq('job_id', j.id).order('number', { ascending: false })),
      q(db('sov_lines').select('id').eq('job_id', j.id))])
    return { invoices, apps, sov }
  }, [j.id, tick])
  if (loading || error) return <Loading error={error} />
  const bump = () => setTick((t) => t + 1)
  const newApp = () => act(toast, async () => { const [a] = await q(db('pay_apps').insert({ job_id: j.id }).select('id')); nav(`/pay-apps/${a.id}`) })
  const newInvoice = async (v) => {
    const [inv] = await q(db('invoices').insert({ job_id: j.id, title: v.title, due_date: v.due_date, notes: v.notes }).select('id'))
    await q(db('invoice_lines').insert({ invoice_id: inv.id, description: v.title, amount: v.amount }))
    bump()
  }
  return (
    <div className="stack">
      <JobBillingSchedule j={j} onChange={bump} />
      <div className="card">
        <div className="card-head"><h2>Invoices</h2><div className="row"><Link className="btn small ghost" to="/billing">All billing</Link><button className="btn small" onClick={() => setAdd(true)}>{Icon.plus}New invoice</button></div></div>
        {!data.invoices.length ? <p className="muted">Nothing billed yet.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>No.</th><th>For</th><th>Issued</th><th>Status</th><th className="num">Amount</th><th className="num">Paid</th></tr></thead>
            <tbody>{data.invoices.map((i) => <tr key={i.id} className={i.pay_app_id ? 'click' : ''} onClick={i.pay_app_id ? () => nav(`/pay-apps/${i.pay_app_id}`) : undefined}><td>INV-{i.number}</td><td>{i.title}</td><td>{fmtDate(i.issue_date)}</td><td><Status map={INV_STATUS} value={i.status} /></td>
              <td className="num">{money2(i.total)}</td><td className="num">{i.status === 'paid' ? money2(i.paid_amount) : ''}</td></tr>)}</tbody></table></div>
        )}
        <p className="small faint" style={{ marginTop: 8 }}>Send, mark paid and void invoices under Billing.</p>
      </div>
      <div className="card">
        <div className="card-head"><h2>Pay applications (G702/G703)</h2><div className="row">
          {!data.sov.length && <button className="btn small" onClick={() => act(toast, () => rpc('sov_generate', { p_job: j.id }), 'Schedule of values created').then((ok) => ok && bump())}>Create schedule of values</button>}
          {data.sov.length > 0 && <button className="btn small" onClick={newApp}>{Icon.plus}New application</button>}</div></div>
        {!data.sov.length ? <p className="muted">Start with the schedule of values: one line per phase from the estimate, adding up to the contract. Approved change orders add their own lines.</p> : (
          <>
            {data.apps.length > 0 && <div className="tbl-wrap" style={{ marginBottom: 12 }}><table className="tbl"><thead><tr><th>Application</th><th>Period to</th><th>Status</th><th className="num">Payment due</th></tr></thead>
              <tbody>{data.apps.map((a) => <tr key={a.id} className="click" onClick={() => nav(`/pay-apps/${a.id}`)}><td>No. {a.number}</td><td>{fmtDate(a.period_to)}</td><td><Status map={INV_STATUS} value={a.status} /></td><td className="num">{a.totals?.current_payment_due != null ? money2(a.totals.current_payment_due) : ''}</td></tr>)}</tbody></table></div>}
            <Crud compact title="Schedule of values" table="sov_lines" where={(b) => b.eq('job_id', j.id)} order="position" asc noun="line" base={{ job_id: j.id }} reloadKey={tick}
              fields={[{ key: 'description', label: 'Description', required: true, span2: true }, { key: 'scheduled_value', label: 'Scheduled value', type: 'money' }, { key: 'position', label: 'Order', type: 'number' }]}
              columns={[{ key: 'description', label: 'Description' }, { label: 'Scheduled value', num: true, render: cell.money('scheduled_value') }, { label: '', render: (r) => (r.change_order_id ? <span className="tag">Change order</span> : '') }]} />
          </>
        )}
      </div>
      {add && <FormModal title="New invoice" saveLabel="Create draft" onClose={() => setAdd(false)} onSave={newInvoice}
        fields={[{ key: 'title', label: 'For', required: true, span2: true, placeholder: 'Rough-in draw' }, { key: 'amount', label: 'Amount', type: 'money', required: true }, { key: 'due_date', label: 'Due', type: 'date' }, { key: 'notes', label: 'Notes', type: 'textarea' }]} />}
    </div>
  )
}

function Files({ j }) {
  const nav = useNavigate()
  const s = useSession(); const toast = useToast(); const [tick, setTick] = useState(0); const [kind, setKind] = useState('plan'); const [busy, setBusy] = useState(false)
  const { data, loading, error } = useLoad(async () => {
    const [files, reports, requests, people] = await Promise.all([q(db('job_files').select('*').eq('job_id', j.id).order('created_at', { ascending: false })),
      q(db('daily_reports').select('*').eq('job_id', j.id).order('report_date', { ascending: false }).limit(30)), q(db('material_requests').select('*').eq('job_id', j.id).order('created_at', { ascending: false }).limit(30)),
      q(db('profiles').select('id, full_name'))])
    return { files, reports, requests, people }
  }, [j.id, tick])
  if (loading || error) return <Loading error={error} />
  const who = Object.fromEntries(data.people.map((p) => [p.id, p.full_name]))
  const upload = async (e) => {
    const list = [...e.target.files]; e.target.value = ''; setBusy(true)
    for (const f of list) await act(toast, async () => { const up = await uploadFile(`${s.company.id}/jobs/${j.id}`, f); await q(db('job_files').insert({ job_id: j.id, kind, ...up })) })
    setBusy(false); setTick((t) => t + 1)
  }
  const del = async (f) => { if (!(await askConfirm({ title: 'Delete this file?', confirmLabel: 'Delete', danger: true }))) return; await removeFile(f.path); await act(toast, () => q(db('job_files').delete().eq('id', f.id))); setTick((t) => t + 1) }
  const setReq = (r, status) => act(toast, () => q(db('material_requests').update({ status }).eq('id', r.id))).then(() => setTick((t) => t + 1))
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><h2>Files</h2><div className="row">
          <select className="input" style={{ width: 130 }} value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind of file"><option value="plan">Plans</option><option value="photo">Photos</option><option value="doc">Documents</option></select>
          <label className="btn small">{Icon.plus}{busy ? 'Uploading…' : 'Upload'}<input type="file" multiple accept="application/pdf,image/*" hidden onChange={upload} disabled={busy} /></label></div></div>
        {!data.files.length ? <p className="muted">Plans, photos and documents for this job. Field employees see the plans on their phones.</p> : (
          <div className="tbl-wrap"><table className="tbl"><tbody>{data.files.map((f) => <tr key={f.id}><td><button className="link-btn" onClick={() => act(toast, () => openFile(f.path))}>{f.name}</button></td><td>{{ plan: 'Plan', photo: 'Photo', doc: 'Document' }[f.kind]}</td><td className="muted small">{fmtSize(f.size)} · {who[f.uploaded_by] || ''} · {fmtDate(f.created_at)}</td>
            <td className="acts"><button className="icon-btn" aria-label="Delete" onClick={() => del(f)}>{Icon.trash}</button></td></tr>)}</tbody></table></div>
        )}
      </div>
      <div className="grid2">
        <div className="card"><h2 style={{ marginBottom: 10 }}>Daily reports</h2>
          {!data.reports.length ? <p className="muted">Field employees’ daily reports show here.</p> : data.reports.map((r) => <div key={r.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--line)' }}><strong>{fmtDate(r.report_date)}</strong> <span className="muted small">{who[r.employee_id]}</span><div style={{ whiteSpace: 'pre-wrap' }}>{r.work_done}</div>{r.issues && <div className="warn small">Issues: {r.issues}</div>}</div>)}
        </div>
        <div className="card"><h2 style={{ marginBottom: 10 }}>Material requests</h2>
          {!data.requests.length ? <p className="muted">Requests from the field show here.</p> : data.requests.map((r) => <div key={r.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
            <div className="row between"><span><strong>{who[r.requested_by]}</strong> <span className="muted small">{fmtDateTime(r.created_at)}{r.needed_by && ` · needed ${fmtDate(r.needed_by)}`}</span></span>
              {s.is('owner', 'pm', 'scheduler') ? <select className="input tight" style={{ width: 130 }} value={r.status} onChange={(e) => setReq(r, e.target.value)} aria-label="Status"><option value="requested">Requested</option><option value="ordered">Ordered</option><option value="delivered">Delivered</option><option value="canceled">Canceled</option></select> : <Pill>{r.status}</Pill>}</div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{r.items}</div>
            {r.status === 'requested' && s.is('owner', 'pm', 'scheduler', 'accounting') && <button className="btn small" style={{ marginTop: 6 }} onClick={() => startPo(nav, { job_id: j.id, request_id: r.id, needed_by: r.needed_by || '', notes: '', lines: r.items.split(/\n+/).map((t) => t.trim()).filter(Boolean).slice(0, 40).map((t) => ({ description: t.slice(0, 300), unit: 'ea', qty: '', unit_cost: '' })) })}>Write a purchase order</button>}</div>)}
        </div>
      </div>
    </div>
  )
}

function Notes({ j }) {
  const toast = useToast(); const [text, setText] = useState(''); const [tick, setTick] = useState(0)
  const add = async () => { if (await act(toast, () => rpc('note_add', { p_entity: 'job', p_id: j.id, p_text: text }))) { setText(''); setTick((t) => t + 1) } }
  return (
    <div className="card stack">
      <div className="row"><input className="input grow" placeholder="Add a note" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add() }} aria-label="Note" /><button className="btn" disabled={!text.trim()} onClick={add}>Add note</button></div>
      <History entity="job" id={j.id} reloadKey={tick} />
    </div>
  )
}
