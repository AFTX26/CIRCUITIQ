// Hours for pay: for a pay period, each hourly worker's hours from the time clock and what they come to at their
// rate, ready for whoever writes the checks. Nobody is paid from here and no taxes are worked out. Hourly workers
// paid on a 1099 get no overtime split; turn it on for anyone on a payroll (hours past 40 in a Monday-to-Sunday week).
import { useState } from 'react'
import { db, q, useLoad } from '../lib/db'
import { useSession } from '../lib/session'
import { dayISO, fmtDate, money2, todayISO } from '../lib/format'
import { Loading } from '../components/forms'
import { Icon, useToast } from '../components/ui'
import { ExportButtons } from './Reports'

const D = (iso) => new Date(`${iso}T12:00:00`), ISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const plus = (iso, n) => { const d = D(iso); d.setDate(d.getDate() + n); return ISO(d) }
const monday = (iso) => plus(iso, -((D(iso).getDay() + 6) % 7))
const r2 = (n) => Math.round(n * 100) / 100

export function Payroll() {
  const s = useSession(); const toast = useToast(); const today = todayISO()
  const [from, setFrom] = useState(plus(monday(today), -7)), [to, setTo] = useState(plus(monday(today), -1)), [split, setSplit] = useState(false)
  const { data, loading, error } = useLoad(async () => {
    // whole weeks around the period, so overtime in a week the period cuts through is still counted right
    const [entries, people, jobs] = await Promise.all([q(db('time_entries').select('id, employee_id, job_id, clock_in, clock_out, hours, hourly_cost, approved_at').gte('clock_in', `${monday(from)}T00:00:00`).lte('clock_in', `${plus(monday(to), 6)}T23:59:59`).order('clock_in')),
      q(db('profiles').select('id, full_name, email, role, hourly_cost')), q(db('job_directory').select('id, number, name'))])
    return { entries, people, jobs }
  }, [from, to])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const who = Object.fromEntries(data.people.map((p) => [p.id, p])), job = Object.fromEntries(data.jobs.map((j) => [j.id, `J-${j.number} ${j.name}`]))
  // walk each person's entries in time order; within each Monday-to-Sunday week the first 40 hours are regular
  const by = {}
  for (const e of data.entries) {
    if (e.hours == null) continue
    const day = dayISO(e.clock_in), p = (by[e.employee_id] ||= { id: e.employee_id, weeks: {}, reg: 0, ot: 0, cost: 0, open: 0, days: [] }), wk = monday(day), used = p.weeks[wk] || 0, h = Number(e.hours) || 0
    const reg = split ? Math.max(0, Math.min(h, 40 - used)) : h, ot = h - reg; p.weeks[wk] = used + h
    if (day < from || day > to) continue
    p.reg += reg; p.ot += ot; p.cost += h * (Number(e.hourly_cost) || 0); if (!e.approved_at) p.open += 1
    p.days.push({ day, job: job[e.job_id] || '', reg, ot })
  }
  const rows = Object.values(by).filter((p) => p.reg + p.ot > 0).sort((a, b) => (who[a.id]?.full_name || '').localeCompare(who[b.id]?.full_name || ''))
  const stillOn = data.entries.filter((e) => e.hours == null && dayISO(e.clock_in) >= from && dayISO(e.clock_in) <= to).length, unapproved = rows.reduce((n, p) => n + p.open, 0)
  const name = (id) => who[id]?.full_name || who[id]?.email || 'Employee', span = `Pay period ${fmtDate(from)} through ${fmtDate(to)}`
  const tot = (k) => r2(rows.reduce((n, p) => n + p[k], 0))
  const basis = split ? 'Hours from the time clock; overtime past 40 hours in a Monday-to-Sunday week' : 'Hours from the time clock, at each person’s rate per hour'
  const hourCols = split ? [{ label: 'Regular hours', num: true }, { label: 'Overtime hours', num: true }, { label: 'Total hours', num: true }] : [{ label: 'Hours', num: true }]
  const hours = (reg, ot) => (split ? [r2(reg), r2(ot), r2(reg + ot)] : [r2(reg + ot)])
  const summary = () => ({ title: 'Hours for Pay Summary', subtitle: span, basis, columns: [{ label: 'Worker', width: 2.6 }, { label: 'Email', width: 2.4 }, { label: 'Period start', width: 1.2 }, { label: 'Period end', width: 1.2 }, ...hourCols, { label: 'Amount at rate', num: true }],
    rows: [...rows.map((p) => ({ kind: 'row', indent: 0, cells: [name(p.id), who[p.id]?.email || '', from, to, ...hours(p.reg, p.ot), r2(p.cost)] })), { kind: 'grand', cells: ['Total', '', '', '', ...hours(tot('reg'), tot('ot')), tot('cost')] }] })
  const detail = () => ({ title: 'Hours for Pay Detail', subtitle: span, basis, columns: [{ label: 'Worker and day', width: 2.4 }, { label: 'Job', width: 2.8 }, ...hourCols],
    rows: rows.flatMap((p) => [{ kind: 'section', cells: [name(p.id), '', ...hourCols.map(() => '')] }, ...p.days.map((d) => ({ kind: 'row', cells: [fmtDate(d.day), d.job, ...hours(d.reg, d.ot)] })), { kind: 'total', cells: [`Total ${name(p.id)}`, '', ...hours(p.reg, p.ot)] }, { kind: 'gap' }]) })
  const csv = async () => { const { reportCsv } = await import('../lib/reportExport'); reportCsv({ company: s.company?.name || '', ...summary() }); toast('Saved as a CSV file') }
  const preset = (a, b) => { setFrom(a); setTo(b) }
  const all = r2(tot('reg') + tot('ot'))
  return (
    <div className="stack">
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <label className="row small muted" style={{ gap: 6 }}>From <input type="date" className="input" style={{ width: 160 }} value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} aria-label="Pay period start" /></label>
        <label className="row small muted" style={{ gap: 6 }}>through <input type="date" className="input" style={{ width: 160 }} value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} aria-label="Pay period end" /></label>
        <button className="btn small" onClick={() => preset(plus(monday(today), -7), plus(monday(today), -1))}>Last week</button><button className="btn small" onClick={() => preset(plus(monday(today), -14), plus(monday(today), -1))}>Last two weeks</button><button className="btn small" onClick={() => preset(monday(today), today)}>This week</button>
        <label className="check" style={{ minHeight: 0 }}><input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />Split out overtime past 40 hours a week</label>
        <ExportButtons reports={[['Hours summary', summary], ['Hours by day and job', detail]]} /><button className="btn small" disabled={!rows.length} onClick={csv}>{Icon.file}Export CSV</button>
      </div>
      {(unapproved > 0 || stillOn > 0) && <div className="callout warn" role="status">{unapproved > 0 && <>{unapproved} time entr{unapproved === 1 ? 'y is' : 'ies are'} not approved yet. Approve them on the Time clock tab before paying on these hours. </>}{stillOn > 0 && <>{stillOn} {stillOn === 1 ? 'person is' : 'people are'} still clocked in, so those hours aren’t counted yet.</>}</div>}
      <div className="tiles">
        <div className="kpi"><div className="k">Workers with hours</div><div className="v">{rows.length}</div><div className="s">{span}</div></div>
        {split ? <><div className="kpi"><div className="k">Regular hours</div><div className="v">{tot('reg').toFixed(2)}</div><div className="s">Up to 40 in each week</div></div>
          <div className={`kpi ${tot('ot') ? 'alert' : ''}`}><div className="k">Overtime hours</div><div className="v">{tot('ot').toFixed(2)}</div><div className="s">Past 40 in a Monday-to-Sunday week</div></div></>
          : <div className="kpi"><div className="k">Hours</div><div className="v">{all.toFixed(2)}</div><div className="s">All clocked hours in the period</div></div>}
        <div className="kpi"><div className="k">Amount at rate</div><div className="v">{money2(tot('cost'))}</div><div className="s">Hours times each person’s rate per hour</div></div>
      </div>
      <div className="card">{!rows.length ? <p className="muted" style={{ margin: 0 }}>No clocked hours in this pay period.</p> : (
        <div className="tbl-wrap"><table className="tbl pay-tbl"><thead><tr><th>Worker</th>{split ? <><th className="num">Regular hours</th><th className="num">Overtime hours</th><th className="num">Total hours</th></> : <th className="num">Hours</th>}<th className="num">Amount at rate</th><th className="num">Days worked</th><th>Approved</th></tr></thead>
          <tbody>{rows.map((p) => <tr key={p.id}><td><b>{name(p.id)}</b><div className="small muted">{who[p.id]?.email}</div></td>{split && <><td className="num">{p.reg.toFixed(2)}</td><td className={`num ${p.ot ? 'bad' : ''}`}>{p.ot.toFixed(2)}</td></>}<td className="num"><b>{(p.reg + p.ot).toFixed(2)}</b></td><td className="num">{money2(p.cost)}</td><td className="num">{new Set(p.days.map((d) => d.day)).size}</td>
            <td>{p.open ? <span className="delta warn">{p.open} to approve</span> : <span className="delta good">All approved</span>}</td></tr>)}</tbody>
          <tfoot><tr><td>Total</td>{split && <><td className="num">{tot('reg').toFixed(2)}</td><td className="num">{tot('ot').toFixed(2)}</td></>}<td className="num">{all.toFixed(2)}</td><td className="num">{money2(tot('cost'))}</td><td /><td /></tr></tfoot></table></div>)}</div>
      <p className="small faint" style={{ margin: 0 }}>Nobody is paid from here and no taxes are worked out. The amount is hours times the rate on each person’s record at the time they clocked in, with no overtime premium. Workers paid on a 1099 are not owed overtime, so the split is off unless you tick it; tick it for anyone on a payroll, and note that your state or a union agreement may count overtime differently. What each person was paid for the year is on Financials, Year end.</p>
    </div>
  )
}
