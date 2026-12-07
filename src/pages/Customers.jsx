// Customers and everything under them. The list shows how much work each one has; a customer's own page shows every
// job (by address or project name), their open leads and estimates and their contacts. A job is opened from here.
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { db, q, useLoad } from '../lib/db'
import { Crud, Filters, FormModal, Loading, PageHead, Pick, Status, matches } from '../components/forms'
import { Empty, Icon } from '../components/ui'
import { useSession } from '../lib/session'
import { CUSTOMER_KINDS, EST_STATUS, JOB_STATUS } from '../lib/constants'
import { fmtDate, fmtPhone, money } from '../lib/format'
import { jobFields, sqftFields } from './Jobs'

const fields = [
  { key: 'name', label: 'Name', required: true }, { key: 'kind', label: 'Type', type: 'select', options: CUSTOMER_KINDS, required: true, default: 'builder' },
  { key: 'phone', label: 'Phone', type: 'tel' }, { key: 'email', label: 'Email', type: 'email' },
  { key: 'address', label: 'Address', span2: true }, { key: 'notes', label: 'Notes', type: 'textarea' }, { key: 'active', label: 'Active', type: 'checkbox', default: true },
]
const contactFields = [{ key: 'name', label: 'Name', required: true }, { key: 'title', label: 'Title' }, { key: 'phone', label: 'Phone', type: 'tel' }, { key: 'email', label: 'Email', type: 'email' }]
const open = (j) => !['closed', 'canceled'].includes(j.status)

export function Customers() {
  const s = useSession(); const nav = useNavigate()
  const can = s.is('owner', 'estimator', 'pm')
  const [add, setAdd] = useState(false); const [text, setText] = useState(''); const [kind, setKind] = useState(''); const [show, setShow] = useState('active')
  const { data, loading, error } = useLoad(async () => {
    const [customers, jobs] = await Promise.all([q(db('customers').select('*').order('name')), q(db('job_directory').select('customer_id, status'))])
    return { customers, jobs }
  }, [])
  if (loading || error) return <Loading error={error} />
  const n = (id, f) => data.jobs.filter((j) => j.customer_id === id && f(j)).length
  const rows = data.customers.filter((c) => (show === 'all' || c.active) && (!kind || c.kind === kind) && matches(text, c.name, c.phone, c.email, c.address))
  const create = async (v) => { const [c] = await q(db('customers').insert(v).select('id')); nav(`/customers/${c.id}`) }
  return (
    <div className="stack">
      <PageHead title="Customers" sub="Builders, general contractors, property managers and owners you work for. Open one to see all of their jobs.">
        {can && <button className="btn primary" onClick={() => setAdd(true)}>{Icon.plus}Add customer</button>}
      </PageHead>
      <Filters search={text} onSearch={setText} placeholder="Search customers" count={`${rows.length} of ${data.customers.length}`}>
        <Pick label="Type" value={kind} onChange={setKind} all="All types" options={Object.entries(CUSTOMER_KINDS)} />
        <select className="input" aria-label="Active" value={show} onChange={(e) => setShow(e.target.value)}><option value="active">Active</option><option value="all">All, with inactive</option></select>
      </Filters>
      {!data.customers.length ? <Empty title="No customers yet">Add the builders and owners you work for. Their jobs, leads and estimates hang off them.</Empty> : !rows.length ? <Empty title="No customers match">Change the search or the filters above.</Empty> : (
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Customer</th><th>Type</th><th className="num">Active jobs</th><th className="num">Finished</th><th>Phone</th><th>Email</th></tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={c.id} className="click" onClick={() => nav(`/customers/${c.id}`)}>
              <td><strong>{c.name}</strong>{!c.active && <span className="muted small"> · inactive</span>}</td><td>{CUSTOMER_KINDS[c.kind]}</td>
              <td className="num">{n(c.id, open)}</td><td className="num">{n(c.id, (j) => j.status === 'closed')}</td><td>{fmtPhone(c.phone)}</td><td>{c.email}</td>
            </tr>))}</tbody>
        </table></div>
      )}
      {add && <FormModal title="Add customer" saveLabel="Add customer" fields={fields} onSave={create} onClose={() => setAdd(false)} />}
    </div>
  )
}

export function CustomerDetail() {
  const { id } = useParams(); const s = useSession(); const nav = useNavigate()
  const can = s.is('owner', 'estimator', 'pm'), sales = s.is('owner', 'estimator', 'pm', 'accounting')
  const [edit, setEdit] = useState(false); const [add, setAdd] = useState(false); const [tick, setTick] = useState(0); const [show, setShow] = useState('open')
  const { data, loading, error } = useLoad(async () => {
    const [[c], jobs, leads, estimates, customers, people] = await Promise.all([
      q(db('customers').select('*').eq('id', id)), q(db('job_directory').select('*').eq('customer_id', id).order('number', { ascending: false })),
      sales ? q(db('leads').select('id, title, est_value, next_follow_up, closed_at, created_at').eq('customer_id', id).is('closed_at', null).order('created_at', { ascending: false })) : [],
      sales ? q(db('estimates').select('id, name, version, status, total, created_at').eq('customer_id', id).neq('status', 'superseded').order('created_at', { ascending: false })) : [],
      q(db('customers').select('id, name').eq('active', true).order('name')), q(db('profiles').select('id, full_name, email').in('role', ['owner', 'pm']).eq('active', true)),
    ])
    if (!c) throw new Error('That customer wasn’t found.')
    return { c, jobs, leads, estimates, customers, people }
  }, [id, tick])
  if (loading || error) return <Loading error={error} />
  const { c, jobs, leads, estimates } = data
  const shown = jobs.filter((j) => show === 'all' || open(j)), out = estimates.filter((e) => e.status === 'sent')
  const createJob = async (v) => { const [j] = await q(db('jobs').insert({ ...v, customer_id: id }).select('id')); nav(`/jobs/${j.id}`) }
  return (
    <div className="stack">
      <div>
        <Link className="back-btn" to="/customers">{Icon.up && <span style={{ display: 'inline-flex', transform: 'rotate(-90deg)' }}>{Icon.up}</span>}Customers</Link>
        <div className="page-head"><div><h1>{c.name}</h1>
          <p>{[CUSTOMER_KINDS[c.kind], fmtPhone(c.phone), c.email, c.address].filter(Boolean).join(' · ')}{!c.active && ' · inactive'}</p></div>
          <div className="row">{can && <button className="btn" onClick={() => setEdit(true)}>{Icon.edit}Edit</button>}{s.is('owner', 'pm') && <button className="btn primary" onClick={() => setAdd(true)}>{Icon.plus}New job</button>}</div></div>
      </div>
      <div className="grid4">
        <div className="kpi"><div className="k">Active jobs</div><div className="v">{jobs.filter(open).length}</div></div>
        <div className="kpi"><div className="k">Finished jobs</div><div className="v">{jobs.filter((j) => j.status === 'closed').length}</div></div>
        {sales && <div className="kpi"><div className="k">Open leads</div><div className="v">{leads.length}</div></div>}
        {sales && <div className="kpi"><div className="k">Proposals out</div><div className="v">{out.length}</div><div className="s">{out.length ? money(out.reduce((n, e) => n + Number(e.total), 0)) : ''}</div></div>}
      </div>
      {c.notes && <div className="callout">{c.notes}</div>}

      <section>
        <div className="sec-head"><h2>Jobs</h2>
          <div className="seg"><button className={show === 'open' ? 'on' : ''} onClick={() => setShow('open')}>Open</button><button className={show === 'all' ? 'on' : ''} onClick={() => setShow('all')}>All</button></div></div>
        {!shown.length ? <div className="card"><p className="muted" style={{ margin: 0 }}>{jobs.length ? 'No open jobs. Switch to All to see finished ones.' : 'No jobs for this customer yet. A job is created when they accept a proposal, or add one with New job.'}</p></div> : (
          <div className="jobcards">{shown.map((j) => (
            <Link key={j.id} to={`/jobs/${j.id}`} className="jobcard t-info">
              <div className="row between"><span className="small faint">J-{j.number}</span><Status map={JOB_STATUS} value={j.status} /></div>
              <h3>{j.name}</h3>
              <div className="small muted now">{[j.address, j.city].filter(Boolean).join(', ') || ' '}</div>
              <div className="foot small"><span>{j.plan_name || (j.subdivision ? `${j.subdivision}${j.lot ? ` · Lot ${j.lot}` : ''}` : '')}</span><span className="muted">{Number(j.sqft_under_roof) > 0 ? `${Number(j.sqft_under_roof).toLocaleString()} sq ft` : ''}</span></div>
            </Link>))}</div>)}
      </section>

      {sales && (leads.length > 0 || estimates.length > 0) && (
        <div className="grid2">
          <section className="card"><div className="card-head"><h2>Open leads</h2><Link to="/leads">Pipeline</Link></div>
            {!leads.length ? <p className="muted">None open.</p> : <ul className="rows">{leads.map((l) => <li key={l.id}><Link to="/leads"><b>{l.title}</b><span className="small muted">{l.est_value > 0 ? money(l.est_value) : 'No value yet'}{l.next_follow_up ? ` · follow up ${fmtDate(l.next_follow_up)}` : ''}</span></Link></li>)}</ul>}
          </section>
          <section className="card"><div className="card-head"><h2>Estimates and proposals</h2><Link to={`/estimates?customer=${id}`}>All</Link></div>
            {!estimates.length ? <p className="muted">None yet.</p> : <ul className="rows">{estimates.slice(0, 8).map((e) => <li key={e.id}><Link to={`/estimates/${e.id}`}><b>{e.name} <span className="muted small">v{e.version}</span></b><span className="small muted">{EST_STATUS[e.status]?.[0]} · {money(e.total)} · {fmtDate(e.created_at)}</span></Link></li>)}</ul>}
          </section>
        </div>)}

      <Crud compact title="Contacts" table="contacts" where={(b) => b.eq('customer_id', id)} order="name" asc noun="contact" canWrite={can} fields={contactFields} base={{ customer_id: id }}
        columns={[{ key: 'name', label: 'Name' }, { key: 'title', label: 'Title' }, { label: 'Phone', render: (r) => fmtPhone(r.phone) }, { key: 'email', label: 'Email' }]} />

      {edit && <FormModal title={`Edit ${c.name}`} fields={fields} initial={c} onClose={() => setEdit(false)} onSave={async (v) => { await q(db('customers').update(v).eq('id', id)); setTick((t) => t + 1) }} />}
      {add && <FormModal title={`New job for ${c.name}`} saveLabel="Create job" wide onClose={() => setAdd(false)} onSave={createJob}
        fields={[...jobFields(data.customers, data.people).filter((f) => f.key !== 'customer_id'), ...sqftFields]} />}
    </div>
  )
}
