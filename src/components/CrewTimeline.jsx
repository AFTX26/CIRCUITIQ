// The office's schedule (migration 0037): crews down the side, days across, each work order a bar over the days it
// runs. Drag a bar to another day to reschedule it, or onto another crew to give it to them. Double-booked crews and
// employees are outlined and listed, and the line under the schedule compares people booked with people there are.
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { askConfirm, Pill, useToast } from './ui'
import { WO_STATUS } from '../lib/constants'
import { todayISO } from '../lib/format'
import { D, addDays, conflicts, daysBetween, fmt, lanes } from '../lib/cal'

const PALETTE = ['#3B5BDB', '#2B8A7E', '#D9822B', '#7048E8', '#D6453D', '#5C940D', '#0B7285', '#A61E4D']
const PHASE = { rough: 'Rough-in', trim: 'Trim-out', other: 'Other work' }
const LIVE = ['sent', 'accepted', 'date_proposed', 'scheduled', 'complete', 'rework']

export function CrewTimeline({ from, days, canEdit }) {
  const toast = useToast(); const to = addDays(from, days - 1), today = todayISO()
  const [tick, setTick] = useState(0), [sel, setSel] = useState(null), [only, setOnly] = useState(''), [over, setOver] = useState(null), [busy, setBusy] = useState(false)
  const drag = useRef(null)
  const box = useRef(null)
  const { data, loading, error } = useLoad(async () => {
    const [wos, crews, items, people] = await Promise.all([
      q(db('work_orders').select('id, number, phase, status, crew_id, job_id, job_name, address, city, scheduled_start, scheduled_end, proposed_start, target_start, target_end').not('status', 'in', '(draft,declined,expired,void)')),
      q(db('crews').select('id, name, status, specialty, headcount').neq('status', 'inactive').order('name')),
      q(db('schedule_items').select('id, employee_id, job_id, work_date, task, hours_planned, done').gte('work_date', from).lte('work_date', to)),
      q(db('profiles').select('id, full_name, email').eq('active', true)),
    ])
    const jobIds = [...new Set(items.map((i) => i.job_id))]
    const jobs = jobIds.length ? await q(db('job_directory').select('id, number, name, city').in('id', jobIds)) : []
    return { wos, crews, items, people, jobs }
  }, [from, days, tick])
  // on a narrow screen only a few days fit: start the view at today instead of at the week's Sunday
  useEffect(() => { const el = box.current, t = el?.querySelector('.sb-head .sb-day.today'), lab = el?.querySelector('.sb-lab'); if (el && t && lab && el.scrollWidth - el.clientWidth > 60) el.scrollLeft = Math.max(0, t.offsetLeft - lab.offsetWidth) }, [data, from, days])
  if (error) return <p className="bad">{error.message || String(error)}</p>
  if (loading && !data) return <p className="muted">Loading the schedule…</p>
  const reload = () => setTick((t) => t + 1)
  const kinds = [...new Set(data.crews.map((c) => c.specialty).filter(Boolean))].sort()
  const colorOf = (c, i) => (c.specialty ? PALETTE[kinds.indexOf(c.specialty) % PALETTE.length] : PALETTE[i % PALETTE.length])
  const person = Object.fromEntries(data.people.map((p) => [p.id, p.full_name || p.email])), job = Object.fromEntries(data.jobs.map((j) => [j.id, j]))
  const crewRows = data.crews.map((c, i) => ({ id: c.id, kind: 'crew', name: c.name, sub: [c.specialty, `${c.headcount} ${c.headcount === 1 ? 'person' : 'people'}`].filter(Boolean).join(' · '), color: colorOf(c, i), headcount: c.headcount, specialty: c.specialty }))
  const empIds = [...new Set(data.items.map((i) => i.employee_id))]
  const empRows = empIds.map((id) => ({ id, kind: 'employee', name: person[id] || 'Employee', sub: 'In-house', color: '#16803C', headcount: 1 })).sort((a, b) => a.name.localeCompare(b.name))
  const rowName = Object.fromEntries([...crewRows, ...empRows].map((r) => [r.id, r.name]))
  const all = [
    ...data.wos.map((w) => { const start = w.scheduled_start || w.proposed_start || w.target_start; if (!start) return null
      const end = w.scheduled_start ? w.scheduled_end || start : w.proposed_start ? start : w.target_end && w.target_end >= start ? w.target_end : start
      return { key: `w${w.id}`, kind: 'work_order', id: w.id, row: w.crew_id, rowName: rowName[w.crew_id], start, end, title: PHASE[w.phase], place: w.city || w.address, job_id: w.job_id, job: w.job_name, phase: w.phase, number: w.number, status: w.status, address: [w.address, w.city].filter(Boolean).join(', '),
        firm: !!w.scheduled_start, counts: LIVE.includes(w.status), movable: canEdit && ['accepted', 'scheduled'].includes(w.status), reassign: canEdit && ['sent', 'date_proposed', 'accepted', 'scheduled'].includes(w.status) } }).filter(Boolean),
    ...data.items.map((i) => ({ key: `s${i.id}`, kind: 'schedule', id: i.id, row: i.employee_id, rowName: rowName[i.employee_id], start: i.work_date, end: i.work_date, title: i.task || 'Scheduled work', place: job[i.job_id]?.city || '', job_id: i.job_id, job: job[i.job_id] ? `J-${job[i.job_id].number} ${job[i.job_id].name}` : '', hours: i.hours_planned, status: i.done ? 'done' : 'scheduled', firm: true, counts: !i.done })),
  ]
  const bad = conflicts(all), badKeys = new Set(bad.flatMap((c) => [c.a.key, c.b.key]))
  const inView = all.filter((b) => b.start <= to && b.end >= from)
  const rows = [...crewRows, ...empRows].filter((r) => !only || (only === 'in-house' ? r.kind === 'employee' : only.startsWith('k:') ? r.specialty === only.slice(2) : r.id === only))
  const dayList = Array.from({ length: days }, (_, i) => addDays(from, i))
  const picked = sel && all.find((b) => b.key === sel)
  const total = crewRows.reduce((n, r) => n + r.headcount, 0) + empRows.length
  const booked = (d) => [...crewRows, ...empRows].filter((r) => all.some((b) => b.row === r.id && b.counts && b.start <= d && d <= b.end)).reduce((n, r) => n + r.headcount, 0)
  const span = (b) => `${fmt(b.start, { month: 'short', day: 'numeric' })}${b.end !== b.start ? ` to ${fmt(b.end, { month: 'short', day: 'numeric' })}` : ''}`

  const move = async (b, start, crewId) => {
    if (b.kind !== 'work_order' || busy) return
    setBusy(true)
    if (crewId && crewId !== b.row) {
      if (!b.reassign) toast('This work order can’t be given to another crew now.', 'bad')
      else if (await askConfirm({ title: `Give WO-${b.number} to ${rowName[crewId]}?`, message: 'It goes back to a draft at that crew’s rate, and has to be sent to them and accepted before it is on their calendar.', confirmLabel: 'Give it to them' })) { if (await act(toast, () => rpc('wo_reassign', { p_id: b.id, p_crew: crewId }), `WO-${b.number} is now a draft for ${rowName[crewId]}. Send it from the work order.`)) reload() }
    } else if (start !== b.start) {
      if (!b.movable) toast(b.status === 'sent' || b.status === 'date_proposed' ? 'This one isn’t accepted yet, so its date can’t be set here.' : 'This work order’s dates can’t change now.', 'bad')
      else if (await act(toast, () => rpc('wo_schedule', { p_id: b.id, p_start: start, p_end: addDays(start, daysBetween(b.start, b.end)) }), `WO-${b.number} moved to ${fmt(start, { weekday: 'short', month: 'short', day: 'numeric' })}. The crew is told.`)) reload()
    }
    setBusy(false)
  }
  const drop = (e, row, d) => { e.preventDefault(); setOver(null); const g = drag.current; drag.current = null; if (!g) return; const b = all.find((x) => x.key === g.key); if (!b || row.kind !== 'crew') return; move(b, addDays(d, -g.grab), row.id) }

  return (
    <div className="stack gap-s">
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <select className="input" style={{ width: 230 }} aria-label="Which crews" value={only} onChange={(e) => setOnly(e.target.value)}>
          <option value="">All field crews</option>{kinds.map((k) => <option key={k} value={`k:${k}`}>{k} crews</option>)}{empRows.length > 0 && <option value="in-house">In-house employees</option>}
          <optgroup label="One crew">{crewRows.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</optgroup></select>
        <span className="small muted">{canEdit ? 'Select a work order to see its details. Drag one to another day to move it, or onto another crew to give it to them.' : 'Select a work order to see its details.'}</span>
      </div>
      {bad.length > 0 && <div className="callout warn" role="alert"><strong>{bad.length} scheduling conflict{bad.length === 1 ? '' : 's'}</strong>
        <ul className="sb-bad">{bad.slice(0, 6).map((c, i) => <li key={i}><button className="link-btn" onClick={() => setSel(c.b.key)}>{c.type === 'double'
          ? `${c.who} is double-booked ${fmt(c.from, { month: 'short', day: 'numeric' })}${c.to !== c.from ? ` to ${fmt(c.to, { month: 'short', day: 'numeric' })}` : ''}: ${label(c.a)} and ${label(c.b)}`
          : `${c.b.job}: trim-out (WO-${c.b.number}) starts ${fmt(c.b.start, { month: 'short', day: 'numeric' })}, before rough-in (WO-${c.a.number}) finishes ${fmt(c.a.end, { month: 'short', day: 'numeric' })}`}</button></li>)}
          {bad.length > 6 && <li className="muted">and {bad.length - 6} more</li>}</ul></div>}
      <div className="sb" ref={box} style={{ '--n': days }}>
        <div className="sb-row sb-head"><div className="sb-lab">Assigned crew</div>{dayList.map((d) => <div key={d} className={`sb-day ${d === today ? 'today' : ''} ${[0, 6].includes(D(d).getDay()) ? 'off' : ''}`}><span>{fmt(d, { weekday: 'short' })}</span><b>{D(d).getDate()}</b></div>)}</div>
        {!rows.length && <p className="muted" style={{ padding: 12, margin: 0 }}>No crews yet. Add crews under Crews, and set each one’s kind of work and headcount.</p>}
        {rows.map((r) => { const mine = inView.filter((b) => b.row === r.id), L = lanes(mine); return (
          <div key={r.id} className="sb-row" style={{ '--c': r.color, '--lanes': L.count }}>
            <div className="sb-lab" style={{ gridRow: `1 / span ${L.count}` }}><i />{r.kind === 'crew' ? <Link to={`/crews/${r.id}`}><b>{r.name}</b></Link> : <b>{r.name}</b>}<span>{r.sub}</span></div>
            {dayList.map((d, i) => <div key={d} className={`sb-cell ${d === today ? 'today' : ''} ${[0, 6].includes(D(d).getDay()) ? 'off' : ''} ${over === `${r.id}|${d}` ? 'over' : ''}`} style={{ gridColumn: i + 2, gridRow: `1 / span ${L.count}` }}
              onDragOver={r.kind === 'crew' && canEdit ? (e) => { e.preventDefault(); if (over !== `${r.id}|${d}`) setOver(`${r.id}|${d}`) } : undefined} onDragLeave={() => setOver(null)} onDrop={(e) => drop(e, r, d)} />)}
            {mine.map((b) => { const a = Math.max(0, daysBetween(from, b.start)), z = Math.min(days - 1, daysBetween(from, b.end)); return (
              <button key={b.key} type="button" className={`sb-bar ${sel === b.key ? 'on' : ''} ${badKeys.has(b.key) ? 'bad' : ''} ${b.firm ? '' : 'soft'} ${b.counts ? '' : 'done'} ${b.start < from ? 'cut-l' : ''} ${b.end > to ? 'cut-r' : ''}`}
                style={{ gridColumn: `${a + 2} / ${z + 3}`, gridRow: L.of.get(b.key) + 1 }} draggable={!!(b.movable || b.reassign)} aria-pressed={sel === b.key}
                onDragStart={(e) => { const w = e.currentTarget.getBoundingClientRect(); const n = z - a + 1; drag.current = { key: b.key, grab: Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - w.left) / w.width) * n))) + (a - daysBetween(from, b.start)) }; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', b.key) } catch { /* some browsers */ } }}
                onClick={() => setSel(sel === b.key ? null : b.key)} title={`${label(b)} · ${b.job} · ${span(b)}`}>
                <b>{b.title}</b><span>{[b.place, `${daysBetween(b.start, b.end) + 1}d`].filter(Boolean).join(' · ')}</span></button>) })}
          </div>) })}
        {rows.length > 0 && <div className="sb-row sb-man"><div className="sb-lab"><b>Manpower</b><span>people booked of {total}</span></div>
          {dayList.map((d) => { const n = booked(d), p = total ? Math.min(100, Math.round((n / total) * 100)) : 0; return <div key={d} className={`sb-cell ${[0, 6].includes(D(d).getDay()) ? 'off' : ''}`} title={`${n} of ${total} people booked, ${total - n} free`}><b>{n}</b><span className="small muted"> / {total}</span><div className="sb-meter"><i style={{ width: `${p}%` }} className={p >= 100 ? 'full' : p >= 80 ? 'high' : ''} /></div><span className="small faint">{total - n} free</span></div> })}</div>}
      </div>
      {kinds.length > 0 && <div className="cal-legend">{kinds.map((k) => <span key={k}><i style={{ background: PALETTE[kinds.indexOf(k) % PALETTE.length], borderRadius: 3 }} />{k}</span>)}<span><i style={{ background: 'transparent', border: '1.5px dashed var(--muted)', borderRadius: 3 }} />date not confirmed yet</span></div>}
      {picked && <div className="card sb-detail" style={{ '--c': [...crewRows, ...empRows].find((r) => r.id === picked.row)?.color }}>
        <div className="row between" style={{ gap: 8 }}><span className="small muted sb-kicker">{picked.kind === 'work_order' ? `Work order #${picked.number}` : 'In-house scheduled day'}</span>{picked.kind === 'work_order' ? <Pill color={WO_STATUS[picked.status]?.[1]}>{WO_STATUS[picked.status]?.[0] || picked.status}</Pill> : <Pill>{picked.status === 'done' ? 'Done' : 'Scheduled'}</Pill>}</div>
        <h3 style={{ margin: 0 }}>{picked.title}</h3>
        <dl className="kv"><dt>Project</dt><dd>{picked.job_id ? <Link to={`/jobs/${picked.job_id}`}>{picked.job}</Link> : picked.job}</dd><dt>Assigned {picked.kind === 'work_order' ? 'crew' : 'to'}</dt><dd>{picked.rowName}</dd>
          <dt>Dates</dt><dd>{span(picked)} · {daysBetween(picked.start, picked.end) + 1} day{picked.end === picked.start ? '' : 's'}{!picked.firm && ' · not confirmed yet'}</dd>{picked.address && <><dt>Address</dt><dd>{picked.address}</dd></>}</dl>
        {badKeys.has(picked.key) && <p className="small bad" style={{ margin: 0 }}>This one is in a scheduling conflict (listed above).</p>}
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {picked.kind === 'work_order' && <Link className="btn small primary" to={`/work-orders/${picked.id}`}>Open the work order</Link>}
          {picked.movable && <><button className="btn small" disabled={busy} onClick={() => move(picked, addDays(picked.start, -1))}>‹ A day earlier</button><button className="btn small" disabled={busy} onClick={() => move(picked, addDays(picked.start, 1))}>A day later ›</button>
            <label className="row small" style={{ gap: 6 }}>Start <input className="input" style={{ width: 160 }} type="date" value={picked.start} onChange={(e) => e.target.value && move(picked, e.target.value)} /></label></>}
          {picked.reassign && crewRows.length > 1 && <select className="input" style={{ width: 220 }} aria-label="Give to another crew" value="" disabled={busy} onChange={(e) => e.target.value && move(picked, picked.start, e.target.value)}><option value="">Give to another crew…</option>{crewRows.filter((r) => r.id !== picked.row).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
        </div>
      </div>}
    </div>
  )
}
const label = (b) => (b.kind === 'work_order' ? `WO-${b.number} ${b.title}` : b.title)
