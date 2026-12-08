// Purchasing. An order says what was ordered from whom and at what price; receiving says what showed up; the vendor's
// bill is entered against the order. The list shows each order three ways: ordered, received, billed.
import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { useSession } from '../lib/session'
import { Loading, PageHead } from '../components/forms'
import { BackLink, Empty, Field, Icon, Modal, askConfirm, askText, useToast } from '../components/ui'
import { fmtDate, money2, todayISO } from '../lib/format'

export const PO_STATUS = { draft: ['Draft', 'muted'], ordered: ['Ordered', 'info'], partial: ['Partly received', 'warn'], received: ['Received', 'good'], closed: ['Closed', 'muted'], canceled: ['Canceled', 'muted'] }
const PH = { rough: 'Rough-in', trim: 'Trim-out', service: 'Service', other: 'Other' }
const n = (v) => Number(v) || 0
const qty = (v) => String(Math.round(n(v) * 100) / 100)
const blank = () => ({ description: '', unit: 'ea', qty: '', unit_cost: '' })
const Badge = ({ s }) => { const [l, t] = PO_STATUS[s] || [s, 'muted']; return <span className={`delta ${t}`}>{l}</span> }

async function loadLists() {
  const [vendors, jobs] = await Promise.all([rpc('po_vendors'), q(db('job_directory').select('id, number, name, status').order('number', { ascending: false }))])
  return { vendors, jobs }
}

export function Purchasing() {
  const s = useSession(); const nav = useNavigate(); const [sp, setSp] = useSearchParams()
  const [filter, setFilter] = useState('open'), [edit, setEdit] = useState(null)
  const { data, loading, error } = useLoad(async () => { const [list, lists] = await Promise.all([rpc('po_list'), loadLists()]); return { list, ...lists } }, [])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  // arriving from a job's material sheet or a field request: open a new order already filled in
  const seed = sp.get('new') ? (() => { try { return JSON.parse(sessionStorage.getItem('ciq-po-seed') || 'null') } catch { return null } })() : null
  const open = data.list.filter((o) => ['draft', 'ordered', 'partial', 'received'].includes(o.status))
  const waiting = data.list.filter((o) => ['ordered', 'partial'].includes(o.status)), late = waiting.filter((o) => o.needed_by && o.needed_by < todayISO())
  const unbilled = data.list.filter((o) => !['draft', 'canceled'].includes(o.status)).reduce((t, o) => t + Math.max(0, n(o.received_value) - n(o.billed)), 0)
  const rows = filter === 'open' ? open : filter === 'all' ? data.list : data.list.filter((o) => o.status === filter)
  return (
    <div className="stack">
      <PageHead title="Purchasing" sub="Purchase orders, what has been received against them, and the bills for them.">
        <button className="btn primary" onClick={() => setEdit({})}>{Icon.plus}New purchase order</button>
      </PageHead>
      <div className="grid3">
        <div className="kpi"><div className="k">On order</div><div className="v">{money2(waiting.reduce((t, o) => t + n(o.total) - n(o.received_value), 0))}</div><div className="s">{waiting.length} order{waiting.length === 1 ? '' : 's'} not fully in</div></div>
        <div className={`kpi ${late.length ? 'alert' : ''}`}><div className="k">Late</div><div className="v">{late.length}</div><div className="s">{late.length ? 'Past the date they were needed' : 'Nothing is past its needed-by date'}</div></div>
        <div className="kpi"><div className="k">Received, not billed</div><div className="v">{money2(unbilled)}</div><div className="s">Bills still to come from vendors</div></div>
      </div>
      <div className="seg" role="group" aria-label="Show">{[['open', `Open (${open.length})`], ['draft', 'Drafts'], ['received', 'Received'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}</div>
      {!rows.length ? <Empty title="No purchase orders here">Write an order when you buy materials for a job, so what was ordered, what showed up and what the vendor billed can be checked against each other.</Empty> : (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Order</th><th>Vendor</th><th>Job</th><th>Needed by</th><th>Status</th><th className="num">Ordered</th><th className="num">Received</th><th className="num">Billed</th></tr></thead>
          <tbody>{rows.map((o) => (
            <tr key={o.id} className="click" onClick={() => nav(`/purchasing/${o.id}`)}><td><Link to={`/purchasing/${o.id}`} onClick={(e) => e.stopPropagation()}><b>PO-{o.number}</b></Link><div className="small muted">{o.order_date ? fmtDate(o.order_date) : 'Not placed yet'}</div></td>
              <td>{o.vendor}</td><td>{o.job || <span className="muted">Stock</span>}</td><td className={o.needed_by && o.needed_by < todayISO() && ['ordered', 'partial'].includes(o.status) ? 'bad' : ''}>{o.needed_by ? fmtDate(o.needed_by) : <span className="muted">—</span>}</td>
              <td><Badge s={o.status} /></td><td className="num">{money2(o.total)}</td><td className="num">{money2(o.received_value)}</td><td className={`num ${n(o.billed) > n(o.received_value) + 0.005 ? 'bad' : ''}`}>{money2(o.billed)}</td></tr>))}</tbody></table></div>)}
      {(edit || seed) && <PoEditor po={edit || seed} data={data} canAddVendor={s.is('owner', 'accounting')} onClose={() => { setEdit(null); if (seed) { sessionStorage.removeItem('ciq-po-seed'); setSp({}, { replace: true }) } }}
        onDone={(id) => { sessionStorage.removeItem('ciq-po-seed'); nav(`/purchasing/${id}`) }} />}
    </div>
  )
}

function PoEditor({ po, data, canAddVendor, onClose, onDone }) {
  const toast = useToast()
  const [vendors, setVendors] = useState(data.vendors)
  const [f, setF] = useState({ vendor_id: po.vendor_id || '', job_id: po.job_id || '', phase: po.phase || 'rough', needed_by: po.needed_by || '', deliver_to: po.deliver_to || '', notes: po.notes || '' })
  const [lines, setLines] = useState(po.lines?.length ? po.lines.map((l) => ({ description: l.description, unit: l.unit || 'ea', qty: l.qty === '' || l.qty == null ? '' : String(n(l.qty)), unit_cost: l.unit_cost ? String(n(l.unit_cost)) : '' })) : [blank()])
  const [busy, setBusy] = useState(false), [dirty, setDirty] = useState(false)
  const set = (k) => (e) => { setF((o) => ({ ...o, [k]: e.target.value })); setDirty(true) }
  const setLine = (i, k, v) => { setLines((all) => all.map((l, x) => (x === i ? { ...l, [k]: v } : l))); setDirty(true) }
  const pickVendor = async (e) => {
    if (e.target.value !== 'new') return set('vendor_id')(e)
    const name = await askText({ title: 'New vendor', label: 'Vendor name', confirmLabel: 'Add vendor', placeholder: 'Elliott Electric Supply' }); if (!name) return
    await act(toast, async () => { const [v] = await q(db('vendors').insert({ name }).select('id, name, active')); setVendors((all) => [...all, v].sort((a, b) => a.name.localeCompare(b.name))); setF((o) => ({ ...o, vendor_id: v.id })); setDirty(true) })
  }
  const total = lines.reduce((t, l) => t + n(l.qty) * n(l.unit_cost), 0), ok = f.vendor_id && lines.length > 0 && lines.every((l) => l.description.trim() && n(l.qty) > 0)
  const save = async () => {
    setBusy(true)
    let id = null
    const ok = await act(toast, async () => { id = await rpc('po_save', { p: { id: po.id, request_id: po.request_id, ...f, lines: lines.map((l) => ({ ...l, qty: n(l.qty), unit_cost: n(l.unit_cost) })) } }) }, po.id ? 'Saved' : 'Purchase order saved as a draft')
    setBusy(false); if (ok && id) onDone(id)
  }
  return (
    <Modal wide title={po.id ? `PO-${po.number}` : 'New purchase order'} onClose={onClose} dirty={dirty} footer={<button className="btn primary" disabled={busy || !ok} onClick={save}>{po.id ? 'Save changes' : 'Save as a draft'}</button>}>
      <div className="form">
        <Field label="Vendor"><select className="input" value={f.vendor_id} onChange={pickVendor}><option value="">Choose…</option>{vendors.filter((v) => v.active || v.id === f.vendor_id).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}{canAddVendor && <option value="new">+ New vendor…</option>}</select></Field>
        <Field label="For job" hint="blank = shop stock"><select className="input" value={f.job_id} onChange={set('job_id')}><option value="">No job (stock)</option>{data.jobs.filter((j) => !['closed', 'canceled'].includes(j.status) || j.id === f.job_id).map((j) => <option key={j.id} value={j.id}>J-{j.number} {j.name}</option>)}</select></Field>
        <Field label="Phase"><select className="input" value={f.job_id ? f.phase : 'other'} onChange={set('phase')} disabled={!f.job_id}>{Object.entries(PH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Needed by"><input className="input" type="date" value={f.needed_by} onChange={set('needed_by')} /></Field>
        <Field label="Deliver to" span2><input className="input" value={f.deliver_to} onChange={set('deliver_to')} placeholder="Jobsite, shop, will call" /></Field>
      </div>
      <div className="stack gap-s">
        <div className="small" style={{ fontWeight: 600 }}>What is being ordered</div>
        {lines.map((l, i) => (
          <div key={i} className="po-line">
            <input className="input" aria-label={`Line ${i + 1} description`} placeholder="Item" value={l.description} onChange={(e) => setLine(i, 'description', e.target.value)} />
            <input className="input num" aria-label={`Line ${i + 1} quantity`} inputMode="decimal" placeholder="Qty" value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} />
            <input className="input" aria-label={`Line ${i + 1} unit`} placeholder="ea" value={l.unit} onChange={(e) => setLine(i, 'unit', e.target.value)} />
            <input className="input num" aria-label={`Line ${i + 1} price each`} inputMode="decimal" placeholder="Price each" value={l.unit_cost} onChange={(e) => setLine(i, 'unit_cost', e.target.value)} />
            <span className="num po-amt">{money2(n(l.qty) * n(l.unit_cost))}</span>
            <button className="icon-btn" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => { setLines((all) => all.filter((_, x) => x !== i)); setDirty(true) }}>{Icon.trash}</button>
          </div>))}
        <div className="row between"><button className="btn small" onClick={() => setLines((all) => [...all, blank()])}>{Icon.plus}Add a line</button><strong>Total {money2(total)}</strong></div>
        <p className="small faint" style={{ margin: 0 }}>Prices can be left blank and filled in when the vendor quotes. A bill can only be made from an order for lines that have a price.</p>
      </div>
      <Field label="Notes to the vendor"><textarea className="input" rows={2} value={f.notes} onChange={set('notes')} /></Field>
    </Modal>
  )
}

export function PurchaseOrder() {
  const { id } = useParams(); const s = useSession(); const toast = useToast(); const nav = useNavigate()
  const [tick, setTick] = useState(0), [mode, setMode] = useState(null), [busy, setBusy] = useState(false)
  const { data: o, loading, error } = useLoad(() => rpc('po_get', { p_id: id }), [id, tick])
  const lists = useLoad(loadLists, [])
  if (loading && !o) return <Loading />
  if (error) return <Loading error={error} />
  const again = () => { setMode(null); setTick((t) => t + 1) }
  const run = async (fn, msg) => { setBusy(true); const ok = await act(toast, fn, msg); setBusy(false); if (ok) again() }
  const money = s.is('owner', 'accounting'), editable = ['draft', 'ordered'].includes(o.status) && !o.lines.some((l) => n(l.received_qty) > 0) && !o.bills.length
  const left = o.lines.reduce((t, l) => t + Math.max(0, n(l.qty) - n(l.received_qty)), 0), toBill = o.lines.reduce((t, l) => t + Math.max(0, n(l.received_qty) - n(l.billed_qty)) * n(l.unit_cost), 0)
  const cancel = async () => { if (await askConfirm({ title: `Cancel PO-${o.number}?`, message: 'Nothing has been received on it. It stays on the list as canceled.', confirmLabel: 'Cancel the order', danger: true })) run(() => rpc('po_set_status', { p_id: o.id, p_status: 'canceled' }), 'Canceled') }
  const pdf = async () => { setBusy(true); try { const { reportPdf } = await import('../lib/reportExport'); await reportPdf({ company: s.company?.name || '', title: `Purchase Order PO-${o.number}`, subtitle: [`To ${o.vendor}`, o.order_date ? fmtDate(o.order_date) : 'Draft'].join(' · '),
    basis: [o.job && `For ${o.job}`, o.needed_by && `Needed by ${fmtDate(o.needed_by)}`, o.deliver_to && `Deliver to ${o.deliver_to}`, o.notes].filter(Boolean).join(' · ') || 'Purchase order',
    columns: [{ label: 'Item', width: 3.6 }, { label: 'Qty', num: true, width: 0.7 }, { label: 'Unit', width: 0.6 }, { label: 'Price each', num: true }, { label: 'Amount', num: true }],
    rows: [...o.lines.map((l) => ({ kind: 'row', indent: 0, cells: [l.description, n(l.qty), l.unit, n(l.unit_cost) || '', n(l.amount) || ''] })), { kind: 'grand', cells: ['Total', '', '', '', n(o.total)] }] }); toast('Saved as a PDF to send to the vendor') } catch (e) { toast(`The PDF couldn’t be made: ${e.message}`, 'bad') } setBusy(false) }
  const over = n(o.billed) > n(o.received_value) + 0.005
  return (
    <div className="stack">
      <BackLink to="/purchasing">Purchasing</BackLink>
      <PageHead title={`PO-${o.number} · ${o.vendor}`} sub={[o.job || 'Shop stock', o.job && PH[o.phase], o.needed_by && `needed by ${fmtDate(o.needed_by)}`, o.deliver_to && `deliver to ${o.deliver_to}`].filter(Boolean).join(' · ')}>
        <Badge s={o.status} />
        <button className="btn small" disabled={busy} onClick={pdf}>{Icon.file}PDF</button>
        {editable && lists.data && <button className="btn small" onClick={() => setMode('edit')}>Edit</button>}
        {o.status === 'draft' && <button className="btn primary" disabled={busy} onClick={() => run(() => rpc('po_set_status', { p_id: o.id, p_status: 'ordered' }), 'Marked as ordered')}>Mark as ordered</button>}
        {['ordered', 'partial'].includes(o.status) && <button className="btn primary" disabled={busy} onClick={() => setMode('receive')}>Receive</button>}
        {money && toBill > 0.005 && !['draft', 'canceled'].includes(o.status) && <button className="btn" disabled={busy} onClick={() => setMode('bill')}>Enter the bill</button>}
      </PageHead>
      <div className="grid4">
        <div className="kpi"><div className="k">Ordered</div><div className="v">{money2(o.total)}</div><div className="s">{o.lines.length} line{o.lines.length === 1 ? '' : 's'}{o.order_date ? `, placed ${fmtDate(o.order_date)}` : ', not placed yet'}</div></div>
        <div className="kpi"><div className="k">Received</div><div className="v">{money2(o.received_value)}</div><div className="s">{left > 0 ? `${qty(left)} unit${left === 1 ? '' : 's'} still to come` : 'Everything is in'}</div></div>
        <div className={`kpi ${over ? 'alert' : ''}`}><div className="k">Billed</div><div className="v">{money2(o.billed)}</div><div className="s">{over ? 'More than has been received' : `${o.bills.length} bill${o.bills.length === 1 ? '' : 's'}`}</div></div>
        <div className="kpi"><div className="k">Received, not billed</div><div className="v">{money2(toBill)}</div><div className="s">At the order’s prices</div></div>
      </div>
      {over && <div className="callout warn">The vendor has billed {money2(n(o.billed) - n(o.received_value))} more than what has been received at the order’s prices. That can be tax and freight, a price change, or a bill for goods that haven’t arrived. Check before paying.</div>}
      <div className="card stack gap-s"><h2>Lines</h2>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Item</th><th className="num">Ordered</th><th className="num">Received</th><th className="num">Billed</th><th className="num">Price each</th><th className="num">Amount</th></tr></thead>
          <tbody>{o.lines.map((l) => <tr key={l.id}><td>{l.description}</td><td className="num">{qty(l.qty)} {l.unit}</td><td className={`num ${n(l.received_qty) < n(l.qty) && o.status !== 'draft' ? 'warn-t' : ''}`}>{qty(l.received_qty)}</td><td className="num">{qty(l.billed_qty)}</td><td className="num">{n(l.unit_cost) ? money2(l.unit_cost) : <span className="muted">No price</span>}</td><td className="num">{money2(l.amount)}</td></tr>)}</tbody>
          <tfoot><tr><td colSpan="5">Total</td><td className="num">{money2(o.total)}</td></tr></tfoot></table></div>
        {o.notes && <p className="small muted" style={{ margin: 0 }}>Notes to the vendor: {o.notes}</p>}
      </div>
      <div className="grid2">
        <div className="card stack gap-s"><h2>Deliveries</h2>
          {!o.receipts.length ? <p className="muted" style={{ margin: 0 }}>Nothing received yet.</p> : <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Date</th><th>Item</th><th className="num">Qty</th><th>By</th><th /></tr></thead>
            <tbody>{o.receipts.map((r) => <tr key={r.id}><td>{fmtDate(r.received_on)}</td><td>{r.line}{r.note && <div className="small muted">{r.note}</div>}</td><td className="num">{qty(r.qty)}</td><td>{r.by}</td>
              <td className="acts">{['ordered', 'partial', 'received'].includes(o.status) && <button className="btn small ghost" disabled={busy} onClick={() => run(() => rpc('po_receipt_undo', { p_receipt: r.id }), 'Taken back')}>Undo</button>}</td></tr>)}</tbody></table></div>}
        </div>
        <div className="card stack gap-s"><h2>Bills</h2>
          {!o.bills.length ? <p className="muted" style={{ margin: 0 }}>No bill entered against this order yet.</p> : <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Date</th><th>Their number</th><th>Status</th><th className="num">Total</th></tr></thead>
            <tbody>{o.bills.map((b) => <tr key={b.id}><td>{fmtDate(b.bill_date)}</td><td>{b.number || <span className="muted">—</span>}</td><td>{b.status === 'paid' ? 'Paid' : 'Open'}</td><td className="num">{money2(b.total)}</td></tr>)}</tbody></table></div>}
          {money && <p className="small muted" style={{ margin: 0 }}>Bills are paid and voided under <Link to="/financials?tab=bills">Financials, Bills and receipts</Link>. Voiding one gives its quantities back to this order.</p>}
        </div>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {['ordered', 'partial', 'received'].includes(o.status) && <button className="btn small" disabled={busy} onClick={() => run(() => rpc('po_set_status', { p_id: o.id, p_status: 'closed' }), 'Closed')}>{left > 0 ? 'Close it short' : 'Close'}</button>}
        {o.status === 'closed' && <button className="btn small" disabled={busy} onClick={() => run(() => rpc('po_set_status', { p_id: o.id, p_status: 'open' }), 'Opened again')}>Open it again</button>}
        {o.status === 'ordered' && editable && <button className="btn small" disabled={busy} onClick={() => run(() => rpc('po_set_status', { p_id: o.id, p_status: 'draft' }), 'Back to a draft')}>Back to a draft</button>}
        {editable && <button className="btn small ghost" disabled={busy} onClick={cancel}>Cancel the order</button>}
        <span className="small faint">Written by {o.created_name || 'the office'} on {fmtDate(o.created_at)}.</span>
      </div>
      {mode === 'edit' && lists.data && <PoEditor po={o} data={lists.data} canAddVendor={s.is('owner', 'accounting')} onClose={() => setMode(null)} onDone={again} />}
      {mode === 'receive' && <Receive o={o} onClose={() => setMode(null)} onDone={again} />}
      {mode === 'bill' && <BillIt o={o} toBill={toBill} onClose={() => setMode(null)} onDone={() => { again(); nav(`/purchasing/${o.id}`) }} />}
    </div>
  )
}

function Receive({ o, onClose, onDone }) {
  const toast = useToast(); const open = o.lines.filter((l) => n(l.received_qty) < n(l.qty))
  const [got, setGot] = useState(Object.fromEntries(open.map((l) => [l.id, qty(n(l.qty) - n(l.received_qty))]))), [on, setOn] = useState(todayISO()), [note, setNote] = useState(''), [busy, setBusy] = useState(false)
  const save = async () => { setBusy(true); const ok = await act(toast, () => rpc('po_receive', { p_id: o.id, p_lines: open.map((l) => ({ line_id: l.id, qty: n(got[l.id]) })), p_on: on, p_note: note }), 'Received'); setBusy(false); if (ok) onDone() }
  return (
    <Modal title={`Receive PO-${o.number}`} onClose={onClose} dirty footer={<button className="btn primary" disabled={busy || !open.some((l) => n(got[l.id]) > 0)} onClick={save}>Record what came in</button>}>
      <p className="small muted" style={{ margin: 0 }}>Each line starts at what is still to come. Change any that came in short, or set to 0 what didn’t come.</p>
      <div className="stack gap-s">{open.map((l) => (
        <label key={l.id} className="po-recv"><span>{l.description}<span className="small muted"> · {qty(n(l.qty) - n(l.received_qty))} {l.unit} to come</span></span>
          <input className="input num" inputMode="decimal" aria-label={`Received: ${l.description}`} value={got[l.id]} onChange={(e) => setGot((g) => ({ ...g, [l.id]: e.target.value }))} /></label>))}</div>
      <div className="form"><Field label="Date received"><input className="input" type="date" value={on} onChange={(e) => setOn(e.target.value)} /></Field><Field label="Note" hint="optional"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Packing slip, who signed" /></Field></div>
    </Modal>
  )
}

function BillIt({ o, toBill, onClose, onDone }) {
  const toast = useToast(); const [f, setF] = useState({ number: '', bill_date: todayISO(), due_date: '', extra: '' }), [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }))
  const save = async () => { setBusy(true); const ok = await act(toast, () => rpc('po_bill', { p_id: o.id, p: f }), 'Bill entered. Pay it under Financials, Bills and receipts.'); setBusy(false); if (ok) onDone() }
  return (
    <Modal title={`Enter the bill for PO-${o.number}`} onClose={onClose} dirty footer={<button className="btn primary" disabled={busy || !f.bill_date} onClick={save}>Enter the bill for {money2(toBill + n(f.extra))}</button>}>
      <p className="small muted" style={{ margin: 0 }}>The bill is for what has been received and not billed yet, at the order’s prices: {money2(toBill)}. It goes on {o.job || 'overhead'} and shows under Bills and receipts, where it can be changed if the vendor’s figures differ.</p>
      <div className="form">
        <Field label="Their invoice number" hint="optional"><input className="input" value={f.number} onChange={set('number')} /></Field>
        <Field label="Date on the bill"><input className="input" type="date" value={f.bill_date} onChange={set('bill_date')} /></Field>
        <Field label="Due" hint="blank = the vendor’s days to pay"><input className="input" type="date" value={f.due_date} onChange={set('due_date')} /></Field>
        <Field label="Tax and freight" hint="added as its own line"><input className="input num" inputMode="decimal" placeholder="0.00" value={f.extra} onChange={set('extra')} /></Field>
      </div>
    </Modal>
  )
}

// Start an order from somewhere else (a job's material sheet, a request from the field): the lines ride along.
export function startPo(nav, seed) { sessionStorage.setItem('ciq-po-seed', JSON.stringify(seed)); nav('/purchasing?new=1') }
