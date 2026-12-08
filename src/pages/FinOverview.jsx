// Financial Command Center: the year at a glance, from the same books as the Profit and loss and Balance sheet tabs.
// Six figures, revenue against costs by month, where the job costs went, each job's profit, and who owes what.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { rpc, useLoad } from '../lib/db'
import { money, money2, todayISO } from '../lib/format'
import { Loading } from '../components/forms'
import { Icon } from '../components/ui'

const sumOf = (pl, type) => (pl?.accounts || []).filter((a) => a.type === type).reduce((n, a) => n + (Number(a.amount) || 0), 0)
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const pctOf = (n, of) => (of ? Math.round(1000 * n / of) / 10 : 0)
const neg = (n) => (n < 0 ? `-${money(Math.abs(n))}` : money(n))
const COLORS = ['#1F6FEB', '#12A594', '#D97706', '#6D4AD1', '#94A3B8', '#DB2777']
const PERIODS = { year: 'This year', last: 'Last year' }

function Stat({ icon, tone, k, v, delta, good, badge, badgeTone }) {
  return (
    <div className="tile stat fin"><span className={`chip-ic ${tone}`} aria-hidden="true">{icon}</span>
      <div className="grow"><div className="k">{k}</div><div className={`v ${String(v).startsWith('-') ? 'bad' : ''}`}>{v}</div>
        {delta != null && <div className={`s ${delta >= 0 === good ? 'good' : 'bad'}`}>{delta >= 0 ? '↑' : '↓'} {Math.abs(delta)}% <span className="muted">vs. the year before</span></div>}
        {badge && <span className={`delta ${badgeTone}`} style={{ marginTop: 6 }}>{badge}</span>}</div></div>
  )
}
const versus = (now, before) => (before ? Math.round(1000 * (now - before) / Math.abs(before)) / 10 : null)

// Bars for revenue and costs by month, with gross profit as a line. Drawn by hand so nothing extra is downloaded.
function MonthChart({ months }) {
  const W = 760, H = 250, L = 56, B = 28, T = 10, top = Math.max(1, ...months.flatMap((m) => [m.rev, m.cost])), low = Math.min(0, ...months.map((m) => m.rev - m.cost))
  const step = (() => { const raw = (top - low) / 5; const p = 10 ** Math.floor(Math.log10(raw || 1)); return [1, 2, 2.5, 5, 10].map((x) => x * p).find((x) => x >= raw) || raw })()
  const lo = Math.floor(low / step) * step, hi = Math.ceil(top / step) * step || step
  const y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo)), slot = (W - L - 8) / months.length, bw = Math.min(18, slot / 2 - 4)
  const ticks = []; for (let v = lo; v <= hi + 1e-6; v += step) ticks.push(v)
  const short = (v) => (Math.abs(v) >= 1000 ? `${v < 0 ? '-' : ''}$${Math.round(Math.abs(v) / 1000)}K` : `${v < 0 ? '-' : ''}$${Math.abs(v)}`)
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="finchart" role="img" aria-label={`Revenue and costs by month. ${months.map((m) => `${m.label}: revenue ${money(m.rev)}, costs ${money(m.cost)}`).join('; ')}`}>
      {ticks.map((v) => <g key={v}><line x1={L} x2={W - 8} y1={y(v)} y2={y(v)} className={v === 0 ? 'zero' : 'grid'} /><text x={L - 8} y={y(v) + 4} textAnchor="end">{short(v)}</text></g>)}
      {months.map((m, i) => { const x = L + i * slot + slot / 2; return (
        <g key={m.label}><title>{`${m.label}: revenue ${money(m.rev)}, costs ${money(m.cost)}, gross profit ${neg(m.rev - m.cost)}`}</title>
          <rect x={x - bw - 1} width={bw} y={y(m.rev)} height={Math.max(0, y(0) - y(m.rev))} rx="2" className="rev" /><rect x={x + 1} width={bw} y={y(m.cost)} height={Math.max(0, y(0) - y(m.cost))} rx="2" className="cost" />
          <text x={x} y={H - 8} textAnchor="middle">{m.label}</text></g>) })}
      <polyline className="gp" points={months.map((m, i) => `${L + i * slot + slot / 2},${y(m.rev - m.cost)}`).join(' ')} />
      {months.map((m, i) => <circle key={m.label} className="gp-dot" cx={L + i * slot + slot / 2} cy={y(m.rev - m.cost)} r="3.5" />)}
    </svg>
  )
}

function Donut({ parts, total }) {
  const R = 54, C = 2 * Math.PI * R; let at = 0
  return (
    <svg viewBox="0 0 160 160" className="findonut" role="img" aria-label={`Job costs ${money(total)}: ${parts.map((p) => `${p.name} ${money(p.amount)}`).join(', ')}`}>
      <circle cx="80" cy="80" r={R} fill="none" stroke="var(--soft)" strokeWidth="24" />
      {total > 0 && parts.map((p, i) => { const len = C * p.amount / total; const el = <circle key={p.name} cx="80" cy="80" r={R} fill="none" stroke={COLORS[i % COLORS.length]} strokeWidth="24" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-at} transform="rotate(-90 80 80)" />; at += len; return el })}
      <text x="80" y="78" textAnchor="middle" className="big">{money(total)}</text><text x="80" y="96" textAnchor="middle">Job costs</text>
    </svg>
  )
}

export function FinOverview() {
  const [period, setPeriod] = useState('year')
  const today = todayISO(), yr = Number(today.slice(0, 4)) - (period === 'last' ? 1 : 0), to = period === 'last' ? `${yr}-12-31` : today
  const { data, loading, error } = useLoad(async () => {
    const lastMonth = period === 'last' ? 12 : Number(today.slice(5, 7))
    const spans = Array.from({ length: lastMonth }, (_, i) => [iso(new Date(yr, i, 1)), i + 1 === lastMonth && period !== 'last' ? today : iso(new Date(yr, i + 1, 0)), new Date(yr, i, 1).toLocaleDateString('en-US', { month: 'short' })])
    const [pl, before, bal, ...byMonth] = await Promise.all([
      rpc('fin_pnl', { p_from: `${yr}-01-01`, p_to: to, p_job: null }), rpc('fin_pnl', { p_from: `${yr - 1}-01-01`, p_to: `${yr - 1}${to.slice(4)}`, p_job: null }), rpc('fin_balance', { p_asof: to }),
      ...spans.map(([f, t]) => rpc('fin_pnl', { p_from: f, p_to: t, p_job: null })),
    ])
    return { pl, before, bal, months: spans.map(([, , label], i) => ({ label, rev: sumOf(byMonth[i], 'income'), cost: sumOf(byMonth[i], 'cogs') + sumOf(byMonth[i], 'expense') })) }
  }, [period])
  if (loading || error) return <Loading error={error} />
  const { pl, before, bal, months } = data
  const rev = sumOf(pl, 'income'), cogs = sumOf(pl, 'cogs'), exp = sumOf(pl, 'expense'), gross = rev - cogs, net = gross - exp
  const bRev = sumOf(before, 'income'), bCogs = sumOf(before, 'cogs'), bGross = bRev - bCogs, bNet = bGross - sumOf(before, 'expense')
  const cash = (bal.accounts || []).filter((a) => a.type === 'bank').reduce((n, a) => n + (Number(a.balance) || 0), 0)
  const owed = (bal.receivable || []), ar = owed.reduce((n, r) => n + (Number(r.open) || 0), 0)
  const parts = (pl.accounts || []).filter((a) => a.type === 'cogs' && Number(a.amount) > 0).map((a) => ({ name: a.name, amount: Number(a.amount) })).sort((a, b) => b.amount - a.amount)
  const jobs = (pl.jobs || []).map((j) => ({ ...j, income: Number(j.income) || 0, cost: Number(j.cost) || 0 })).sort((a, b) => b.income - a.income || b.cost - a.cost)
  const jInc = jobs.reduce((n, j) => n + j.income, 0), jCost = jobs.reduce((n, j) => n + j.cost, 0)
  const buckets = [['Not due yet', (d) => d <= 0, 'good'], ['1 to 30 days late', (d) => d > 0 && d <= 30, 'warn'], ['31 to 60 days', (d) => d > 30 && d <= 60, 'warn'], ['61 to 90 days', (d) => d > 60 && d <= 90, 'bad'], ['Over 90 days', (d) => d > 90, 'bad']]
    .map(([label, test, tone]) => { const rows = owed.filter((r) => test(Number(r.days) || 0)); return { label, tone, n: rows.length, amount: rows.reduce((n, r) => n + (Number(r.open) || 0), 0) } })
  const late = owed.filter((r) => Number(r.days) > 0).length
  return (
    <div className="stack">
      <div className="row between"><p className="muted" style={{ margin: 0 }}>{period === 'last' ? `January 1 to December 31, ${yr}` : `January 1 to today, ${yr}`}. Accrual method, from the same books as the other tabs.</p>
        <select className="input" style={{ width: 150 }} value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Period">{Object.entries(PERIODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
      <div className="tiles six">
        <Stat icon={Icon.chart} tone="blue" k="Revenue" v={money(rev)} delta={versus(rev, bRev)} good badge={bRev ? null : 'Invoiced in the period'} badgeTone="muted" />
        <Stat icon={Icon.hardhat} tone="red" k="Job costs" v={money(cogs)} delta={versus(cogs, bCogs)} good={false} badge={rev ? `${pctOf(cogs, rev)}% of revenue` : null} badgeTone={cogs > rev ? 'bad' : 'muted'} />
        <Stat icon={Icon.fees} tone="violet" k="Gross profit" v={neg(gross)} delta={versus(gross, bGross)} good badge={rev ? `${pctOf(gross, rev)}% margin` : null} badgeTone={gross < 0 ? 'bad' : 'good'} />
        <Stat icon={Icon.receipt} tone="violet" k="Net profit" v={neg(net)} delta={versus(net, bNet)} good badge={rev ? `${pctOf(net, rev)}% margin` : null} badgeTone={net < 0 ? 'bad' : 'good'} />
        <Stat icon={Icon.builder} tone="green" k="Cash" v={neg(cash)} badge="By the imported statements" badgeTone="muted" />
        <Stat icon={Icon.estimate} tone="blue" k="Receivables" v={money(ar)} badge={late ? `${late} past due` : owed.length ? 'All current' : 'Nothing owed'} badgeTone={late ? 'bad' : 'good'} />
      </div>
      <div className="fin-2">
        <section className="card"><div className="card-head"><h2>Revenue vs. expenses</h2><div className="legend"><i style={{ background: 'var(--blue)' }} />Revenue<i style={{ background: '#8CC1FF' }} />Expenses<i className="line" />Gross profit</div></div>
          <MonthChart months={months} /></section>
        <section className="card"><div className="card-head"><h2>Cost breakdown</h2><Link to="/financials?tab=reports">Profit and loss</Link></div>
          {!parts.length ? <p className="muted">No job costs in this period.</p> : (
            <div className="fin-cost"><Donut parts={parts} total={cogs} />
              <table className="tbl plain"><thead><tr><th>Cost category</th><th className="num">Amount</th><th className="num">% of total</th></tr></thead>
                <tbody>{parts.map((p, i) => <tr key={p.name}><td><i className="sw" style={{ background: COLORS[i % COLORS.length] }} />{p.name}</td><td className="num">{money(p.amount)}</td><td className="num">{pctOf(p.amount, cogs)}%</td></tr>)}</tbody></table></div>)}</section>
      </div>
      <div className="fin-2">
        <section className="card"><div className="card-head"><h2>Job profitability</h2><span className="small muted">Income and costs dated in the period</span></div>
          {!jobs.length ? <p className="muted">No job has income or cost in this period.</p> : (
            <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Job</th><th>Customer</th><th className="num">Revenue</th><th className="num">Job costs</th><th className="num">Gross profit</th><th className="num">Margin</th><th>Status</th></tr></thead>
              <tbody>{jobs.map((j) => { const gp = j.income - j.cost, mg = j.income ? pctOf(gp, j.income) : null; return (
                <tr key={j.job_id}><td><Link to={`/jobs/${j.job_id}?tab=costs`}><b>{j.name}</b></Link><div className="small muted">J-{j.number}</div></td><td>{j.customer}</td><td className="num">{money(j.income)}</td><td className="num">{money(j.cost)}</td>
                  <td className={`num ${gp < 0 ? 'bad' : 'good'}`}>{neg(gp)}</td><td className="num">{mg == null ? '' : <span className={`delta ${mg < 0 ? 'bad' : 'good'}`}>{mg}%</span>}</td>
                  <td><span className={`delta ${!j.income ? 'muted' : gp < 0 ? 'bad' : 'good'}`}>{!j.income ? 'Not billed yet' : gp < 0 ? 'Over cost' : 'On track'}</span></td></tr>) })}</tbody>
              <tfoot><tr><td colSpan={2}>Total ({jobs.length} job{jobs.length === 1 ? '' : 's'})</td><td className="num">{money(jInc)}</td><td className="num">{money(jCost)}</td><td className={`num ${jInc - jCost < 0 ? 'bad' : ''}`}>{neg(jInc - jCost)}</td><td className="num">{jInc ? `${pctOf(jInc - jCost, jInc)}%` : ''}</td><td /></tr></tfoot></table></div>)}</section>
        <section className="card"><div className="card-head"><h2>Aging receivables</h2><Link to="/billing">Billing</Link></div>
          <p className="small muted" style={{ marginTop: 0 }}>{money2(ar)} outstanding across {owed.length} invoice{owed.length === 1 ? '' : 's'}</p>
          <table className="tbl plain"><thead><tr><th>Age</th><th className="num">Amount</th><th className="num">% of total</th><th className="num">Invoices</th></tr></thead>
            <tbody>{buckets.map((b) => <tr key={b.label}><td><i className={`dot ${b.tone}`} /> {b.label}</td><td className="num">{money(b.amount)}</td><td className="num">{pctOf(b.amount, ar)}%</td><td className="num">{b.n}</td></tr>)}</tbody>
            <tfoot><tr><td>Total</td><td className="num">{money(ar)}</td><td className="num">{ar ? '100%' : '0%'}</td><td className="num">{owed.length}</td></tr></tfoot></table></section>
      </div>
    </div>
  )
}
