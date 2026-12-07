import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { db, q, useLoad } from '../lib/db'
import { Filters, FormModal, Loading, PageHead, Pick, Status, matches } from '../components/forms'
import { Empty, Icon } from '../components/ui'
import { useSession } from '../lib/session'
import { JOB_STATUS } from '../lib/constants'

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
    return { jobs, customers, people }
  }, [])
  if (loading || error) return <Loading error={error} />
  const rows = data.jobs.filter((j) => (show === 'all' ? true : show === 'open' ? !['closed', 'canceled'].includes(j.status) : j.status === show)
    && (!cust || j.customer_id === cust) && (!sub || j.subdivision === sub) && matches(text, j.name, j.address, j.city, j.lot, j.plan_name, j.customer_name, `J-${j.number}`))
  const groups = Object.values(rows.reduce((o, j) => { (o[j.customer_id || ''] ||= { id: j.customer_id, name: j.customer_name || 'No customer', jobs: [] }).jobs.push(j); return o }, {})).sort((a, b) => (!a.id) - (!b.id) || a.name.localeCompare(b.name))
  const subs = [...new Set(data.jobs.map((j) => j.subdivision).filter(Boolean))].sort()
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
            <div className="card-head"><h2>{g.id ? <Link to={`/customers/${g.id}`}>{g.name}</Link> : g.name}</h2><span className="small muted">{g.jobs.length} job{g.jobs.length === 1 ? '' : 's'} · {g.jobs.reduce((n, j) => n + Number(j.sqft_under_roof), 0).toLocaleString()} sq ft</span></div>
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>Job</th><th>Address</th><th>Plan</th><th className="num">Sq ft under roof</th><th>Status</th></tr></thead>
              <tbody>{g.jobs.map((j) => (
                <tr key={j.id} className="click" onClick={() => nav(`/jobs/${j.id}`)}>
                  <td><strong>J-{j.number}</strong> {j.name}</td><td>{[j.address, j.city].filter(Boolean).join(', ')}{j.lot && <span className="muted small"> · Lot {j.lot}</span>}</td><td>{j.plan_name}</td>
                  <td className="num">{Number(j.sqft_under_roof).toLocaleString()}</td><td><Status map={JOB_STATUS} value={j.status} /></td>
                </tr>))}</tbody>
            </table></div>
          </div>))}</div>
      )}
      {add && <FormModal title="New job" saveLabel="Create job" wide onClose={() => setAdd(false)} onSave={create} initial={cust ? { customer_id: cust } : undefined} fields={[...jobFields(data.customers, data.people), ...sqftFields]} />}
    </div>
  )
}
