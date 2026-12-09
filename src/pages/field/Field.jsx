// The field app for in-house hourly employees: today's schedule, the time clock, and on each job the plans, a daily
// report, a material request and photos. An employee sees job names and addresses, never contract amounts.
import { MyWork } from '../../components/MyWork'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act, uploadFile, openFile } from '../../lib/db'
import { FormModal, Loading } from '../../components/forms'
import { BackLink, Field, Icon, Pill, useToast } from '../../components/ui'
import { useSession } from '../../lib/session'
import { sendOrQueue, useOutbox } from '../../lib/offline'
import { PHASES } from '../../lib/constants'
import { dayISO, fmtDate, todayISO } from '../../lib/format'

const where = () => new Promise((res) => {
  if (!navigator.geolocation) { res({}); return }
  navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }), () => res({}), { timeout: 6000, maximumAge: 60000 })
})
const clockTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

const hms = (ms) => { const t = Math.max(0, Math.floor(ms / 1000)); return `${String(Math.floor(t / 3600)).padStart(2, '0')}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}` }
const directions = (j) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent([j?.address, j?.city].filter(Boolean).join(', '))}`
const hello = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening' }

// The time clock itself, used on Today (compact) and on the Time tab (with the large running clock).
function ClockCard({ big, onChange }) {
  const toast = useToast(); const today = todayISO(); const out = useOutbox(); const s = useSession()
  const [dlg, setDlg] = useState(false); const [busy, setBusy] = useState(false); const [note, setNote] = useState(''); const [, setNow] = useState(0)
  const { data, reload } = useLoad(async () => {
    const [open, items, jobs, codes] = await Promise.all([q(db('time_entries').select('*').is('clock_out', null).maybeSingle()), q(db('schedule_items').select('job_id, cost_code_id').eq('work_date', today).limit(1)),
      q(db('job_directory').select('id, number, name, address, city, status').order('number', { ascending: false })), q(db('cost_codes').select('id, code, name').eq('active', true).order('code'))])
    return { open, items, jobs, codes }
  }, [], { cache: 'clock' })
  useEffect(() => { if (out.sent) reload() }, [out.sent]) // eslint-disable-line react-hooks/exhaustive-deps
  // while clocked in, and only if the owner turned it on, tell the office where this phone is every few minutes
  const sharing = Boolean(s.company?.share_locations && data?.open)
  useEffect(() => {
    if (!sharing) return undefined
    const ping = async () => { const g = await where(); if (g.lat != null) rpc('location_ping', { p_lat: g.lat, p_lng: g.lng, p_accuracy: g.acc ?? null }).catch(() => {}) }
    ping(); const t = setInterval(ping, 180000); return () => clearInterval(t)
  }, [sharing])
  useEffect(() => { const t = setInterval(() => setNow((n) => n + 1), big ? 1000 : 30000); return () => clearInterval(t) }, [big])
  if (!data) return <div className="card"><p className="muted" style={{ margin: 0 }}>Loading the clock…</p></div>
  const done = () => { reload(); onChange?.() }
  // taps still waiting to send count: a clock-in made with no signal shows as clocked in
  let open = data.open; for (const it of out.items) { if (it.error) continue; if (it.name === 'clock_in') open = { clock_in: it.args.p_at, job_id: it.args.p_job, phase: it.args.p_phase, waiting: true }; else if (it.name === 'clock_out') open = null }
  const j = open && data.jobs.find((x) => x.id === open.job_id)
  const clockIn = async (v) => { const at = new Date().toISOString(), g = await where(), args = { p_job: v.job_id, p_phase: v.phase, p_cost_code: v.cost_code_id || null, p_lat: g.lat ?? null, p_lng: g.lng ?? null }
    const r = await sendOrQueue({ kind: 'rpc', name: 'clock_in', args: { ...args, p_at: at }, label: 'Clock in' }, () => rpc('clock_in', args)); toast(r.queued ? 'Clocked in. It sends when you have signal.' : 'Clocked in'); done() }
  const clockOut = async () => { setBusy(true); const at = new Date().toISOString(), g = await where(), args = { p_note: note, p_lat: g.lat ?? null, p_lng: g.lng ?? null }
    const ok = await act(toast, async () => { const r = await sendOrQueue({ kind: 'rpc', name: 'clock_out', args: { ...args, p_at: at }, label: 'Clock out' }, () => rpc('clock_out', args)); toast(r.queued ? 'Clocked out. It sends when you have signal.' : 'Clocked out') }); setBusy(false); if (ok) { setNote(''); done() } }
  const ms = open ? Date.now() - new Date(open.clock_in).getTime() : 0, mins = Math.floor(ms / 60000)
  return (
    <>
      {open ? <>
        <div className="card stack gap-s"><div className="row between"><span className="small muted">Current job</span><span className={`delta ${open.waiting ? 'warn' : 'good'}`}>● Clocked in{open.waiting ? ', waiting to send' : ''}</span></div>
          <strong className="clock-job">{j ? j.name : 'Job'}</strong><div className="small muted">{j ? [`J-${j.number}`, j.address, j.city].filter(Boolean).join(' · ') : ''}{` · ${PHASES[open.phase] || ''}`}</div>
          {!big && <div className="row between"><span className="small muted">Since {clockTime(open.clock_in)}</span><strong className="pay-big">{Math.floor(mins / 60)}:{String(mins % 60).padStart(2, '0')}</strong></div>}</div>
        {big && <div className="clock-face" role="timer" aria-label="Time on this job"><span className="small">Time on job</span><b>{hms(ms)}</b><span className="small">Started {new Date(open.clock_in).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></div>}
        <div className="card stack gap-s"><Field label="Note" hint="optional"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you worked on" /></Field>
          <button className="btn primary big" disabled={busy} onClick={clockOut}>Clock out</button>
          {s.company?.share_locations && <p className="small muted" style={{ margin: 0 }}>Your location is shared with the office while you are clocked in and this app is open. It stops when you clock out.</p>}</div></>
        : <div className="card clock-off"><span className="chip-ic blue" aria-hidden="true">{Icon.history}</span><div className="grow"><span className="small muted">Session</span><strong>Not clocked in</strong></div><button className="btn primary big" onClick={() => setDlg(true)}>Clock in</button></div>}
      {dlg && <FormModal title="Clock in" saveLabel="Clock in" onClose={() => setDlg(false)} onSave={clockIn} initial={{ job_id: data.items[0]?.job_id, cost_code_id: data.items[0]?.cost_code_id }}
        fields={[{ key: 'job_id', label: 'Job', type: 'select', required: true, options: data.jobs.filter((x) => !['closed', 'canceled'].includes(x.status)).map((x) => [x.id, `J-${x.number} ${x.name}`]), span2: true }, { key: 'phase', label: 'Phase', type: 'select', required: true, options: PHASES, default: 'rough' }, { key: 'cost_code_id', label: 'Cost code', type: 'select', options: data.codes.map((c) => [c.id, `${c.code} ${c.name}`]) }]}>
        <p className="small muted" style={{ margin: 0 }}>Your location is recorded with the clock-in if your phone allows it.</p></FormModal>}
    </>
  )
}

export function FieldHome() {
  const s = useSession(); const toast = useToast(); const today = todayISO()
  const { data, loading, error, reload } = useLoad(async () => {
    const [items, jobs] = await Promise.all([q(db('schedule_items').select('*').gte('work_date', today).order('work_date').limit(40)), q(db('job_directory').select('id, number, name, address, city, status').order('number', { ascending: false }))])
    return { items, jobs }
  }, [], { cache: 'home' })
  if (loading || error) return <Loading error={error} />
  const job = Object.fromEntries(data.jobs.map((j) => [j.id, j])); const openJobs = data.jobs.filter((j) => !['closed', 'canceled'].includes(j.status))
  const mine = data.items.filter((i) => i.work_date === today); const later = data.items.filter((i) => i.work_date > today)
  const tick = (i, done) => act(toast, () => rpc('schedule_item_done', { p_id: i.id, p_done: done })).then(reload)
  const phone = s.company?.phone
  const Assign = ({ i, kicker, tone }) => { const j = job[i.job_id]; return (
    <div className="card stack gap-s assign"><div className="row between"><span className="small muted">{kicker}</span><span className={`delta ${tone}`}>{i.done ? 'Done' : i.work_date === today ? 'Today' : 'Upcoming'}</span></div>
      <Link to={`/field/jobs/${i.job_id}`} className="assign-job">{j ? `J-${j.number} ${j.name}` : 'Job'}</Link>
      <div className="small muted">{fmtDate(i.work_date)}{Number(i.hours_planned) ? ` · ${Number(i.hours_planned)} h planned` : ''}</div>{j?.address && <div className="small muted">{[j.address, j.city].filter(Boolean).join(', ')}</div>}
      {i.task && <div className="assign-task">{i.task}</div>}
      {i.work_date === today && <><div className="row" style={{ gap: 8 }}>{j?.address && <a className="btn primary grow" href={directions(j)} target="_blank" rel="noreferrer">Get directions</a>}{phone && <a className="btn" href={`tel:${phone}`}>Call office</a>}</div>
        <label className="check"><input type="checkbox" checked={i.done} onChange={(e) => tick(i, e.target.checked)} />Done</label></>}
    </div>) }
  return (
    <>
      <div><h1>{hello()}, {(s.profile.full_name || '').split(' ')[0] || 'there'}</h1><p className="muted" style={{ margin: 0 }}>{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}. Here’s your day.</p></div>
      <ClockCard />
      {!mine.length && <div className="card"><p className="muted" style={{ margin: 0 }}>Nothing scheduled for you today.</p></div>}
      {mine.map((i, n) => <Assign key={i.id} i={i} kicker={n ? 'Also today' : 'Current assignment'} tone={i.done ? 'good' : 'info'} />)}
      {later[0] && <Assign i={later[0]} kicker="Next assignment" tone="muted" />}
      <MyServiceCalls />
      <MyWork />
      <SafetyReport jobs={openJobs} />
      {later.length > 1 && <section className="stack gap-s"><h2>Coming up</h2>{later.slice(1).map((i) => <Link key={i.id} to={`/field/jobs/${i.job_id}`} className="wo-card"><div className="row between"><strong>{fmtDate(i.work_date)}</strong><span className="muted small">{Number(i.hours_planned)} h</span></div><div>{job[i.job_id] ? `J-${job[i.job_id].number} ${job[i.job_id].name}` : ''}</div>{i.task && <div className="small muted">{i.task}</div>}</Link>)}</section>}
      <section className="stack gap-s"><h2>Jobs</h2>{openJobs.slice(0, 30).map((j) => <Link key={j.id} to={`/field/jobs/${j.id}`} className="wo-card"><strong>J-{j.number} {j.name}</strong><div className="small muted">{[j.address, j.city].filter(Boolean).join(', ')}</div></Link>)}</section>
    </>
  )
}

const mondayOf = (iso) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dayISO(d.toISOString()) }
const plus = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return dayISO(d.toISOString()) }

export function FieldTime() {
  const [tick, setTick] = useState(0); const [week, setWeek] = useState(null); const today = todayISO()
  const { data, loading, error } = useLoad(async () => {
    const d = new Date(); d.setDate(d.getDate() - 62)
    const [entries, jobs] = await Promise.all([q(db('time_entries').select('*').gte('clock_in', d.toISOString()).order('clock_in', { ascending: false })), q(db('job_directory').select('id, number, name, city'))])
    return { entries, jobs }
  }, [tick], { cache: 'time' })
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const job = Object.fromEntries(data.jobs.map((j) => [j.id, j]))
  const hrs = (list) => list.reduce((a, e) => a + Number(e.hours || 0), 0)
  // open on this week; if nothing is on it yet, on the latest week that has time
  const latest = data.entries[0] ? mondayOf(dayISO(data.entries[0].clock_in)) : mondayOf(today)
  const wk = week || (data.entries.some((e) => mondayOf(dayISO(e.clock_in)) === mondayOf(today)) ? mondayOf(today) : latest)
  const inWeek = data.entries.filter((e) => mondayOf(dayISO(e.clock_in)) === wk), total = hrs(inWeek), reg = Math.min(40, total), ot = Math.max(0, total - 40)
  const days = Array.from({ length: 7 }, (_, i) => plus(wk, i)).map((d) => ({ d, list: inWeek.filter((e) => dayISO(e.clock_in) === d) })).filter((x) => x.list.length || (x.d <= today && new Date(`${x.d}T12:00:00`).getDay() % 6 !== 0))
  const todays = data.entries.filter((e) => dayISO(e.clock_in) === today)
  const short = (d) => new Date(`${d}T12:00:00`)
  return (
    <>
      <div><h1>Time Clock</h1><p className="muted" style={{ margin: 0 }}>Clock time to jobs and see your timesheet.</p></div>
      <ClockCard big onChange={() => setTick((t) => t + 1)} />
      <div className="card"><div className="card-head"><h2>Today’s timesheet</h2><span className="small muted">{short(today).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span></div>
        {!todays.length ? <p className="muted" style={{ margin: 0 }}>No time today yet.</p> : <>
          {todays.map((e) => <div key={e.id} className="ts-row"><span>{job[e.job_id]?.name || 'Job'} <span className="small muted">{clockTime(e.clock_in)} to {e.clock_out ? clockTime(e.clock_out) : 'now'}</span></span><b>{e.hours != null ? `${Number(e.hours).toFixed(2)} h` : 'On the clock'}</b></div>)}
          <div className="ts-row total"><span>Total today</span><b>{hrs(todays).toFixed(2)} h</b></div></>}</div>
      <div className="card stack gap-s"><div className="card-head"><h2>Weekly timesheet</h2>
          <div className="row" style={{ gap: 6 }}><button className="btn small" aria-label="Earlier week" onClick={() => setWeek(plus(wk, -7))}>‹</button><button className="btn small" aria-label="Later week" disabled={wk >= mondayOf(today)} onClick={() => setWeek(plus(wk, 7))}>›</button></div></div>
        <p className="small muted" style={{ margin: 0 }}>{short(wk).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – {short(plus(wk, 6)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</p>
        <div className="ts-sum"><div><span className="small muted">Total hours</span><b>{total.toFixed(2)}</b></div><div><span><i style={{ background: 'var(--good)' }} />Regular hours</span><b>{reg.toFixed(2)}</b><span><i style={{ background: '#6D4AD1' }} />Overtime hours</span><b>{ot.toFixed(2)}</b></div></div>
        {!inWeek.length && <p className="muted" style={{ margin: 0 }}>No time in this week.</p>}
        {days.map(({ d, list }) => (
          <div key={d} className="ts-day"><div className="ts-date"><b>{short(d).toLocaleDateString('en-US', { weekday: 'short' })}</b><span>{short(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span></div>
            <div className="grow">{!list.length ? <span className="muted small">No time</span> : list.map((e) => <div key={e.id}><strong>{job[e.job_id]?.name || 'Job'}</strong><div className="small muted">{[job[e.job_id]?.city, `${clockTime(e.clock_in)} to ${e.clock_out ? clockTime(e.clock_out) : 'now'}`, e.note].filter(Boolean).join(' · ')}</div></div>)}</div>
            <div className="right"><b>{!list.length ? '—' : list.some((e) => e.hours == null) ? 'On the clock' : `${hrs(list).toFixed(2)} h`}</b>{list.length > 0 && list.every((e) => e.approved_at) && <div className="small good">Approved</div>}</div></div>))}
      </div>
      <p className="small faint">Overtime is counted past 40 hours in the week. See a mistake? Tell the office; they correct the entry.</p>
    </>
  )
}

export function FieldJob() {
  const { id } = useParams(); const s = useSession(); const toast = useToast(); const [dlg, setDlg] = useState(null); const [busy, setBusy] = useState(false)
  const { data, loading, error, reload } = useLoad(async () => {
    const [job, files, reports, requests] = await Promise.all([q(db('job_directory').select('*').eq('id', id).maybeSingle()), q(db('job_files').select('*').eq('job_id', id).order('created_at', { ascending: false })),
      q(db('daily_reports').select('*').eq('job_id', id).order('report_date', { ascending: false }).limit(10)), q(db('material_requests').select('*').eq('job_id', id).order('created_at', { ascending: false }).limit(10))])
    return { job, files, reports, requests }
  }, [id], { cache: `job-${id}` })
  if (loading || error) return <Loading error={error} />
  const j = data.job
  if (!j) return <><BackLink to="/field">Today</BackLink><div className="empty"><h2>Job not found</h2></div></>
  const upload = async (e) => {
    const list = [...e.target.files]; e.target.value = ''; setBusy(true)
    for (const f of list) await act(toast, async () => { const up = await uploadFile(`${s.company.id}/jobs/${id}`, f); await q(db('job_files').insert({ job_id: id, kind: 'photo', ...up })) }, 'Photo added')
    setBusy(false); reload()
  }
  const plans = data.files.filter((f) => f.kind === 'plan'); const others = data.files.filter((f) => f.kind !== 'plan')
  const map = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([j.address, j.city].filter(Boolean).join(', '))}`
  return (
    <>
      <div><BackLink to="/field">Today</BackLink><h1>J-{j.number} {j.name}</h1>
        <p className="muted" style={{ margin: 0 }}>{[j.address, j.city].filter(Boolean).join(', ')}{j.lot && ` · Lot ${j.lot}`}{j.plan_name && ` · ${j.plan_name}`}</p></div>
      <div className="row"><a className="btn grow" href={map} target="_blank" rel="noreferrer">Map</a><button className="btn grow" onClick={() => setDlg('report')}>{Icon.note}Daily report</button><button className="btn grow" onClick={() => setDlg('request')}>{Icon.plus}Material</button></div>
      <Link className="btn primary" to={`/field/jobs/${id}/walk`}>{Icon.camera}Plan, photos and walkthrough</Link>
      <div className="card"><h2 style={{ marginBottom: 8 }}>Plans</h2>{!plans.length ? <p className="muted">The office hasn’t added plans for this job.</p> : plans.map((f) => <div key={f.id} style={{ padding: '4px 0' }}><button className="link-btn" onClick={() => act(toast, () => openFile(f.path))}>{Icon.file} {f.name}</button></div>)}</div>
      <div className="card stack"><div className="row between"><h2>Photos and files</h2><label className="btn small">{Icon.camera}{busy ? 'Uploading…' : 'Add photos'}<input type="file" accept="image/*" multiple hidden onChange={upload} disabled={busy} /></label></div>
        {!others.length ? <p className="muted">Add progress photos here.</p> : <div className="photos">{others.map((f) => <button key={f.id} className="ph link-btn" style={{ textAlign: 'left' }} onClick={() => act(toast, () => openFile(f.path))}>{f.name}<span className="faint">{fmtDate(f.created_at)}</span></button>)}</div>}</div>
      {data.reports.length > 0 && <div className="card"><h2 style={{ marginBottom: 8 }}>My daily reports</h2>{data.reports.map((r) => <div key={r.id} style={{ padding: '6px 0', borderTop: '1px solid var(--line)' }}><strong>{fmtDate(r.report_date)}</strong><div style={{ whiteSpace: 'pre-wrap' }}>{r.work_done}</div>{r.issues && <div className="small warn">Issues: {r.issues}</div>}</div>)}</div>}
      {data.requests.length > 0 && <div className="card"><h2 style={{ marginBottom: 8 }}>My material requests</h2>{data.requests.map((r) => <div key={r.id} className="row between" style={{ padding: '6px 0', borderTop: '1px solid var(--line)' }}><div style={{ whiteSpace: 'pre-wrap' }}>{r.items}{r.needed_by && <div className="small muted">Needed {fmtDate(r.needed_by)}</div>}</div><Pill>{r.status}</Pill></div>)}</div>}
      {dlg === 'report' && <FormModal title="Daily report" saveLabel="Send" onClose={() => setDlg(null)} onSave={async (v) => { const row = { job_id: id, ...v }, r = await sendOrQueue({ kind: 'insert', name: 'daily_reports', args: row, label: 'Daily report' }, () => q(db('daily_reports').insert(row))); toast(r.queued ? 'Saved. It sends when you have signal.' : 'Report sent'); reload() }}
        fields={[{ key: 'report_date', label: 'Day', type: 'date', required: true, default: todayISO() }, { key: 'work_done', label: 'Work done today', type: 'textarea', required: true, rows: 4 }, { key: 'issues', label: 'Problems or delays', type: 'textarea', rows: 2 }]} />}
      {dlg === 'request' && <FormModal title="Material request" saveLabel="Send to the office" onClose={() => setDlg(null)} onSave={async (v) => { const row = { job_id: id, ...v }, r = await sendOrQueue({ kind: 'insert', name: 'material_requests', args: row, label: 'Material request' }, () => q(db('material_requests').insert(row))); toast(r.queued ? 'Saved. It sends when you have signal.' : 'Request sent'); reload() }}
        fields={[{ key: 'items', label: 'What you need', type: 'textarea', required: true, rows: 4, placeholder: '2 ground rods, 20 ft #4 bare' }, { key: 'needed_by', label: 'Needed by', type: 'date' }]} />}
    </>
  )
}

// Service calls assigned to this person: on the home screen, and one call worked from the phone.
export function MyServiceCalls() {
  const { data } = useLoad(() => rpc('service_list').catch((e) => { if (/No connection/.test(e.message)) throw e; return [] }), [], { cache: 'calls' })
  const open = (data || []).filter((c) => ['scheduled', 'in_progress'].includes(c.status))
  if (!open.length) return null
  return (
    <section className="stack gap-s"><h2>Service calls</h2>{open.map((c) => (
      <Link key={c.id} to={`/field/service/${c.id}`} className="wo-card"><div className="row between"><strong>SC-{c.number} {c.customer || ''}</strong><span className={`delta ${c.status === 'in_progress' ? 'info' : c.urgent ? 'bad' : 'muted'}`}>{c.status === 'in_progress' ? 'In progress' : c.urgent ? 'Urgent' : c.kind === 'warranty' ? 'Warranty' : 'Service'}</span></div>
        <div className="small muted">{c.scheduled_for ? fmtDate(c.scheduled_for) : 'No day set'}{c.time_window ? ` · ${c.time_window}` : ''}{c.address ? ` · ${[c.address, c.city].filter(Boolean).join(', ')}` : ''}</div><div>{c.problem}</div></Link>))}</section>
  )
}

export function FieldService() {
  const { id } = useParams(); const toast = useToast(); const [tick, setTick] = useState(0), [busy, setBusy] = useState(false), [note, setNote] = useState(null)
  const { data: c, loading, error } = useLoad(() => rpc('service_get', { p_id: id }), [id, tick], { cache: `call-${id}` })
  const [Lines, setLines] = useState(null)
  useEffect(() => { import('../Service').then((m) => setLines(() => m.CallLines)) }, [])
  if (loading && !c) return <Loading />
  if (error) return <Loading error={error} />
  const again = () => { setNote(null); setTick((t) => t + 1) }
  const run = async (fn, msg) => { setBusy(true); const ok = await act(toast, fn, msg); setBusy(false); if (ok) again() }
  const where = [c.address, c.city].filter(Boolean).join(', ')
  return (
    <>
      <BackLink to="/field">Today</BackLink>
      <div><h1>SC-{c.number} {c.customer || ''}</h1><p className="muted" style={{ margin: 0 }}>{c.kind === 'warranty' ? 'Warranty' : 'Service'}{c.urgent ? ' · Urgent' : ''}{c.scheduled_for ? ` · ${fmtDate(c.scheduled_for)}` : ''}{c.time_window ? ` · ${c.time_window}` : ''}</p></div>
      <div className="card stack gap-s"><div style={{ whiteSpace: 'pre-wrap' }}>{c.problem}</div>
        {where && <div className="small muted">{where}</div>}{c.contact_name && <div className="small muted">Ask for {c.contact_name}</div>}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {where && <a className="btn primary grow" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(where)}`} target="_blank" rel="noreferrer">Get directions</a>}
          {c.contact_phone && <a className="btn" href={`tel:${c.contact_phone}`}>Call customer</a>}
        </div>
        <div className="small muted">Clock in to <Link to={`/field/jobs/${c.job_id}`}>{c.job}</Link> for your time. Photos go there too.</div>
      </div>
      {c.status === 'scheduled' && <button className="btn primary big" disabled={busy} onClick={() => run(() => rpc('service_set_status', { p_id: c.id, p_status: 'in_progress' }), 'Started')}>Start this call</button>}
      {Lines && <Lines key={tick} call={c} tech onDone={again} />}
      {c.status === 'in_progress' && <button className="btn primary big" disabled={busy} onClick={() => setNote(c.resolution || '')}>Mark done</button>}
      {c.status === 'done' && <div className="callout good">Done. {c.resolution}</div>}
      {note != null && <div className="card stack gap-s"><Field label="What did you find and fix?"><textarea className="input" rows={4} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <div className="row" style={{ gap: 8 }}><button className="btn primary grow" disabled={busy || !note.trim()} onClick={() => run(() => rpc('service_set_status', { p_id: c.id, p_status: 'done', p_resolution: note }), 'Done. The office has been told.')}>Send to the office</button><button className="btn" onClick={() => setNote(null)}>Not yet</button></div></div>}
    </>
  )
}

// Report a safety issue or log a toolbox talk from the phone. The office is told at once about an incident, near miss or hazard.
export function SafetyReport({ jobs, jobId }) {
  const toast = useToast(); const [open, setOpen] = useState(null), [Form, setForm] = useState(null), [mine, setMine] = useState(0)
  const start = async (kinds) => { if (!Form) { const m = await import('../Safety'); setForm(() => m.recordFields) } setOpen(kinds) }
  return (
    <section className="card stack gap-s"><h2 style={{ margin: 0 }}>Safety</h2>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <button className="btn grow" onClick={() => start({ incident: 'Incident: someone was hurt or something was damaged', near_miss: 'Near miss: it almost happened', hazard: 'Hazard: something unsafe on site' })}>Report a safety issue</button>
        <button className="btn grow" onClick={() => start({ toolbox_talk: 'Toolbox talk' })}>Log a toolbox talk</button>
      </div>
      {mine > 0 && <div className="small muted">Sent to the office. Thank you for reporting it.</div>}
      {open && Form && <FormModal title={open.toolbox_talk ? 'Toolbox talk' : 'Report a safety issue'} saveLabel="Send to the office" fields={Form({ kinds: open, jobs: jobs || [] }).filter((f) => open.toolbox_talk ? f.key !== 'severity' : true)} initial={{ job_id: jobId || '' }} onClose={() => setOpen(null)}
        onSave={async (v) => { const row = { ...v, severity: v.kind === 'incident' ? v.severity || '' : '' }, r = await sendOrQueue({ kind: 'insert', name: 'site_records', args: row, label: open.toolbox_talk ? 'Toolbox talk' : 'Safety report' }, () => q(db('site_records').insert(row))); toast(r.queued ? 'Saved. It sends when you have signal.' : open.toolbox_talk ? 'Toolbox talk logged' : 'Reported. The office has been told.'); setMine((n) => n + 1); setOpen(null) }} />}
    </section>
  )
}
