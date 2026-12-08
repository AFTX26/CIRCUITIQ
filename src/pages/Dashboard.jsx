// Home for office staff, laid out like MyDeskCRM's: money across the top, then weather, today and what's waiting on
// you, the active jobs, the latest activity, the pipeline and each customer's load. dashboard_home() (migration 0014)
// decides what each role may see; money keys are simply absent for roles that don't see money.
import { Link, useNavigate } from 'react-router-dom'
import { rpc, useLoad } from '../lib/db'
import { money, money2, todayISO } from '../lib/format'
import { JOB_STATUS, PHASES, WO_STATUS } from '../lib/constants'
import { Loading, WORDS } from '../components/forms'
import { Icon, Pill } from '../components/ui'
import { WeatherCard } from '../components/Weather'
import { useSession } from '../lib/session'
import { MyWork } from '../components/MyWork'

const short = (n) => { const v = Number(n) || 0; return v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 10000 ? `$${Math.round(v / 1000)}K` : money(v) }
const day = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const ago = (at) => { const m = Math.max(0, Math.round((Date.now() - new Date(at)) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago` }
const TO = { work_order: '/work-orders/', job: '/jobs/', estimate: '/estimates/', crew: '/crews/' }
const TODAY_TO = { work_order: '/work-orders/', inspection: '/jobs/', task: '/jobs/', follow_up: '/leads' }

function Spark({ data }) {
  const v = (data || []).map(Number); if (v.length < 2 || !v.some((x) => x > 0)) return null
  const max = Math.max(...v), w = 76, h = 26
  return <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true"><polyline fill="none" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" points={v.map((x, i) => `${(i * w / (v.length - 1)).toFixed(1)},${(h - 3 - (x / max) * (h - 6)).toFixed(1)}`).join(' ')} /></svg>
}
const Tile = ({ k, v, s, icon, tone = 'blue', pill, pillTone, to }) => (
  <Link to={to} className="tile stat"><span className={`chip-ic ${tone}`} aria-hidden="true">{icon}</span>
    <div className="grow"><div className="k">{k}</div><div className={`v ${typeof v === 'string' && v.startsWith('-') ? 'bad' : ''}`}>{v}</div><div className="s">{s}</div></div>
    {pill && <span className={`delta ${pillTone || 'muted'}`}>{pill}</span>}</Link>
)
// this month against last month, as a signed percent
const change = (now, before) => { const a = Number(now) || 0, b = Number(before) || 0; if (!b) return null; const p = Math.round(100 * (a - b) / Math.abs(b)); return [`${p >= 0 ? '▲' : '▼'} ${Math.abs(p)}%`, p >= 0 ? 'good' : 'bad'] }
const signed = (n) => `${n < 0 ? '-' : ''}${short(Math.abs(n))}`
const KIND = [[/approval|declined|Extras/, 'Work orders'], [/Invoices|pay |billed/, 'Money'], [/paperwork|documents|Licenses/, 'Compliance'], [/Dates|Houses ready/, 'Schedule'], [/Proposals|Leads/, 'Sales']]
const kindOf = (label) => (KIND.find(([re]) => re.test(label)) || [0, 'To do'])[1]

// What the job is doing right now, in a line, and the badge that goes with it.
function jobNow(j) {
  if (j.late) return ['late', 'Behind schedule', `${PHASES[j.wo.phase]} was due ${day(j.wo.end)} · ${j.wo.crew}`]
  if (j.ready) return ['warn', 'Ready, no work order', 'A phase is ready and nobody is assigned']
  if (!j.wo) return ['muted', 'No work order yet', 'Mark a phase ready to send it to a crew']
  const w = j.wo, st = WO_STATUS[w.status]?.[0] || w.status
  const when = w.status === 'scheduled' && w.start ? ` ${day(w.start)}` : ''
  return [w.status === 'scheduled' ? 'good' : ['sent', 'date_proposed', 'complete'].includes(w.status) ? 'info' : 'muted', `${PHASES[w.phase]}: ${st}${when}`, w.crew]
}

export function Dashboard() {
  const s = useSession(); const nav = useNavigate()
  const { data: d, loading, error } = useLoad(() => rpc('dashboard_home'), [])
  const { data: demo } = useLoad(() => rpc('demo_status'), [])
  const month = todayISO().slice(0, 8) + '01'
  const { data: pl } = useLoad(() => (s.is('owner', 'pm', 'accounting') ? rpc('fin_pnl', { p_from: month, p_to: todayISO(), p_job: null }).catch(() => null) : Promise.resolve(null)), [])
  const { data: mine } = useLoad(() => rpc('my_work', { p_from: todayISO(), p_to: todayISO() }).catch(() => []), [])   // today's site visits join the Today list
  const { data: unb } = useLoad(() => (s.is('owner', 'pm', 'accounting') ? rpc('unbilled_work').catch(() => null) : Promise.resolve(null)), [])
  const { data: ren } = useLoad(() => (s.is('owner', 'pm', 'scheduler', 'accounting') ? rpc('renewals_list').catch(() => null) : Promise.resolve(null)), [])
  if (loading || error) return <Loading error={error} />
  const lapsing = (ren || []).filter((r) => r.days <= 30).length
  const readyToBill = (unb?.jobs || []).reduce((t, x) => t + (Number(x.ready_count) || 0), 0)
  const owner = s.profile.role === 'owner', first = (s.profile.full_name || '').split(' ')[0] || 'there'
  const hr = new Date().getHours(), hello = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening'
  const empty = !Object.keys(d.jobs_by_status || {}).length && !(d.leads_by_stage || []).some((x) => x.count > 0)
  const waiting = [
    ['bad', 'Work complete, waiting for your approval', d.awaiting_approval, '/work-orders?status=complete'],
    ['bad', 'Work orders declined or not answered', d.no_answer, '/work-orders?status=declined,expired'],
    ['bad', 'Invoices past due', d.overdue_invoices, '/billing'],
    ['warn', 'Payments come due and not billed', readyToBill, '/billing?tab=unbilled'],
    ['warn', 'Licenses, insurance or permits expired or due in 30 days', lapsing, '/renewals'],
    ['bad', 'Active crews blocked by paperwork', d.crews_blocked, '/crews'],
    ['warn', 'Dates the crews proposed, to confirm', d.dates_to_confirm, '/work-orders?status=date_proposed'],
    ['warn', 'Houses ready with no work order', d.ready_unassigned, '/board'],
    ['warn', 'Extras the crews asked for', d.extras_requested, '/work-orders?status=scheduled,complete,rework'],
    ['info', 'Crew pay confirmed and ready to pay', d.pay_ready, '/payables'],
    ['info', 'Proposals with no answer', d.proposals_out?.n, '/estimates'],
    ['info', 'Crew documents to review', d.docs_to_review, '/crews'],
    ['muted', 'Leads to follow up', d.follow_ups_due, '/leads'],
  ].filter((x) => x[2] > 0)
  const total = waiting.reduce((n, x) => n + x[2], 0)
  const visits = (mine || []).filter((x) => x.kind === 'visit' && x.d1 === d.today && x.status !== 'done')
  const stages = (d.leads_by_stage || []).filter((x) => !x.is_won), top = Math.max(1, ...stages.map((x) => Number(x.value) || 0))
  const m = d.billed ? { b: d.billed, c: d.collected } : null, snap = d.snapshot
  const prev = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1).toLocaleDateString('en-US', { month: 'long' })
  const leftAll = snap ? snap.all.contract - snap.all.billed : 0
  const sum = (type) => (pl?.accounts || []).filter((x) => x.type === type).reduce((n, x) => n + (Number(x.amount) || 0), 0)
  const income = sum('income'), gross = income - sum('cogs'), billedDelta = m ? change(m.b[5], m.b[4]) : null
  return (
    <div className="stack home">
      <div className="home-head">
        <div>
          <div className="small muted">{new Date(`${d.today}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} · {s.company.name}</div>
          <h1>Command Center</h1>
          <p className="muted">{hello}, {first}. {total ? `${total} thing${total === 1 ? ' is' : 's are'} waiting on you.` : 'Nothing is waiting on you.'}</p>
        </div>
        {s.is('owner', 'estimator', 'pm') && <Link className="btn primary" to="/leads">{Icon.plus} Add a lead</Link>}
      </div>
      {demo?.loaded && <div className="callout warn">You’re looking at <strong>sample data</strong>: {demo.jobs} houses and {demo.crews} crews.{owner ? <> Remove it under <Link to="/settings?tab=sample">Settings</Link> before entering real work.</> : ' The owner can remove it under Settings.'}</div>}
      {owner && demo && !demo.loaded && empty && <div className="callout">Nothing here yet. <Link to="/settings?tab=sample">Load sample data</Link> to see the system with houses, crews and work orders in it, or start with a customer and a lead.</div>}

      <div className="tiles">
        {m && <Tile icon={Icon.chart} tone="blue" k="Billed this month" v={short(m.b[5])} s={`Collected ${short(m.c[5])} · ${prev}: ${short(m.b[4])}`} pill={billedDelta?.[0]} pillTone={billedDelta?.[1]} to="/billing" />}
        {d.receivables != null && <Tile icon={Icon.receipt} tone="amber" k="Receivables" v={short(d.receivables)} s={d.overdue_invoices ? `${d.overdue_invoices} invoice${d.overdue_invoices === 1 ? '' : 's'} past due` : 'Sent and not yet paid'} pill={d.overdue_invoices ? 'Past due' : 'Current'} pillTone={d.overdue_invoices ? 'bad' : 'good'} to="/billing" />}
        <Tile icon={Icon.hardhat} tone="green" k="Active jobs" v={d.active_jobs_total} s={d.backlog != null ? `Left to bill: ${short(d.backlog)}` : 'Houses and projects under way'} to="/jobs" />
        {pl ? <Tile icon={Icon.fees} tone={gross < 0 ? 'red' : 'violet'} k="Gross profit this month" v={signed(gross)} s={income ? `${Math.round(100 * gross / income)}% margin on ${short(income)} billed` : 'Nothing billed yet this month'} pill={income ? `${Math.round(100 * gross / income)}%` : null} pillTone={gross < 0 ? 'bad' : 'good'} to="/financials?tab=reports" />
          : <Tile icon={Icon.leads} tone="violet" k="New leads, 30 days" v={d.new_leads_30} s={d.proposals_out ? `${d.proposals_out.n} proposal${d.proposals_out.n === 1 ? '' : 's'} out` : 'In the pipeline'} to="/leads" />}
      </div>
      {d.over_budget?.length > 0 && (
        <div className="callout warn"><strong>Over budget:</strong> {d.over_budget.map((j, i) => <span key={j.job_id}>{i > 0 && ', '}<Link to={`/jobs/${j.job_id}`}>J-{j.number} {j.name}</Link> ({money(j.cost)} against {money(j.budget)})</span>)}</div>
      )}

      <MyWork />

      <div className="home-3">
        <WeatherCard where={s.company.address} title="Weather" empty={<section className="card wx"><h2 className="wx-h">Weather</h2><p className="muted small" style={{ marginTop: 10 }}>Add your company’s address under {owner ? <Link to="/settings">Settings</Link> : 'Settings'} to see the week’s job-site weather here.</p></section>} />
        <section className="card"><div className="card-head"><h2>Today</h2><Link to="/board">Crew board</Link></div>
          {!d.today_items.length && !visits.length ? <p className="muted">Nothing is scheduled for today.</p> : (
            <ul className="rows">{d.today_items.map((x, i) => <li key={i}><Link to={TODAY_TO[x.kind] + (x.kind === 'follow_up' ? '' : x.id)}><b>{x.title}</b>{x.sub && <span className="small muted">{x.sub}</span>}</Link></li>)}
              {visits.map((x) => <li key={x.id}><Link to={s.is('owner', 'estimator', 'pm') ? `/leads/${x.lead_id}` : '/'}><b>{x.title}: {x.sub}</b><span className="small muted">{[x.at && new Date(x.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }), x.who, [x.address, x.city].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</span></Link></li>)}</ul>)}
        </section>
        <section className="card"><div className="card-head"><h2>Action Center</h2>{total > 0 && <span className="delta bad">{total} waiting on you</span>}</div>
          {!waiting.length ? <p className="muted">You’re caught up.</p> : (
            <ul className="waiting act">{waiting.map(([tone, label, n, to]) => <li key={label}><Link to={to}><b className={`count ${tone}`}>{n}</b><span>{label}</span><em className={`delta ${tone}`}>{kindOf(label)}</em><i className="go" aria-hidden="true">›</i></Link></li>)}</ul>)}
        </section>
      </div>

      <section>
        <div className="sec-head"><h2>Active projects <span className="muted">({d.active_jobs_total})</span></h2><Link to="/jobs">All jobs</Link></div>
        {!d.active_jobs.length ? <div className="card"><p className="muted">No active jobs yet. A job starts when a proposal is signed.</p></div> : (
          <><div className="tbl-wrap wide-only"><table className="tbl"><thead><tr><th>Project</th><th>Customer</th><th>Phase</th><th>Now</th><th style={{ width: 190 }}>% complete</th><th>Status</th></tr></thead>
            <tbody>{d.active_jobs.map((j) => { const [tone, badge, now] = jobNow(j); return (
              <tr key={j.id} className="click" onClick={() => nav(`/jobs/${j.id}`)}><td><Link to={`/jobs/${j.id}`} onClick={(e) => e.stopPropagation()}><b>J-{j.number} {j.name}</b></Link></td><td>{j.customer}{j.city ? <span className="muted"> · {j.city}</span> : null}</td>
                <td>{JOB_STATUS[j.status]?.[0]}</td><td className="muted small">{now}</td><td><div className="pctbar"><span>{Math.round(j.pct)}%</span><div className="bar"><i style={{ width: `${j.pct}%` }} /></div></div></td><td><span className={`delta ${tone === 'late' ? 'bad' : tone}`}>{badge}</span></td></tr>) })}</tbody></table></div>
          <div className="jobcards narrow-only">{d.active_jobs.map((j) => { const [tone, badge, now] = jobNow(j); return (
            <Link key={j.id} to={`/jobs/${j.id}`} className={`jobcard t-${tone}`}>
              <div className="row between"><span className="small faint">J-{j.number}</span><span className={`badge ${tone}`}>{badge}</span></div>
              <h3>{j.name}</h3>
              <div className="small muted now">{now || ' '}</div>
              <div className="bar"><i style={{ width: `${j.pct}%` }} /></div>
              <div className="foot small"><span>{JOB_STATUS[j.status]?.[0]}</span><span className="muted">{j.customer}{j.city ? ` · ${j.city}` : ''}</span></div>
            </Link>) })}</div></>)}
        {d.active_jobs_total > d.active_jobs.length && <p className="small muted" style={{ marginTop: 8 }}>{d.active_jobs_total - d.active_jobs.length} more active jobs. <Link to="/jobs">See them all</Link></p>}
      </section>

      <div className="home-3">
        <section className="card"><div className="card-head"><h2>From the field</h2>{d.wo_by_status && <Link to="/work-orders">Work orders</Link>}</div>
          {!d.feed.length ? <p className="muted">Activity on jobs and work orders shows up here.</p> : (
            <ul className="feed">{d.feed.map((a) => <li key={a.id}><span className="who" aria-hidden="true">{(a.who || 'S').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase()}</span>
              <div><div><b>{a.who || 'System'}</b> on <Link to={TO[a.entity] + a.entity_id}>{a.label}</Link></div><div>{WORDS[a.action] || a.action.replace(/_/g, ' ')}</div><div className="small faint">{ago(a.at)}</div></div></li>)}</ul>)}
        </section>
        <section className="card"><div className="card-head"><h2>Sales pipeline</h2>{s.is('owner', 'estimator', 'pm') && <Link to="/leads">Leads</Link>}</div>
          {stages.map((x) => <div className="pstage" key={x.stage}><div className="row between"><b>{x.stage}</b><span className="small muted">{x.count}{x.value > 0 ? ` · ${short(x.value)}` : ''}</span></div>
            <div className="bar"><i style={{ width: `${x.count ? Math.max(6, (Number(x.value) || 0) / top * 100) : 0}%`, background: x.color }} /></div></div>)}
          {d.win && <div className="grid2 mini">
            <div className="kpi"><div className="k">Win rate this year</div><div className="v">{d.win.decided ? `${Math.round(100 * d.win.won / d.win.decided)}%` : '—'}</div><div className="s">{d.win.won} of {d.win.decided} proposals</div></div>
            <div className="kpi"><div className="k">Proposals out</div><div className="v">{short(d.proposals_out.value)}</div><div className="s">{d.proposals_out.n} waiting for an answer</div></div></div>}
        </section>
        <section className="card"><div className="card-head"><h2>By customer</h2><Link to="/customers">Customers</Link></div>
          {!d.by_customer.length ? <p className="muted">Customers with open leads or active jobs show up here.</p> : (
            <div className="bycust"><div className="h"><span>Customer</span><span>Open leads</span><span>Active jobs</span></div>
              {d.by_customer.map((c) => <Link key={c.id} to={`/customers/${c.id}`}><span>{c.name}</span><span>{c.open_leads}</span><span>{c.active_jobs}</span></Link>)}</div>)}
        </section>
      </div>

      {snap && (
        <section className="card"><div className="card-head"><h2>Money snapshot</h2><Link to="/billing">Billing</Link></div>
          <div className="snap">
            {d.proposals_out && d.draft_estimates && <div><h3>Leads and proposals</h3><dl><dt>Proposals sent ({d.proposals_out.n})</dt><dd>{money(d.proposals_out.value)}</dd><dt>Estimates not sent ({d.draft_estimates.n})</dt><dd>{money(d.draft_estimates.value)}</dd></dl></div>}
            {[['Contracted, not started', snap.not_started], ['In construction', snap.building], ['All contracted work', snap.all]].map(([t, x]) => (
              <div key={t}><h3>{t} <span className="chip">{x.n}</span></h3><dl><dt>Contract value</dt><dd><b>{money(x.contract)}</b></dd><dt>Billed</dt><dd>{money(x.billed)}</dd><dt>Left to bill</dt><dd>{money(x.contract - x.billed)}</dd></dl>
                <div className="bar"><i style={{ width: `${x.contract > 0 ? Math.min(100, 100 * x.billed / x.contract) : 0}%` }} /></div></div>))}
          </div>
          <p className="small faint" style={{ marginTop: 10 }}>{snap.all.contract > 0 ? `${Math.round(100 * snap.all.billed / snap.all.contract)}% of contracted work is billed; ${money(leftAll)} left to bill. ` : ''}Crew pay due: {money(d.crew_pay_due)}. Receivables: {money(d.receivables)}.</p>
        </section>)}
      {d.margin_by_customer?.length > 0 && (
        <section className="card"><h2 style={{ marginBottom: 10 }}>Margin by customer</h2>
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Customer</th><th className="num">Jobs</th><th className="num">Contract</th><th className="num">Cost</th><th className="num">Margin</th></tr></thead>
            <tbody>{d.margin_by_customer.map((x) => <tr key={x.customer}><td>{x.customer}</td><td className="num">{x.jobs}</td><td className="num">{money(x.contract)}</td><td className="num">{money(x.cost)}</td>
              <td className={`num ${x.margin < 0 ? 'bad' : ''}`}>{money2(x.margin)} ({x.margin_pct}%)</td></tr>)}</tbody></table></div>
          <p className="small faint" style={{ marginTop: 8 }}>Cost includes work orders the crews have accepted but not finished.</p>
        </section>)}
    </div>
  )
}
