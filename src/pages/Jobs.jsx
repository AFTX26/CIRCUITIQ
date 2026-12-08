import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { db, q, rpc, useLoad } from '../lib/db'
import { Filters, FormModal, Loading, PageHead, Pick, Status, matches } from '../components/forms'
import { Empty, Icon } from '../components/ui'
import { useSession } from '../lib/session'
import { JOB_STATUS, WO_PHASES, WO_STATUS } from '../lib/constants'
import { fmtDate, money2 } from '../lib/format'

export const jobFields = (customers, people) => [
  { key: 'name', label: 'Job name', required: true, span2: true }, { key: 'customer_id', label: 'Customer', type: 'select', options: customers.map((c) => [c.id, c.name]) },
  { key: 'plan_name', label: 'Plan' }, { key: 'address', label: 'Address' }, { key: 'city', label: 'City' }, { key: 'subdivision', label: 'Subdivision' }, { key: 'lot', label: 'Lot' },
  { key: 'pm_id', label: 'Project manager', type: 'select', options: people.map((p) => [p.id, p.full_name || p.email]) }, { key: 'start_date', label: 'Start date', type: 'date' },
  { key: 'contract_amount', label: 'Contract amount', type: 'money' }, { key: 'billing_method', label: 'Billing', type: 'select', required: true, default: 'invoice', options: { invoice: 'Invoices', pay_app: 'Pay applications (G702/G703)' } },
  { key: 'retainage_pct', label: 'Retainage %', type: 'number', hint: '0 if none' },
]
export const sqftFields = [
  { key: 'sqft_living', label: 'Living area sq ft', type: 'number', min: 0 }, { key: 'sqft_garage', label: 'Garage sq ft', type: 'number', min: 0 }, { key: 'sqft_porch', label: 'Covered porches sq ft', type: 'number', min: 0 },
  { key: 'sqft_patio', label: 'Covered patios sq ft', type: 'number', min: 0 }, { key: 'sqft_other', label: 'Other under roof sq ft', type: 'number', min: 0 },
]

export function Jobs() {
  const s = useSession(); const nav = useNavigate()
  const [sp] = useSearchParams()
  const [add, setAdd] = useState(false); const [show, setShow] = useState('open'); const [text, setText] = useState(''); const [cust, setCust] = useState(sp.get('customer') || ''); const [sub, setSub] = useState('')
  const { data, loading, error } = useLoad(async () => {
    const [jobs, customers, people] = await Promise.all([q(db('job_directory').select('*').order('number', { ascending: false })), q(db('customers').select('id, name').eq('active', true).order('name')),
      q(db('profiles').select('id, full_name, email').in('role', ['owner', 'pm']).eq('active', true))])
    // money for the roles that see it; crew assignments and dates for the roles that can open work orders
    const [costs, pos, wos, crews] = await Promise.all([s.is('owner', 'pm', 'accounting') ? rpc('job_costing').catch(() => []) : [], s.is('owner', 'pm', 'accounting') ? rpc('job_po_committed', { p_job: null }).catch(() => []) : [],
      ...(s.is('owner', 'pm', 'scheduler', 'accounting') ? [q(db('work_orders').select('id, job_id, number, phase, status, crew_id, scheduled_start, scheduled_end, target_start, target_end').order('number')).then((rows) => rows.filter((w) => !['void', 'declined', 'expired', 'draft'].includes(w.status))), q(db('crews').select('id, name'))] : [null, []])])
    return { jobs, customers, people, costs, pos, wos, crews }
  }, [])
  if (loading || error) return <Loading error={error} />
  const rows = data.jobs.filter((j) => !j.is_service).filter((j) => (show === 'all' ? true : show === 'open' ? !['closed', 'canceled'].includes(j.status) : j.status === show)
    && (!cust || j.customer_id === cust) && (!sub || j.subdivision === sub) && matches(text, j.name, j.address, j.city, j.lot, j.plan_name, j.customer_name, `J-${j.number}`))
  const groups = Object.values(rows.reduce((o, j) => { (o[j.customer_id || ''] ||= { id: j.customer_id, name: j.customer_name || 'No customer', jobs: [] }).jobs.push(j); return o }, {})).sort((a, b) => (!a.id) - (!b.id) || a.name.localeCompare(b.name))
  const subs = [...new Set(data.jobs.map((j) => j.subdivision).filter(Boolean))].sort()
  const cost = Object.fromEntries((data.costs || []).map((c) => [c.job_id, c])), crew = Object.fromEntries(data.crews.map((c) => [c.id, c.name])), money = data.costs?.length > 0, ops = !!data.wos
  const onOrder = Object.fromEntries((data.pos || []).map((p) => [p.job_id, p.committed]))
  const wosOf = (id) => (data.wos || []).filter((w) => w.job_id === id)
  // estimated profit: the contract less the estimated expenses (the job's budget from its estimate); once costs spent
  // and committed have passed the budget, they are the better estimate, so they are used instead
  const est = (id) => { const c = cost[id]; if (!c) return null; const n = (v) => Number(v) || 0, budget = n(c.budget_total), running = n(c.actual_total) + n(c.committed_sub) + n(onOrder[id]), expenses = Math.max(budget, running)
    return { contract: n(c.contract_amount), expenses, profit: n(c.contract_amount) - expenses, over: budget > 0 && running > budget, none: !budget && !running } }
  const when = (w) => (w.scheduled_start ? `${fmtDate(w.scheduled_start)}${w.scheduled_end && w.scheduled_end !== w.scheduled_start ? ` to ${fmtDate(w.scheduled_end)}` : ''}` : w.target_start ? `${fmtDate(w.target_start)} (target)` : 'No date yet')
  const create = async (v) => { const [j] = await q(db('jobs').insert(v).select('id')); nav(`/jobs/${j.id}`) }
  return (
    <div className="stack">
      <PageHead title="Jobs" sub="Every house and project, by customer.">
        {s.is('owner', 'pm') && <button className="btn primary" onClick={() => setAdd(true)}>{Icon.plus}New job</button>}
      </PageHead>
      <Filters search={text} onSearch={setText} placeholder="Search jobs, addresses, lots" count={`${rows.length} of ${data.jobs.length}`}>
        <Pick label="Customer" value={cust} onChange={setCust} all="All customers" options={data.customers.map((c) => [c.id, c.name])} />
        <select className="input" aria-label="Status" value={show} onChange={(e) => setShow(e.target.value)}><option value="open">Open jobs</option><option value="all">All jobs</option>{Object.entries(JOB_STATUS).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select>
        {subs.length > 0 && <Pick label="Subdivision" value={sub} onChange={setSub} all="All subdivisions" options={subs.map((x) => [x, x])} />}
      </Filters>
      {!data.jobs.length ? <Empty title="No jobs yet">A job is created when a customer accepts a proposal, or add one here.</Empty> : !rows.length ? <Empty title="No jobs match">Change the search or the filters above.</Empty> : (
        <div className="stack">{groups.map((g) => (
          <div className="card cgroup" key={g.id || 'none'}>
            <div className="card-head"><h2>{g.id ? <Link to={`/customers/${g.id}`}>{g.name}</Link> : g.name}</h2><span className="small muted">{g.jobs.length} job{g.jobs.length === 1 ? '' : 's'} · {g.jobs.reduce((n, j) => n + Number(j.sqft_under_roof), 0).toLocaleString()} sq ft{money && (() => { const t = g.jobs.map((j) => est(j.id)).filter(Boolean); return ` · contract ${money2(t.reduce((n, e) => n + e.contract, 0))} · est. profit ${money2(t.filter((e) => !e.none).reduce((n, e) => n + e.profit, 0))}` })()}</span></div>
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>Job</th><th>Status</th>{ops && <th>Work orders: assigned to and dates</th>}{money && <><th className="num">Contract</th><th className="num">Est. expenses</th><th className="num">Est. profit</th></>}</tr></thead>
              <tbody>{g.jobs.map((j) => (
                <tr key={j.id} className="click" onClick={() => nav(`/jobs/${j.id}`)}>
                  <td className="jobs-name"><strong>J-{j.number}</strong> {j.name}<div className="small muted">{[[j.address, j.city].filter(Boolean).join(', '), j.lot && `Lot ${j.lot}`].filter(Boolean).join(' · ')}</div>
                    <div className="small muted">{[j.plan_name, Number(j.sqft_under_roof) ? `${Number(j.sqft_under_roof).toLocaleString()} sq ft under roof` : ''].filter(Boolean).join(' · ')}</div></td>
                  <td><Status map={JOB_STATUS} value={j.status} /></td>
                  {ops && <td className="jobs-wos">{!wosOf(j.id).length ? <span className="muted small">None yet</span> : wosOf(j.id).map((w) => (
                    <div key={w.id}><Link to={`/work-orders/${w.id}`} onClick={(e) => e.stopPropagation()}>WO-{w.number} {WO_PHASES[w.phase] || w.phase}</Link> · <b>{crew[w.crew_id] || 'No crew'}</b><div className="small muted">{when(w)} · {WO_STATUS[w.status]?.[0] || w.status}</div></div>))}</td>}
                  {money && (() => { const e = est(j.id); return e ? <><td className="num">{money2(e.contract)}</td><td className="num">{e.none ? <span className="muted small">No estimate</span> : <>{money2(e.expenses)}{e.over && <div className="small bad">past the budget</div>}</>}</td>
                    <td className={`num ${e.profit < 0 ? 'bad' : ''}`}>{e.none ? '—' : <><b>{e.profit < 0 ? `-${money2(-e.profit)}` : money2(e.profit)}</b>{e.contract > 0 && <div className="small muted">{Math.round(1000 * e.profit / e.contract) / 10}%</div>}</>}</td></> : <><td /><td /><td /></> })()}
                </tr>))}</tbody>
            </table></div>
          </div>))}</div>
      )}
      {add && <FormModal title="New job" saveLabel="Create job" wide onClose={() => setAdd(false)} onSave={create} initial={cust ? { customer_id: cust } : undefined} fields={[...jobFields(data.customers, data.people), ...sqftFields]} />}
    </div>
  )
}
