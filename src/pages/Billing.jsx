// Everything billed to customers, across jobs: send, record payment, void.
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { db, q, useLoad, act } from '../lib/db'
import { FormModal, Loading, PageHead, Status } from '../components/forms'
import { Empty, askConfirm, useToast } from '../components/ui'
import { INV_STATUS } from '../lib/constants'
import { fmtDate, money2, todayISO } from '../lib/format'
import { UnbilledWork } from './BillingSchedule'

export function Billing() {
  const toast = useToast(); const nav = useNavigate(); const [sp, setSp] = useSearchParams(); const view = sp.get('tab') === 'unbilled' ? 'unbilled' : 'invoices'; const [filter, setFilter] = useState('open'); const [pay, setPay] = useState(null)
  const { data, loading, error, reload } = useLoad(async () => {
    const [invoices, jobs] = await Promise.all([q(db('invoices').select('*').order('number', { ascending: false })), q(db('job_directory').select('id, number, name, customer_name'))])
    return { invoices, jobs }
  }, [])
  if (loading || error) return <Loading error={error} />
  const job = Object.fromEntries(data.jobs.map((j) => [j.id, j]))
  const rows = data.invoices.filter((i) => (filter === 'open' ? ['draft', 'sent'].includes(i.status) : filter === 'all' ? true : i.status === filter))
  const owed = data.invoices.filter((i) => i.status === 'sent').reduce((a, i) => a + Number(i.total) - Number(i.paid_amount), 0)
  const today = todayISO()
  const set = (i, patch, ok) => act(toast, () => q(db('invoices').update(patch).eq('id', i.id)), ok).then((r) => r && reload())
  const voidIt = async (i) => { if (await askConfirm({ title: `Void invoice ${i.number}?`, message: i.pay_app_id ? 'The pay application is voided with it.' : '', confirmLabel: 'Void', danger: true })) set(i, { status: 'void' }, 'Voided') }
  const del = async (i) => { if (await askConfirm({ title: 'Delete this draft?', confirmLabel: 'Delete', danger: true })) act(toast, () => q(db('invoices').delete().eq('id', i.id)), 'Deleted').then((r) => r && reload()) }
  return (
    <div className="stack">
      <PageHead title="Billing" sub="Invoices and pay applications are created on each job’s Billing tab.">
        <div className="seg" role="group" aria-label="View">{[['invoices', 'Invoices'], ['unbilled', 'Unbilled work']].map(([k, l]) => <button key={k} className={view === k ? 'on' : ''} aria-pressed={view === k} onClick={() => setSp(k === 'invoices' ? {} : { tab: k }, { replace: true })}>{l}</button>)}</div>
        {view === 'invoices' && <select className="input" style={{ width: 170 }} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Status"><option value="open">Open</option><option value="all">All</option><option value="draft">Draft</option><option value="sent">Sent</option><option value="paid">Paid</option><option value="void">Void</option></select>}
      </PageHead>
      {view === 'unbilled' ? <UnbilledWork /> : <>
      <div className="grid3"><div className="kpi"><div className="k">Receivables</div><div className="v">{money2(owed)}</div><div className="s">Sent and not yet paid</div></div></div>
      {!rows.length ? <Empty>No invoices here.</Empty> : (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Invoice</th><th>Job</th><th>For</th><th>Issued</th><th>Due</th><th>Status</th><th className="num">Amount</th><th /></tr></thead>
          <tbody>{rows.map((i) => (
            <tr key={i.id}><td><strong>INV-{i.number}</strong></td><td><Link to={`/jobs/${i.job_id}`}>J-{job[i.job_id]?.number} {job[i.job_id]?.name}</Link><div className="small muted">{job[i.job_id]?.customer_name}</div></td>
              <td>{i.pay_app_id ? <button className="link-btn" onClick={() => nav(`/pay-apps/${i.pay_app_id}`)}>{i.title}</button> : i.title}</td><td>{fmtDate(i.issue_date)}</td>
              <td className={i.status === 'sent' && i.due_date && i.due_date < today ? 'bad' : ''}>{fmtDate(i.due_date)}</td><td><Status map={INV_STATUS} value={i.status} />{i.status === 'paid' && <div className="small muted">{fmtDate(i.paid_on)} {i.paid_reference}</div>}</td><td className="num">{money2(i.total)}</td>
              <td className="acts">
                {i.status === 'draft' && <><button className="btn small" onClick={() => set(i, { status: 'sent', issue_date: today }, 'Marked sent')}>Mark sent</button> <button className="btn small ghost" onClick={() => del(i)}>Delete</button></>}
                {i.status === 'sent' && <><button className="btn small good" onClick={() => setPay(i)}>Record payment</button> <button className="btn small ghost" onClick={() => voidIt(i)}>Void</button></>}
              </td></tr>))}</tbody></table></div>
      )}
      {pay && <FormModal title={`Payment on INV-${pay.number}`} saveLabel="Mark paid" onClose={() => setPay(null)} initial={{ paid_amount: pay.total, paid_on: today }}
        fields={[{ key: 'paid_amount', label: 'Amount received', type: 'money', required: true }, { key: 'paid_on', label: 'Date', type: 'date', required: true }, { key: 'paid_reference', label: 'Reference', placeholder: 'Check number, ACH…', span2: true }]}
        onSave={async (v) => { await q(db('invoices').update({ ...v, status: 'paid' }).eq('id', pay.id)); reload() }} />}
      </>}
    </div>
  )
}
