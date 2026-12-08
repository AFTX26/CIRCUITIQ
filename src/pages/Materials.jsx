// The material order sheet for a job (migration 0025): rough-in materials and trim-out materials, side by side.
// Lines are counted from the symbols on the plan and the measured runs; anything else is added by hand. An admin
// can work on it, and whoever does the pre-work walk is responsible for marking it complete.
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSession } from '../lib/session'
import { startPo } from './Purchasing'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { Crud, Loading } from '../components/forms'
import { Icon, Pill, askConfirm, useToast } from '../components/ui'
import { fmtDate } from '../lib/format'

const PARTS = { rough: 'Rough-in materials', trim: 'Trim-out materials' }
const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })

export function MaterialSheet({ jobId, only, compact }) {
  const toast = useToast(); const [tick, setTick] = useState(0); const [busy, setBusy] = useState(false)
  const { data, loading, error } = useLoad(() => rpc('material_sheet_get', { p_job: jobId }), [jobId, tick])
  if (loading && !data) return <Loading />
  if (error) return compact ? null : <Loading error={error} />
  const again = () => setTick((t) => t + 1); const can = data.can_edit && !compact
  const run = async (fn, ok) => { setBusy(true); const good = await act(toast, fn, ok); setBusy(false); if (good !== false) again(); return good }
  const pull = () => run(() => rpc('material_sheet_pull', { p_job: jobId }), 'Counted from the plan')
  const parts = Object.keys(PARTS).filter((p) => !only || p === only); const empty = parts.every((p) => !data.phases[p].lines.length)
  if (compact && empty) return null
  return (
    <div className="stack">
      {!compact && <div className="card row between no-print" style={{ flexWrap: 'wrap', gap: 10 }}>
        <div><h2 style={{ margin: 0 }}>Material order sheet</h2>
          <div className="small muted">{data.responsible ? `${data.responsible} does the pre-work walk and is responsible for completing this.` : 'Whoever is assigned the pre-work walk is responsible for completing this. Schedule the walk on the work order.'} {data.symbols > 0 ? `${data.symbols} symbols are on the plan.` : 'No symbols are on the plan yet.'}</div></div>
        <div className="row">{can && <button className="btn" disabled={busy} onClick={pull}>{Icon.history}Count from the plan</button>}<button className="btn" onClick={() => window.print()}>Print</button></div>
      </div>}
      <div className={only ? '' : 'grid2'} style={{ alignItems: 'start' }}>
        {parts.map((p) => <Part key={p} phase={p} part={data.phases[p]} can={can} busy={busy} run={run} jobId={jobId} compact={compact} />)}
      </div>
    </div>
  )
}

function Part({ phase, part, can, busy, run, jobId, compact }) {
  const done = Boolean(part.completed_at), edit = can && !done
  const nav = useNavigate(); const office = useSession().is('owner', 'pm', 'scheduler', 'accounting')
  const [v, setV] = useState({ material: '', qty: '', unit: 'ea' })
  const add = async (e) => {
    e.preventDefault()
    if (await run(() => rpc('material_line_save', { p_job: jobId, p: { phase, material: v.material, qty: Number(v.qty), unit: v.unit } })) !== false) setV({ material: '', qty: '', unit: 'ea' })
  }
  const setQty = (l, val) => { const n = Number(val); if (val === '' || Number.isNaN(n) || n === Number(l.qty)) return; run(() => rpc('material_line_save', { p_job: jobId, p: { id: l.id, qty: n } })) }
  const complete = async (yes) => {
    if (yes && !(await askConfirm({ title: `Mark the ${PARTS[phase].toLowerCase()} complete?`, message: 'This says the list is everything to order for this part of the job. It locks until someone reopens it, and the office is told.', confirmLabel: 'Mark complete' }))) return
    run(() => rpc('material_sheet_complete', { p_job: jobId, p_phase: phase, p_done: yes }), yes ? 'Marked complete' : 'Reopened')
  }
  return (
    <div className="card stack gap-s matpart">
      <div className="card-head"><h2>{compact ? `Materials: ${PARTS[phase].replace(' materials', '')}` : PARTS[phase]}</h2>{done ? <Pill color="#16803C">Complete</Pill> : <Pill color="#B45309">{part.lines.length ? 'In progress' : 'Not started'}</Pill>}</div>
      {done && <div className="small muted">Completed by {part.completed_name} on {fmtDate(part.completed_at)}.</div>}
      {office && !compact && part.lines.some((l) => Number(l.qty) > 0) && <div className="no-print"><button className="btn small" onClick={() => startPo(nav, { job_id: jobId, phase, lines: part.lines.filter((l) => Number(l.qty) > 0).map((l) => ({ description: l.material, unit: l.unit, qty: Number(l.qty), unit_cost: '' })) })}>{Icon.plus}Write a purchase order for this list</button></div>}
      {!part.lines.length ? <p className="muted small" style={{ margin: 0 }}>{can ? 'Nothing yet. Count from the plan to pull in what the symbols take, then add anything else below.' : 'Nothing on this list yet.'}</p> : (
        <div className="tbl-wrap"><table className="tbl compact">
          <thead><tr><th>Material</th><th className="num">Qty</th><th>Unit</th>{edit && <th />}</tr></thead>
          <tbody>{part.lines.map((l) => (
            <tr key={l.id}><td>{l.material}{l.source === 'plan' ? (l.counted != null && Number(l.counted) !== Number(l.qty) && <div className="small muted">plan counts {num(l.counted)}</div>) : <div className="small muted">added by {l.by || 'the office'}</div>}</td>
              <td className="num">{edit ? <input className="input num matqty" inputMode="decimal" aria-label={`Quantity of ${l.material}`} defaultValue={Number(l.qty)} key={`${l.id}:${l.qty}`} onBlur={(e) => setQty(l, e.target.value)} /> : num(l.qty)}</td>
              <td>{l.unit}</td>
              {edit && <td className="num"><button className="icon-btn" aria-label={`Remove ${l.material}`} disabled={busy} onClick={() => run(() => rpc('material_line_delete', { p_id: l.id }))}>{Icon.trash}</button></td>}</tr>))}</tbody>
        </table></div>)}
      {edit && <form className="row no-print" style={{ flexWrap: 'wrap', gap: 6 }} onSubmit={add}>
        <input className="input" style={{ flex: '2 1 160px' }} aria-label={`Add to ${PARTS[phase].toLowerCase()}`} placeholder="Add a material" value={v.material} onChange={(e) => setV({ ...v, material: e.target.value })} />
        <input className="input num" style={{ flex: '0 1 70px' }} inputMode="decimal" aria-label="Quantity" placeholder="Qty" value={v.qty} onChange={(e) => setV({ ...v, qty: e.target.value })} />
        <input className="input" style={{ flex: '0 1 64px' }} aria-label="Unit" value={v.unit} onChange={(e) => setV({ ...v, unit: e.target.value })} />
        <button className="btn small" disabled={busy || !v.material.trim() || !(Number(v.qty) > 0)}>{Icon.plus}Add</button></form>}
      {can && <div className="no-print">{done ? <button className="btn small" disabled={busy} onClick={() => complete(false)}>Reopen</button> : <button className="btn small good" disabled={busy || !part.lines.length} onClick={() => complete(true)}>Mark complete</button>}</div>}
    </div>
  )
}

// Settings: what each plan symbol takes at rough-in and at trim. A standard set is filled in the first time a sheet is counted.
export function MaterialMap() {
  const { data } = useLoad(() => q(db('walk_items').select('id, name').eq('active', true).order('position')), [])
  if (!data) return null
  const items = data.map((i) => [i.id, i.name.replace(/^Add (an? )?/, '')]); const name = Object.fromEntries(items)
  return <Crud title="Materials each plan symbol takes" table="material_map" order="created_at" asc noun="material" empty="When a material order sheet is first counted from a plan, each symbol gets a standard set here: a box at rough-in, the device and its plate at trim. Edit them to match what you actually order."
    fields={[{ key: 'item_id', label: 'Plan symbol', type: 'select', required: true, options: items }, { key: 'phase', label: 'Ordered for', type: 'select', required: true, options: { rough: 'Rough-in', trim: 'Trim-out' }, default: 'rough' },
      { key: 'material', label: 'Material', required: true, span2: true, placeholder: '18 cu in single-gang box' }, { key: 'qty', label: 'How many per symbol', type: 'number', required: true, default: 1 }, { key: 'unit', label: 'Unit', default: 'ea' }]}
    columns={[{ label: 'Plan symbol', render: (r) => name[r.item_id] || '' }, { label: 'For', render: (r) => (r.phase === 'rough' ? 'Rough-in' : 'Trim-out') }, { key: 'material', label: 'Material' }, { label: 'Per symbol', num: true, render: (r) => `${Number(r.qty)} ${r.unit}` }]} />
}
