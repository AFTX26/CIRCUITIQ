// The books (migration 0029). This system is the book of record, on the accrual method: a bill is a cost on its own
// date, whenever it is paid. Bills and receipts are uploaded, split across accounts and jobs, and paid from a bank
// account or card; a line given to a job shows in that job's costs. Vendors and the chart of accounts are kept here.
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act, uploadFile, openFile } from '../lib/db'
import { supabase } from '../lib/supabase'
import { FinOverview } from './FinOverview'
import { CashFlow } from './CashFlow'
import { YearEnd, TAX_CLASS } from './YearEnd'
import { Crud, Filters, Loading, PageHead, Tabs, cell, matches } from '../components/forms'
import { Empty, Field, Icon, Modal, Pill, askConfirm, askText, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { fmtDate, money2, todayISO } from '../lib/format'
import { Bank } from './Bank'
import { BalanceSheet, Reports } from './Reports'

const TYPES = { bank: 'Bank account', credit_card: 'Credit card', asset: 'Other asset', liability: 'Liability', equity: 'Equity', income: 'Income', cogs: 'Job cost', expense: 'Overhead expense' }
const PH = { other: 'No phase', rough: 'Rough-in', trim: 'Trim', service: 'Service' }
const sum = (l, k = 'total') => l.reduce((n, x) => n + Number(x[k] || 0), 0)
const blank = () => ({ account_id: '', job_id: '', phase: 'other', description: '', amount: '' })

export function Financials() {
  const s = useSession(); const [sp, setSp] = useSearchParams(); const tab = sp.get('tab') || 'overview'
  const [tick, setTick] = useState(0); const { data, loading, error } = useLoad(() => rpc('fin_bills'), [tick])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const reload = () => setTick((t) => t + 1), can = data.can_write
  const cost = data.accounts.filter((a) => a.active && ['cogs', 'expense', 'asset'].includes(a.type) && !['ar', 'clearing', 'suspense'].includes(a.sys)), pay = data.accounts.filter((a) => a.active && ['bank', 'credit_card'].includes(a.type))
  return (
    <div className="stack">
      <PageHead title="Financial Command Center" sub="The company’s books, on the accrual method: a bill counts as a cost on the date on it, whenever it is paid." />
      <Tabs tabs={[['overview', 'Overview'], ['bills', 'Bills and receipts'], ['bank', 'Bank and cards'], ['reports', 'Profit and loss'], ['balance', 'Balance sheet'], ['cash', 'Cash flow'], ['yearend', 'Year end'], ['vendors', 'Vendors'], ['accounts', 'Chart of accounts']]} value={tab} onChange={(t) => setSp(t === 'overview' ? {} : { tab: t })} />
      {tab === 'overview' && <FinOverview />}
      {tab === 'reports' && <Reports />}
      {tab === 'balance' && <BalanceSheet />}
      {tab === 'cash' && <CashFlow />}
      {tab === 'bills' && <Bills data={data} can={can} cost={cost} pay={pay} reload={reload} company={s.company.id} />}
      {tab === 'bank' && <Bank />}
      {tab === 'vendors' && <Crud title="Vendors" table="vendors" order="name" asc noun="vendor" canWrite={can} canDelete={false} onChange={reload} empty="Add the supply houses, rental yards and anyone else you get bills from."
        fields={[{ key: 'name', label: 'Vendor', required: true, span2: true }, { key: 'contact', label: 'Contact' }, { key: 'phone', label: 'Phone', type: 'tel' }, { key: 'email', label: 'Email', type: 'email' }, { key: 'terms_days', label: 'Days to pay', type: 'number', default: 30, hint: 'sets a bill’s due date' },
          { key: 'default_account_id', label: 'Usually charged to', type: 'select', options: cost.map((a) => [a.id, `${a.code} ${a.name}`]) }, { key: 'address', label: 'Address', span2: true },
          { key: 'is_1099', label: 'Gets a 1099 (paid for labor, services or rent, not for goods)', type: 'checkbox', span2: true }, { key: 'tax_class', label: 'Tax class, from the W-9', type: 'select', none: 'Not known', options: TAX_CLASS, hint: 'a corporation generally gets no 1099' }, { key: 'w9_on_file', label: 'W-9 on file', type: 'checkbox' },
          { key: 'notes', label: 'Notes', type: 'textarea' }, { key: 'active', label: 'In use', type: 'checkbox', default: true }]}
        columns={[{ key: 'name', label: 'Vendor' }, { key: 'contact', label: 'Contact' }, { key: 'phone', label: 'Phone' }, { label: 'Days to pay', num: true, render: (r) => r.terms_days }, { label: 'Open bills', num: true, render: (r) => { const o = data.bills.filter((b) => b.vendor_id === r.id && b.status === 'open'); return o.length ? money2(sum(o)) : '' } }, { label: '1099', render: (r) => (r.is_1099 ? (r.w9_on_file ? 'Yes' : 'Yes, W-9 missing') : '') }, { label: 'In use', render: cell.yes('active') }]} />}
      {tab === 'yearend' && <YearEnd />}
      {tab === 'accounts' && <Crud title="Chart of accounts" table="fin_accounts" order="code" asc noun="account" canWrite={can} canDelete={false} onChange={reload}
        fields={[{ key: 'code', label: 'Number', required: true, placeholder: '6350' }, { key: 'type', label: 'Type', type: 'select', required: true, options: TYPES, default: 'expense' }, { key: 'name', label: 'Name', required: true, span2: true }, { key: 'active', label: 'In use', type: 'checkbox', default: true }]}
        columns={[{ key: 'code', label: 'Number' }, { key: 'name', label: 'Account' }, { label: 'Type', render: (r) => TYPES[r.type] }, { label: '', render: (r) => (r.sys ? <span className="small muted">the system posts here</span> : '') }, { label: 'In use', render: cell.yes('active') }]}>
        <p className="small muted" style={{ margin: 0 }}>A standard contractor’s chart to start from. Job costs are what a job uses up (materials, crews, permits); overhead is what the company spends either way. Retire an account by unticking In use; accounts are not deleted, so history stays whole.</p></Crud>}
    </div>
  )
}

function Bills({ data, can, cost, pay, reload, company }) {
  const [show, setShow] = useState('open'); const [text, setText] = useState(''); const [edit, setEdit] = useState(null)
  const today = todayISO(), open = data.bills.filter((b) => b.status === 'open'), late = open.filter((b) => b.due_date && b.due_date < today)
  const month = today.slice(0, 7), thisMonth = data.bills.filter((b) => b.status !== 'void' && b.bill_date.startsWith(month))
  const job = Object.fromEntries(data.jobs.map((j) => [j.id, j]))
  const rows = data.bills.filter((b) => (show === 'all' ? true : show === 'open' ? b.status === 'open' : b.status === show) && matches(text, b.vendor, b.number, ...b.lines.map((l) => job[l.job_id]?.name)))
  return (
    <>
      <div className="grid4">
        <div className="kpi"><div className="k">Open bills</div><div className="v">{money2(sum(open) - sum(open, 'paid_amount'))}</div><div className="s">{open.length} to pay</div></div>
        <div className={`kpi ${late.length ? 'alert' : ''}`}><div className="k">Past due</div><div className="v">{money2(sum(late) - sum(late, 'paid_amount'))}</div><div className="s">{late.length ? `${late.length} bill${late.length > 1 ? 's' : ''}` : 'nothing late'}</div></div>
        <div className="kpi"><div className="k">Costs this month</div><div className="v">{money2(sum(thisMonth))}</div><div className="s">bills and receipts dated this month</div></div>
        <div className="kpi"><div className="k">Charged to jobs this month</div><div className="v">{money2(sum(thisMonth.flatMap((b) => b.lines.filter((l) => l.job_id)), 'amount'))}</div></div>
      </div>
      <Filters search={text} onSearch={setText} placeholder="Search by vendor, bill number or job" count={`${rows.length} shown`}>
        <select className="input" aria-label="Status" value={show} onChange={(e) => setShow(e.target.value)}><option value="open">To pay</option><option value="paid">Paid</option><option value="void">Void</option><option value="all">All</option></select>
        {can && <><button className="btn primary" onClick={() => setEdit({ kind: 'bill' })}>{Icon.plus}Add a bill</button><button className="btn" onClick={() => setEdit({ kind: 'receipt' })}>{Icon.receipt}Add a receipt</button></>}
      </Filters>
      {!data.bills.length ? <Empty title="No bills yet">Add a bill when it comes in (it is paid later), or a receipt for something already paid for. Attach the PDF or a photo, and give each line to an account and, where it belongs to one, a job.</Empty>
        : !rows.length ? <Empty title="Nothing matches">Change the search or the status above.</Empty> : (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>Date</th><th>Vendor</th><th>Number</th><th>Charged to</th><th>Status</th><th className="num">Total</th></tr></thead>
            <tbody>{rows.map((b) => { const jobs = [...new Set(b.lines.map((l) => l.job_id).filter(Boolean))]; return (
              <tr key={b.id} className="click" onClick={() => setEdit(b)}>
                <td>{fmtDate(b.bill_date)}</td><td><strong>{b.vendor}</strong>{b.kind === 'receipt' && <span className="small muted"> · receipt</span>}{b.file_path && <span className="small muted"> · file</span>}</td><td>{b.number}</td>
                <td>{jobs.length ? jobs.map((id) => `J-${job[id]?.number} ${job[id]?.name}`).join('; ') : <span className="muted">Overhead</span>}</td>
                <td>{b.status === 'paid' ? <Pill color="#16803C">Paid {fmtDate(b.paid_on)}</Pill> : b.status === 'void' ? <Pill>Void</Pill> : Number(b.paid_amount) > 0 ? <Pill color={b.due_date < today ? '#B42318' : '#B45309'}>Part paid · {money2(b.total - b.paid_amount)} left · due {fmtDate(b.due_date)}</Pill> : b.due_date < today ? <Pill color="#B42318">Due {fmtDate(b.due_date)}</Pill> : <Pill color="#B45309">Due {fmtDate(b.due_date)}</Pill>}</td>
                <td className="num">{money2(b.total)}</td></tr>) })}</tbody>
          </table></div>)}
      {edit && <BillModal bill={edit} data={data} can={can} cost={cost} pay={pay} company={company} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload() }} onVendor={reload} />}
    </>
  )
}

function BillModal({ bill, data, can, cost, pay, company, onClose, onDone }) {
  const toast = useToast(); const isNew = !bill.id, locked = !can || bill.status === 'void'
  const [vendors, setVendors] = useState(data.vendors)
  const [f, setF] = useState({ vendor_id: bill.vendor_id || '', number: bill.number || '', bill_date: bill.bill_date || todayISO(), due_date: bill.due_date || '', paid_account_id: bill.paid_account_id || pay[0]?.id || '', notes: bill.notes || '', file_path: bill.file_path || '', file_name: bill.file_name || '' })
  const [lines, setLines] = useState(bill.lines?.length ? bill.lines.map((l) => ({ ...l, job_id: l.job_id || '', amount: String(Number(l.amount)) })) : [blank()])
  const [busy, setBusy] = useState(false), [paying, setPaying] = useState(null), [dirty, setDirty] = useState(false)
  const parts = useLoad(() => (bill.id ? q(db('bill_payments').select('id, paid_on, amount, account_id, reference').eq('bill_id', bill.id).order('paid_on')) : []), [bill.id]); const left = Number(bill.total || 0) - (bill.status === 'open' ? Number(bill.paid_amount || 0) : 0)
  const set = (k) => (e) => { setF((o) => ({ ...o, [k]: e.target.value })); setDirty(true) }
  const setLine = (i, k, v) => { setLines((all) => all.map((l, n) => (n === i ? { ...l, [k]: v } : l))); setDirty(true) }
  const pickVendor = async (e) => {
    if (e.target.value !== 'new') { const v = vendors.find((x) => x.id === e.target.value); setF((o) => ({ ...o, vendor_id: e.target.value })); setDirty(true)
      if (v?.default_account_id) setLines((all) => all.map((l) => (l.account_id ? l : { ...l, account_id: v.default_account_id }))); return }
    const name = await askText({ title: 'New vendor', label: 'Vendor name', confirmLabel: 'Add vendor', placeholder: 'Elliott Electric Supply' }); if (!name) return
    await act(toast, async () => { const [v] = await q(db('vendors').insert({ name }).select('*')); setVendors((all) => [...all, v].sort((a, b) => a.name.localeCompare(b.name))); setF((o) => ({ ...o, vendor_id: v.id })); setDirty(true) })
  }
  const attach = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return
    setBusy(true); await act(toast, async () => { const up = await uploadFile(`${company}/bills/${f.bill_date.slice(0, 4)}`, file); setF((o) => ({ ...o, file_path: up.path, file_name: up.name })); setDirty(true) }, 'Attached'); setBusy(false)
  }
  // Read the bill with the assistant: it fills in what is printed; the person checks it and saves. Nothing is saved by the reading.
  const [seen, setSeen] = useState(null)
  const readIt = async (e) => {
    const file = e.target.files?.[0]; e.target.value = ''; if (!file) return
    if (file.size > 4.5 * 1024 * 1024) { toast('That file is over 4.5 MB. Take a photo of the page instead, or enter it by hand.', 'bad'); return }
    setBusy(true); setSeen(null)
    try {
      const b64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(new Error('The file couldn’t be opened.')); r.readAsDataURL(file) })
      const { data: out, error } = await supabase.functions.invoke('ai-read-bill', { body: { data: b64, type: file.type } })
      if (error) { let msg = ''; try { msg = (await error.context?.json?.())?.error || '' } catch { /* no body */ } throw new Error(msg || 'The file couldn’t be read just now. Enter it by hand.') }
      if (out?.error) throw new Error(out.error)
      const r = out.read || {}, day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '')
      const vendor = vendors.find((v) => v.id === r.vendor_id) || vendors.find((v) => r.vendor && v.name.toLowerCase() === String(r.vendor).toLowerCase())
      const got = (Array.isArray(r.lines) ? r.lines : []).filter((l) => Number(l.amount)).map((l) => { const acct = cost.find((a) => a.code === String(l.account_code || '')), job = data.jobs.find((j) => j.number === Number(l.job_number)); return { ...blank(), account_id: acct?.id || vendor?.default_account_id || '', job_id: job?.id || '', description: String(l.description || '').slice(0, 200), amount: String(Number(l.amount)) } })
      setF((o) => ({ ...o, vendor_id: vendor?.id || o.vendor_id, number: r.number ? String(r.number).slice(0, 60) : o.number, bill_date: day(r.bill_date) || o.bill_date, due_date: day(r.due_date) || o.due_date }))
      if (got.length) setLines(got); else if (Number(r.total)) setLines([{ ...blank(), account_id: vendor?.default_account_id || '', amount: String(Number(r.total)) }])
      const sumLines = got.reduce((n, l) => n + Number(l.amount), 0)
      setSeen({ vendor: r.vendor, matched: !!vendor, total: Number(r.total) || null, off: Number(r.total) && got.length && Math.abs(sumLines - Number(r.total)) > 0.01 ? sumLines : null, notes: r.notes, noAcct: got.some((l) => !l.account_id) })
      setDirty(true)
      const up = await uploadFile(`${company}/bills/${(day(r.bill_date) || f.bill_date).slice(0, 4)}`, file); setF((o) => ({ ...o, file_path: up.path, file_name: up.name }))
    } catch (err) { toast(err.message, 'bad') }
    setBusy(false)
  }
  const total = lines.reduce((n, l) => n + (Number(l.amount) || 0), 0)
  const ok = f.vendor_id && f.bill_date && lines.length > 0 && lines.every((l) => l.account_id && Number(l.amount)) && (bill.kind !== 'receipt' || f.paid_account_id)
  const save = async () => {
    setBusy(true)
    const good = await act(toast, () => rpc('bill_save', { p: { id: bill.id, kind: bill.kind, ...f, due_date: f.due_date || null, lines: lines.map((l) => ({ ...l, amount: Number(l.amount) })) } }), isNew ? (bill.kind === 'receipt' ? 'Receipt saved' : 'Bill saved') : 'Saved')
    setBusy(false); if (good) onDone()
  }
  const run = async (fn, msg) => { setBusy(true); const good = await act(toast, fn, msg); setBusy(false); if (good) onDone() }
  const title = isNew ? (bill.kind === 'receipt' ? 'Add a receipt' : 'Add a bill') : `${bill.kind === 'receipt' ? 'Receipt' : 'Bill'}: ${bill.vendor}`
  return (
    <Modal wide title={title} onClose={onClose} dirty={dirty} footer={locked ? null : <button className="btn primary" disabled={busy || !ok} onClick={save}>{isNew ? 'Save' : 'Save changes'}</button>}>
      {bill.status === 'void' && <div className="callout">This bill is void. It counts for nothing and its job costs were taken off.</div>}
      {bill.status === 'paid' && bill.kind === 'bill' && <div className="callout good">Paid {fmtDate(bill.paid_on)} from {data.accounts.find((a) => a.id === bill.paid_account_id)?.name}{bill.paid_reference ? ` · ${bill.paid_reference}` : ''}.</div>}
      <div className="form">
        <Field label="Vendor"><select className="input" value={f.vendor_id} onChange={pickVendor} disabled={locked}><option value="">Choose…</option>{vendors.filter((v) => v.active || v.id === f.vendor_id).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}{can && <option value="new">+ New vendor…</option>}</select></Field>
        <Field label={bill.kind === 'receipt' ? 'Receipt number' : 'Their invoice number'} hint="optional"><input className="input" value={f.number} onChange={set('number')} disabled={locked} /></Field>
        <Field label={bill.kind === 'receipt' ? 'Date bought' : 'Date on the bill'} hint="the cost counts on this date"><input className="input" type="date" value={f.bill_date} onChange={set('bill_date')} disabled={locked} /></Field>
        {bill.kind === 'receipt' ? <Field label="Paid with"><select className="input" value={f.paid_account_id} onChange={set('paid_account_id')} disabled={locked}>{pay.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
          : <Field label="Due" hint="blank = the vendor’s days to pay"><input className="input" type="date" value={f.due_date} onChange={set('due_date')} disabled={locked} /></Field>}
      </div>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        {f.file_path ? <button className="btn small" onClick={() => act(toast, () => openFile(f.file_path))}>{Icon.file}{f.file_name || 'Open the file'}</button> : <span className="small muted">No file attached.</span>}
        {!locked && <label className="btn small">{Icon.camera}{busy ? 'Working…' : f.file_path ? 'Replace the file' : 'Attach the PDF or a photo'}<input type="file" accept="application/pdf,image/*" hidden onChange={attach} disabled={busy} /></label>}
        {!locked && isNew && <label className="btn small primary">{Icon.spark}{busy ? 'Reading…' : 'Read it for me'}<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" hidden onChange={readIt} disabled={busy} aria-label="Read a bill or receipt for me" /></label>}
      </div>
      {seen && <div className="callout" role="status"><strong>Filled in from the file. Check every figure before you save.</strong>
        <ul className="small" style={{ margin: '4px 0 0', paddingLeft: 18 }}>
          {seen.vendor && !seen.matched && <li>The vendor on it is “{seen.vendor}”, which isn’t in your vendor list. Choose the vendor, or add it with “+ New vendor”.</li>}
          {seen.total != null && <li>Total printed on it: {money2(seen.total)}.{seen.off != null && ` The lines add up to ${money2(seen.off)}, so one of them needs fixing.`}</li>}
          {seen.noAcct && <li>At least one line has no account yet.</li>}
          {seen.notes && <li>{seen.notes}</li>}
        </ul></div>}
      <div className="stack gap-s">
        <div className="small" style={{ fontWeight: 600 }}>What it was for</div>
        {lines.map((l, i) => (
          <div key={i} className="bill-line">
            <select className="input" aria-label={`Line ${i + 1} account`} value={l.account_id} onChange={(e) => setLine(i, 'account_id', e.target.value)} disabled={locked}><option value="">Account…</option>
              {['cogs', 'expense', 'asset'].map((t) => <optgroup key={t} label={TYPES[t]}>{cost.filter((a) => a.type === t).map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</optgroup>)}</select>
            <select className="input" aria-label={`Line ${i + 1} job`} value={l.job_id} onChange={(e) => setLine(i, 'job_id', e.target.value)} disabled={locked}><option value="">No job (overhead)</option>{data.jobs.filter((j) => !['closed', 'canceled'].includes(j.status) || j.id === l.job_id).map((j) => <option key={j.id} value={j.id}>J-{j.number} {j.name}</option>)}</select>
            <select className="input" aria-label={`Line ${i + 1} phase`} value={l.job_id ? l.phase : 'other'} onChange={(e) => setLine(i, 'phase', e.target.value)} disabled={locked || !l.job_id}>{Object.entries(PH).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <input className="input" aria-label={`Line ${i + 1} description`} placeholder="Description" value={l.description} onChange={(e) => setLine(i, 'description', e.target.value)} disabled={locked} />
            <input className="input num" aria-label={`Line ${i + 1} amount`} inputMode="decimal" placeholder="0.00" value={l.amount} onChange={(e) => setLine(i, 'amount', e.target.value)} disabled={locked} />
            {!locked && <button className="icon-btn" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => { setLines((all) => all.filter((_, n) => n !== i)); setDirty(true) }}>{Icon.trash}</button>}
          </div>))}
        <div className="row between">{!locked ? <button className="btn small" onClick={() => setLines((all) => [...all, { ...blank(), account_id: all[all.length - 1]?.account_id || '', job_id: all[all.length - 1]?.job_id || '', phase: all[all.length - 1]?.phase || 'other' }])}>{Icon.plus}Add a line</button> : <span />}<strong>Total {money2(total)}</strong></div>
      </div>
      <Field label="Notes"><textarea className="input" rows={2} value={f.notes} onChange={set('notes')} disabled={locked} /></Field>
      {!isNew && (parts.data || []).length > 0 && <div className="stack gap-s"><strong className="small">Part payments · {money2(bill.status === 'paid' ? (parts.data || []).reduce((n, x) => n + Number(x.amount), 0) : bill.paid_amount)} paid{bill.status === 'open' ? `, ${money2(left)} left` : ' before it was paid off'}</strong>
        <ul className="rows">{parts.data.map((x) => <li key={x.id}><span className="row between" style={{ padding: '4px 0', gap: 8 }}><span>{fmtDate(x.paid_on)} · {money2(x.amount)} · {pay.find((a) => a.id === x.account_id)?.name || 'account'}{x.reference ? ` · ${x.reference}` : ''}</span>
          {can && bill.status === 'open' && <button className="link-btn" disabled={busy} onClick={() => run(() => rpc('bill_part_undo', { p_payment: x.id }), 'Part payment taken back')}>Take back</button>}</span></li>)}</ul></div>}
      {can && !isNew && bill.status !== 'void' && <div className="row" style={{ flexWrap: 'wrap', gap: 8, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
        {bill.status === 'open' && !paying && <button className="btn good" disabled={busy || dirty} title={dirty ? 'Save your changes first' : ''} onClick={() => setPaying({ on: todayISO(), account: pay[0]?.id || '', ref: '', amount: String(left) })}>{Number(bill.paid_amount) > 0 ? `Pay the ${money2(left)} left, or part of it` : 'Mark paid, or pay part'}</button>}
        {paying && <><input className="input" style={{ width: 150 }} type="date" aria-label="Paid on" value={paying.on} onChange={(e) => setPaying({ ...paying, on: e.target.value })} />
          <select className="input" style={{ width: 190 }} aria-label="Paid from" value={paying.account} onChange={(e) => setPaying({ ...paying, account: e.target.value })}>{pay.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          <input className="input" style={{ width: 150 }} aria-label="Check or reference" placeholder="Check no." value={paying.ref} onChange={(e) => setPaying({ ...paying, ref: e.target.value })} />
          <input className="input num" style={{ width: 120 }} inputMode="decimal" aria-label="Amount paid" value={paying.amount} onChange={(e) => setPaying({ ...paying, amount: e.target.value })} />
          <button className="btn good" disabled={busy || !paying.on || !paying.account || !(Number(paying.amount) > 0) || Math.round(Number(paying.amount) * 100) > Math.round(left * 100)} onClick={() => (Math.round(Number(paying.amount) * 100) < Math.round(left * 100)
            ? run(() => rpc('bill_pay_part', { p_id: bill.id, p_on: paying.on, p_amount: Number(paying.amount), p_account: paying.account, p_reference: paying.ref }), `Part payment recorded. ${money2(left - Number(paying.amount))} is left on the bill.`)
            : run(() => rpc('bill_pay', { p_id: bill.id, p_on: paying.on, p_account: paying.account, p_reference: paying.ref }), 'Bill paid'))}>{Math.round(Number(paying.amount) * 100) < Math.round(left * 100) ? 'Record the part payment' : 'Record the payment'}</button></>}
        {bill.status === 'paid' && bill.kind === 'bill' && <button className="btn" disabled={busy} onClick={() => run(() => rpc('bill_undo', { p_id: bill.id, p_void: false }), 'Back to open')}>Undo the payment</button>}
        <button className="btn ghost" disabled={busy} onClick={async () => { if (await askConfirm({ title: 'Void this?', message: 'It will count for nothing and its costs come off the jobs. Use this for something entered by mistake.', confirmLabel: 'Void', danger: true })) run(() => rpc('bill_undo', { p_id: bill.id, p_void: true }), 'Voided') }}>Void</button>
        {bill.lines?.some((l) => l.job_id) && <Link className="small" to={`/jobs/${bill.lines.find((l) => l.job_id).job_id}?tab=costs`}>See it on the job’s costs</Link>}
      </div>}
    </Modal>
  )
}
