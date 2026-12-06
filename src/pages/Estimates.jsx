import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { db, q, useLoad } from '../lib/db'
import { FormModal, Loading, PageHead, Status } from '../components/forms'
import { Empty, Icon } from '../components/ui'
import { useSession } from '../lib/session'
import { EST_STATUS } from '../lib/constants'
import { fmtDate, money2 } from '../lib/format'

export function Estimates() {
  const s = useSession(); const nav = useNavigate()
  const [add, setAdd] = useState(false); const [all, setAll] = useState(false)
  const { data, loading, error } = useLoad(async () => {
    const [estimates, customers] = await Promise.all([q(db('estimates').select('id, name, version, status, customer_id, sqft_under_roof, total, totals, created_at, job_id').order('created_at', { ascending: false })), q(db('customers').select('id, name').order('name'))])
    return { estimates, customers }
  }, [])
  if (loading || error) return <Loading error={error} />
  const cust = Object.fromEntries(data.customers.map((c) => [c.id, c.name]))
  const rows = data.estimates.filter((e) => all || e.status !== 'superseded')
  const create = async (v) => {
    const c = s.company
    const [e] = await q(db('estimates').insert({ ...v, labor_rate: c.default_labor_rate, burden_pct: c.default_burden_pct, overhead_pct: c.default_overhead_pct, profit_pct: c.default_profit_pct, tax_pct: c.default_tax_pct }).select('id'))
    nav(`/estimates/${e.id}`)
  }
  return (
    <div className="stack">
      <PageHead title="Estimates" sub="Takeoff, bid recap and proposals.">
        <label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />Show superseded</label>
        {s.is('owner', 'estimator') && <button className="btn primary" onClick={() => setAdd(true)}>{Icon.plus}New estimate</button>}
      </PageHead>
      {!rows.length ? <Empty title="No estimates yet">Start one here, or from a lead.</Empty> : (
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Estimate</th><th>Customer</th><th>Status</th><th className="num">Sq ft under roof</th><th className="num">Total</th><th className="num">Per sq ft</th><th>Created</th></tr></thead>
          <tbody>{rows.map((e) => (
            <tr key={e.id} className="click" onClick={() => nav(`/estimates/${e.id}`)}>
              <td><strong>{e.name}</strong> <span className="muted small">v{e.version}</span></td><td>{cust[e.customer_id] || ''}</td><td><Status map={EST_STATUS} value={e.status} />{e.job_id && <span className="small muted"> · job created</span>}</td>
              <td className="num">{Number(e.sqft_under_roof).toLocaleString()}</td><td className="num">{money2(e.total)}</td><td className="num">{e.totals?.per_sqft ? money2(e.totals.per_sqft) : ''}</td><td>{fmtDate(e.created_at)}</td>
            </tr>))}</tbody>
        </table></div>
      )}
      {add && <FormModal title="New estimate" saveLabel="Create" onClose={() => setAdd(false)} onSave={create}
        fields={[{ key: 'name', label: 'Name', required: true, span2: true, placeholder: 'Lot 14 Sage Meadow' }, { key: 'customer_id', label: 'Customer', type: 'select', options: data.customers.map((c) => [c.id, c.name]) },
          { key: 'plan_name', label: 'Plan' }, { key: 'address', label: 'Address' }, { key: 'city', label: 'City' }]} />}
    </div>
  )
}
