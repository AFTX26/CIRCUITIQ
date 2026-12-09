// Inventory: what is on the shelf and on each truck. Receive stock, issue it to a job (which costs the job), take
// returns, move it between places, and correct it with a count. Low items go on the reorder list, and from there
// onto a purchase order.
import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { useSession } from '../lib/session'
import { FormModal, Loading, PageHead, Tabs } from '../components/forms'
import { Empty, Icon, useToast } from '../components/ui'
import { fmtDateTime, money2 } from '../lib/format'
import { startPo } from './Purchasing'

const n = (v) => Number(v) || 0
const qty = (v) => n(v).toLocaleString('en-US', { maximumFractionDigits: 2 })
const KIND = { receive: 'Received', issue: 'Issued to a job', return: 'Returned from a job', adjust: 'Count', transfer: 'Moved' }
const PLACE = { shop: 'Shop', truck: 'Truck', other: 'Other' }

export function Inventory() {
  const s = useSession(), toast = useToast(), nav = useNavigate(); const [sp, setSp] = useSearchParams(); const tab = sp.get('tab') || 'stock'
  const [tick, setTick] = useState(0), [move, setMove] = useState(null), [find, setFind] = useState(''), [place, setPlace] = useState(''), [loc, setLoc] = useState(null), [level, setLevel] = useState(null)
  const can = s.is('owner', 'pm', 'scheduler')
  const { data, loading, error } = useLoad(async () => {
    const [inv, jobs, moves] = await Promise.all([rpc('inventory_list'), q(db('job_directory').select('id, number, name, status').order('number', { ascending: false })),
      q(db('stock_moves').select('id, kind, qty, unit_cost, note, moved_name, created_at, material_id, location_id, job_id').order('created_at', { ascending: false }).limit(200))])
    return { ...inv, jobs, moves }
  }, [tick])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const again = () => setTick((t) => t + 1)
  const locs = data.locations.filter((l) => l.active), locName = Object.fromEntries(data.locations.map((l) => [l.id, l.name])), mat = Object.fromEntries(data.items.map((m) => [m.id, m])), job = Object.fromEntries(data.jobs.map((j) => [j.id, j]))
  const at = (m) => (place ? n(m.by?.[place]) : n(m.on_hand))
  const shown = data.items.filter((m) => (!find.trim() || `${m.name} ${m.sku}`.toLowerCase().includes(find.trim().toLowerCase())) && (!place || at(m) !== 0))
  const low = data.items.filter((m) => m.low), value = data.items.reduce((t, m) => t + n(m.value), 0), stocked = data.items.filter((m) => n(m.on_hand) !== 0).length
  const openJobs = data.jobs.filter((j) => !['closed', 'canceled'].includes(j.status)).map((j) => [j.id, `J-${j.number} ${j.name}`])
  const fields = (k, m) => [
    ...(m ? [] : [{ key: 'material_id', label: 'Material', type: 'select', required: true, options: data.items.filter((x) => x.active).map((x) => [x.id, x.sku ? `${x.name} (${x.sku})` : x.name]), span2: true }]),
    { key: 'location_id', label: k === 'transfer' ? 'From' : k === 'return' ? 'Back to' : 'Where', type: 'select', required: true, options: locs.map((l) => [l.id, l.name]) },
    ...(k === 'transfer' ? [{ key: 'to_location_id', label: 'To', type: 'select', required: true, options: locs.map((l) => [l.id, l.name]) }] : []),
    ...(k === 'issue' || k === 'return' ? [{ key: 'job_id', label: 'Job', type: 'select', required: true, options: openJobs }] : []),
    { key: 'qty', label: k === 'adjust' ? 'Counted on hand' : 'Quantity', type: 'number', required: true, hint: m?.unit },
    ...(k === 'receive' ? [{ key: 'unit_cost', label: 'Cost each', type: 'money', hint: 'updates the material’s cost' }] : []),
    { key: 'note', label: 'Note', span2: true, placeholder: k === 'receive' ? 'Supplier, ticket number' : '' }]
  const doMove = async (v) => { await rpc('stock_move', { p: { ...v, kind: move.kind, material_id: move.m?.id || v.material_id } }); toast('Recorded'); again() }
  const TITLE = { receive: 'Receive stock', issue: 'Issue to a job', return: 'Return from a job', transfer: 'Move stock', adjust: 'Count' }
  const order = () => startPo(nav, { job_id: '', vendor_id: low.find((m) => m.vendor_id)?.vendor_id || '', notes: 'Stock reorder', lines: low.map((m) => ({ description: m.sku ? `${m.name} (${m.sku})` : m.name, unit: m.unit, qty: n(m.reorder_qty) || Math.max(1, n(m.reorder_point) * 2 - n(m.on_hand)), unit_cost: n(m.cost) })) })
  return (
    <div className="stack">
      <PageHead title="Inventory" sub="Stock on the shelf and on the trucks. Issuing to a job puts the material on that job’s costs.">
        {can && <button className="btn" onClick={() => setMove({ kind: 'issue' })}>Issue to a job</button>}{can && <button className="btn primary" onClick={() => setMove({ kind: 'receive' })}>{Icon.plus}Receive stock</button>}
      </PageHead>
      <div className="grid3">
        <div className="kpi"><div className="k">Stock value</div><div className="v">{money2(value)}</div><div className="s">{stocked} material{stocked === 1 ? '' : 's'} on hand, at cost</div></div>
        <div className={`kpi ${low.length ? 'alert' : ''}`}><div className="k">To reorder</div><div className="v">{low.length}</div><div className="s">{low.length ? 'At or under the reorder point' : 'Nothing is low'}</div></div>
        <div className="kpi"><div className="k">Places</div><div className="v">{locs.length}</div><div className="s">{locs.map((l) => l.name).slice(0, 4).join(', ')}</div></div>
      </div>
      <Tabs tabs={[['stock', 'On hand'], ['reorder', `Reorder (${low.length})`], ['moves', 'Activity'], ['places', 'Places']]} value={tab} onChange={(t) => setSp(t === 'stock' ? {} : { tab: t }, { replace: true })} />
      {tab === 'stock' && <>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><input className="input" style={{ width: 260 }} type="search" aria-label="Find a material" placeholder="Find a material" value={find} onChange={(e) => setFind(e.target.value)} />
          <select className="input" style={{ width: 200 }} aria-label="Place" value={place} onChange={(e) => setPlace(e.target.value)}><option value="">Everywhere</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
        {!data.items.length ? <Empty title="No materials yet">Materials are kept under Settings, Lists, Materials. Add the ones you stock, then receive them here.</Empty> : !shown.length ? <Empty title="Nothing matches">Try another name or place.</Empty> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Material</th><th className="num">On hand</th><th>Where</th><th className="num">Cost</th><th className="num">Value</th><th className="num">Reorder at</th><th /></tr></thead>
            <tbody>{shown.map((m) => <tr key={m.id}>
              <td data-label="Material"><b>{m.name}</b>{m.sku && <span className="small muted"> {m.sku}</span>}{m.low && <span className="delta warn" style={{ marginLeft: 6 }}>Low</span>}</td>
              <td data-label="On hand" className="num"><b>{qty(at(m))}</b> <span className="small muted">{m.unit}</span></td>
              <td data-label="Where" className="small">{Object.entries(m.by || {}).map(([id, v]) => `${locName[id] || 'Place'} ${qty(v)}`).join(' · ') || <span className="muted">None</span>}</td>
              <td data-label="Cost" className="num">{money2(m.cost)}</td><td data-label="Value" className="num">{money2(place ? at(m) * n(m.cost) : m.value)}</td>
              <td data-label="Reorder at" className="num">{can ? <button className="link-btn" aria-label={`Reorder level for ${m.name}`} onClick={() => setLevel(m)}>{n(m.reorder_point) ? qty(m.reorder_point) : 'Set'}</button> : n(m.reorder_point) ? qty(m.reorder_point) : '—'}</td>
              <td className="acts wrap">{can && <><button className="btn small" onClick={() => setMove({ kind: 'receive', m })}>Receive</button><button className="btn small" disabled={n(m.on_hand) <= 0} onClick={() => setMove({ kind: 'issue', m })}>Issue</button><button className="btn small ghost" onClick={() => setMove({ kind: 'return', m })}>Return</button>
                {locs.length > 1 && <button className="btn small ghost" disabled={n(m.on_hand) <= 0} onClick={() => setMove({ kind: 'transfer', m })}>Move</button>}<button className="btn small ghost" onClick={() => setMove({ kind: 'adjust', m })}>Count</button></>}</td></tr>)}</tbody></table></div>)}</>}
      {tab === 'reorder' && (!low.length ? <Empty title="Nothing to reorder">Give a material a reorder point on the On hand tab. It shows here when what is on hand drops to that number.</Empty> : <>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Material</th><th className="num">On hand</th><th className="num">Reorder at</th><th className="num">Order</th><th>Usual vendor</th></tr></thead>
          <tbody>{low.map((m) => <tr key={m.id}><td data-label="Material"><b>{m.name}</b>{m.sku && <span className="small muted"> {m.sku}</span>}</td><td data-label="On hand" className="num">{qty(m.on_hand)} {m.unit}</td><td data-label="Reorder at" className="num">{qty(m.reorder_point)}</td>
            <td data-label="Order" className="num">{qty(n(m.reorder_qty) || Math.max(1, n(m.reorder_point) * 2 - n(m.on_hand)))}</td><td data-label="Usual vendor">{m.vendor || '—'}</td></tr>)}</tbody></table></div>
        {s.is('owner', 'pm', 'scheduler', 'accounting') && <div><button className="btn primary" onClick={order}>Start a purchase order for these</button></div>}</>)}
      {tab === 'moves' && (!data.moves.length ? <Empty title="No stock has moved yet">Receive stock to begin.</Empty> : (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>When</th><th>What</th><th>Material</th><th className="num">Quantity</th><th>Where</th><th>By</th></tr></thead>
          <tbody>{data.moves.map((r) => <tr key={r.id}><td data-label="When">{fmtDateTime(r.created_at)}</td><td data-label="What">{KIND[r.kind]}{r.job_id && job[r.job_id] ? <span className="small muted"> · J-{job[r.job_id].number} {job[r.job_id].name}</span> : ''}{r.note && <div className="small muted">{r.note}</div>}</td>
            <td data-label="Material">{mat[r.material_id]?.name || 'Material'}</td><td data-label="Quantity" className="num">{n(r.qty) > 0 ? '+' : ''}{qty(r.qty)}</td><td data-label="Where">{locName[r.location_id]}</td><td data-label="By">{r.moved_name}</td></tr>)}</tbody></table></div>))}
      {tab === 'places' && <>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Place</th><th>Kind</th><th className="num">Value there</th><th /></tr></thead>
          <tbody>{data.locations.map((l) => <tr key={l.id}><td data-label="Place"><b>{l.name}</b>{!l.active && <span className="small muted"> · not in use</span>}</td><td data-label="Kind">{PLACE[l.kind]}</td>
            <td data-label="Value there" className="num">{money2(data.items.reduce((t, m) => t + n(m.by?.[l.id]) * n(m.cost), 0))}</td><td className="acts">{can && <button className="icon-btn" aria-label={`Edit ${l.name}`} onClick={() => setLoc(l)}>{Icon.edit}</button>}</td></tr>)}</tbody></table></div>
        {can && <div><button className="btn" onClick={() => setLoc({})}>{Icon.plus}Add a truck or place</button></div>}</>}
      {move && <FormModal title={`${TITLE[move.kind]}${move.m ? `: ${move.m.name}` : ''}`} saveLabel="Record it" onClose={() => setMove(null)} onSave={doMove} fields={fields(move.kind, move.m)}
        initial={{ location_id: place || locs[0]?.id || '', unit_cost: move.kind === 'receive' && move.m ? n(move.m.cost) : '', qty: move.kind === 'adjust' && move.m ? '' : '' }}>
        <p className="small muted" style={{ margin: 0 }}>{move.kind === 'issue' ? 'The job is charged the quantity at the material’s cost.' : move.kind === 'return' ? 'The cost comes back off the job.' : move.kind === 'adjust' ? `Enter what is really there. The system shows ${move.m ? qty(move.m.on_hand) : 'its own number'} in all.` : move.kind === 'transfer' ? 'Moves stock from one place to another. The total doesn’t change.' : 'Adds to what is on hand.'}</p></FormModal>}
      {loc && <FormModal title={loc.id ? loc.name : 'Add a truck or place'} initial={loc.id ? loc : { kind: 'truck', active: true }} onClose={() => setLoc(null)}
        onSave={async (v) => { const row = { name: v.name, kind: v.kind, active: v.active !== false }; await q(loc.id ? db('stock_locations').update(row).eq('id', loc.id) : db('stock_locations').insert(row)); again() }}
        fields={[{ key: 'name', label: 'Name', required: true, placeholder: 'Truck 2' }, { key: 'kind', label: 'Kind', type: 'select', required: true, options: PLACE }, ...(loc.id ? [{ key: 'active', label: 'In use', type: 'checkbox' }] : [])]} />}
      {level && <FormModal title={`Reorder: ${level.name}`} initial={{ reorder_point: n(level.reorder_point) || '', reorder_qty: n(level.reorder_qty) || '' }} onClose={() => setLevel(null)}
        onSave={async (v) => { await act(toast, () => q(db('materials').update({ reorder_point: n(v.reorder_point), reorder_qty: n(v.reorder_qty) }).eq('id', level.id)), 'Saved'); again() }}
        fields={[{ key: 'reorder_point', label: 'Reorder when on hand drops to', type: 'number', hint: level.unit }, { key: 'reorder_qty', label: 'How many to order', type: 'number', hint: level.unit }]} />}
    </div>
  )
}
