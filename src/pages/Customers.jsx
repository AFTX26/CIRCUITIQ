// Customers and everything under them. The list shows how much work each one has. A customer's own page leads with
// their contacts, then the numbers (jobs, billing, proposals, leads), a map of their addresses, and one list of every
// lead, estimate and job to open from.
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { db, q, useLoad } from '../lib/db'
import { Crud, Filters, FormModal, Loading, PageHead, Pick, Status, matches } from '../components/forms'
import { SiteMap } from '../components/SiteMap'
import { parsePlace } from '../components/Weather'
import { Empty, Icon, Pill } from '../components/ui'
import { PortalLink } from './Portal'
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

const KIND = { job: ['Job', '#1F6FEB'], lead: ['Lead', '#B45309'], estimate: ['Estimate', '#6D28D9'] }
const sumOf = (l, f) => l.reduce((n, x) => n + Number(f(x) || 0), 0)

export function CustomerDetail() {
  const { id } = useParams(); const s = useSession(); const nav = useNavigate()
  const can = s.is('owner', 'estimator', 'pm'), sales = s.is('owner', 'estimator', 'pm', 'accounting'), seesValue = s.is('owner', 'estimator', 'pm', 'accounting'), seesBilled = s.is('owner', 'pm', 'accounting')
  const [edit, setEdit] = useState(false); const [add, setAdd] = useState(false); const [portal, setPortal] = useState(false); const [tick, setTick] = useState(0); const [show, setShow] = useState('all'); const [text, setText] = useState(''); const [closed, setClosed] = useState(false)
  const { data, loading, error } = useLoad(async () => {
    const [[c], jobs, leads, estimates, customers, people] = await Promise.all([
      q(db('customers').select('*').eq('id', id)), q(db('job_directory').select('*').eq('customer_id', id).order('number', { ascending: false })),
      sales ? q(db('leads').select('id, title, address, city, est_value, next_follow_up, closed_at, created_at').eq('customer_id', id).is('closed_at', null).order('created_at', { ascending: false })) : [],
      sales ? q(db('estimates').select('id, name, version, status, total, created_at').eq('customer_id', id).neq('status', 'superseded').order('created_at', { ascending: false })) : [],
      q(db('customers').select('id, name').eq('active', true).order('name')), q(db('profiles').select('id, full_name, email').in('role', ['owner', 'pm']).eq('active', true)),
    ])
    if (!c) throw new Error('That customer wasn’t found.')
    const ids = jobs.map((j) => j.id)
    const [amounts, invoices] = await Promise.all([seesValue && ids.length ? q(db('jobs').select('id, contract_amount').in('id', ids)) : [], seesBilled && ids.length ? q(db('invoices').select('job_id, total, status').in('job_id', ids).in('status', ['sent', 'paid'])) : []])
    const contract = Object.fromEntries(amounts.map((a) => [a.id, Number(a.contract_amount)])); const billed = {}
    for (const i of invoices) billed[i.job_id] = (billed[i.job_id] || 0) + Number(i.total)
    return { c, jobs, leads, estimates, customers, people, contract, billed }
  }, [id, tick])
  if (loading || error) return <Loading error={error} />
  const { c, jobs, leads, estimates, contract, billed } = data
  const active = jobs.filter(open), done = jobs.filter((j) => j.status === 'closed'), out = estimates.filter((e) => e.status === 'sent')
  const val = (l) => sumOf(l, (j) => contract[j.id]), bil = (l) => sumOf(l, (j) => billed[j.id])
  const createJob = async (v) => { const [j] = await q(db('jobs').insert({ ...v, customer_id: id }).select('id')); nav(`/jobs/${j.id}`) }
  const where = (x) => [x.address, x.city].filter(Boolean).join(', ')
  // job and lead addresses rarely carry the state; borrow the customer's so the map looks in the right one
  const st = parsePlace(c.address)?.state; const pinOf = (x) => (!x.address ? '' : /\b[A-Z]{2}(\s+\d{5}(-\d{4})?)?$/.test(where(x)) || !st ? where(x) : `${where(x)}, ${st}`)
  const all = [
    ...jobs.map((j) => ({ key: `j${j.id}`, kind: 'job', to: `/jobs/${j.id}`, no: `J-${j.number}`, name: j.name, where: where(j), pin: pinOf(j), status: <Status map={JOB_STATUS} value={j.status} />, value: seesValue ? contract[j.id] : null, closed: !open(j), sub: seesBilled && billed[j.id] ? `${money(billed[j.id])} billed` : '' })),
    ...leads.map((l) => ({ key: `l${l.id}`, kind: 'lead', to: `/leads/${l.id}`, no: '', name: l.title, where: where(l), pin: pinOf(l), status: <Pill color="#B45309">Open lead</Pill>, value: Number(l.est_value) || null, sub: l.next_follow_up ? `follow up ${fmtDate(l.next_follow_up)}` : '' })),
    ...estimates.map((e) => ({ key: `e${e.id}`, kind: 'estimate', to: `/estimates/${e.id}`, no: `v${e.version}`, name: e.name, where: '', pin: '', status: <Status map={EST_STATUS} value={e.status} />, value: Number(e.total), closed: ['declined', 'expired'].includes(e.status), sub: fmtDate(e.created_at) })),
  ]
  const rows = all.filter((r) => (show === 'all' || r.kind === show) && (closed || !r.closed) && matches(text, r.name, r.no, r.where))
  const n = (k) => all.filter((r) => r.kind === k && (closed || !r.closed)).length
  return (
    <div className="stack">
      <div>
        <Link className="back-btn" to="/customers">{Icon.up && <span style={{ display: 'inline-flex', transform: 'rotate(-90deg)' }}>{Icon.up}</span>}Customers</Link>
        <div className="page-head"><div><h1>{c.name}</h1>
          <p>{[CUSTOMER_KINDS[c.kind], fmtPhone(c.phone), c.email, c.address].filter(Boolean).join(' · ')}{!c.active && ' · inactive'}</p></div>
          <div className="row"><Link className="btn" to={`/messages?c=${c.id}`}>Messages</Link>{s.is('owner', 'pm', 'accounting') && jobs.length > 0 && <button className="btn" onClick={() => setPortal(true)}>Builder page</button>}{can && <button className="btn" onClick={() => setEdit(true)}>{Icon.edit}Edit</button>}{s.is('owner', 'pm') && <button className="btn primary" onClick={() => setAdd(true)}>{Icon.plus}New job</button>}</div></div>
      </div>

      <Crud compact title="Contacts" table="contacts" where={(b) => b.eq('customer_id', id)} order="name" asc noun="contact" canWrite={can} fields={contactFields} base={{ customer_id: id }} empty="No contacts yet. Add the people you deal with here."
        columns={[{ key: 'name', label: 'Name' }, { key: 'title', label: 'Title' }, { label: 'Phone', render: (r) => (r.phone ? <a href={`tel:${r.phone}`}>{fmtPhone(r.phone)}</a> : '') }, { label: 'Email', render: (r) => (r.email ? <a href={`mailto:${r.email}`}>{r.email}</a> : '') }]} />
      {c.notes && <div className="callout">{c.notes}</div>}

      <section aria-label="Summary" className="grid4">
        <div className="kpi"><div className="k">Active jobs</div><div className="v">{active.length}</div>{seesValue && <div className="s">{money(val(active))} contract value</div>}</div>
        <div className="kpi"><div className="k">Closed out</div><div className="v">{done.length}</div>{seesValue && <div className="s">{money(val(done))} contract value{seesBilled ? ` · ${money(bil(done))} billed` : ''}</div>}</div>
        {seesBilled && <div className="kpi"><div className="k">Billed to date</div><div className="v">{money(bil(jobs))}</div><div className="s">every job, sent and paid invoices</div></div>}
        {seesBilled && <div className="kpi"><div className="k">Billed on active jobs</div><div className="v">{money(bil(active))}</div><div className="s">of {money(val(active))}</div></div>}
        {seesBilled && <div className="kpi"><div className="k">Left to bill, active jobs</div><div className="v">{money(Math.max(0, val(active) - bil(active)))}</div><div className="s">{val(active) > 0 ? `${Math.round(100 * bil(active) / val(active))}% billed` : ''}</div></div>}
        {sales && <div className="kpi"><div className="k">Proposals pending</div><div className="v">{out.length}</div><div className="s">{out.length ? `${money(sumOf(out, (e) => e.total))} waiting on approval` : 'none out'}</div></div>}
        {sales && <div className="kpi"><div className="k">Open leads</div><div className="v">{leads.length}</div><div className="s">{leads.length ? `${money(sumOf(leads, (l) => l.est_value))} estimated` : ''}</div></div>}
      </section>

      <section className="card stack gap-s"><div className="card-head"><h2>Where the work is</h2><span className="small muted"><i className="dot" style={{ background: KIND.job[1] }} />Jobs <i className="dot" style={{ background: KIND.lead[1] }} />Leads</span></div>
        <SiteMap places={all.filter((r) => r.pin && !r.closed).map((r) => ({ key: r.key, address: r.pin, label: `${r.no ? `${r.no} ` : ''}${r.name}`, sub: KIND[r.kind][0], to: r.to, color: KIND[r.kind][1] }))} />
      </section>

      <section className="stack gap-s">
        <div className="sec-head"><h2>Leads, estimates and jobs</h2>
          <div className="seg"><button className={show === 'all' ? 'on' : ''} onClick={() => setShow('all')}>All</button><button className={show === 'job' ? 'on' : ''} onClick={() => setShow('job')}>Jobs {n('job')}</button>
            {sales && <button className={show === 'lead' ? 'on' : ''} onClick={() => setShow('lead')}>Leads {n('lead')}</button>}{sales && <button className={show === 'estimate' ? 'on' : ''} onClick={() => setShow('estimate')}>Estimates {n('estimate')}</button>}</div></div>
        <Filters search={text} onSearch={setText} placeholder="Find a job, lead or estimate" count={`${rows.length} shown`}>
          <label className="check"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />Show closed</label></Filters>
        {!rows.length ? <div className="card"><p className="muted" style={{ margin: 0 }}>{all.length ? 'Nothing matches. Clear the search, or tick Show closed to see finished work.' : 'Nothing for this customer yet. Start with a lead, or add a job with New job.'}</p></div> : (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Type</th><th>Name</th><th>Address</th><th>Status</th><th className="num">Value</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.key} className="click" onClick={() => nav(r.to)}>
                <td><Pill color={KIND[r.kind][1]}>{KIND[r.kind][0]}</Pill></td>
                <td><Link to={r.to} onClick={(e) => e.stopPropagation()}><strong>{r.no && <span className="faint">{r.no} </span>}{r.name}</strong></Link>{r.sub && <div className="small muted">{r.sub}</div>}</td>
                <td>{r.where}</td><td>{r.status}</td><td className="num">{r.value ? money(r.value) : ''}</td>
              </tr>))}</tbody>
          </table></div>)}
      </section>

      {portal && <PortalLink customer={c} onClose={() => setPortal(false)} />}
      {edit && <FormModal title={`Edit ${c.name}`} fields={fields} initial={c} onClose={() => setEdit(false)} onSave={async (v) => { await q(db('customers').update(v).eq('id', id)); setTick((t) => t + 1) }} />}
      {add && <FormModal title={`New job for ${c.name}`} saveLabel="Create job" wide onClose={() => setAdd(false)} onSave={createJob}
        fields={[...jobFields(data.customers, data.people).filter((f) => f.key !== 'customer_id'), ...sqftFields]} />}
    </div>
  )
}
