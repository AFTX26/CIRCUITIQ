// Profit and loss (migration 0031), for the company or one job, worked out from the documents on the accrual method:
// an invoice is income on its date, a bill or a crew's approved work is a cost on its date, whenever money moves.
// Any figure opens to the documents behind it.
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { rpc, useLoad } from '../lib/db'
import { Loading } from '../components/forms'
import { Empty, Icon, Modal, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { fmtDate, money2, todayISO } from '../lib/format'

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export function periods(today = todayISO()) {
  const [y, m] = today.split('-').map(Number), q = Math.floor((m - 1) / 3)
  return {
    month: ['This month', iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))], last_month: ['Last month', iso(new Date(y, m - 2, 1)), iso(new Date(y, m - 1, 0))],
    quarter: ['This quarter', iso(new Date(y, q * 3, 1)), iso(new Date(y, q * 3 + 3, 0))], year: ['This year', `${y}-01-01`, `${y}-12-31`], last_year: ['Last year', `${y - 1}-01-01`, `${y - 1}-12-31`], all: ['All time', '2000-01-01', '2099-12-31'],
  }
}
const GSRC = { bill_paid: 'Bill payment', invoice_paid: 'Customer payment', crew_paid: 'Crew payment', fee_paid: 'Inspection fee payment', opening: 'Opening balance' }
const SRC = { invoice: 'Customer invoice', crew_invoice: 'Crew invoice', fee: 'Inspection fee', bill: 'Bill or receipt', job_cost: 'Cost entered on the job', time: 'Time clock', bank: 'Bank statement line' }
const total = (l) => l.reduce((n, a) => n + Number(a.amount), 0)
const pct = (n, of) => (of ? `${Math.round((n / of) * 1000) / 10}%` : '')

// Export a report as a PDF or an Excel workbook. `build` returns the report description when asked, so nothing is prepared until someone clicks.
export function ExportButtons({ build, reports }) {
  const toast = useToast(); const s = useSession(); const [busy, setBusy] = useState(''); const [which, setWhich] = useState(0)
  const list = reports || [['', build]]
  const go = async (kind) => {
    setBusy(kind)
    try { const { reportPdf, reportXlsx } = await import('../lib/reportExport'); const r = { company: s.company?.name || '', ...list[which][1]() }; await (kind === 'pdf' ? reportPdf(r) : reportXlsx(r)); toast(`${r.title} saved as ${kind === 'pdf' ? 'a PDF' : 'an Excel workbook'}`) }
    catch (e) { toast(`The report couldn’t be made: ${e.message}`, 'bad') }
    setBusy('')
  }
  return (
    <span className="row export-btns" style={{ gap: 6, marginLeft: 'auto', flexWrap: 'wrap' }}>
      {list.length > 1 && <select className="input" style={{ width: 210 }} aria-label="Report to export" value={which} onChange={(e) => setWhich(Number(e.target.value))}>{list.map(([label], i) => <option key={label} value={i}>{label}</option>)}</select>}
      <button type="button" className="btn small" disabled={!!busy} onClick={() => go('pdf')}>{Icon.file}{busy === 'pdf' ? 'Making…' : 'Export PDF'}</button>
      <button type="button" className="btn small" disabled={!!busy} onClick={() => go('xlsx')}>{Icon.chart}{busy === 'xlsx' ? 'Making…' : 'Export Excel'}</button>
    </span>
  )
}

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
  const span = period === 'all' ? 'All dates' : `${fmtDate(from)} through ${fmtDate(to)}`, jobName = job ? (() => { const j = data.job_list.find((x) => x.id === job); return j ? `J-${j.number} ${j.name}` : 'One job' })() : ''
  const share = (v) => (tInc ? Number(v) / tInc : '')
  const plReport = () => { const sec = (title, list, sum) => [{ kind: 'section', cells: [title, '', ''] }, ...list.map((a) => ({ kind: 'row', cells: [`${a.code} ${a.name}`, Number(a.amount), share(a.amount)] })), { kind: 'total', cells: [`Total ${title.toLowerCase()}`, sum, share(sum)] }, { kind: 'gap' }]
    return { title: job ? 'Profit and Loss by Job' : 'Profit and Loss', subtitle: [jobName, span].filter(Boolean).join(' · '), columns: [{ label: 'Account', width: 3.4 }, { label: 'Amount', num: true }, { label: '% of income', num: true, pct: true, width: 0.8 }],
      rows: [...sec('Income', inc, tInc), ...sec('Job costs', cogs, tCogs), { kind: job ? 'grand' : 'total', cells: ['Gross profit', gross, share(gross)] }, ...(job ? [] : [{ kind: 'gap' }, ...sec('Overhead', exp, tExp), { kind: 'grand', cells: ['Net profit', net, share(net)] }])] } }
  const byJobReport = () => { const rows = data.jobs.map((j) => { const i = Number(j.income || 0), c = Number(j.cost || 0); return { kind: 'row', indent: 0, cells: [`J-${j.number} ${j.name}`, j.customer || '', i, c, i - c, i ? (i - c) / i : ''] } }); const ti = rows.reduce((t, r) => t + r.cells[2], 0), tc = rows.reduce((t, r) => t + r.cells[3], 0)
    return { title: 'Profit by Job', subtitle: span, columns: [{ label: 'Job', width: 2.6 }, { label: 'Customer', width: 2 }, { label: 'Income', num: true }, { label: 'Job costs', num: true }, { label: 'Gross profit', num: true }, { label: 'Margin', num: true, pct: true, width: 0.7 }], rows: [...rows, { kind: 'grand', cells: ['Total', '', ti, tc, ti - tc, ti ? (ti - tc) / ti : ''] }] } }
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
        <ExportButtons reports={job ? [['Profit and loss for this job', plReport]] : [['Profit and loss', plReport], ['Profit by job', byJobReport]]} />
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

// The balance sheet (migration 0032): what the company has, what it owes and what is left, as of a date, from the same
// documents as the profit and loss. It balances by construction; the two accounts the system keeps for loose ends
// (payments in transit, not yet explained) are shown so nothing hides in them.
const NOTE = {
  clearing: 'paid or received in the books, with no statement line matched yet', suspense: 'statement lines waiting or set aside, and job costs typed with no payment behind them',
  crew_pay: 'approved crew work and inspection fees not yet paid', payroll: 'time-clock hours, less payroll put here from the bank', opening: 'the bank and card balances the books started from', ar: 'invoices not yet collected', ap: 'bills not yet paid',
}
const BUCKETS = [['Not due yet', (d) => d <= 0], ['1 to 30 days late', (d) => d > 0 && d <= 30], ['31 to 60', (d) => d > 30 && d <= 60], ['61 to 90', (d) => d > 60 && d <= 90], ['Over 90', (d) => d > 90]]

export function BalanceSheet() {
  const [sp, setSp] = useSearchParams(); const asof = sp.get('asof') || todayISO()
  const { data, loading, error } = useLoad(() => rpc('fin_balance', { p_asof: asof }), [asof])
  const [open, setOpen] = useState(null)
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const of = (...ty) => data.accounts.filter((a) => ty.includes(a.type)), bal = (l) => l.reduce((n, a) => n + Number(a.balance), 0)
  const assets = of('bank', 'asset'), liab = of('credit_card', 'liability'), eq = of('equity')
  const tA = bal(assets), tL = bal(liab), tE = bal(eq) + Number(data.net_income) + Number(data.prior_earnings)
  const section = (title, list, extra, sum) => (<>
    <tr className="pl-head"><th colSpan={2}>{title}</th></tr>
    {list.map((a) => <tr key={a.id} className="click" onClick={() => setOpen(a)}><td>{a.code} {a.name}{NOTE[a.sys] && <span className="small muted"> · {NOTE[a.sys]}</span>}</td><td className={`num ${Number(a.balance) < 0 ? 'bad' : ''}`}>{money2(a.balance)}</td></tr>)}
    {extra}
    <tr className="pl-sum"><td>Total {title.toLowerCase()}</td><td className="num">{money2(sum)}</td></tr>
  </>)
  const bsReport = () => { const sec = (title, list, extra, sum) => [{ kind: 'section', cells: [title, ''] }, ...list.map((x) => ({ kind: 'row', cells: [`${x.code} ${x.name}`, Number(x.balance)] })), ...extra, { kind: 'total', cells: [`Total ${title.toLowerCase()}`, sum] }, { kind: 'gap' }]
    return { title: 'Balance Sheet', subtitle: `As of ${fmtDate(asof)}`, columns: [{ label: 'Account', width: 3.6 }, { label: fmtDate(asof), num: true }],
      rows: [...sec('Assets', assets, [], tA), ...sec('Liabilities', liab, [], tL), ...sec('Equity', eq, [{ kind: 'row', cells: ['Profit from earlier years', Number(data.prior_earnings)] }, { kind: 'row', cells: [`Profit in ${data.year}, to this date`, Number(data.net_income)] }], tE), { kind: 'grand', cells: ['Total liabilities and equity', tL + tE] }] } }
  const agingReport = (title, rows, who, name) => () => { const cols = BUCKETS.map(([label]) => ({ label: label.replace(' days', '').replace('Not due yet', 'Current'), num: true })); const line = (r) => BUCKETS.map(([, fn]) => (fn(r.days) ? Number(r.open) : ''))
    const tot = BUCKETS.map(([, fn]) => rows.filter((r) => fn(r.days)).reduce((t, r) => t + Number(r.open), 0))
    return { title, subtitle: `As of ${fmtDate(asof)}`, columns: [{ label: who, width: 3 }, { label: 'Number', width: 1 }, { label: 'Due', width: 1.3 }, ...cols, { label: 'Total', num: true }],
      rows: [...rows.map((r) => ({ kind: 'row', indent: 0, cells: [name(r), r.number || '', r.due ? fmtDate(r.due) : '', ...line(r), Number(r.open)] })), { kind: 'grand', cells: ['Total', '', '', ...tot, tot.reduce((a, b) => a + b, 0)] }] } }
  const aging = (title, rows, who, link) => { const t = rows.reduce((n, r) => n + Number(r.open), 0); return (
    <div className="card stack gap-s"><h2>{title}</h2>
      {!rows.length ? <p className="muted" style={{ margin: 0 }}>Nothing open on this date.</p> : <>
        <div className="grid5">{BUCKETS.map(([label, fn]) => { const s = rows.filter((r) => fn(r.days)).reduce((n, r) => n + Number(r.open), 0); return <div key={label} className={`kpi ${s && label !== 'Not due yet' ? 'alert' : ''}`}><div className="k">{label}</div><div className="v sm">{money2(s)}</div></div> })}</div>
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>{who}</th><th>Number</th><th>Dated</th><th>Due</th><th className="num">Days late</th><th className="num">Open</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}><td>{link(r)}</td><td>{r.number}</td><td>{fmtDate(r.date)}</td><td>{r.due ? fmtDate(r.due) : ''}</td><td className={`num ${r.days > 0 ? 'bad' : ''}`}>{r.days > 0 ? r.days : ''}</td><td className="num">{money2(r.open)}</td></tr>)}
            <tr className="pl-total"><td colSpan={5}>{rows.length} open</td><td className="num">{money2(t)}</td></tr></tbody>
        </table></div></>}
    </div>) }
  return (
    <>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <label className="small muted" htmlFor="asof">As of</label><input id="asof" className="input" style={{ width: 170 }} type="date" value={asof} max="2099-12-31" onChange={(e) => e.target.value && setSp({ tab: 'balance', ...(e.target.value === todayISO() ? {} : { asof: e.target.value }) })} />
        <span className="small muted">What the company has, what it owes, and what is left, at the end of {fmtDate(asof)}</span>
        <ExportButtons reports={[['Balance sheet', bsReport], ['Receivables aging', agingReport('Accounts Receivable Aging', data.receivable.map((r) => ({ ...r, number: `INV-${r.number}` })), 'Customer and job', (r) => `${r.customer} · ${r.job}`)], ['Payables aging', agingReport('Accounts Payable Aging', data.payable, 'Vendor', (r) => r.vendor)]]} />
      </div>
      <div className="grid4">
        <div className="kpi"><div className="k">In the bank</div><div className="v">{money2(bal(of('bank')))}</div><div className="s">by the imported statements</div></div>
        <div className="kpi"><div className="k">Owed to the company</div><div className="v">{money2(data.receivable.reduce((n, r) => n + Number(r.open), 0))}</div><div className="s">{data.receivable.length} invoice{data.receivable.length === 1 ? '' : 's'}</div></div>
        <div className="kpi"><div className="k">Owed by the company</div><div className="v">{money2(tL)}</div><div className="s">bills, crews, cards and loans</div></div>
        <div className={`kpi ${tE < 0 ? 'alert' : ''}`}><div className="k">Equity</div><div className="v">{money2(tE)}</div><div className="s">assets less what is owed</div></div>
      </div>
      <div className="tbl-wrap"><table className="tbl pl">
        <thead><tr><th>Balance sheet</th><th className="num">{fmtDate(asof)}</th></tr></thead>
        <tbody>
          {section('Assets', assets, null, tA)}
          {section('Liabilities', liab, null, tL)}
          {section('Equity', eq, <>
            <tr><td>Profit from earlier years</td><td className={`num ${Number(data.prior_earnings) < 0 ? 'bad' : ''}`}>{money2(data.prior_earnings)}</td></tr>
            <tr><td>Profit in {data.year}, to this date</td><td className={`num ${Number(data.net_income) < 0 ? 'bad' : ''}`}>{money2(data.net_income)}</td></tr></>, tE)}
          <tr className="pl-total"><td>Liabilities and equity</td><td className="num">{money2(tL + tE)}</td></tr>
        </tbody>
      </table></div>
      {aging('Owed to the company', data.receivable.map((r) => ({ ...r, number: `INV-${r.number}` })), 'Customer and job', (r) => <Link to={`/jobs/${r.job_id}`}><strong>{r.customer}</strong> · {r.job}</Link>)}
      {aging('Bills to pay', data.payable, 'Vendor', (r) => <strong>{r.vendor}</strong>)}
      <p className="small faint" style={{ margin: 0 }}>Bank and card balances come from imported statement lines, starting at the opening balance set when reconciling; an account with no opening balance starts at zero. Payroll isn’t run here: when payroll leaves the bank, put that statement line to Payroll clearing, because the hours are already a job cost. Equipment, loans and owner money appear once their bills or statement lines are put to those accounts.</p>
      {open && <GlModal account={open} asof={asof} onClose={() => setOpen(null)} />}
    </>
  )
}

function GlModal({ account, asof, onClose }) {
  const { data, loading, error } = useLoad(() => rpc('fin_gl', { p_asof: asof, p_account: account.id }), [account.id])
  return (
    <Modal title={`${account.code} ${account.name}`} onClose={onClose} wide footer={<button className="btn" onClick={onClose}>Close</button>}>
      {loading || error ? <Loading error={error} /> : !data.lines.length ? <p className="muted">Nothing has been posted to this account.</p> : (<>
        <p className="small muted" style={{ marginTop: 0 }}>Balance {money2(account.balance)} at the end of {fmtDate(asof)}.{data.count > data.lines.length ? ` The latest ${data.lines.length} of ${data.count} lines are shown.` : ''} An amount adds to the balance; a minus takes away from it.</p>
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Date</th><th>From</th><th>What</th><th className="num">Amount</th></tr></thead>
          <tbody>{data.lines.map((l, i) => <tr key={i}><td>{fmtDate(l.date)}</td><td>{GSRC[l.source] || SRC[l.source]}</td><td>{l.label}</td><td className={`num ${Number(l.amount) < 0 ? 'bad' : ''}`}>{money2(l.amount)}</td></tr>)}</tbody>
        </table></div></>)}
    </Modal>
  )
}
