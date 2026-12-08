// Work that follows other work (migrations 0039 and 0040), on a work order's own page: what it follows, the gap in
// days after each, what follows it, and the two questions asked whenever a date is set: is this running into
// something, and should what follows move along. Nothing here blocks; it warns and asks.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { rpc, useLoad, act } from '../lib/db'
import { askConfirm, useToast } from './ui'
import { fmtDate } from '../lib/format'

// Before setting a date: say what it runs into and ask. True = go ahead.
export async function checkSchedule(id, start, end) {
  const w = await rpc('wo_schedule_check', { p_id: id, p_start: start, p_end: end || null })
  return !w.length || askConfirm({ title: 'Before you schedule this', message: `${w.join(' ')} You can schedule it anyway.`, confirmLabel: 'Schedule anyway' })
}
// After a work order moved: offer to move what follows it and now starts too early.
export async function offerFollowers(toast, id, number) {
  try {
    const r = await rpc('wo_followers_shift', { p_id: id, p_apply: false })
    const stuck = r.stuck.length ? ` ${r.stuck.map((x) => `WO-${x.number}`).join(', ')} ${r.stuck.length === 1 ? 'also starts too early but isn’t' : 'also start too early but aren’t'} accepted yet, so ${r.stuck.length === 1 ? 'its date' : 'their dates'} can’t be set here.` : ''
    if (!r.moves.length) { if (stuck) toast(stuck.trim(), 'warn'); return false }
    if (!(await askConfirm({ title: `Move what follows WO-${number} too?`, message: `${r.moves.map((m) => `WO-${m.number} (${m.crew}) from ${fmtDate(m.from)} to ${fmtDate(m.to)}`).join('; ')}. Each keeps its length and its crew is told.${stuck}`, confirmLabel: r.moves.length === 1 ? 'Move it' : `Move all ${r.moves.length}`, cancelLabel: 'Leave them' }))) return false
    await rpc('wo_followers_shift', { p_id: id, p_apply: true }); toast(`${r.moves.length} work order${r.moves.length === 1 ? '' : 's'} moved along.`); return true
  } catch (e) { toast(e.message, 'bad'); return false }
}

const span = (x) => (x.start ? `${fmtDate(x.start)}${x.end && x.end !== x.start ? ` to ${fmtDate(x.end)}` : ''}` : 'no date yet')

export function WoLinks({ id, reloadKey, onChange }) {
  const toast = useToast(); const [tick, setTick] = useState(0), [busy, setBusy] = useState(false), [gap, setGap] = useState({})
  const { data, loading, error } = useLoad(() => rpc('wo_links_get', { p_id: id }), [id, tick, reloadKey])
  if (error || (loading && !data)) return null
  const run = async (fn, msg) => { setBusy(true); if (await act(toast, fn, msg)) { setTick((t) => t + 1); onChange?.() } setBusy(false) }
  const saveGap = (f) => { const n = Number(gap[f.id]); if (gap[f.id] === undefined || !Number.isInteger(n) || n < 0 || n > 365 || n === f.lag) { setGap((g) => { const o = { ...g }; delete o[f.id]; return o }); return }
    run(() => rpc('wo_link_set', { p_after: id, p_before: f.id, p_lag: n }), n ? `Starts at least ${n} day${n === 1 ? '' : 's'} after WO-${f.number} finishes` : 'Gap removed').then(() => setGap((g) => { const o = { ...g }; delete o[f.id]; return o })) }
  if (!data.can_edit && !data.follows.length && !data.then.length) return null
  return (
    <div className="card stack gap-s wolinks">
      <div className="card-head" style={{ marginBottom: 0 }}><h2>Order of work</h2></div>
      {!data.follows.length && !data.then.length && <p className="muted small" style={{ margin: 0 }}>This work order isn’t tied to any other. Say what it follows and the schedule warns if it is set to start too early, and offers to move it when the earlier work moves.</p>}
      {data.follows.map((f) => <div key={f.id} className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <span><b>Follows</b> <Link to={`/work-orders/${f.id}`}>WO-{f.number} {f.label}</Link> <span className="small muted">· {span(f)}</span>{f.late && <span className="small bad"> · this one starts before that is finished{f.lag ? ' and the gap is over' : ''}</span>}</span>
        {data.can_edit && <span className="row small" style={{ gap: 6 }}><label className="row" style={{ gap: 6 }}>Days between <input className="input num" style={{ width: 64 }} inputMode="numeric" aria-label={`Days between WO-${f.number} finishing and this starting`} value={gap[f.id] ?? f.lag} disabled={busy}
          onChange={(e) => setGap((g) => ({ ...g, [f.id]: e.target.value }))} onBlur={() => saveGap(f)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /></label>
          <button className="link-btn" disabled={busy} onClick={() => run(() => rpc('wo_link_remove', { p_after: id, p_before: f.id }), 'Link removed')}>Remove</button></span>}
      </div>)}
      {data.then.map((f) => <div key={f.id}><b>Then</b> <Link to={`/work-orders/${f.id}`}>WO-{f.number} {f.label}</Link> <span className="small muted">· {span(f)}{f.lag > 0 && ` · ${f.lag} day${f.lag === 1 ? '' : 's'} after this`}</span>{f.late && <span className="small bad"> · starts before this is finished</span>}</div>)}
      {data.can_edit && data.options.length > 0 && <select className="input" style={{ maxWidth: 520 }} aria-label="This work order follows" value="" disabled={busy} onChange={(e) => e.target.value && run(() => rpc('wo_link_set', { p_after: id, p_before: e.target.value, p_lag: 0 }), 'Linked')}>
        <option value="">{data.follows.length ? 'Also follows…' : 'Follows other work…'}</option>{data.options.map((o) => <option key={o.id} value={o.id}>WO-{o.number} {o.label} · {o.job}{o.same_job ? ' (this job)' : ''}</option>)}</select>}
    </div>
  )
}
