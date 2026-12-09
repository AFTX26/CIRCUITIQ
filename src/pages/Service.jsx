// Service and warranty calls, and the price book they are priced from. The office takes the call, assigns and
// schedules it, prices the work and bills it; the assigned tech works it from their phone (see field/Field.jsx).
import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { useSession } from '../lib/session'
import { Crud, Loading, PageHead, cell } from '../components/forms'
import { BackLink, Empty, Field, Icon, Modal, askConfirm, askText, useToast } from '../components/ui'
import { fmtDate, money2, todayISO } from '../lib/format'

export const SC_STATUS = { new: ['To schedule', 'warn'], scheduled: ['Scheduled', 'info'], in_progress: ['In progress', 'info'], done: ['Done, to bill', 'warn'], invoiced: ['Closed', 'good'], canceled: ['Canceled', 'muted'] }
const n = (v) => Number(v) || 0
const plus = (iso, d) => { const x = new Date(`${iso}T12:00:00`); x.setDate(x.getDate() + d); return x.toLocaleDateString('en-CA') }
export const ScBadge = ({ c }) => { const [l, t] = SC_STATUS[c.status] || [c.status, 'muted']; return <span className={`delta ${t}`}>{c.status === 'invoiced' && c.kind === 'warranty' && !c.invoice_id ? 'Closed, no charge' : l}</span> }

async function lists() {
  const [customers, jobs, people] = await Promise.all([q(db('customers').select('id, name').eq('active', true).order('name')), q(db('job_directory').select('id, number, name, address, city, customer_id, is_service').order('number', { ascending: false })),
    q(db('profiles').select('id, full_name, email, role, active').order('full_name'))])
  return { customers, jobs: jobs.filter((j) => !j.is_service), techs: people.filter((p) => p.active && ['employee', 'owner', 'pm'].includes(p.role)) }
}

export function Service() {
  const s = useSession(); const nav = useNavigate(); const [sp, setSp] = useSearchParams(); const tab = sp.get('tab') === 'prices' ? 'prices' : 'calls'
  const [filter, setFilter] = useState('open'), [add, setAdd] = useState(false)
  const { data, loading, error } = useLoad(async () => { const [list, l] = await Promise.all([rpc('service_list'), lists()]); return { list, ...l } }, [])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const open = data.list.filter((c) => ['new', 'scheduled', 'in_progress', 'done'].includes(c.status)), today = todayISO()
  const rows = filter === 'open' ? open : filter === 'all' ? data.list : data.list.filter((c) => c.status === filter)
  const count = (st) => data.list.filter((c) => c.status === st).length
  return (
    <div className="stack">
      <PageHead title="Service and warranty" sub="Calls from customers: take it, send someone, price the work and bill it.">
        <div className="seg" role="group" aria-label="View">{[['calls', 'Calls'], ['prices', 'Price book']].map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} aria-pressed={tab === k} onClick={() => setSp(k === 'calls' ? {} : { tab: k }, { replace: true })}>{l}</button>)}</div>
        {tab === 'calls' && <button className="btn primary" onClick={() => setAdd(true)}>{Icon.plus}New call</button>}
      </PageHead>
      {tab === 'prices' ? <PriceBook can={s.is('owner', 'estimator', 'pm')} /> : <>
        <div className="grid4">
          <div className={`kpi ${count('new') ? 'alert' : ''}`}><div className="k">To schedule</div><div className="v">{count('new')}</div><div className="s">No day or nobody assigned yet</div></div>
          <div className="kpi"><div className="k">Today</div><div className="v">{open.filter((c) => c.scheduled_for === today).length}</div><div className="s">{open.filter((c) => c.scheduled_for && c.scheduled_for < today && c.status !== 'done').length} past their day</div></div>
          <div className="kpi"><div className="k">In progress</div><div className="v">{count('in_progress')}</div><div className="s">{count('scheduled')} scheduled</div></div>
          <div className="kpi"><div className="k">Done, to bill</div><div className={`v ${count('done') ? 'warn-t' : ''}`}>{count('done')}</div><div className="s">{money2(data.list.filter((c) => c.status === 'done').reduce((t, c) => t + n(c.total), 0))} of work priced</div></div>
        </div>
        <div className="seg" role="group" aria-label="Show">{[['open', `Open (${open.length})`], ['new', 'To schedule'], ['done', 'To bill'], ['invoiced', 'Closed'], ['all', 'All']].map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}</div>
        {!rows.length ? <Empty title="No calls here">When a customer calls with a problem, or a homeowner reports something under warranty, open a call for it.</Empty> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Call</th><th>Customer</th><th>Problem</th><th>When</th><th>Assigned</th><th>Status</th><th className="num">Priced</th></tr></thead>
            <tbody>{rows.map((c) => (
              <tr key={c.id} className="click" onClick={() => nav(`/service/${c.id}`)}><td><Link to={`/service/${c.id}`} onClick={(e) => e.stopPropagation()}><b>SC-{c.number}</b></Link><div className="small muted">{c.kind === 'warranty' ? 'Warranty' : 'Service'}{c.urgent && <span className="bad"> · Urgent</span>}</div></td>
                <td>{c.customer || <span className="muted">—</span>}<div className="small muted">{[c.address, c.city].filter(Boolean).join(', ')}</div></td><td style={{ maxWidth: 320 }}>{c.problem}</td>
                <td className={c.scheduled_for && c.scheduled_for < today && ['new', 'scheduled'].includes(c.status) ? 'bad' : ''}>{c.scheduled_for ? fmtDate(c.scheduled_for) : <span className="muted">Not set</span>}{c.time_window && <div className="small muted">{c.time_window}</div>}</td>
                <td>{c.assigned || <span className="muted">Nobody yet</span>}</td><td><ScBadge c={c} /></td><td className="num">{n(c.total) ? money2(c.total) : <span className="muted">—</span>}</td></tr>))}</tbody></table></div>)}
        {add && <CallForm data={data} onClose={() => setAdd(false)} onDone={(id) => nav(`/service/${id}`)} />}
      </>}
    </div>
  )
}

function PriceBook({ can }) {
  const toast = useToast(); const [tick, setTick] = useState(0)
  const { data: asm } = useLoad(() => q(db('assemblies').select('id, name, category').eq('active', true).order('name')).catch(() => []), [])
  const aOpts = (asm || []).map((a) => [a.id, a.category ? `${a.category}: ${a.name}` : a.name])
  const recost = async () => { const v = await askText({ title: 'Update costs from assemblies', label: 'What an hour of labor costs you, with burden', confirmLabel: 'Update costs', placeholder: '45' }); if (v == null) return; let n0 = 0
    if (await act(toast, async () => { n0 = await rpc('price_book_recost', { p_labor_cost: Number(v) }) })) { toast(n0 ? `${n0} item${n0 === 1 ? '' : 's'} re-costed` : 'Every tied item was already up to date'); setTick((t) => t + 1) } }
  return (<>
    {can && aOpts.length > 0 && <div className="row"><button className="btn small" onClick={recost}>Update costs from assemblies</button><span className="small muted">Sets the cost of each item tied to an assembly: the assembly’s material plus its hours at your labor cost. Prices are yours to set.</span></div>}
    <Crud reloadKey={tick} title="Price book" table="price_items" order="name" asc noun="item" canWrite={can} empty="The flat-rate list: what you charge for a service call, a replaced receptacle, a fan install. Techs pick from it in the field, so prices stay the same whoever goes."
      fields={[{ key: 'name', label: 'Task or item', required: true, span2: true, placeholder: 'Replace GFCI receptacle' }, { key: 'category', label: 'Category', placeholder: 'Devices' }, { key: 'unit', label: 'Unit', default: 'ea' },
        { key: 'price', label: 'Price to the customer', type: 'money', required: true }, { key: 'cost', label: 'What it costs you', type: 'money', hint: 'material plus labor, for the margin' }, { key: 'assembly_id', label: 'Costed from assembly', type: 'select', options: aOpts, none: 'None: I type the cost' }, { key: 'active', label: 'In use', type: 'checkbox', default: true },
        { key: 'selectable', label: 'Offer in the selection studio', type: 'checkbox', hint: 'customers can pick it as an upgrade' }, { key: 'blurb', label: 'What the customer reads about it', span2: true, placeholder: 'One 6 inch LED can, wired to an existing switch' }]}
      columns={[{ key: 'name', label: 'Task or item' }, { key: 'category', label: 'Category' }, { key: 'unit', label: 'Unit' }, { label: 'Price', num: true, render: (r) => money2(r.price) }, { label: 'Cost', num: true, render: (r) => (n(r.cost) ? money2(r.cost) : '') },
        { label: 'Margin', num: true, render: (r) => (n(r.price) && n(r.cost) ? `${Math.round((1 - n(r.cost) / n(r.price)) * 100)}%` : '') }, { label: 'In use', render: cell.yes('active') }]} />
  </>)
}

function CallForm({ call, data, onClose, onDone }) {
  const toast = useToast(); const isNew = !call
  const [f, setF] = useState({ kind: call?.kind || 'service', urgent: !!call?.urgent, customer_id: call?.customer_id || '', customer_name: '', job_id: '', problem: call?.problem || '', address: call?.address || '', city: call?.city || '',
    contact_name: call?.contact_name || '', contact_phone: call?.contact_phone || '', scheduled_for: call?.scheduled_for || '', time_window: call?.time_window || '', assigned_to: call?.assigned_to || '' })
  const [busy, setBusy] = useState(false), [dirty, setDirty] = useState(false)
  const set = (k) => (e) => { const v = e.target.type === 'checkbox' ? e.target.checked : e.target.value; setF((o) => ({ ...o, [k]: v })); setDirty(true) }
  const pickJob = (e) => { const j = data.jobs.find((x) => x.id === e.target.value); setF((o) => ({ ...o, job_id: e.target.value, customer_id: j?.customer_id || o.customer_id, address: j?.address || o.address, city: j?.city || o.city })); setDirty(true) }
  const ok = f.problem.trim() && (!isNew || f.customer_id || f.customer_name.trim() || f.job_id)
  const save = async () => { setBusy(true); let id = null; const good = await act(toast, async () => { id = await rpc('service_save', { p: { id: call?.id, ...f, customer_id: f.customer_id === 'new' ? '' : f.customer_id } }) }, isNew ? 'Call opened' : 'Saved'); setBusy(false); if (good && id) onDone(id) }
  return (
    <Modal wide title={isNew ? 'New call' : `SC-${call.number}`} onClose={onClose} dirty={dirty} footer={<button className="btn primary" disabled={busy || !ok} onClick={save}>{isNew ? 'Open the call' : 'Save changes'}</button>}>
      <div className="form">
        <Field label="Kind"><select className="input" value={f.kind} onChange={set('kind')}><option value="service">Service (billed)</option><option value="warranty">Warranty</option></select></Field>
        {isNew && <Field label="On a house you built" hint="warranty work rides on that job"><select className="input" value={f.job_id} onChange={pickJob}><option value="">No, a job of its own</option>{data.jobs.map((j) => <option key={j.id} value={j.id}>J-{j.number} {j.name}</option>)}</select></Field>}
        {isNew && !f.job_id && <Field label="Customer"><select className="input" value={f.customer_id} onChange={set('customer_id')}><option value="">Choose…</option>{data.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}<option value="new">+ New customer…</option></select></Field>}
        {isNew && !f.job_id && f.customer_id === 'new' && <Field label="New customer’s name"><input className="input" value={f.customer_name} onChange={set('customer_name')} placeholder="Pat Homeowner" /></Field>}
        <Field label="What is the problem" span2><textarea className="input" rows={3} value={f.problem} onChange={set('problem')} placeholder="Kitchen lights flicker when the microwave runs" /></Field>
        <Field label="Address"><input className="input" value={f.address} onChange={set('address')} /></Field><Field label="City"><input className="input" value={f.city} onChange={set('city')} /></Field>
        <Field label="Who to ask for"><input className="input" value={f.contact_name} onChange={set('contact_name')} /></Field><Field label="Their phone"><input className="input" type="tel" value={f.contact_phone} onChange={set('contact_phone')} /></Field>
        <Field label="Day"><input className="input" type="date" value={f.scheduled_for} onChange={set('scheduled_for')} /></Field><Field label="Time window" hint="what the customer was told"><input className="input" value={f.time_window} onChange={set('time_window')} placeholder="8 to 10 am" /></Field>
        <Field label="Send"><select className="input" value={f.assigned_to} onChange={set('assigned_to')}><option value="">Nobody yet</option>{data.techs.map((p) => <option key={p.id} value={p.id}>{p.full_name || p.email}</option>)}</select></Field>
        <label className="check"><input type="checkbox" checked={f.urgent} onChange={set('urgent')} />Urgent</label>
      </div>
      <p className="small faint" style={{ margin: 0 }}>With a day and a person, the call is scheduled and that person is told. It shows on their phone under Today.</p>
    </Modal>
  )
}

// The lines of a call: pick from the price book or type one. The office can set any price; a tech gets the book's.
export function CallLines({ call, tech, onDone }) {
  const toast = useToast(); const book = useLoad(() => q(db('price_items').select('id, name, category, unit, price').eq('active', true).order('name')), [])
  const [lines, setLines] = useState(call.lines.map((l) => ({ ...l, qty: String(n(l.qty)), price: String(n(l.price)) }))), [busy, setBusy] = useState(false), [dirty, setDirty] = useState(false)
  const locked = ['invoiced', 'canceled'].includes(call.status)
  const setLine = (i, k, v) => { setLines((all) => all.map((l, x) => (x === i ? { ...l, [k]: v } : l))); setDirty(true) }
  const addItem = (e) => { const it = (book.data || []).find((x) => x.id === e.target.value); e.target.value = ''; if (!it) return; setLines((all) => [...all, { price_item_id: it.id, description: it.name, unit: it.unit, qty: '1', price: String(n(it.price)) }]); setDirty(true) }
  const total = lines.reduce((t, l) => t + n(l.qty) * n(l.price), 0)
  const save = async () => { setBusy(true); const ok = await act(toast, () => rpc('service_lines_set', { p_id: call.id, p_lines: lines.map((l) => ({ price_item_id: l.price_item_id || '', description: l.description, unit: l.unit, qty: n(l.qty), price: n(l.price) })) }), 'Saved'); setBusy(false); if (ok) { setDirty(false); onDone() } }
  return (
    <div className="card stack gap-s"><div className="card-head"><h2>Work and price</h2><strong>{money2(total)}</strong></div>
      {!lines.length && <p className="muted" style={{ margin: 0 }}>{locked ? 'Nothing was priced on this call.' : 'Add what was done from the price book.'}</p>}
      {lines.map((l, i) => (
        <div key={i} className="po-line">
          <input className="input" aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => setLine(i, 'description', e.target.value)} disabled={locked || (tech && !!l.price_item_id)} />
          <input className="input num" aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} disabled={locked} />
          <span className="small muted">{l.unit}</span>
          {tech ? <span className="num po-amt">{money2(l.price)}</span> : <input className="input num" aria-label={`Line ${i + 1} price`} inputMode="decimal" value={l.price} onChange={(e) => setLine(i, 'price', e.target.value)} disabled={locked} />}
          <span className="num po-amt">{money2(n(l.qty) * n(l.price))}</span>
          {!locked && <button className="icon-btn" aria-label={`Remove line ${i + 1}`} onClick={() => { setLines((all) => all.filter((_, x) => x !== i)); setDirty(true) }}>{Icon.trash}</button>}
        </div>))}
      {!locked && <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <select className="input" style={{ maxWidth: 320 }} aria-label="Add from the price book" defaultValue="" onChange={addItem}><option value="">Add from the price book…</option>{(book.data || []).map((it) => <option key={it.id} value={it.id}>{it.name} · {money2(it.price)}</option>)}</select>
        {!tech && <button className="btn small" onClick={() => { setLines((all) => [...all, { description: '', unit: 'ea', qty: '1', price: '' }]); setDirty(true) }}>{Icon.plus}Type a line</button>}
        <button className="btn small primary" style={{ marginLeft: 'auto' }} disabled={busy || !dirty || lines.some((l) => !l.description.trim() || n(l.qty) <= 0)} onClick={save}>Save the work</button>
      </div>}
    </div>
  )
}

export function ServiceCall() {
  const { id } = useParams(); const s = useSession(); const toast = useToast(); const nav = useNavigate()
  const [tick, setTick] = useState(0), [edit, setEdit] = useState(false), [busy, setBusy] = useState(false), [done, setDone] = useState(null)
  const { data: c, loading, error } = useLoad(() => rpc('service_get', { p_id: id }), [id, tick])
  const l = useLoad(lists, [])
  if (loading && !c) return <Loading />
  if (error) return <Loading error={error} />
  const again = () => { setEdit(false); setDone(null); setTick((t) => t + 1) }
  const run = async (fn, msg) => { setBusy(true); const ok = await act(toast, fn, msg); setBusy(false); if (ok) again() }
  const money = s.is('owner', 'pm', 'accounting'), open = !['invoiced', 'canceled'].includes(c.status)
  const bill = () => run(async () => { const inv = await rpc('service_invoice', { p_id: c.id, p_due: plus(todayISO(), 10) }); toast(inv ? 'Draft invoice made. Send it from Billing.' : 'Closed with no charge.') })
  const cancel = async () => { if (await askConfirm({ title: `Cancel SC-${c.number}?`, message: 'It stays on the list as canceled and can be brought back.', confirmLabel: 'Cancel the call', danger: true })) run(() => rpc('service_set_status', { p_id: c.id, p_status: 'canceled' }), 'Canceled') }
  return (
    <div className="stack">
      <BackLink to="/service">Service and warranty</BackLink>
      <PageHead title={`SC-${c.number} · ${c.customer || 'No customer'}`} sub={[c.kind === 'warranty' ? 'Warranty' : 'Service', c.urgent && 'Urgent', [c.address, c.city].filter(Boolean).join(', '), c.contact_name && `ask for ${c.contact_name}`, c.contact_phone].filter(Boolean).join(' · ')}>
        <ScBadge c={c} />
        {open && l.data && <button className="btn small" onClick={() => setEdit(true)}>{c.status === 'new' ? 'Assign and schedule' : 'Edit'}</button>}
        {['new', 'scheduled'].includes(c.status) && <button className="btn" disabled={busy} onClick={() => run(() => rpc('service_set_status', { p_id: c.id, p_status: 'in_progress' }), 'Started')}>Start</button>}
        {['new', 'scheduled', 'in_progress'].includes(c.status) && <button className="btn primary" disabled={busy} onClick={() => setDone(c.resolution || '')}>Mark done</button>}
        {c.status === 'done' && money && <button className="btn primary" disabled={busy} onClick={bill}>{n(c.total) > 0 ? `Bill ${money2(c.total)}` : c.kind === 'warranty' ? 'Close, no charge' : 'Bill'}</button>}
      </PageHead>
      <div className="grid2">
        <div className="card stack gap-s"><h2>The call</h2>
          <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{c.problem}</p>
          <div className="small muted">Taken by {c.created_name || 'the office'} on {fmtDate(c.created_at)}. Job <Link to={`/jobs/${c.job_id}`}>{c.job}</Link>{c.own_job ? '' : ' (the house’s own job)'}.</div>
        </div>
        <div className="card stack gap-s"><h2>Who and when</h2>
          <div>{c.assigned ? <b>{c.assigned}</b> : <span className="muted">Nobody assigned yet</span>}{c.scheduled_for ? ` · ${fmtDate(c.scheduled_for)}` : ' · no day set'}{c.time_window && ` · ${c.time_window}`}</div>
          {c.completed_at && <div className="small muted">Finished by {c.completed_name} on {fmtDate(c.completed_at)}.</div>}
          {c.resolution && <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}><span className="small muted">What was done: </span>{c.resolution}</p>}
          {c.invoice_number && <div className="small">Billed on <Link to="/billing">INV-{c.invoice_number}</Link>.</div>}
        </div>
      </div>
      <CallLines key={tick} call={c} onDone={again} />
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {c.status === 'done' && <button className="btn small" disabled={busy} onClick={() => run(() => rpc('service_set_status', { p_id: c.id, p_status: 'in_progress' }), 'Opened again')}>Not finished: open it again</button>}
        {open && <button className="btn small ghost" disabled={busy} onClick={cancel}>Cancel the call</button>}
        {c.status === 'canceled' && <button className="btn small" disabled={busy} onClick={() => run(() => rpc('service_set_status', { p_id: c.id, p_status: 'new' }), 'Brought back')}>Bring it back</button>}
        <span className="small faint">Time clocked to {c.job} and bills coded to it show on that job’s Costs tab.</span>
      </div>
      {edit && l.data && <CallForm call={c} data={l.data} onClose={() => setEdit(false)} onDone={again} />}
      {done != null && <Modal title="What was done" onClose={() => setDone(null)} dirty footer={<button className="btn primary" disabled={busy || !done.trim()} onClick={() => run(() => rpc('service_set_status', { p_id: c.id, p_status: 'done', p_resolution: done }), 'Marked done')}>Mark done</button>}>
        <Field label="What was found and fixed"><textarea className="input" rows={4} value={done} onChange={(e) => setDone(e.target.value)} placeholder="Loose neutral at the first receptacle; replaced three worn receptacles." /></Field></Modal>}
    </div>
  )
}
