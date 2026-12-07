// Leads: every customer with their projects under them (leads, and the ones that became jobs), or the same leads as
// a board by stage or a list. A lead opens as a project page (LeadDetail) with its plans, visits, estimates and contracts.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { db, q, useLoad, act } from '../lib/db'
import { Filters, FormModal, Loading, PageHead, Pick, matches } from '../components/forms'
import { Empty, Icon, Pill, useToast } from '../components/ui'
import { EST_STATUS, JOB_STATUS } from '../lib/constants'
import { VISITS, fmtWhen } from './LeadDetail'
import { useSession } from '../lib/session'
import { fmtDate, money, todayISO } from '../lib/format'

export const leadFields = (customers, stages, people) => [
    { key: 'title', label: 'Lead', required: true, span2: true, placeholder: 'Lot 14 Sage Meadow' },
  { key: 'customer_id', label: 'Customer', type: 'select', options: customers.map((c) => [c.id, c.name]) },
  { key: 'stage_id', label: 'Stage', type: 'select', options: stages.map((x) => [x.id, x.name]), required: true, default: stages[0]?.id },
  { key: 'address', label: 'Address' }, { key: 'city', label: 'City' }, { key: 'plan_name', label: 'Plan' }, { key: 'source', label: 'Source' },
  { key: 'est_value', label: 'Estimated value', type: 'money' }, { key: 'next_follow_up', label: 'Next follow-up', type: 'date' },
  { key: 'estimator_id', label: 'Estimator', type: 'select', options: people.map((p) => [p.id, p.full_name || p.role]) },
  { key: 'lost_reason', label: 'Reason lost', hint: 'if lost' }, { key: 'notes', label: 'Notes', type: 'textarea' },

]

export function Leads() {
  const s = useSession(); const toast = useToast(); const nav = useNavigate()
  const [edit, setEdit] = useState(null); const [text, setText] = useState(''); const [who, setWho] = useState(''); const [mine, setMine] = useState('')
  const [closed, setClosed] = useState(false); const [view, setView] = useState('customers'); const [over, setOver] = useState(null)
  const { data, loading, error, reload } = useLoad(async () => {
    const [stages, leads, customers, people, estimates, jobs, visits] = await Promise.all([
      q(db('lead_stages').select('*').order('position')),
      q(db('leads').select('*').order('created_at', { ascending: false })),
      q(db('customers').select('id, name').eq('active', true).order('name')),
      q(db('profiles').select('id, full_name, role').in('role', ['owner', 'estimator', 'pm']).eq('active', true)),
      q(db('estimates').select('id, lead_id, name, version, status, total').not('lead_id', 'is', null)),
      q(db('jobs').select('id, number, name, customer_id, lead_id, status, address').order('number', { ascending: false })),
      q(db('lead_visits').select('id, lead_id, kind, at').eq('done', false).order('at')),
    ])
    return { stages, leads, customers, people, estimates, jobs, visits }
  }, [])
  if (loading || error) return <Loading error={error} />
  const { stages, leads, customers, people, estimates, jobs, visits } = data
  const cust = Object.fromEntries(customers.map((c) => [c.id, c.name]))
  const fields = leadFields(customers, stages, people)
  const save = async (v) => {
    const stage = stages.find((x) => x.id === v.stage_id)
    const row = { ...v, closed_at: stage?.is_won || stage?.is_lost ? (edit.closed_at || new Date().toISOString()) : null }
    if (edit.id) await q(db('leads').update(row).eq('id', edit.id)); else { const [made] = await q(db('leads').insert(row).select('id')); nav(`/leads/${made.id}`); return }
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
  const est = (l) => estimates.filter((e) => e.lead_id === l.id && e.status !== 'superseded').sort((a, b) => b.version - a.version)[0]
  const shown = leads.filter((l) => (!who || l.customer_id === who) && (!mine || l.estimator_id === mine) && matches(text, l.title, l.address, l.city, l.plan_name, l.source, cust[l.customer_id]))
  const openStages = stages.filter((x) => !x.is_won && !x.is_lost), cols = closed ? stages : openStages
  const live = shown.filter((l) => !l.closed_at)
  const due = live.filter((l) => l.next_follow_up && l.next_follow_up <= today).length
  const sent = estimates.filter((e) => e.status === 'sent')
  // by customer: each customer's open leads (won ones that became a job show as the job) and active jobs
  const jobLeads = new Set(jobs.map((j) => j.lead_id).filter(Boolean)), liveJobs = jobs.filter((j) => !['closed', 'canceled'].includes(j.status) && (!who || j.customer_id === who) && matches(text, j.name, j.address, cust[j.customer_id]))
  const groups = [...customers.map((c) => ({ id: c.id, name: c.name })), { id: null, name: 'No customer yet' }].map((g) => {
    const mineL = shown.filter((l) => (l.customer_id || null) === g.id && !jobLeads.has(l.id) && (closed || !l.closed_at)), mineJ = mine ? [] : liveJobs.filter((j) => (j.customer_id || null) === g.id)
    return { ...g, leads: mineL, jobs: mineJ, value: mineL.filter((l) => !l.closed_at).reduce((n, l) => n + Number(l.est_value || 0), 0) }
  }).filter((g) => g.leads.length || g.jobs.length).sort((a, b) => b.leads.length - a.leads.length || a.name.localeCompare(b.name))
  const move = (l, st) => { if (l.stage_id === st.id) return; act(toast, async () => { await q(db('leads').update({ stage_id: st.id, closed_at: st.is_won || st.is_lost ? (l.closed_at || new Date().toISOString()) : null }).eq('id', l.id)); reload() }, `Moved to ${st.name}`) }
  const Card = ({ l }) => { const e = est(l); const late = l.next_follow_up && l.next_follow_up < today && !l.closed_at; return (
    <div className="lead-card" draggable onDragStart={(ev) => { ev.dataTransfer.setData('text/plain', l.id); ev.dataTransfer.effectAllowed = 'move' }}
      onClick={() => nav(`/leads/${l.id}`)} role="button" tabIndex={0} onKeyDown={(ev) => { if (ev.key === 'Enter') nav(`/leads/${l.id}`) }}>
      <div className="top"><span className="who" aria-hidden="true">{(cust[l.customer_id] || '?').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase()}</span>
        <div><strong>{l.title}</strong><div className="small muted">{cust[l.customer_id] || 'No customer'}</div></div>
        {l.est_value > 0 && <b className="val">{money(l.est_value)}</b>}</div>
      <div className="chips">
        {l.plan_name && <span className="chip">{l.plan_name}</span>}{l.city && <span className="chip">{l.city}</span>}
        {e && <span className="chip" style={{ color: EST_STATUS[e.status]?.[1] }}>Estimate {EST_STATUS[e.status]?.[0].toLowerCase()}</span>}
        {l.next_follow_up && <span className={`chip ${late ? 'late' : ''}`}>Follow up {fmtDate(l.next_follow_up)}</span>}
      </div>
    </div>) }
  return (
    <div className="stack">
      <PageHead title="Leads" sub="Customers and their projects. A project starts as a lead and becomes an active job; open one to work in it."><button className="btn primary" onClick={() => setEdit({})}>{Icon.plus}New lead</button></PageHead>
      <div className="grid4">
        <div className="kpi"><div className="k">Open leads</div><div className="v">{live.length}</div></div>
        <div className="kpi"><div className="k">Pipeline value</div><div className="v">{money(live.reduce((n, l) => n + Number(l.est_value || 0), 0))}</div></div>
        <div className={`kpi ${due ? 'alert' : ''}`}><div className="k">Follow-ups due</div><div className="v">{due}</div></div>
        <div className="kpi"><div className="k">Proposals out</div><div className="v">{sent.length}</div><div className="s">{sent.length ? money(sent.reduce((n, e) => n + Number(e.total), 0)) : ''}</div></div>
      </div>
      <Filters search={text} onSearch={setText} placeholder="Search leads">
        <Pick label="Customer" value={who} onChange={setWho} all="All customers" options={customers.map((c) => [c.id, c.name])} />
        <Pick label="Estimator" value={mine} onChange={setMine} all="Any estimator" options={people.map((p) => [p.id, p.full_name || p.role])} />
        <label className="check"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />Won and lost</label>
        <div className="seg"><button className={view === 'customers' ? 'on' : ''} onClick={() => setView('customers')}>By customer</button><button className={view === 'board' ? 'on' : ''} onClick={() => setView('board')}>Board</button><button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')}>List</button></div>
      </Filters>
      {view === 'customers' ? (!groups.length ? <Empty title="No projects match">Change the search or the filters above, or add a lead.</Empty> : (
        <div className="stack">{groups.map((g) => (
          <div className="card cgroup" key={g.id || 'none'}>
            <div className="card-head"><h2>{g.id ? <Link to={`/customers/${g.id}`}>{g.name}</Link> : g.name}</h2><span className="small muted">{g.leads.length} lead{g.leads.length === 1 ? '' : 's'}{g.jobs.length ? ` · ${g.jobs.length} active job${g.jobs.length === 1 ? '' : 's'}` : ''}{g.value > 0 ? ` · ${money(g.value)} open` : ''}</span></div>
            <ul className="projects">
              {g.leads.map((l) => { const st = stages.find((x) => x.id === l.stage_id), e = est(l), v = visits.find((k) => k.lead_id === l.id), late = l.next_follow_up && l.next_follow_up < today && !l.closed_at; return (
                <li key={l.id}><Link to={`/leads/${l.id}`}>
                  <div><strong>{l.title}</strong><div className="small muted">{[l.address, l.city].filter(Boolean).join(', ') || 'No address yet'}{l.plan_name ? ` · ${l.plan_name}` : ''}</div></div>
                  <div className="chips">{st && <Pill color={st.color}>{st.name}</Pill>}
                    {e && <span className="chip" style={{ color: EST_STATUS[e.status]?.[1] }}>Estimate {EST_STATUS[e.status]?.[0].toLowerCase()} · {money(e.total)}</span>}
                    {v && <span className="chip">{VISITS[v.kind]} {fmtWhen(v.at)}</span>}
                    {l.next_follow_up && <span className={`chip ${late ? 'late' : ''}`}>Follow up {fmtDate(l.next_follow_up)}</span>}</div>
                  {l.est_value > 0 && <b className="val">{money(l.est_value)}</b>}</Link></li>) })}
              {g.jobs.map((j) => <li key={j.id}><Link to={`/jobs/${j.id}`}>
                <div><strong>J-{j.number} {j.name}</strong><div className="small muted">{j.address || 'No address'}</div></div>
                <div className="chips"><Pill color="#16803C">Active job</Pill><span className="chip">{JOB_STATUS[j.status]?.[0] || j.status}</span></div></Link></li>)}
            </ul>
          </div>))}</div>)
      ) : view === 'board' ? (
        <div className="pipe">
          {cols.map((st) => {
            const rows = shown.filter((l) => l.stage_id === st.id), sum = rows.reduce((n, l) => n + Number(l.est_value || 0), 0)
            return (
              <div className={`stage ${over === st.id ? 'over' : ''}`} key={st.id} style={{ '--c': st.color }} onDragOver={(ev) => { ev.preventDefault(); setOver(st.id) }} onDragLeave={() => setOver(null)}
                onDrop={(ev) => { ev.preventDefault(); setOver(null); const l = leads.find((x) => x.id === ev.dataTransfer.getData('text/plain')); if (l) move(l, st) }}>
                <h3><span><i className="dot" style={{ background: st.color }} />{st.name}<span className="chip">{rows.length}</span></span><span className="muted small">{sum > 0 ? money(sum) : ''}</span></h3>
                {rows.map((l) => <Card key={l.id} l={l} />)}
                {!rows.length && <p className="small faint none">Nothing here</p>}
              </div>
            )
          })}
        </div>
      ) : !shown.filter((l) => closed || !l.closed_at).length ? <Empty title="No leads match">Change the search or the filters above.</Empty> : (
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Lead</th><th>Customer</th><th>Stage</th><th className="num">Value</th><th>Follow up</th><th>Estimate</th><th>Added</th></tr></thead>
          <tbody>{shown.filter((l) => closed || !l.closed_at).map((l) => { const st = stages.find((x) => x.id === l.stage_id), e = est(l); return (
            <tr key={l.id} className="click" onClick={() => nav(`/leads/${l.id}`)}><td><strong>{l.title}</strong></td><td>{cust[l.customer_id] || ''}</td><td>{st && <Pill color={st.color}>{st.name}</Pill>}</td>
              <td className="num">{l.est_value > 0 ? money(l.est_value) : ''}</td><td className={l.next_follow_up && l.next_follow_up < today && !l.closed_at ? 'bad' : ''}>{l.next_follow_up ? fmtDate(l.next_follow_up) : ''}</td>
              <td>{e ? `${EST_STATUS[e.status]?.[0]} · ${money(e.total)}` : ''}</td><td>{fmtDate(l.created_at)}</td></tr>) })}</tbody>
        </table></div>
      )}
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
