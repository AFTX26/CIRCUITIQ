// The field app for in-house hourly employees: today's schedule, the time clock, and on each job the plans, a daily
// report, a material request and photos. An employee sees job names and addresses, never contract amounts.
import { MyWork } from '../../components/MyWork'
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act, uploadFile, openFile } from '../../lib/db'
import { FormModal, Loading } from '../../components/forms'
import { BackLink, Field, Icon, Pill, useToast } from '../../components/ui'
import { useSession } from '../../lib/session'
import { PHASES } from '../../lib/constants'
import { dayISO, fmtDate, todayISO } from '../../lib/format'

const where = () => new Promise((res) => {
  if (!navigator.geolocation) { res({}); return }
  navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res({}), { timeout: 6000, maximumAge: 60000 })
})
const clockTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

export function FieldHome() {
  const s = useSession(); const toast = useToast()
  const [dlg, setDlg] = useState(null); const [busy, setBusy] = useState(false); const [note, setNote] = useState(''); const [, setNow] = useState(0)
  const today = todayISO()
  const { data, loading, error, reload } = useLoad(async () => {
    const [open, items, jobs, codes] = await Promise.all([q(db('time_entries').select('*').is('clock_out', null).maybeSingle()), q(db('schedule_items').select('*').gte('work_date', today).order('work_date').limit(40)),
      q(db('job_directory').select('id, number, name, address, city, status').order('number', { ascending: false })), q(db('cost_codes').select('id, code, name').eq('active', true).order('code'))])
    return { open, items, jobs, codes }
  }, [])
  useEffect(() => { const t = setInterval(() => setNow((n) => n + 1), 30000); return () => clearInterval(t) }, [])
  if (loading || error) return <Loading error={error} />
  const job = Object.fromEntries(data.jobs.map((j) => [j.id, j])); const openJobs = data.jobs.filter((j) => !['closed', 'canceled'].includes(j.status))
  const jobOpts = openJobs.map((j) => [j.id, `J-${j.number} ${j.name}`])
  const mine = data.items.filter((i) => i.work_date === today); const later = data.items.filter((i) => i.work_date > today)
  const clockIn = async (v) => { const g = await where(); await rpc('clock_in', { p_job: v.job_id, p_phase: v.phase, p_cost_code: v.cost_code_id, p_lat: g.lat ?? null, p_lng: g.lng ?? null }); toast('Clocked in'); reload() }
  const clockOut = async () => { setBusy(true); const g = await where(); const ok = await act(toast, () => rpc('clock_out', { p_note: note, p_lat: g.lat ?? null, p_lng: g.lng ?? null }), 'Clocked out'); setBusy(false); if (ok) { setNote(''); reload() } }
  const mins = data.open ? Math.max(0, Math.floor((Date.now() - new Date(data.open.clock_in).getTime()) / 60000)) : 0
  const tick = (i, done) => act(toast, () => rpc('schedule_item_done', { p_id: i.id, p_done: done })).then(reload)
  return (
    <>
      <div><h1>Hi {(s.profile.full_name || '').split(' ')[0] || 'there'}</h1><p className="muted" style={{ margin: 0 }}>{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</p></div>
      <div className="card stack">
        {data.open ? <>
          <div className="row between"><div><Pill color="#16803C">On the clock</Pill><div style={{ marginTop: 6 }}><strong>{job[data.open.job_id] ? `J-${job[data.open.job_id].number} ${job[data.open.job_id].name}` : 'Job'}</strong></div><div className="small muted">Since {clockTime(data.open.clock_in)} · {PHASES[data.open.phase]}</div></div>
            <div className="pay-big">{Math.floor(mins / 60)}:{String(mins % 60).padStart(2, '0')}</div></div>
          <Field label="Note" hint="optional"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you worked on" /></Field>
          <button className="btn danger big" disabled={busy} onClick={clockOut}>Clock out</button></>
          : <><div><Pill>Off the clock</Pill></div><button className="btn good big" onClick={() => setDlg({ clock: mine[0] || {} })}>Clock in</button></>}
      </div>
      <section className="stack gap-s"><h2>Today</h2>
        {!mine.length && <p className="muted">Nothing scheduled for you today.</p>}
        {mine.map((i) => <div key={i.id} className="wo-card" style={{ '--c': i.done ? '#16803C' : '#1F6FEB' }}>
          <div className="row between"><Link to={`/field/jobs/${i.job_id}`}><strong>{job[i.job_id] ? `J-${job[i.job_id].number} ${job[i.job_id].name}` : 'Job'}</strong></Link><label className="check"><input type="checkbox" checked={i.done} onChange={(e) => tick(i, e.target.checked)} />Done</label></div>
          <div className="small muted">{[job[i.job_id]?.address, job[i.job_id]?.city].filter(Boolean).join(', ')}</div>{i.task && <div>{i.task}</div>}</div>)}
      </section>
      <MyWork />
      {later.length > 0 && <section className="stack gap-s"><h2>Coming up</h2>{later.map((i) => <Link key={i.id} to={`/field/jobs/${i.job_id}`} className="wo-card"><div className="row between"><strong>{fmtDate(i.work_date)}</strong><span className="muted small">{Number(i.hours_planned)} h</span></div><div>{job[i.job_id] ? `J-${job[i.job_id].number} ${job[i.job_id].name}` : ''}</div>{i.task && <div className="small muted">{i.task}</div>}</Link>)}</section>}
      <section className="stack gap-s"><h2>Jobs</h2>{openJobs.slice(0, 30).map((j) => <Link key={j.id} to={`/field/jobs/${j.id}`} className="wo-card"><strong>J-{j.number} {j.name}</strong><div className="small muted">{[j.address, j.city].filter(Boolean).join(', ')}</div></Link>)}</section>
      {dlg?.clock && <FormModal title="Clock in" saveLabel="Clock in" onClose={() => setDlg(null)} onSave={clockIn} initial={{ job_id: dlg.clock.job_id, cost_code_id: dlg.clock.cost_code_id }}
        fields={[{ key: 'job_id', label: 'Job', type: 'select', required: true, options: jobOpts, span2: true }, { key: 'phase', label: 'Phase', type: 'select', required: true, options: PHASES, default: 'rough' }, { key: 'cost_code_id', label: 'Cost code', type: 'select', options: data.codes.map((c) => [c.id, `${c.code} ${c.name}`]) }]}>
        <p className="small muted" style={{ margin: 0 }}>Your location is recorded with the clock-in if your phone allows it.</p></FormModal>}
    </>
  )
}

export function FieldTime() {
  const { data, loading, error } = useLoad(async () => {
    const d = new Date(); d.setDate(d.getDate() - 27)
    const [entries, jobs] = await Promise.all([q(db('time_entries').select('*').gte('clock_in', d.toISOString()).order('clock_in', { ascending: false })), q(db('job_directory').select('id, number, name'))])
    return { entries, jobs }
  }, [])
  if (loading || error) return <Loading error={error} />
  const job = Object.fromEntries(data.jobs.map((j) => [j.id, `J-${j.number} ${j.name}`]))
  const weekOf = (iso) => { const d = new Date(`${dayISO(iso)}T12:00:00`); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.toISOString().slice(0, 10) }
  const weeks = {}
  for (const e of data.entries) (weeks[weekOf(e.clock_in)] ||= []).push(e)
  return (
    <>
      <h1>My time</h1>
      {!data.entries.length && <p className="muted">Your clock-ins for the last four weeks show here.</p>}
      {Object.entries(weeks).map(([wk, list]) => (
        <div className="card" key={wk}>
          <div className="row between" style={{ marginBottom: 8 }}><h2>Week of {fmtDate(wk)}</h2><strong>{list.reduce((a, e) => a + Number(e.hours || 0), 0).toFixed(2)} h</strong></div>
          {list.map((e) => <div key={e.id} className="row between" style={{ padding: '6px 0', borderTop: '1px solid var(--line)' }}>
            <div><strong>{fmtDate(dayISO(e.clock_in))}</strong> <span className="muted small">{clockTime(e.clock_in)} to {e.clock_out ? clockTime(e.clock_out) : 'now'}</span><div className="small muted">{job[e.job_id]}{e.note && ` · ${e.note}`}</div></div>
            <div className="right">{e.hours != null ? `${Number(e.hours).toFixed(2)} h` : <Pill color="#16803C">On the clock</Pill>}{e.approved_at && <div className="small good">Approved</div>}</div></div>)}
        </div>))}
      <p className="small faint">See a mistake? Tell the office; they correct the entry.</p>
    </>
  )
}

export function FieldJob() {
  const { id } = useParams(); const s = useSession(); const toast = useToast(); const [dlg, setDlg] = useState(null); const [busy, setBusy] = useState(false)
  const { data, loading, error, reload } = useLoad(async () => {
    const [job, files, reports, requests] = await Promise.all([q(db('job_directory').select('*').eq('id', id).maybeSingle()), q(db('job_files').select('*').eq('job_id', id).order('created_at', { ascending: false })),
      q(db('daily_reports').select('*').eq('job_id', id).order('report_date', { ascending: false }).limit(10)), q(db('material_requests').select('*').eq('job_id', id).order('created_at', { ascending: false }).limit(10))])
    return { job, files, reports, requests }
  }, [id])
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
      {dlg === 'report' && <FormModal title="Daily report" saveLabel="Send" onClose={() => setDlg(null)} onSave={async (v) => { await q(db('daily_reports').insert({ job_id: id, ...v })); toast('Report sent'); reload() }}
        fields={[{ key: 'report_date', label: 'Day', type: 'date', required: true, default: todayISO() }, { key: 'work_done', label: 'Work done today', type: 'textarea', required: true, rows: 4 }, { key: 'issues', label: 'Problems or delays', type: 'textarea', rows: 2 }]} />}
      {dlg === 'request' && <FormModal title="Material request" saveLabel="Send to the office" onClose={() => setDlg(null)} onSave={async (v) => { await q(db('material_requests').insert({ job_id: id, ...v })); toast('Request sent'); reload() }}
        fields={[{ key: 'items', label: 'What you need', type: 'textarea', required: true, rows: 4, placeholder: '2 ground rods, 20 ft #4 bare' }, { key: 'needed_by', label: 'Needed by', type: 'date' }]} />}
    </>
  )
}
