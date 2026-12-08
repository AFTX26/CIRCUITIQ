// The materials price list, the parts of an assembly, and the materials an estimate takes.
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { Crud, Loading, cell } from '../components/forms'
import { Icon, Modal, useToast } from '../components/ui'
import { PHASES } from '../lib/constants'
import { fmtDate, money2 } from '../lib/format'
import { startPo } from './Purchasing'

const n = (v) => Number(v) || 0
const qty = (v) => String(Math.round(n(v) * 100) / 100)

export function MaterialsCrud() {
  const { data: vendors } = useLoad(() => q(db('vendors').select('id, name').order('name')).catch(() => []), [])
  const vOpts = (vendors || []).map((v) => [v.id, v.name]), vName = Object.fromEntries(vOpts)
  return (
    <Crud title="Materials" table="materials" order="name" asc noun="material" empty="What you pay for boxes, devices, wire and gear. Put materials on an assembly and the assembly costs itself; change a price here and every assembly using it follows."
      fields={[{ key: 'name', label: 'Material', required: true, span2: true, placeholder: '12/2 NM-B cable, 250 ft' }, { key: 'sku', label: 'Part number' }, { key: 'unit', label: 'Unit', default: 'ea' },
        { key: 'cost', label: 'Your cost, per unit', type: 'number', required: true }, { key: 'vendor_id', label: 'Usually bought from', type: 'select', options: vOpts }, { key: 'active', label: 'In use', type: 'checkbox', default: true }]}
      columns={[{ key: 'name', label: 'Material' }, { key: 'sku', label: 'Part number' }, { key: 'unit', label: 'Unit' }, { label: 'Cost', num: true, render: (r) => money2(r.cost) }, { label: 'Bought from', render: (r) => vName[r.vendor_id] || '' },
        { label: 'Price as of', render: (r) => fmtDate(r.cost_updated_at) }, { label: 'In use', render: cell.yes('active') }]} />
  )
}

// The parts of one assembly. Once it has parts, its material cost is their sum.
export function AssemblyParts({ assembly, onClose }) {
  const toast = useToast(); const [tick, setTick] = useState(0), [pick, setPick] = useState(''), [busy, setBusy] = useState(false)
  const { data, loading, error } = useLoad(async () => { const [parts, mats] = await Promise.all([q(db('assembly_parts').select('id, material_id, qty').eq('assembly_id', assembly.id)), q(db('materials').select('id, name, unit, cost, active').order('name'))]); return { parts, mats } }, [assembly.id, tick])
  const run = async (fn) => { setBusy(true); const ok = await act(toast, fn); setBusy(false); if (ok) setTick((t) => t + 1) }
  const mat = Object.fromEntries((data?.mats || []).map((m) => [m.id, m])), parts = (data?.parts || []).slice().sort((a, b) => (mat[a.material_id]?.name || '').localeCompare(mat[b.material_id]?.name || ''))
  const total = parts.reduce((t, p) => t + n(p.qty) * n(mat[p.material_id]?.cost), 0), free = (data?.mats || []).filter((m) => m.active && !parts.some((p) => p.material_id === m.id))
  return (
    <Modal wide title={`Parts of “${assembly.name}”`} onClose={onClose}>
      {loading && !data ? <Loading /> : error ? <Loading error={error} /> : <>
        {!parts.length ? <p className="muted" style={{ margin: 0 }}>No parts yet, so this assembly uses the material cost typed on it ({money2(assembly.material_cost)}). Add its parts and the cost is worked out from the materials list instead.</p> : (
          <div className="tbl-wrap"><table className="tbl compact"><thead><tr><th>Material</th><th className="num">Qty</th><th>Unit</th><th className="num">Cost each</th><th className="num">Cost</th><th /></tr></thead>
            <tbody>{parts.map((p) => { const m = mat[p.material_id] || {}; return (
              <tr key={p.id}><td>{m.name}</td><td className="num"><input className="input num" style={{ width: 84 }} inputMode="decimal" aria-label={`Quantity of ${m.name}`} defaultValue={n(p.qty)} key={`${p.id}:${p.qty}`}
                onBlur={(e) => { const v = n(e.target.value); if (v > 0 && v !== n(p.qty)) run(() => q(db('assembly_parts').update({ qty: v }).eq('id', p.id))) }} /></td>
                <td>{m.unit}</td><td className="num">{money2(m.cost)}</td><td className="num">{money2(n(p.qty) * n(m.cost))}</td>
                <td className="acts"><button className="icon-btn" aria-label={`Remove ${m.name}`} disabled={busy} onClick={() => run(() => q(db('assembly_parts').delete().eq('id', p.id)))}>{Icon.trash}</button></td></tr>) })}</tbody>
            <tfoot><tr><td colSpan="4">Material cost of one</td><td className="num">{money2(total)}</td><td /></tr></tfoot></table></div>)}
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <select className="input" style={{ maxWidth: 340 }} aria-label="Material to add" value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Add a material…</option>{free.map((m) => <option key={m.id} value={m.id}>{m.name} · {money2(m.cost)}/{m.unit}</option>)}</select>
          <button className="btn" disabled={!pick || busy} onClick={() => run(async () => { await q(db('assembly_parts').insert({ assembly_id: assembly.id, material_id: pick, qty: 1 })); setPick('') })}>Add</button>
          {!data.mats.length && <span className="small muted">The materials list is empty. Add materials under Lists, Materials first.</span>}
        </div></>}
    </Modal>
  )
}

// What an estimate takes, by phase, with a purchase order one click away.
export function EstimateMaterials({ estimate, onClose }) {
  const nav = useNavigate()
  const { data, loading, error } = useLoad(() => rpc('estimate_materials', { p_estimate: estimate.id }), [estimate.id])
  const phases = [...new Set((data?.lines || []).map((l) => l.phase))]
  const order = (ph) => startPo(nav, { job_id: estimate.job_id || '', phase: ph, vendor_id: '', lines: data.lines.filter((l) => l.phase === ph).map((l) => ({ description: l.sku ? `${l.name} (${l.sku})` : l.name, unit: l.unit, qty: Math.ceil(n(l.qty) * 100) / 100, unit_cost: n(l.cost) })) })
  return (
    <Modal wide title="Materials this estimate takes" onClose={onClose}>
      {loading && !data ? <Loading /> : error ? <Loading error={error} /> : <>
        {!data.lines.length && <p className="muted" style={{ margin: 0 }}>None of this estimate’s lines use an assembly that has parts. Give your assemblies parts under Settings, Lists, Assemblies and the materials add up here.</p>}
        {phases.map((ph) => { const rows = data.lines.filter((l) => l.phase === ph), total = rows.reduce((t, l) => t + n(l.qty) * n(l.cost), 0); return (
          <div key={ph} className="stack gap-s"><div className="row between"><strong>{PHASES[ph] || ph}</strong><button className="btn small" onClick={() => order(ph)}>{Icon.plus}Write a purchase order</button></div>
            <div className="tbl-wrap"><table className="tbl compact"><thead><tr><th>Material</th><th>Bought from</th><th className="num">Qty</th><th>Unit</th><th className="num">Cost each</th><th className="num">Cost</th></tr></thead>
              <tbody>{rows.map((l) => <tr key={l.material_id}><td>{l.name}{l.sku && <span className="small muted"> · {l.sku}</span>}</td><td>{l.vendor || <span className="muted">—</span>}</td><td className="num">{qty(l.qty)}</td><td>{l.unit}</td><td className="num">{money2(l.cost)}</td><td className="num">{money2(n(l.qty) * n(l.cost))}</td></tr>)}</tbody>
              <tfoot><tr><td colSpan="5">Total</td><td className="num">{money2(total)}</td></tr></tfoot></table></div></div>) })}
        {data.without_parts > 0 && <p className="small muted" style={{ margin: 0 }}>{data.without_parts} line{data.without_parts === 1 ? ' has' : 's have'} a material cost but no parts behind {data.without_parts === 1 ? 'it' : 'them'}, so {data.without_parts === 1 ? 'it isn’t' : 'they aren’t'} on this list.</p>}
        <p className="small faint" style={{ margin: 0 }}>Quantities are each line’s quantity times its assembly’s parts, at today’s prices. Alternates not included are left out. Save the estimate first if you have just changed it.</p></>}
    </Modal>
  )
}
