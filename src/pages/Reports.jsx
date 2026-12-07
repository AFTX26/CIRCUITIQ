// Profit and loss (migration 0031), for the company or one job, worked out from the documents on the accrual method:
// an invoice is income on its date, a bill or a crew's approved work is a cost on its date, whenever money moves.
// Any figure opens to the documents behind it.
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { rpc, useLoad } from '../lib/db'
import { Loading } from '../components/forms'
import { Empty, Modal } from '../components/ui'
import { fmtDate, money2, todayISO } from '../lib/format'

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export function periods(today = todayISO()) {
  const [y, m] = today.split('-').map(Number), q = Math.floor((m - 1) / 3)
  return {
    month: ['This month', iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))], last_month: ['Last month', iso(new Date(y, m - 2, 1)), iso(new Date(y, m - 1, 0))],
    quarter: ['This quarter', iso(new Date(y, q * 3, 1)), iso(new Date(y, q * 3 + 3, 0))], year: ['This year', `${y}-01-01`, `${y}-12-31`], last_year: ['Last year', `${y - 1}-01-01`, `${y - 1}-12-31`], all: ['All time', '2000-01-01', '2099-12-31'],
  }
}
const SRC = { invoice: 'Customer invoice', crew_invoice: 'Crew invoice', fee: 'Inspection fee', bill: 'Bill or receipt', job_cost: 'Cost entered on the job', time: 'Time clock', bank: 'Bank statement line' }
const total = (l) => l.reduce((n, a) => n + Number(a.amount), 0)
const pct = (n, of) => (of ? `${Math.round((n / of) * 1000) / 10}%` : '')

export function Reports() {
  const [sp, setSp] = useSearchParams(); const P = periods()
  const period = sp.get('period') || 'year', job = sp.get('job') || ''
  const [from, to] = period === 'custom' ? [sp.get('from') || P.year[1], sp.get('to') || P.year[2]] : P[period]?.slice(1) || P.year.slice(1)
  const set = (o) => { const n = new URLSearchParams(sp); Object.entries(o).forEach(([k, v]) => (v ? n.set(k, v) : n.delete(k))); setSp(n) }
  const { data, loading, error } = useLoad(() => rpc('fin_pnl', { p_from: from, p_to: to, p_job: job || null }), [from, to, job])
  const [open, setOpen] = useState(null)
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const inc = data.accounts.filter((a) => a.type === 'income'), cogs = data.accounts.filter((a) => a.type === 'cogs'), exp = data.accounts.filter((a) => a.type === 'expense')
  const tInc = total(inc), tCogs = total(cogs), tExp = total(exp), gross = tInc - tCogs, net = gross - tExp
  const section = (title, list, sum) => (<>
    <tr className="pl-head"><th colSpan={3}>{title}</th></tr>
    {list.map((a) => <tr key={a.id} className="click" onClick={() => setOpen(a)}><td>{a.code} {a.name}</td><td className="num">{money2(a.amount)}</td><td className="num muted">{pct(a.amount, tInc)}</td></tr>)}
    {!list.length && <tr><td className="muted" colSpan={3}>Nothing in this period</td></tr>}
    <tr className="pl-sum"><td>Total {title.toLowerCase()}</td><td className="num">{money2(sum)}</td><td className="num muted">{pct(sum, tInc)}</td></tr>
  </>)
  return (
    <>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <select className="input" style={{ width: 170 }} aria-label="Period" value={period} onChange={(e) => set({ period: e.target.value === 'year' ? '' : e.target.value, from: e.target.value === 'custom' ? from : '', to: e.target.value === 'custom' ? to : '' })}>
          {Object.entries(P).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}<option value="custom">Choose dates</option></select>
        {period === 'custom' && <><input className="input" style={{ width: 160 }} type="date" aria-label="From" value={from} onChange={(e) => set({ from: e.target.value })} /><input className="input" style={{ width: 160 }} type="date" aria-label="To" value={to} onChange={(e) => set({ to: e.target.value })} /></>}
        <select className="input" style={{ width: 300 }} aria-label="Job" value={job} onChange={(e) => set({ job: e.target.value })}><option value="">The whole company</option>{data.job_list.map((j) => <option key={j.id} value={j.id}>J-{j.number} {j.name}</option>)}</select>
        <span className="small muted">{period === 'all' ? 'Everything on the books' : `${fmtDate(from)} to ${fmtDate(to)}`}</span>
      </div>
      <div className="grid4">
        <div className="kpi"><div className="k">Income</div><div className="v">{money2(tInc)}</div><div className="s">invoiced in the period</div></div>
        <div className="kpi"><div className="k">Job costs</div><div className="v">{money2(tCogs)}</div><div className="s">{pct(tCogs, tInc)}{tInc ? ' of income' : ''}</div></div>
        <div className={`kpi ${gross < 0 ? 'alert' : ''}`}><div className="k">Gross profit</div><div className="v">{money2(gross)}</div><div className="s">{pct(gross, tInc)}{tInc ? ' margin' : ''}</div></div>
        {job ? <div className="kpi"><div className="k">Overhead</div><div className="v">—</div><div className="s">not charged to jobs</div></div>
          : <div className={`kpi ${net < 0 ? 'alert' : ''}`}><div className="k">Net profit</div><div className="v">{money2(net)}</div><div className="s">after {money2(tExp)} overhead</div></div>}
      </div>
      {!data.accounts.length ? <Empty title="Nothing in this period">No invoices, bills, crew pay or time fall in these dates{job ? ' for this job' : ''}. Try a longer period.</Empty> : (
        <div className="tbl-wrap"><table className="tbl pl">
          <thead><tr><th>{job ? 'Profit and loss for the job' : 'Profit and loss'}</th><th className="num">Amount</th><th className="num">Of income</th></tr></thead>
          <tbody>
            {section('Income', inc, tInc)}
            {section('Job costs', cogs, tCogs)}
            <tr className="pl-total"><td>Gross profit</td><td className={`num ${gross < 0 ? 'bad' : ''}`}>{money2(gross)}</td><td className="num muted">{pct(gross, tInc)}</td></tr>
            {!job && <>{section('Overhead', exp, tExp)}
              <tr className="pl-total"><td>Net profit</td><td className={`num ${net < 0 ? 'bad' : ''}`}>{money2(net)}</td><td className="num muted">{pct(net, tInc)}</td></tr></>}
          </tbody>
        </table></div>)}
      {!job && data.jobs.length > 0 && <div className="card stack gap-s"><h2>By job</h2>
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Job</th><th>Customer</th><th className="num">Income</th><th className="num">Job costs</th><th className="num">Gross profit</th><th className="num">Margin</th></tr></thead>
          <tbody>{data.jobs.map((j) => { const i = Number(j.income || 0), c = Number(j.cost || 0); return (
            <tr key={j.job_id} className="click" onClick={() => set({ job: j.job_id })}><td><strong>J-{j.number}</strong> {j.name}</td><td>{j.customer}</td><td className="num">{money2(i)}</td><td className="num">{money2(c)}</td><td className={`num ${i - c < 0 ? 'bad' : ''}`}>{money2(i - c)}</td><td className="num muted">{pct(i - c, i)}</td></tr>) })}</tbody>
        </table></div>
        <p className="small muted" style={{ margin: 0 }}>Each job’s income and costs dated in the period. A job with cost and no income yet has been worked but not invoiced in these dates.</p></div>}
      {job && <p className="small muted" style={{ margin: 0 }}><Link to={`/jobs/${job}?tab=costs`}>Open this job’s budget and costs</Link> · <button className="link-btn" onClick={() => set({ job: '' })}>Back to the whole company</button></p>}
      <p className="small faint" style={{ margin: 0 }}>Accrual method. Income is a customer invoice on its date. Crew cost counts when the work is approved, an inspection fee when the walk is signed off, a bill or receipt on its date, in-house hours from the time clock at each person’s cost per hour. Sales tax is not tracked.</p>
      {open && <Ledger account={open} from={from} to={to} job={job} onClose={() => setOpen(null)} />}
    </>
  )
}

function Ledger({ account, from, to, job, onClose }) {
  const { data, loading, error } = useLoad(() => rpc('fin_ledger', { p_from: from, p_to: to, p_account: account.id, p_job: job || null }), [account.id])
  return (
    <Modal title={`${account.code} ${account.name}`} onClose={onClose} wide footer={<button className="btn" onClick={onClose}>Close</button>}>
      {loading || error ? <Loading error={error} /> : (
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Date</th><th>From</th><th>What</th><th>Job</th><th className="num">Amount</th></tr></thead>
          <tbody>{data.map((l) => <tr key={l.source + l.ref + l.label}><td>{fmtDate(l.date)}</td><td>{SRC[l.source]}</td><td>{l.label}</td><td>{l.job_id ? <Link to={`/jobs/${l.job_id}`}>{l.job}</Link> : <span className="muted">Overhead</span>}</td><td className="num">{money2(l.amount)}</td></tr>)}
            <tr className="pl-total"><td colSpan={4}>{data.length} line{data.length === 1 ? '' : 's'}</td><td className="num">{money2(total(data))}</td></tr></tbody>
        </table></div>)}
    </Modal>
  )
}
