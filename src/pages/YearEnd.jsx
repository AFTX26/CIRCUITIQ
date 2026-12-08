// Year end. Who gets a 1099-NEC and for how much, the trial balance and general ledger, and one workbook with all of
// it for the accountant. Nothing is filed from here and no tax ID numbers are kept: the W-9 is the record of those.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { rpc, useLoad } from '../lib/db'
import { useSession } from '../lib/session'
import { fmtDate, money2, todayISO } from '../lib/format'
import { Loading } from '../components/forms'
import { Empty, Icon, useToast } from '../components/ui'
import { ExportButtons } from './Reports'

export const TAX_CLASS = { individual: 'Individual or sole proprietor', partnership: 'Partnership', llc: 'LLC', corporation: 'Corporation (C or S)' }
const KIND = { crew: 'Crew', vendor: 'Vendor', worker: 'Hourly worker' }
const STATUS = { file: ['File a 1099-NEC', 'good'], need_w9: ['Get the W-9, then file', 'bad'], file_check: ['File; check the amount paid', 'warn'], exempt: ['Corporation: generally none', 'muted'], below: ['Under the amount', 'muted'], review: ['Not marked for a 1099: check', 'warn'], no: ['None', 'muted'] }
const n = (v) => Number(v) || 0

// The same descriptions feed the screen's export buttons and the accountant's workbook.
const r1099 = (d) => ({ title: `1099-NEC Worksheet ${d.year}`, sheet: '1099 worksheet', subtitle: `Payments made January 1 through December 31, ${d.year}`, basis: `Cash paid in the year. A 1099-NEC is due at ${money2(d.threshold)} or more. Card payments are left out`,
  columns: [{ label: 'Payee', width: 2.6 }, { label: 'Type', width: 1.1 }, { label: 'Tax class', width: 1.8 }, { label: 'W-9', width: 0.7 }, { label: 'Paid', num: true }, { label: 'Paid by card', num: true }, { label: 'What to do', width: 2.2 }],
  rows: [...d.payees.map((p) => ({ kind: 'row', indent: 0, cells: [p.legal_name ? `${p.legal_name} (${p.name})` : p.name, KIND[p.kind], TAX_CLASS[p.tax_class] || 'Not known', p.kind === 'worker' ? '' : p.w9 ? 'Yes' : 'No', n(p.paid), n(p.by_card) || '', STATUS[p.status][0]] })),
    { kind: 'grand', cells: ['Total', '', '', '', d.payees.reduce((t, p) => t + n(p.paid), 0), d.payees.reduce((t, p) => t + n(p.by_card), 0) || '', ''] }] })
const rTrial = (d) => { const td = d.accounts.reduce((t, a) => t + n(a.debit), 0), tc = d.accounts.reduce((t, a) => t + n(a.credit), 0)
  return { title: 'Trial Balance', subtitle: `As of ${fmtDate(d.asof)}`, columns: [{ label: 'Account', width: 3.4 }, { label: 'Debit', num: true }, { label: 'Credit', num: true }],
    rows: [...d.accounts.map((a) => ({ kind: 'row', indent: 0, cells: [`${a.code} ${a.name}`, n(a.debit) || '', n(a.credit) || ''] })), { kind: 'grand', cells: ['Total', td, tc] }] } }
const rLedger = (d) => ({ title: 'General Ledger', subtitle: `${fmtDate(d.from)} through ${fmtDate(d.to)}`, columns: [{ label: 'Date', width: 1.1 }, { label: 'Entry', width: 4.2 }, { label: 'Job', width: 0.8 }, { label: 'Debit', num: true }, { label: 'Credit', num: true }, { label: 'Balance', num: true }],
  rows: d.accounts.flatMap((a) => { let bal = n(a.opening); const lines = a.lines.map((l) => { bal += n(l.debit) - n(l.credit); return { kind: 'row', cells: [fmtDate(l.date), l.label, l.job || '', n(l.debit) || '', n(l.credit) || '', bal] } })
    return [{ kind: 'section', cells: [`${a.code} ${a.name}`, '', '', '', '', ''] }, { kind: 'row', cells: ['', 'Balance going in', '', '', '', n(a.opening)] }, ...lines,
      { kind: 'total', cells: ['', `Total ${a.code} ${a.name}`, '', a.lines.reduce((t, l) => t + n(l.debit), 0), a.lines.reduce((t, l) => t + n(l.credit), 0), bal] }, { kind: 'gap' }] }) })
const rPnl = (d, year) => { const of = (ty) => d.accounts.filter((a) => a.type === ty), sum = (l) => l.reduce((t, a) => t + n(a.amount), 0), inc = of('income'), cogs = of('cogs'), exp = of('expense'), ti = sum(inc), tc = sum(cogs), te = sum(exp)
  const sec = (title, list, s) => [{ kind: 'section', cells: [title, ''] }, ...list.map((a) => ({ kind: 'row', cells: [`${a.code} ${a.name}`, n(a.amount)] })), { kind: 'total', cells: [`Total ${title.toLowerCase()}`, s] }, { kind: 'gap' }]
  return { title: 'Profit and Loss', subtitle: `January 1 through December 31, ${year}`, columns: [{ label: 'Account', width: 3.6 }, { label: 'Amount', num: true }],
    rows: [...sec('Income', inc, ti), ...sec('Job costs', cogs, tc), { kind: 'total', cells: ['Gross profit', ti - tc] }, { kind: 'gap' }, ...sec('Overhead', exp, te), { kind: 'grand', cells: ['Net profit', ti - tc - te] }] } }
const rBalance = (d) => { const of = (...ty) => d.accounts.filter((a) => ty.includes(a.type)), bal = (l) => l.reduce((t, a) => t + n(a.balance), 0), A = of('bank', 'asset'), L = of('credit_card', 'liability'), E = of('equity'), tE = bal(E) + n(d.net_income) + n(d.prior_earnings)
  const sec = (title, list, extra, s) => [{ kind: 'section', cells: [title, ''] }, ...list.map((a) => ({ kind: 'row', cells: [`${a.code} ${a.name}`, n(a.balance)] })), ...extra, { kind: 'total', cells: [`Total ${title.toLowerCase()}`, s] }, { kind: 'gap' }]
  return { title: 'Balance Sheet', subtitle: `As of ${fmtDate(d.asof)}`, columns: [{ label: 'Account', width: 3.6 }, { label: 'Balance', num: true }],
    rows: [...sec('Assets', A, [], bal(A)), ...sec('Liabilities', L, [], bal(L)), ...sec('Equity', E, [{ kind: 'row', cells: ['Profit from earlier years', n(d.prior_earnings)] }, { kind: 'row', cells: [`Profit in ${d.year}, to this date`, n(d.net_income)] }], tE), { kind: 'grand', cells: ['Total liabilities and equity', bal(L) + tE] }] } }

export function YearEnd() {
  const s = useSession(); const toast = useToast(); const today = todayISO(), thisYear = Number(today.slice(0, 4))
  const [year, setYear] = useState(thisYear); const [busy, setBusy] = useState(false)
  const sees1099 = s.is('owner', 'accounting'), from = `${year}-01-01`, to = year === thisYear ? today : `${year}-12-31`
  const { data, loading, error } = useLoad(async () => { const [tax, trial] = await Promise.all([sees1099 ? rpc('fin_1099', { p_year: year }) : null, rpc('fin_trial_balance', { p_asof: to })]); return { tax, trial } }, [year])
  const [gl, setGl] = useState(null)
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const { tax, trial } = data
  const ledger = async () => (gl?.from === from && gl?.to === to ? gl : (async () => { const d = await rpc('fin_general_ledger', { p_from: from, p_to: to }); setGl(d); return d })())
  const pack = async () => {
    setBusy(true)
    try {
      const [g, pnl, bs, { reportsXlsx }] = await Promise.all([ledger(), rpc('fin_pnl', { p_from: from, p_to: to, p_job: null }), rpc('fin_balance', { p_asof: to }), import('../lib/reportExport')])
      await reportsXlsx([rPnl(pnl, year), rBalance(bs), rTrial(trial), rLedger(g), ...(tax ? [r1099(tax)] : [])], { company: s.company?.name || '', title: 'Accountant package', subtitle: String(year) })
      toast('The accountant package was saved as an Excel workbook')
    } catch (e) { toast(`The package couldn’t be made: ${e.message}`, 'bad') }
    setBusy(false)
  }
  const ledgerExport = async (kind) => { setBusy(true); try { const g = await ledger(); const m = await import('../lib/reportExport'); await (kind === 'pdf' ? m.reportPdf : m.reportXlsx)({ company: s.company?.name || '', ...rLedger(g) }); toast('General ledger saved') } catch (e) { toast(`The ledger couldn’t be made: ${e.message}`, 'bad') } setBusy(false) }
  const P = tax?.payees || [], count = (...st) => P.filter((p) => st.includes(p.status)), total = (l) => l.reduce((t, p) => t + n(p.paid), 0)
  const file = count('file', 'file_check'), need = count('need_w9'), review = count('review')
  const td = trial.accounts.reduce((t, a) => t + n(a.debit), 0), tc = trial.accounts.reduce((t, a) => t + n(a.credit), 0)
  return (
    <div className="stack">
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <select className="input" style={{ width: 130 }} aria-label="Year" value={year} onChange={(e) => { setYear(Number(e.target.value)); setGl(null) }}>{[0, 1, 2, 3].map((i) => <option key={i} value={thisYear - i}>{thisYear - i}</option>)}</select>
        <span className="small muted">{year === thisYear ? `January 1 to today, ${fmtDate(today)}` : `All of ${year}`}</span>
        <button className="btn primary" style={{ marginLeft: 'auto' }} disabled={busy} onClick={pack}>{Icon.chart}{busy ? 'Making…' : 'Accountant package (Excel)'}</button>
      </div>
      <p className="small muted" style={{ margin: 0 }}>The package is one workbook with a sheet each for the profit and loss, balance sheet, trial balance, general ledger{sees1099 ? ' and 1099 worksheet' : ''}. Hand it to whoever prepares the tax return.</p>

      {sees1099 && <div className="card stack gap-s">
        <div className="card-head"><h2>1099-NEC worksheet, {year}</h2><ExportButtons build={() => r1099(tax)} /></div>
        <div className="grid4">
          <div className="kpi"><div className="k">To file</div><div className="v">{file.length}</div><div className="s">{money2(total(file))} paid</div></div>
          <div className={`kpi ${need.length ? 'alert' : ''}`}><div className="k">W-9 missing</div><div className="v">{need.length}</div><div className="s">{need.length ? `${money2(total(need))} paid with no W-9` : 'Every payee to file has one'}</div></div>
          <div className="kpi"><div className="k">To check</div><div className="v">{review.length}</div><div className="s">Paid {money2(tax.threshold)} or more, not marked for a 1099</div></div>
          <div className="kpi"><div className="k">Amount that needs a 1099</div><div className="v">{money2(tax.threshold)}</div><div className="s">{year >= 2026 ? 'From 2026; $600 before' : 'Through 2025; $2,000 from 2026'}</div></div>
        </div>
        {!P.length ? <Empty>No crew, 1099 vendor or hourly worker was paid in {year}.</Empty> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Payee</th><th>Type</th><th>Tax class</th><th>W-9</th><th className="num">Paid</th><th className="num">By card</th><th>What to do</th></tr></thead>
            <tbody>{P.map((p) => { const [label, tone] = STATUS[p.status]; return (
              <tr key={p.kind + p.id}><td><b>{p.legal_name || p.name}</b>{p.legal_name && p.legal_name !== p.name && <div className="small muted">{p.name}</div>}</td><td>{KIND[p.kind]}</td><td>{TAX_CLASS[p.tax_class] || <span className="muted">Not known</span>}</td>
                <td>{p.kind === 'worker' ? <span className="muted">—</span> : p.w9 ? 'On file' : <span className="bad">Missing</span>}</td><td className="num">{money2(p.paid)}</td><td className="num">{n(p.by_card) ? money2(p.by_card) : <span className="muted">—</span>}</td>
                <td><span className={`delta ${tone}`}>{label}</span></td></tr>) })}</tbody></table></div>)}
        <p className="small faint" style={{ margin: 0 }}>Crews are counted by the crew invoices paid in the year, and their W-9 comes from the crew’s documents. Vendors are counted by the payments on their bills; mark a vendor for a 1099 and record its W-9 under <Link to="/financials?tab=vendors">Vendors</Link>. Payments from a credit card are left out because the card company reports those. Hourly workers are listed by clocked hours at their rate, since their pay isn’t recorded payment by payment here: check the figure against what was actually paid. Inspection fees and anything paid outside CircuitIQ are not included. This is a worksheet, not a filing: no forms are sent, and your accountant should confirm who needs one.</p>
      </div>}

      <div className="card stack gap-s">
        <div className="card-head"><h2>Trial balance, {fmtDate(to)}</h2><ExportButtons build={() => rTrial(trial)} /></div>
        {!trial.accounts.length ? <Empty>Nothing on the books by this date.</Empty> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Account</th><th className="num">Debit</th><th className="num">Credit</th></tr></thead>
            <tbody>{trial.accounts.map((a) => <tr key={a.id}><td>{a.code} {a.name}</td><td className="num">{n(a.debit) ? money2(a.debit) : ''}</td><td className="num">{n(a.credit) ? money2(a.credit) : ''}</td></tr>)}</tbody>
            <tfoot><tr><td>Total</td><td className="num">{money2(td)}</td><td className="num">{money2(tc)}</td></tr></tfoot></table></div>)}
        {Math.abs(td - tc) >= 0.01 && <div className="callout bad">Debits and credits differ by {money2(Math.abs(td - tc))}. That should never happen; tell whoever looks after CircuitIQ.</div>}
      </div>

      <div className="card stack gap-s">
        <div className="card-head"><h2>General ledger, {year}</h2>
          <span className="row export-btns" style={{ gap: 6, marginLeft: 'auto' }}><button className="btn small" disabled={busy} onClick={() => ledgerExport('pdf')}>{Icon.file}Export PDF</button><button className="btn small" disabled={busy} onClick={() => ledgerExport('xlsx')}>{Icon.chart}Export Excel</button></span></div>
        <p className="muted" style={{ margin: 0 }}>Every entry in every account for the year, with the balance going in and coming out. It is long, so it is made when you export it. To look at one account on screen, click it on the Profit and loss or Balance sheet tab.</p>
      </div>
    </div>
  )
}
