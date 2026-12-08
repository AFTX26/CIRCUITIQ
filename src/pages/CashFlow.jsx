// Cash flow forecast: cash today, then week by week what is due in and due out, from what is already in the books.
// In: invoices sent and not paid, on their due dates, and payments on the billing schedules not yet invoiced, a set
// number of days after each is expected to come due. Out: open bills on their due dates, crew invoices on the pay
// Friday, crew work finished or committed but not invoiced yet, and overhead at the pace of the last 90 days.
// Nothing here is saved; the controls on the right only change the picture.
import { useState } from 'react'
import { db, q, rpc, useLoad } from '../lib/db'
import { fmtDate, money, todayISO } from '../lib/format'
import { Loading } from '../components/forms'
import { Icon } from '../components/ui'
import { payDate } from './crew/CrewPortal'

const D = (iso) => new Date(`${iso}T12:00:00`), ISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const plus = (iso, n) => { const d = D(iso); d.setDate(d.getDate() + n); return ISO(d) }
const n = (v) => Number(v) || 0, neg = (v) => (v < 0 ? `(${money(Math.abs(v))})` : money(v))
const nextFriday = (iso) => { const d = D(iso); d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7)); return ISO(d) }

export function CashFlow() {
  const today = todayISO()
  const [span, setSpan] = useState(90), [rate, setRate] = useState(95), [late, setLate] = useState(0), [floor, setFloor] = useState(0), [opx, setOpx] = useState(0), [payDays, setPayDays] = useState(14), [sched, setSched] = useState(true)
  const { data, loading, error } = useLoad(async () => {
    const [bal, inv, bills, crew, wos, pl, unb] = await Promise.all([rpc('fin_balance', { p_asof: today }),
      q(db('invoices').select('id, number, due_date, total, paid_amount, job_id').eq('status', 'sent')), rpc('fin_bills').then((r) => (r?.bills || []).filter((b) => b.status === 'open')),
      q(db('crew_invoices').select('id, amount, status, confirmed_at, created_at').in('status', ['pending_confirm', 'confirmed', 'scheduled'])),
      q(db('work_orders').select('id, number, status, total_amount, completed_at, scheduled_end, scheduled_start, target_end').in('status', ['accepted', 'scheduled', 'complete'])),
      rpc('fin_pnl', { p_from: plus(today, -90), p_to: today, p_job: null }), rpc('unbilled_work').catch(() => ({ jobs: [], upcoming: [] }))])
    return { bal, inv, bills, crew, wos, pl, unb }
  }, [])
  if (loading || error) return <Loading error={error} />
  const cash = (data.bal.accounts || []).filter((a) => a.type === 'bank').reduce((t, a) => t + n(a.balance), 0)
  const overheadWeek = (data.pl.accounts || []).filter((a) => a.type === 'expense').reduce((t, a) => t + n(a.amount), 0) / (90 / 7) * (1 + opx / 100)
  const weeks = Math.ceil(span / 7), start = today
  const wk = (iso) => Math.max(0, Math.min(weeks - 1, Math.floor((D(iso < today ? today : iso) - D(start)) / (7 * 864e5))))   // anything already past due lands in the first week
  const rows = Array.from({ length: weeks }, (_, i) => ({ from: plus(start, i * 7), to: plus(start, i * 7 + 6), ar: 0, tobill: 0, bills: 0, crew: 0, overhead: overheadWeek }))
  const inRange = (iso) => iso <= plus(start, weeks * 7 - 1)
  let arLater = 0, pastDue = 0
  for (const i of data.inv) { const open = n(i.total) - n(i.paid_amount); if (open <= 0) continue; if (i.due_date && i.due_date < today) pastDue += open; const when = plus(i.due_date && i.due_date > today ? i.due_date : today, late); if (inRange(when)) rows[wk(when)].ar += open * rate / 100; else arLater += open }
  // payments on the billing schedules with no sent invoice yet: billed when expected (now, if already due), paid some days after
  let undated = 0, schedLater = 0
  for (const u of (sched ? data.unb.upcoming : [])) { const amt = n(u.amount); if (amt <= 0) continue; const due = u.ready ? today : u.expected_on; if (!due) { undated += amt; continue } const when = plus(due > today ? due : today, payDays + late); if (inRange(when)) rows[wk(when)].tobill += amt * rate / 100; else schedLater += amt }
  for (const b of data.bills) { const open = n(b.total) - n(b.paid_amount); if (open <= 0) continue; const when = b.due_date || b.bill_date || today; if (inRange(when)) rows[wk(when)].bills += open }
  for (const c of data.crew) { const when = nextFriday(plus(today, c.status === 'pending_confirm' ? 7 : 0)); if (inRange(when)) rows[wk(when)].crew += n(c.amount) }
  for (const w of data.wos) { const done = w.completed_at || w.scheduled_end || w.scheduled_start || w.target_end; if (!done) continue; const when = ISO(payDate(w.completed_at || `${done}T12:00:00`)); if (inRange(when)) rows[wk(when)].crew += n(w.total_amount) }
  let run = cash; for (const r of rows) { r.begin = run; r.out = r.bills + r.crew + r.overhead; run = r.begin + r.ar + r.tobill - r.out; r.end = run }
  const tot = (k) => rows.reduce((t, r) => t + r[k], 0), low = rows.reduce((m, r) => (r.end < m.end ? r : m), rows[0]), short = rows.find((r) => r.end < floor)
  const risks = [
    short && { tone: 'bad', tag: 'High', h: 'Projected shortfall', p: `Cash is projected to fall to ${neg(short.end)} in the week of ${fmtDate(short.from)}, below the ${money(floor)} minimum.` },
    pastDue > 0 && { tone: 'warn', tag: 'Medium', h: 'Receivables already past due', p: `${money(pastDue)} is past its due date. The forecast counts it as collected ${late ? `${late} days from today` : 'this week'}; if it isn’t, cash is lower by that much.` },
    (() => { const big = data.bills.map((b) => ({ ...b, open: n(b.total) - n(b.paid_amount) })).filter((b) => b.open > 0 && inRange(b.due_date || today)).sort((a, b) => b.open - a.open)[0]; return big && big.open >= Math.max(2500, 0.1 * Math.max(0, cash)) ? { tone: 'warn', tag: 'Medium', h: 'Large bill coming due', p: `${money(big.open)} is due ${big.due_date ? fmtDate(big.due_date) : 'now'}${big.number ? ` (bill ${big.number})` : ''}.` } : null })(),
    undated > 0 && { tone: 'info', tag: 'Low', h: 'Scheduled payments with no date', p: `${money(undated)} on billing schedules has no expected date (no work on the calendar yet, or it waits on the office) and is not counted.` },
    arLater > 0 && { tone: 'info', tag: 'Low', h: 'Receivables beyond this window', p: `${money(arLater)} of sent invoices falls due after these ${span} days and is not counted.` },
  ].filter(Boolean)
  // the balance line
  const W = 760, H = 220, L = 60, B = 26, T = 12, pts = [cash, ...rows.map((r) => r.end)], hi = Math.max(...pts, floor, 1), lo = Math.min(...pts, floor, 0), y = (v) => T + (H - T - B) * (1 - (v - lo) / ((hi - lo) || 1)), x = (i) => L + (W - L - 12) * i / (pts.length - 1)
  const k = (v) => `${v < 0 ? '-' : ''}$${Math.abs(v) >= 1000 ? `${Math.round(Math.abs(v) / 1000)}K` : Math.round(Math.abs(v))}`
  const Fig = ({ icon, tone, label, v, sub, bad }) => <div className="tile stat fin row-tile"><span className={`chip-ic ${tone}`} aria-hidden="true">{icon}</span><div className="grow"><div className="k">{label}</div><div className={`v ${bad ? 'bad' : ''}`}>{v}</div><div className="s">{sub}</div></div></div>
  return (
    <div className="stack">
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}><p className="muted" style={{ margin: 0 }}>What is already in the books, laid out week by week from today. A forecast, not a promise.</p>
        <div className="seg" role="group" aria-label="How far ahead">{[30, 60, 90].map((d) => <button key={d} className={span === d ? 'on' : ''} aria-pressed={span === d} onClick={() => setSpan(d)}>{d} days</button>)}</div></div>
      <div className="tiles">
        <Fig icon={Icon.builder} tone="blue" label="Cash on hand" v={neg(cash)} sub="Bank accounts, by the books today" bad={cash < 0} />
        <Fig icon={Icon.chart} tone="green" label="Forecast inflows" v={money(tot('ar') + tot('tobill'))} sub={tot('tobill') > 0 ? `${money(tot('ar'))} sent invoices, ${money(tot('tobill'))} still to bill, at ${rate}%` : `Sent invoices due in the next ${span} days, at ${rate}%`} />
        <Fig icon={Icon.receipt} tone="red" label="Forecast outflows" v={money(tot('out'))} sub="Bills, crew pay and overhead" />
        <Fig icon={Icon.fees} tone={run < floor ? 'red' : 'violet'} label="Projected ending cash" v={neg(run)} sub={`On ${fmtDate(rows[rows.length - 1].to)} · lowest ${neg(low.end)} week of ${fmtDate(low.from)}`} bad={run < floor} />
      </div>
      <div className="fin-2 cash-2">
        <section className="card"><div className="card-head"><h2>Cash balance forecast</h2><div className="legend"><i className="line" style={{ background: 'var(--blue)' }} />Projected balance{floor > 0 && <><i className="line" style={{ background: 'var(--bad)' }} />Minimum</>}</div></div>
          <svg viewBox={`0 0 ${W} ${H}`} className="finchart" role="img" aria-label={`Projected cash by week: ${rows.map((r) => `${fmtDate(r.from)} ${neg(r.end)}`).join('; ')}`}>
            {[lo, (lo + hi) / 2, hi].map((v) => <g key={v}><line x1={L} x2={W - 12} y1={y(v)} y2={y(v)} className="grid" /><text x={L - 8} y={y(v) + 4} textAnchor="end">{k(v)}</text></g>)}
            {lo < 0 && <line x1={L} x2={W - 12} y1={y(0)} y2={y(0)} className="zero" />}
            {floor > 0 && <line x1={L} x2={W - 12} y1={y(floor)} y2={y(floor)} stroke="var(--bad)" strokeDasharray="5 4" />}
            <polyline fill="none" stroke="var(--blue)" strokeWidth="2.5" points={pts.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
            {pts.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r="3.5" fill="var(--surface)" stroke={v < floor ? 'var(--bad)' : 'var(--blue)'} strokeWidth="2"><title>{i ? `Week of ${fmtDate(rows[i - 1].from)}: ends ${neg(v)}` : `Today: ${neg(v)}`}</title></circle>)}
            {pts.map((v, i) => (i % Math.ceil(pts.length / 7) === 0 ? <text key={i} x={x(i)} y={H - 6} textAnchor="middle">{i ? fmtDate(rows[i - 1].to).replace(/, \d{4}$/, '') : 'Today'}</text> : null))}
          </svg></section>
        <section className="card stack gap-s"><div className="card-head"><h2>What if</h2></div>
          <label className="field-row"><span>Share of receivables collected</span><span className="row" style={{ gap: 4 }}><input className="input" type="number" min="0" max="100" value={rate} onChange={(e) => setRate(Math.max(0, Math.min(100, n(e.target.value))))} style={{ width: 80 }} aria-label="Share of receivables collected, percent" />%</span></label>
          <label className="field-row"><span>Customers pay late by</span><select className="input" style={{ width: 130 }} value={late} onChange={(e) => setLate(n(e.target.value))} aria-label="Customers pay late by">{[[0, 'On the due date'], [15, '15 days'], [30, '30 days'], [45, '45 days']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <label className="check" style={{ minHeight: 0 }}><input type="checkbox" checked={sched} onChange={(e) => setSched(e.target.checked)} />Count payments on billing schedules not yet invoiced</label>
          {sched && <label className="field-row"><span>Days from billing to payment</span><input className="input" type="number" min="0" max="120" value={payDays} onChange={(e) => setPayDays(Math.max(0, Math.min(120, n(e.target.value))))} style={{ width: 80 }} aria-label="Days from billing to payment" /></label>}
          <label className="field-row"><span>Overhead change</span><span className="row" style={{ gap: 4 }}><input className="input" type="number" value={opx} onChange={(e) => setOpx(n(e.target.value))} style={{ width: 80 }} aria-label="Overhead change, percent" />%</span></label>
          <label className="field-row"><span>Minimum cash to keep</span><span className="row" style={{ gap: 4 }}>$<input className="input" type="number" min="0" step="1000" value={floor} onChange={(e) => setFloor(Math.max(0, n(e.target.value)))} style={{ width: 110 }} aria-label="Minimum cash to keep, dollars" /></span></label>
          <p className="small faint" style={{ margin: 0 }}>These only change this page. Overhead runs at {money(overheadWeek)} a week, the pace of the last 90 days.</p>
          <div className="card-head" style={{ marginTop: 6 }}><h2>Cash risks</h2></div>
          {!risks.length ? <p className="muted" style={{ margin: 0 }}>Nothing stands out in this window.</p> : risks.map((r) => <div key={r.h} className="risk"><div className="row between"><b>{r.h}</b><span className={`delta ${r.tone}`}>{r.tag}</span></div><p className="small muted" style={{ margin: '2px 0 0' }}>{r.p}</p></div>)}
        </section>
      </div>
      <div className="card"><div className="card-head"><h2>Week by week</h2><span className="small muted">Next {span} days</span></div>
        <div className="tbl-wrap"><table className="tbl cash-tbl"><thead><tr><th>Week of</th><th className="num">Starts with</th><th className="num">Receivables in</th><th className="num">To be billed</th><th className="num">Bills</th><th className="num">Crew pay</th><th className="num">Overhead</th><th className="num">Ends with</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.from}><td>{fmtDate(r.from)}</td><td className="num">{neg(r.begin)}</td><td className="num good">{r.ar ? money(r.ar) : '—'}</td><td className="num good">{r.tobill ? money(r.tobill) : '—'}</td><td className="num">{r.bills ? neg(-r.bills) : '—'}</td><td className="num">{r.crew ? neg(-r.crew) : '—'}</td><td className="num">{r.overhead ? neg(-r.overhead) : '—'}</td><td className={`num ${r.end < floor ? 'bad' : ''}`}><b>{neg(r.end)}</b></td></tr>)}</tbody>
          <tfoot><tr><td>Total</td><td className="num">{neg(cash)}</td><td className="num">{money(tot('ar'))}</td><td className="num">{money(tot('tobill'))}</td><td className="num">{neg(-tot('bills'))}</td><td className="num">{neg(-tot('crew'))}</td><td className="num">{neg(-tot('overhead'))}</td><td className="num">{neg(run)}</td></tr></tfoot></table></div>
        <p className="small faint" style={{ marginBottom: 0 }}>Counted: invoices already sent, payments on billing schedules not yet invoiced (when that box is ticked), open bills, crew invoices and crew work finished or on the calendar (paid on the usual pay Friday), and overhead at its recent pace. Not counted: jobs with no billing schedule, scheduled payments with no expected date, payroll for hourly employees, loan or tax payments, and anything not yet entered.</p></div>
    </div>
  )
}
