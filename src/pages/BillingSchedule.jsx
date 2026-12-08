// Billing schedules. On a job: the payments that add up to the contract, when each comes due, and one click to a
// draft invoice. Across the company: what every open job has left to bill and what has come due and isn't invoiced.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { FormModal, Loading } from '../components/forms'
import { Empty, Icon, askConfirm, useToast } from '../components/ui'
import { JOB_STATUS } from '../lib/constants'
import { fmtDate, money, money2, todayISO } from '../lib/format'

export const BILL_WHEN = { now: 'At signing', rough: 'When rough-in is complete', trim: 'When trim-out is complete', date: 'On a date', manual: 'When the office says so' }
const STATE = { planned: ['Not due yet', 'muted'], ready: ['Ready to bill', 'warn'], draft: ['Draft invoice', 'info'], sent: ['Invoiced', 'info'], paid: ['Paid', 'good'] }
const TEMPLATES = [['rough_trim', '50% rough-in, 50% trim-out'], ['rough_trim_final', '50% rough-in, 40% trim-out, 10% final'], ['deposit', '10% deposit, 40% rough-in, 40% trim-out, 10% final']]
const n = (v) => Number(v) || 0
const plus = (iso, d) => { const x = new Date(`${iso}T12:00:00`); x.setDate(x.getDate() + d); return x.toLocaleDateString('en-CA') }

const FIELDS = [
  { key: 'description', label: 'What the payment is for', required: true, span2: true, placeholder: 'Rough-in complete' },
  { key: 'basis', label: 'Figured as', type: 'select', required: true, default: 'pct', options: { pct: 'A share of the contract (%)', amount: 'A fixed amount ($)' } },
  { key: 'value', label: 'Percent or amount', type: 'number', required: true, min: 0.01 },
  { key: 'bill_when', label: 'Comes due', type: 'select', required: true, default: 'manual', options: BILL_WHEN },
  { key: 'due_on', label: 'Date', type: 'date', hint: 'Needed for “On a date”. For the others, when you expect it, if you know.' },
  { key: 'position', label: 'Order', type: 'number', default: 1 },
]
const toRow = (v) => {
  if (v.basis === 'pct' && v.value > 100) throw new Error('A share can’t be more than 100%.')
  if (v.bill_when === 'date' && !v.due_on) throw new Error('Pick the date this payment comes due.')
  return { description: v.description, pct: v.basis === 'pct' ? v.value : null, amount: v.basis === 'amount' ? v.value : null, bill_when: v.bill_when, due_on: v.due_on, position: Math.round(v.position) }
}

export function JobBillingSchedule({ j, onChange }) {
  const toast = useToast(); const [tick, setTick] = useState(0); const [edit, setEdit] = useState(null)
  const { data: d, loading, error } = useLoad(() => rpc('billing_schedule', { p_job: j.id }), [j.id, tick])
  if (loading || error) return <Loading error={error} />
  const bump = () => { setTick((t) => t + 1); onChange?.() }
  const run = (fn, ok) => act(toast, fn, ok).then((r) => r && bump())
  const rows = d.milestones
  const bill = async (m) => {
    if (!m.ready && !(await askConfirm({ title: 'Bill this now?', message: `“${m.description}” hasn’t come due yet (${BILL_WHEN[m.bill_when].toLowerCase()}). You can still make the invoice.`, confirmLabel: 'Make the invoice' }))) return
    run(() => rpc('billing_milestone_bill', { p_id: m.id, p_due: plus(todayISO(), 10) }), 'Draft invoice made. Send it from Billing.')
  }
  const del = async (m) => { if (await askConfirm({ title: 'Remove this payment?', message: m.description, confirmLabel: 'Remove', danger: true })) run(() => q(db('billing_milestones').delete().eq('id', m.id)), 'Removed') }
  const Fig = ({ k, v, s, tone }) => <div className="kpi"><div className="k">{k}</div><div className={`v ${tone || ''}`}>{v}</div><div className="s">{s}</div></div>
  const off = n(d.unscheduled)
  return (
    <div className="card">
      <div className="card-head"><h2>Billing schedule</h2><button className="btn small" onClick={() => setEdit({ position: rows.length + 1 })}>{Icon.plus}Add a payment</button></div>
      <div className="grid4" style={{ marginBottom: 12 }}>
        <Fig k="Contract" v={money2(d.contract)} s="With approved change orders" />
        <Fig k="Invoiced" v={money2(d.billed)} s={`${money2(d.received)} received`} />
        <Fig k="Left to bill" v={money2(d.to_bill)} s={n(d.drafts) > 0 ? `${money2(d.drafts)} in draft invoices` : 'Contract less what is invoiced'} />
        <Fig k="Ready to bill now" v={money2(d.ready)} s="Come due and not sent" tone={n(d.ready) > 0 ? 'warn-t' : ''} />
      </div>
      {!rows.length ? (
        <div className="stack gap-s"><p className="muted" style={{ margin: 0 }}>No schedule yet. Start from a standard one, or add the payments one at a time. Shares follow the contract, so an approved change order raises each payment by itself.</p>
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>{TEMPLATES.map(([k, l]) => <button key={k} className="btn small" onClick={() => run(() => rpc('billing_schedule_template', { p_job: j.id, p_template: k }), 'Schedule added')}>{l}</button>)}</div></div>
      ) : (
        <><div className="tbl-wrap"><table className="tbl"><thead><tr><th>Payment</th><th>Comes due</th><th>Expected</th><th>Status</th><th className="num">Amount</th><th /></tr></thead>
          <tbody>{rows.map((m) => { const [label, tone] = STATE[m.state] || [m.state, 'muted']; const open = m.state === 'planned' || m.state === 'ready'; return (
            <tr key={m.id}><td><b>{m.description}</b><div className="small muted">{m.pct != null ? `${n(m.pct)}% of the contract` : 'Fixed amount'}</div></td>
              <td>{BILL_WHEN[m.bill_when]}{m.ready_at && m.bill_when !== 'now' && <div className="small muted">Marked due by the office</div>}</td>
              <td>{m.invoice_number ? <span className="small muted">INV-{m.invoice_number}{m.invoice_due ? `, due ${fmtDate(m.invoice_due)}` : ''}</span> : m.expected_on ? fmtDate(m.expected_on) : <span className="muted">—</span>}</td>
              <td><span className={`delta ${tone}`}>{label}</span></td><td className="num">{money2(m.amount)}</td>
              <td className="acts wrap">{open && <>
                <button className={`btn small ${m.ready ? 'primary' : ''}`} onClick={() => bill(m)}>Make invoice</button>{' '}
                {!m.ready && <button className="btn small ghost" onClick={() => run(() => q(db('billing_milestones').update({ ready_at: new Date().toISOString() }).eq('id', m.id)), 'Marked due')}>Mark due</button>}
                {m.ready_at && m.bill_when !== 'now' && <button className="btn small ghost" onClick={() => run(() => q(db('billing_milestones').update({ ready_at: null }).eq('id', m.id)), 'Not due yet')}>Not due yet</button>}{' '}
                <button className="btn small ghost" onClick={() => setEdit({ ...m, basis: m.pct != null ? 'pct' : 'amount', value: m.pct != null ? n(m.pct) : n(m.fixed) })}>Edit</button>{' '}
                <button className="btn small ghost" onClick={() => del(m)}>Remove</button></>}</td></tr>) })}</tbody>
          <tfoot><tr><td colSpan="4">Scheduled</td><td className="num">{money2(d.scheduled)}</td><td /></tr></tfoot></table></div>
        {Math.abs(off) >= 0.01 && <p className={`small ${off < 0 ? 'bad' : 'muted'}`} style={{ margin: '8px 0 0' }}>{off > 0 ? `${money2(off)} of the contract isn’t on the schedule yet.` : `The schedule adds up to ${money2(-off)} more than the contract.`}</p>}
        {d.method === 'pay_app' && <p className="small faint" style={{ margin: '8px 0 0' }}>This job bills by pay application. A schedule here is optional; applications below count toward what is invoiced.</p>}</>
      )}
      {edit && <FormModal title={edit.id ? 'Payment' : 'Add a payment'} fields={FIELDS} initial={edit} onClose={() => setEdit(null)}
        onSave={async (v) => { const row = toRow(v); await q(edit.id ? db('billing_milestones').update(row).eq('id', edit.id) : db('billing_milestones').insert({ ...row, job_id: j.id })); bump() }} />}
    </div>
  )
}

// Company-wide: what is left to bill on every open job, and what has come due.
export function UnbilledWork() {
  const { data: d, loading, error } = useLoad(() => rpc('unbilled_work'), [])
  if (loading || error) return <Loading error={error} />
  const jobs = d.jobs, ready = jobs.reduce((t, x) => t + n(x.ready), 0), left = jobs.reduce((t, x) => t + n(x.to_bill), 0), none = jobs.filter((x) => !x.milestones && x.method !== 'pay_app' && n(x.to_bill) > 0).length
  const soon = d.upcoming.filter((u) => !u.ready && u.expected_on && u.expected_on <= plus(todayISO(), 30)).reduce((t, u) => t + n(u.amount), 0)
  return (
    <div className="stack">
      <div className="grid3">
        <div className="kpi"><div className="k">Ready to bill now</div><div className={`v ${ready > 0 ? 'warn-t' : ''}`}>{money(ready)}</div><div className="s">Payments that have come due and aren’t sent</div></div>
        <div className="kpi"><div className="k">Coming due in 30 days</div><div className="v">{money(soon)}</div><div className="s">By the schedule and the calendar</div></div>
        <div className="kpi"><div className="k">Left to bill, all open jobs</div><div className="v">{money(left)}</div><div className="s">Contracts less what is invoiced</div></div>
      </div>
      {none > 0 && <p className="small muted" style={{ margin: 0 }}>{none} job{none === 1 ? ' has' : 's have'} money left to bill and no billing schedule. Add one on the job’s Billing tab so nothing waits unnoticed.</p>}
      {!jobs.length ? <Empty>Every open job is billed in full.</Empty> : (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Job</th><th>Phase</th><th className="num">Contract</th><th className="num">Invoiced</th><th className="num">Left to bill</th><th className="num">Ready now</th><th>Next payment</th></tr></thead>
          <tbody>{jobs.map((x) => (
            <tr key={x.job_id}><td><Link to={`/jobs/${x.job_id}?tab=billing`}><b>J-{x.number} {x.name}</b></Link><div className="small muted">{x.customer_name}</div></td><td>{JOB_STATUS[x.status]?.[0] || x.status}</td>
              <td className="num">{money2(x.contract)}</td><td className="num">{money2(x.billed)}</td><td className={`num ${n(x.to_bill) < 0 ? 'bad' : ''}`}>{money2(x.to_bill)}</td>
              <td className="num">{n(x.ready) > 0 ? <span className="delta warn">{money2(x.ready)}</span> : <span className="muted">—</span>}</td>
              <td>{x.next ? <>{x.next.description}<div className="small muted">{money2(x.next.amount)}{x.next.expected_on ? `, expected ${fmtDate(x.next.expected_on)}` : ''}</div></> : x.method === 'pay_app' ? <span className="small muted">Pay applications</span> : !x.milestones ? <span className="small muted">No schedule</span> : <span className="muted">—</span>}</td></tr>))}</tbody></table></div>
      )}
    </div>
  )
}
