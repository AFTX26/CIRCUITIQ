// The pipeline: leads by stage. A lead becomes an estimate; a signed proposal moves it to the won stage by itself.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { db, q, useLoad, act } from '../lib/db'
import { FormModal, Loading, PageHead } from '../components/forms'
import { Icon, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { fmtDate, money, todayISO } from '../lib/format'

export function Leads() {
  const s = useSession(); const toast = useToast(); const nav = useNavigate()
  const [edit, setEdit] = useState(null)
  const { data, loading, error, reload } = useLoad(async () => {
    const [stages, leads, customers, people, estimates] = await Promise.all([
      q(db('lead_stages').select('*').order('position')),
      q(db('leads').select('*').order('created_at', { ascending: false })),
      q(db('customers').select('id, name').eq('active', true).order('name')),
      q(db('profiles').select('id, full_name, role').in('role', ['owner', 'estimator', 'pm']).eq('active', true)),
      q(db('estimates').select('id, lead_id, name, version, status, total').not('lead_id', 'is', null)),
    ])
    return { stages, leads, customers, people, estimates }
  }, [])
  if (loading || error) return <Loading error={error} />
  const { stages, leads, customers, people, estimates } = data
  const cust = Object.fromEntries(customers.map((c) => [c.id, c.name]))
  const fields = [
    { key: 'title', label: 'Lead', required: true, span2: true, placeholder: 'Lot 14 Sage Meadow' },
    { key: 'customer_id', label: 'Customer', type: 'select', options: customers.map((c) => [c.id, c.name]) },
    { key: 'stage_id', label: 'Stage', type: 'select', options: stages.map((x) => [x.id, x.name]), required: true, default: stages[0]?.id },
    { key: 'address', label: 'Address' }, { key: 'city', label: 'City' }, { key: 'plan_name', label: 'Plan' }, { key: 'source', label: 'Source' },
    { key: 'est_value', label: 'Estimated value', type: 'money' }, { key: 'next_follow_up', label: 'Next follow-up', type: 'date' },
    { key: 'estimator_id', label: 'Estimator', type: 'select', options: people.map((p) => [p.id, p.full_name || p.role]) },
    { key: 'lost_reason', label: 'Reason lost', hint: 'if lost' }, { key: 'notes', label: 'Notes', type: 'textarea' },
  ]
  const save = async (v) => {
    const stage = stages.find((x) => x.id === v.stage_id)
    const row = { ...v, closed_at: stage?.is_won || stage?.is_lost ? (edit.closed_at || new Date().toISOString()) : null }
    if (edit.id) await q(db('leads').update(row).eq('id', edit.id)); else await q(db('leads').insert(row))
    reload()
  }
  const startEstimate = async (lead) => {
    await act(toast, async () => {
      const c = s.company
      const [e] = await q(db('estimates').insert({ lead_id: lead.id, customer_id: lead.customer_id, name: lead.title, address: lead.address, city: lead.city, plan_name: lead.plan_name,
        labor_rate: c.default_labor_rate, burden_pct: c.default_burden_pct, overhead_pct: c.default_overhead_pct, profit_pct: c.default_profit_pct, tax_pct: c.default_tax_pct }).select('id'))
      nav(`/estimates/${e.id}`)
    })
  }
  const today = todayISO()
  return (
    <div className="stack">
      <PageHead title="Leads" sub="Every opportunity, by stage."><button className="btn primary" onClick={() => setEdit({})}>{Icon.plus}New lead</button></PageHead>
      <div className="pipe">
        {stages.map((st) => {
          const rows = leads.filter((l) => l.stage_id === st.id)
          return (
            <div className="stage" key={st.id} style={{ '--c': st.color }}>
              <h3><span>{st.name}</span><span className="muted">{rows.length}</span></h3>
              {rows.map((l) => (
                <div className="lead-card" key={l.id} onClick={() => setEdit(l)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setEdit(l) }}>
                  <strong>{l.title}</strong>
                  <div className="small muted">{cust[l.customer_id] || 'No customer'}{l.est_value > 0 && ` · ${money(l.est_value)}`}</div>
                  {l.next_follow_up && <div className={`small ${l.next_follow_up < today && !l.closed_at ? 'bad' : 'faint'}`}>Follow up {fmtDate(l.next_follow_up)}</div>}
                </div>
              ))}
            </div>
          )
        })}
      </div>
      {edit && (
        <FormModal title={edit.id ? edit.title : 'New lead'} fields={fields} initial={edit} onSave={save} onClose={() => setEdit(null)} wide>
          {edit.id && (
            <div className="callout">
              <div className="row between"><strong>Estimates</strong><button className="btn small" onClick={() => startEstimate(edit)}>{Icon.plus}Start an estimate</button></div>
              {estimates.filter((e) => e.lead_id === edit.id).map((e) => <div key={e.id}><Link to={`/estimates/${e.id}`}>{e.name} v{e.version}</Link> <span className="muted small">{e.status} · {money(e.total)}</span></div>)}
            </div>
          )}
        </FormModal>
      )}
    </div>
  )
}
