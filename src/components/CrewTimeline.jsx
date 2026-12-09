// The office's schedule (migration 0037): crews down the side, days across, each work order a bar over the days it
// runs. Drag a bar to another day to reschedule it, or onto another crew to give it to them. Double-booked crews and
// employees are outlined and listed, and the line under the schedule compares people booked with people there are.
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { askConfirm, Field, Icon, Modal, Pill, useToast } from './ui'
import { WO_STATUS } from '../lib/constants'
import { todayISO } from '../lib/format'
import { D, addDays, conflicts, daysBetween, fmt, lanes } from '../lib/cal'
import { offerFollowers } from './WoLinks'

const PALETTE = ['#3B5BDB', '#2B8A7E', '#D9822B', '#7048E8', '#D6453D', '#5C940D', '#0B7285', '#A61E4D']
const PHASE = { rough: 'Rough-in', trim: 'Trim-out', other: 'Other work' }
const LIVE = ['sent', 'accepted', 'date_proposed', 'scheduled', 'complete', 'rework']

export function CrewTimeline({ from, days, canEdit, side }) {
  const toast = useToast(); const to = addDays(from, days - 1), today = todayISO()
  const [tick, setTick] = useState(0), [sel, setSel] = useState(null), [only, setOnly] = useState(''), [over, setOver] = useState(null), [busy, setBusy] = useState(false), [add, setAdd] = useState(false)
  const drag = useRef(null)
  const box = useRef(null)
  const { data, loading, error } = useLoad(async () => {
    const [wos, crews, items, people, jobs, links] = await Promise.all([
      q(db('work_orders').select('id, number, phase, status, crew_id, job_id, job_name, address, city, scheduled_start, scheduled_end, proposed_start, target_start, target_end').not('status', 'in', '(draft,declined,expired,void)')),
      q(db('crews').select('id, name, status, specialty, headcount').neq('status', 'inactive').order('name')),
      q(db('schedule_items').select('id, employee_id, job_id, work_date, task, hours_planned, done, series_id').gte('work_date', from).lte('work_date', to)),
      q(db('profiles').select('id, full_name, email, role').eq('active', true)),
      q(db('job_directory').select('id, number, name, city, status').order('number', { ascending: false })),
      q(db('wo_links').select('before_id, after_id, lag_days')),
    ])
    const calls = await rpc('service_list').catch(() => [])   // service and warranty visits ride on the tech's row
    return { wos, crews, items, people, jobs, links, calls: (calls || []).filter((c) => c.scheduled_for && c.assigned_to && ['scheduled', 'in_progress', 'done', 'invoiced'].includes(c.status)) }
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
  const empIds = [...new Set([...data.people.filter((p) => p.role === 'employee').map((p) => p.id), ...data.items.map((i) => i.employee_id), ...data.calls.map((c) => c.assigned_to)])]
  const empRows = empIds.map((id) => ({ id, kind: 'employee', name: person[id] || 'Employee', sub: 'In-house', color: '#16803C', headcount: 1 })).sort((a, b) => a.name.localeCompare(b.name))
  const rowName = Object.fromEntries([...crewRows, ...empRows].map((r) => [r.id, r.name]))
  const all = [
    ...data.wos.map((w) => { const start = w.scheduled_start || w.proposed_start || w.target_start; if (!start) return null
      const end = w.scheduled_start ? w.scheduled_end || start : w.proposed_start ? start : w.target_end && w.target_end >= start ? w.target_end : start
      return { key: `w${w.id}`, kind: 'work_order', id: w.id, row: w.crew_id, rowName: rowName[w.crew_id], start, end, title: PHASE[w.phase], place: w.city || w.address, job_id: w.job_id, job: w.job_name, phase: w.phase, number: w.number, status: w.status, address: [w.address, w.city].filter(Boolean).join(', '),
        firm: !!w.scheduled_start, counts: LIVE.includes(w.status), movable: canEdit && ['accepted', 'scheduled'].includes(w.status), reassign: canEdit && ['sent', 'date_proposed', 'accepted', 'scheduled'].includes(w.status) } }).filter(Boolean),
    ...data.items.map((i) => ({ key: `s${i.id}`, kind: 'schedule', id: i.id, row: i.employee_id, rowName: rowName[i.employee_id], start: i.work_date, end: i.work_date, title: i.task || 'Scheduled work', place: job[i.job_id]?.city || '', job_id: i.job_id, job: job[i.job_id] ? `J-${job[i.job_id].number} ${job[i.job_id].name}` : '', hours: i.hours_planned, status: i.done ? 'done' : 'scheduled', firm: true, counts: !i.done, series: i.series_id, movable: canEdit && !i.done })),
    ...data.calls.map((c) => ({ key: `c${c.id}`, kind: 'service', id: c.id, raw: c, row: c.assigned_to, rowName: rowName[c.assigned_to], start: c.scheduled_for, end: c.scheduled_for, title: `SC-${c.number} ${c.kind === 'warranty' ? 'Warranty' : 'Service'}`, place: c.city || c.time_window, job_id: c.own_job ? null : c.job_id, job: c.own_job ? c.customer || c.contact_name || 'Service call' : c.job, number: c.number, status: c.status, problem: c.problem, window: c.time_window,
      address: [c.address, c.city].filter(Boolean).join(', '), firm: true, counts: ['scheduled', 'in_progress'].includes(c.status), movable: canEdit && c.status === 'scheduled' })),
  ]
  const bad = conflicts(all, data.links), badKeys = new Set(bad.flatMap((c) => [c.a.key, c.b.key]))
  const inView = all.filter((b) => b.start <= to && b.end >= from)
  const rows = [...crewRows, ...empRows].filter((r) => !only || (only === 'in-house' ? r.kind === 'employee' : only.startsWith('k:') ? r.specialty === only.slice(2) : r.id === only))
  const dayList = Array.from({ length: days }, (_, i) => addDays(from, i))
  const picked = sel && all.find((b) => b.key === sel)
  const total = crewRows.reduce((n, r) => n + r.headcount, 0) + empRows.length
  const booked = (d) => [...crewRows, ...empRows].filter((r) => all.some((b) => b.row === r.id && b.counts && b.start <= d && d <= b.end)).reduce((n, r) => n + r.headcount, 0)
  const span = (b) => `${fmt(b.start, { month: 'short', day: 'numeric' })}${b.end !== b.start ? ` to ${fmt(b.end, { month: 'short', day: 'numeric' })}` : ''}`

  const day = (d) => fmt(d, { month: 'short', day: 'numeric' })
  const say = (c) => (c.type === 'double' ? `${c.who} is double-booked ${day(c.from)}${c.to !== c.from ? ` to ${day(c.to)}` : ''}: ${label(c.a)} and ${label(c.b)}`
    : `${label(c.b)} (${c.b.job}) starts ${day(c.b.start)}, ${c.lag ? `less than ${c.lag} day${c.lag === 1 ? '' : 's'} after` : 'before'} ${label(c.a)}${c.a.job !== c.b.job ? ` (${c.a.job})` : ''} finishes ${day(c.a.end)}`)
  // A move that would double-book someone, or put a phase ahead of the one it follows, is a warning: say so and ask.
  const clear = async (b, start, rowId) => {
    const nb = { ...b, start, end: addDays(start, daysBetween(b.start, b.end)), row: rowId || b.row, rowName: rowName[rowId || b.row] }
    const had = new Set(bad.filter((c) => c.a.key === b.key || c.b.key === b.key).map((c) => `${c.type}|${c.a.key}|${c.b.key}`))
    const fresh = conflicts(all.map((x) => (x.key === b.key ? nb : x)), data.links).filter((c) => (c.a.key === b.key || c.b.key === b.key) && !had.has(`${c.type}|${c.a.key}|${c.b.key}`))
    return !fresh.length || askConfirm({ title: 'This makes a scheduling conflict', message: `${say(fresh[0])}.${fresh.length > 1 ? ` And ${fresh.length - 1} more.` : ''} You can move it anyway.`, confirmLabel: 'Move it anyway' })
  }
  const follow = async (b) => { if (data.links.some((l) => l.before_id === b.id)) await offerFollowers(toast, b.id, b.number) }
  const setLag = async (after, l, v) => { const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 365 || n === l.lag_days) return; setBusy(true); if (await act(toast, () => rpc('wo_link_set', { p_after: after.id, p_before: l.before_id, p_lag: n }), n ? `At least ${n} day${n === 1 ? '' : 's'} between them` : 'Gap removed')) reload(); setBusy(false) }
  const link = async (after, before, on) => { setBusy(true); if (await act(toast, () => (on ? rpc('wo_link_set', { p_after: after.id, p_before: before, p_lag: 0 }) : rpc('wo_link_remove', { p_after: after.id, p_before: before })), on ? 'Linked' : 'Link removed')) reload(); setBusy(false) }
  const move = async (b, start, crewId) => {
    if (busy) return
    if (b.kind === 'service') {
      if (!b.movable || (start === b.start && (!crewId || crewId === b.row))) return
      const c = b.raw; setBusy(true)
      if (await act(toast, () => rpc('service_save', { p: { id: c.id, kind: c.kind, urgent: c.urgent, problem: c.problem, address: c.address, city: c.city, contact_name: c.contact_name, contact_phone: c.contact_phone, time_window: c.time_window, scheduled_for: start, assigned_to: crewId || b.row } }), `SC-${b.number} moved to ${fmt(start, { weekday: 'short', month: 'short', day: 'numeric' })}${crewId && crewId !== b.row ? ` for ${rowName[crewId]}` : ''}. They are told.`)) reload()
      setBusy(false); return
    }
    if (b.kind === 'schedule') {
      if (!b.movable || (start === b.start && (!crewId || crewId === b.row))) return
      setBusy(true)
      if (await clear(b, start, crewId) && await act(toast, () => q(db('schedule_items').update({ work_date: start, employee_id: crewId || b.row }).eq('id', b.id)), `${b.title} moved to ${fmt(start, { weekday: 'short', month: 'short', day: 'numeric' })}${crewId && crewId !== b.row ? ` for ${rowName[crewId]}` : ''}`)) reload()
      setBusy(false); return
    }
    setBusy(true)
    if (crewId && crewId !== b.row) {
      if (!b.reassign) toast('This work order can’t be given to another crew now.', 'bad')
      else if (await askConfirm({ title: `Give WO-${b.number} to ${rowName[crewId]}?`, message: 'It goes back to a draft at that crew’s rate, and has to be sent to them and accepted before it is on their calendar.', confirmLabel: 'Give it to them' })) { if (await act(toast, () => rpc('wo_reassign', { p_id: b.id, p_crew: crewId }), `WO-${b.number} is now a draft for ${rowName[crewId]}. Send it from the work order.`)) reload() }
    } else if (start !== b.start) {
      if (!b.movable) toast(b.status === 'sent' || b.status === 'date_proposed' ? 'This one isn’t accepted yet, so its date can’t be set here.' : 'This work order’s dates can’t change now.', 'bad')
      else if (await clear(b, start) && await act(toast, () => rpc('wo_schedule', { p_id: b.id, p_start: start, p_end: addDays(start, daysBetween(b.start, b.end)) }), `WO-${b.number} moved to ${fmt(start, { weekday: 'short', month: 'short', day: 'numeric' })}. The crew is told.`)) { await follow(b); reload() }
    }
    setBusy(false)
  }
  const remove = async (b, rest) => {
    if (rest && !(await askConfirm({ title: 'Remove the rest of this run?', message: `${b.rowName} comes off ${b.job} from ${day(b.start)} on. Days already done stay.`, confirmLabel: 'Remove them' }))) return
    setBusy(true); try { const n = await rpc('schedule_remove', { p_item: b.id, p_rest: rest }); toast(`${n} scheduled day${n === 1 ? '' : 's'} removed`); setSel(null); reload() } catch (e) { toast(e.message, 'bad') } setBusy(false)
  }
  const drop = (e, row, d) => { e.preventDefault(); setOver(null); const g = drag.current; drag.current = null; if (!g) return; const b = all.find((x) => x.key === g.key); if (!b || row.kind !== (b.kind === 'work_order' ? 'crew' : 'employee')) return; move(b, addDays(d, -g.grab), row.id) }

  return (
    <div className={`stack gap-s sbx ${side ? 'side' : ''} ${side && picked ? 'has-detail' : ''}`}>
      <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
        <select className="input" style={{ width: 230 }} aria-label="Which crews" value={only} onChange={(e) => setOnly(e.target.value)}>
          <option value="">All field crews</option>{kinds.map((k) => <option key={k} value={`k:${k}`}>{k} crews</option>)}{empRows.length > 0 && <option value="in-house">In-house employees</option>}
          <optgroup label="One crew">{crewRows.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</optgroup></select>
        {canEdit && <button className="btn small" onClick={() => setAdd(true)}>{Icon.plus}Schedule an employee</button>}
        <span className="small muted">{canEdit ? 'Select a work order to see its details. Drag one to another day to move it, or onto another crew to give it to them.' : 'Select a work order to see its details.'}</span>
      </div>
      {bad.length > 0 && <div className="callout warn" role="alert"><strong>{bad.length} scheduling conflict{bad.length === 1 ? '' : 's'}</strong>
        <ul className="sb-bad">{bad.slice(0, 6).map((c, i) => <li key={i}><button className="link-btn" onClick={() => setSel(c.b.key)}>{say(c)}</button></li>)}
          {bad.length > 6 && <li className="muted">and {bad.length - 6} more</li>}</ul></div>}
      <div className="sb" ref={box} style={{ '--n': days }}>
        <div className="sb-row sb-head"><div className="sb-lab">Assigned crew</div>{dayList.map((d) => <div key={d} className={`sb-day ${d === today ? 'today' : ''} ${[0, 6].includes(D(d).getDay()) ? 'off' : ''}`}><span>{fmt(d, { weekday: 'short' })}</span><b>{D(d).getDate()}</b></div>)}</div>
        {!rows.length && <p className="muted" style={{ padding: 12, margin: 0 }}>No crews yet. Add crews under Crews, and set each one’s kind of work and headcount.</p>}
        {rows.map((r) => { const mine = inView.filter((b) => b.row === r.id), L = lanes(mine); return (
          <div key={r.id} className="sb-row" style={{ '--c': r.color, '--lanes': L.count }}>
            <div className="sb-lab" style={{ gridRow: `1 / span ${L.count}` }}><i />{r.kind === 'crew' ? <Link to={`/crews/${r.id}`}><b>{r.name}</b></Link> : <b>{r.name}</b>}<span>{r.sub}</span>{days > 1 && (() => { const work = dayList.filter((d) => ![0, 6].includes(D(d).getDay())), n = work.filter((d) => mine.some((b) => b.counts && b.start <= d && d <= b.end)).length; return <em className={`sb-load ${n >= work.length ? 'full' : n ? 'some' : ''}`} title={`Booked ${n} of ${work.length} working days in view`}>Booked {n} of {work.length} days</em> })()}</div>
            {dayList.map((d, i) => <div key={d} className={`sb-cell ${d === today ? 'today' : ''} ${[0, 6].includes(D(d).getDay()) ? 'off' : ''} ${over === `${r.id}|${d}` ? 'over' : ''}`} style={{ gridColumn: i + 2, gridRow: `1 / span ${L.count}` }}
              onDragOver={canEdit ? (e) => { e.preventDefault(); if (over !== `${r.id}|${d}`) setOver(`${r.id}|${d}`) } : undefined} onDragLeave={() => setOver(null)} onDrop={(e) => drop(e, r, d)} />)}
            {mine.map((b) => { const a = Math.max(0, daysBetween(from, b.start)), z = Math.min(days - 1, daysBetween(from, b.end)); return (
              <button key={b.key} type="button" className={`sb-bar ${b.kind === 'service' ? 'svc' : ''} ${sel === b.key ? 'on' : ''} ${badKeys.has(b.key) ? 'bad' : ''} ${b.firm ? '' : 'soft'} ${b.counts ? '' : 'done'} ${b.start < from ? 'cut-l' : ''} ${b.end > to ? 'cut-r' : ''}`}
                style={{ gridColumn: `${a + 2} / ${z + 3}`, gridRow: L.of.get(b.key) + 1 }} draggable={!!(b.movable || b.reassign)} aria-pressed={sel === b.key}
                onDragStart={(e) => { const w = e.currentTarget.getBoundingClientRect(); const n = z - a + 1; drag.current = { key: b.key, grab: Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - w.left) / w.width) * n))) + (a - daysBetween(from, b.start)) }; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', b.key) } catch { /* some browsers */ } }}
                onClick={() => setSel(sel === b.key ? null : b.key)} title={`${label(b)} · ${b.job} · ${span(b)}`}>
                <b>{b.kind === 'work_order' && data.links.some((l) => l.after_id === b.id) ? '↳ ' : ''}{b.title}</b><span>{b.kind === 'service' ? [b.job, b.window].filter(Boolean).join(' · ') : [b.place, `${daysBetween(b.start, b.end) + 1}d`].filter(Boolean).join(' · ')}</span></button>) })}
          </div>) })}
        {rows.length > 0 && <div className="sb-row sb-man"><div className="sb-lab"><b>Manpower</b><span>people booked of {total}</span></div>
          {dayList.map((d) => { const n = booked(d), p = total ? Math.min(100, Math.round((n / total) * 100)) : 0; return <div key={d} className={`sb-cell ${[0, 6].includes(D(d).getDay()) ? 'off' : ''}`} title={`${n} of ${total} people booked, ${total - n} free`}><b>{n}</b><span className="small muted"> / {total}</span><div className="sb-meter"><i style={{ width: `${p}%` }} className={p >= 100 ? 'full' : p >= 80 ? 'high' : ''} /></div><span className="small faint">{total - n} free</span></div> })}</div>}
      </div>
      {kinds.length > 0 && <div className="cal-legend">{kinds.map((k) => <span key={k}><i style={{ background: PALETTE[kinds.indexOf(k) % PALETTE.length], borderRadius: 3 }} />{k}</span>)}<span><i style={{ background: 'transparent', border: '1.5px dashed var(--muted)', borderRadius: 3 }} />date not confirmed yet</span></div>}
      {picked && <div className="card sb-detail" style={{ '--c': [...crewRows, ...empRows].find((r) => r.id === picked.row)?.color }}>
        <div className="row between" style={{ gap: 8 }}><span className="small muted sb-kicker">{picked.kind === 'work_order' ? `Work order #${picked.number}` : picked.kind === 'service' ? `${picked.raw.kind === 'warranty' ? 'Warranty' : 'Service'} call SC-${picked.number}${picked.raw.urgent ? ' · urgent' : ''}` : 'In-house scheduled day'}</span>{picked.kind === 'work_order' ? <Pill color={WO_STATUS[picked.status]?.[1]}>{WO_STATUS[picked.status]?.[0] || picked.status}</Pill> : picked.kind === 'service' ? <Pill>{{ scheduled: 'Scheduled', in_progress: 'In progress', done: 'Done, to bill', invoiced: 'Closed' }[picked.status]}</Pill> : <Pill>{picked.status === 'done' ? 'Done' : 'Scheduled'}</Pill>}</div>
        <h3 style={{ margin: 0 }}>{picked.kind === 'service' ? picked.problem : picked.title}</h3>
        <dl className="kv"><dt>{picked.kind === 'service' && !picked.job_id ? 'Customer' : 'Project'}</dt><dd>{picked.job_id ? <Link to={`/jobs/${picked.job_id}`}>{picked.job}</Link> : picked.job}</dd><dt>Assigned {picked.kind === 'work_order' ? 'crew' : 'to'}</dt><dd>{picked.rowName}</dd>
          <dt>Dates</dt><dd>{span(picked)} · {daysBetween(picked.start, picked.end) + 1} day{picked.end === picked.start ? '' : 's'}{!picked.firm && ' · not confirmed yet'}{picked.window ? ` · ${picked.window}` : ''}</dd>{picked.address && <><dt>Address</dt><dd>{picked.address}</dd></>}</dl>
        {picked.kind === 'work_order' && (() => { const wo = Object.fromEntries(all.filter((x) => x.kind === 'work_order').map((x) => [x.id, x])), pre = data.links.filter((l) => l.after_id === picked.id), post = data.links.filter((l) => l.before_id === picked.id)
          const name = (id) => (wo[id] ? `WO-${wo[id].number} ${wo[id].title} · ${wo[id].job} (${span(wo[id])})` : 'a work order with no date')
          const can = all.filter((x) => x.kind === 'work_order' && x.id !== picked.id && !pre.some((l) => l.before_id === x.id)).sort((x, y) => (x.job_id === picked.job_id ? 0 : 1) - (y.job_id === picked.job_id ? 0 : 1) || x.start.localeCompare(y.start))
          return (pre.length > 0 || post.length > 0 || canEdit) && <div className="sb-links">
            {pre.map((l) => <div key={l.before_id} className="row between small" style={{ gap: 8 }}><span><b>Follows</b> {name(l.before_id)}{l.lag_days > 0 && `, ${l.lag_days} day${l.lag_days === 1 ? '' : 's'} after`}</span>{canEdit && <span className="row" style={{ gap: 6 }}><label className="row" style={{ gap: 6 }}>Days between <input key={`${picked.id}${l.before_id}${l.lag_days}`} className="input num" style={{ width: 60 }} inputMode="numeric" defaultValue={l.lag_days} disabled={busy} aria-label={`Days between WO-${wo[l.before_id]?.number} finishing and this starting`} onBlur={(e) => setLag(picked, l, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /></label><button className="link-btn" disabled={busy} aria-label={`Stop following WO-${wo[l.before_id]?.number}`} onClick={() => link(picked, l.before_id, false)}>Remove</button></span>}</div>)}
            {post.map((l) => <div key={l.after_id} className="small"><b>Then</b> {name(l.after_id)}</div>)}
            {canEdit && can.length > 0 && <select className="input" aria-label="This work order follows" value="" disabled={busy} onChange={(e) => e.target.value && link(picked, e.target.value, true)}><option value="">{pre.length ? 'Also follows…' : 'Follows other work…'}</option>{can.map((x) => <option key={x.id} value={x.id}>WO-{x.number} {x.title} · {x.job}{x.job_id === picked.job_id ? ' (this job)' : ''}</option>)}</select>}
          </div> })()}
        {badKeys.has(picked.key) && <p className="small bad" style={{ margin: 0 }}>This one is in a scheduling conflict (listed above).</p>}
        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
          {picked.kind === 'work_order' && <Link className="btn small primary" to={`/work-orders/${picked.id}`}>Open the work order</Link>}{picked.kind === 'service' && <Link className="btn small primary" to={`/service/${picked.id}`}>Open the service call</Link>}
          {picked.movable && <><button className="btn small" disabled={busy} onClick={() => move(picked, addDays(picked.start, -1))}>‹ A day earlier</button><button className="btn small" disabled={busy} onClick={() => move(picked, addDays(picked.start, 1))}>A day later ›</button>
            <label className="row small" style={{ gap: 6 }}>Start <input className="input" style={{ width: 160 }} type="date" value={picked.start} onChange={(e) => e.target.value && move(picked, e.target.value)} /></label></>}
          {picked.kind === 'schedule' && canEdit && <><button className="btn small ghost" disabled={busy} onClick={() => remove(picked, false)}>Remove this day</button>{picked.series && <button className="btn small ghost" disabled={busy} onClick={() => remove(picked, true)}>Remove this and the rest of the run</button>}</>}
          {picked.reassign && crewRows.length > 1 && <select className="input" style={{ width: 220 }} aria-label="Give to another crew" value="" disabled={busy} onChange={(e) => e.target.value && move(picked, picked.start, e.target.value)}><option value="">Give to another crew…</option>{crewRows.filter((r) => r.id !== picked.row).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
        </div>
      </div>}
      {add && <ScheduleModal people={data.people.filter((p) => ['employee', 'owner', 'pm'].includes(p.role))} jobs={data.jobs.filter((j) => !['closed', 'canceled'].includes(j.status))} first={from < today && today <= to ? today : from}
        onClose={() => setAdd(false)} onDone={(r, who) => { setAdd(false); toast(`${r.added} day${r.added === 1 ? '' : 's'} scheduled${r.skipped ? `, ${r.skipped} already there` : ''}.${r.busy ? ` On ${r.busy} of them ${who} is already scheduled somewhere else.` : ''}`, r.busy ? 'warn' : undefined); reload() }} />}
    </div>
  )
}

// Put an employee on a job for a day, or for a run of days: every weekday, or chosen weekdays, up to a last day.
function ScheduleModal({ people, jobs, first, onClose, onDone }) {
  const toast = useToast(); const [busy, setBusy] = useState(false)
  const [f, setF] = useState({ employee_id: '', job_id: '', from: first, repeat: 'once', to: addDays(first, 4), weekdays: [1, 2, 3, 4, 5], task: '', hours_planned: '8' })
  const set = (k) => (e) => setF((o) => ({ ...o, [k]: e.target.value }))
  const days = f.repeat === 'once' ? 1 : (() => { let n = 0; const w = f.repeat === 'weekdays' ? [1, 2, 3, 4, 5] : f.weekdays; if (!f.to || f.to < f.from || daysBetween(f.from, f.to) > 183) return 0; for (let d = f.from; d <= f.to; d = addDays(d, 1)) if (w.includes(D(d).getDay())) n++; return n })()
  const ok = f.employee_id && f.job_id && f.from && days > 0 && Number(f.hours_planned) >= 0 && Number(f.hours_planned) <= 24
  const save = async () => {
    setBusy(true)
    try { onDone(await rpc('schedule_repeat', { p: { ...f, to: f.repeat === 'once' ? f.from : f.to, weekdays: f.repeat === 'custom' ? f.weekdays : [1, 2, 3, 4, 5].concat(f.repeat === 'once' ? [0, 6] : []) } }), people.find((p) => p.id === f.employee_id)?.full_name || 'they') } catch (e) { toast(e.message, 'bad') }
    setBusy(false)
  }
  return (
    <Modal title="Schedule an employee" onClose={onClose} footer={<button className="btn primary" disabled={busy || !ok} onClick={save}>Schedule {days > 1 ? `${days} days` : 'the day'}</button>}>
      <div className="form">
        <Field label="Employee"><select className="input" value={f.employee_id} onChange={set('employee_id')}><option value="">Choose…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name || p.email}</option>)}</select></Field>
        <Field label="Job"><select className="input" value={f.job_id} onChange={set('job_id')}><option value="">Choose…</option>{jobs.map((j) => <option key={j.id} value={j.id}>J-{j.number} {j.name}</option>)}</select></Field>
        <Field label={f.repeat === 'once' ? 'Day' : 'First day'}><input className="input" type="date" value={f.from} onChange={set('from')} /></Field>
        <Field label="Repeats"><select className="input" value={f.repeat} onChange={set('repeat')}><option value="once">Just this day</option><option value="weekdays">Every weekday, Monday to Friday</option><option value="custom">On chosen days of the week</option></select></Field>
        {f.repeat !== 'once' && <Field label="Last day"><input className="input" type="date" value={f.to} min={f.from} onChange={set('to')} /></Field>}
        <Field label="Hours a day"><input className="input" inputMode="decimal" value={f.hours_planned} onChange={set('hours_planned')} /></Field>
      </div>
      {f.repeat === 'custom' && <div className="row" style={{ flexWrap: 'wrap', gap: 10 }} role="group" aria-label="Days of the week">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((w, i) => <label key={w} className="check"><input type="checkbox" checked={f.weekdays.includes(i)} onChange={(e) => setF((o) => ({ ...o, weekdays: e.target.checked ? [...o.weekdays, i] : o.weekdays.filter((x) => x !== i) }))} />{w}</label>)}</div>}
      <Field label="What they’re doing" hint="optional"><input className="input" value={f.task} onChange={set('task')} placeholder="Pull wire, trim devices…" /></Field>
      <p className="small muted" style={{ margin: 0 }}>{f.repeat === 'once' ? 'One scheduled day.' : days ? `${days} scheduled day${days === 1 ? '' : 's'}. Each can still be moved or removed by itself, or the rest of the run removed at once.` : 'Pick a last day on or after the first, within six months, with at least one of the chosen weekdays in between.'} The employee is told, and you are warned if they are already scheduled somewhere on any of those days.</p>
    </Modal>
  )
}
const label = (b) => (b.kind === 'work_order' ? `WO-${b.number} ${b.title}` : b.title)
