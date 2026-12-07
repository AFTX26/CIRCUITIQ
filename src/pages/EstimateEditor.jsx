// One estimate: square feet under roof, lines priced from assemblies, the bid recap, scope, and the proposal link.
// The totals shown while typing come from lib/estimate.js; the stored total is recalculated by the database on save.
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { Loading, Status } from '../components/forms'
import { BackLink, CopyLink, Field, Icon, Modal, askConfirm, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { EST_STATUS, PHASES } from '../lib/constants'
import { estimateTotals, sqftUnderRoof } from '../lib/estimate'
import { parseNum, round2 } from '../lib/money'
import { fmtDateTime, money2 } from '../lib/format'

const HEAD = ['name', 'address', 'city', 'plan_name', 'customer_id', 'sqft_living', 'sqft_garage', 'sqft_porch', 'sqft_patio', 'sqft_other', 'labor_rate', 'burden_pct', 'overhead_pct', 'profit_pct', 'tax_pct', 'permit_fee', 'inclusions', 'exclusions', 'notes']
const NUMS = ['sqft_living', 'sqft_garage', 'sqft_porch', 'sqft_patio', 'sqft_other', 'labor_rate', 'burden_pct', 'overhead_pct', 'profit_pct', 'tax_pct', 'permit_fee']
const LINE_NUMS = ['qty', 'material_cost', 'labor_hours']
const num = (v) => { const n = parseNum(v); return Number.isFinite(n) ? n : 0 }

export function EstimateEditor() {
  const { id } = useParams(); const s = useSession(); const toast = useToast(); const nav = useNavigate()
  const [est, setEst] = useState(null); const [lines, setLines] = useState([]); const [gone, setGone] = useState([]); const [dirty, setDirty] = useState(false); const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState(''); const [pickQty, setPickQty] = useState('1'); const [jobAsk, setJobAsk] = useState(false)
  const { data, loading, error, reload } = useLoad(async () => {
    const [e, l, assemblies, customers, lib, links] = await Promise.all([
      q(db('estimates').select('*').eq('id', id).maybeSingle()), q(db('estimate_lines').select('*').eq('estimate_id', id).order('position')),
      q(db('assemblies').select('*').eq('active', true).order('category').order('name')), q(db('customers').select('id, name').order('name')),
      q(db('scope_library').select('*').order('position')), q(db('sign_links').select('token, created_at, viewed_at, signed_at, revoked_at, expires_at, decision, signer_name, signer_title').eq('kind', 'proposal').eq('ref_id', id).order('created_at', { ascending: false })),
    ])
    return { e, l, assemblies, customers, lib, links }
  }, [id])
  useEffect(() => { if (data?.e) { setEst(data.e); setLines(data.l); setGone([]); setDirty(false) } }, [data])
  const totals = useMemo(() => (est ? estimateTotals(Object.fromEntries(Object.entries(est).map(([k, v]) => [k, NUMS.includes(k) ? num(v) : v])), lines.map((l) => ({ ...l, qty: num(l.qty), material_cost: num(l.material_cost), labor_hours: num(l.labor_hours) }))) : null), [est, lines])
  if (loading || error) return <Loading error={error} />
  if (!data.e || !est) return <div className="empty"><h2>Estimate not found</h2></div>
  const canEdit = s.is('owner', 'estimator') && est.status === 'draft'
  const set = (k, v) => { setEst((x) => ({ ...x, [k]: v })); setDirty(true) }
  const setLine = (i, k, v) => { setLines((x) => x.map((l, j) => (j === i ? { ...l, [k]: v } : l))); setDirty(true) }
  const addLine = (l) => { setLines((x) => [...x, { _new: crypto.randomUUID(), description: '', phase: 'rough', qty: 1, unit: 'ea', material_cost: 0, labor_hours: 0, kind: 'base', included: true, ...l }]); setDirty(true) }
  const addAssembly = () => {
    const a = data.assemblies.find((x) => x.id === pick); if (!a) return
    addLine({ assembly_id: a.id, description: a.name, phase: a.phase, unit: a.unit, material_cost: a.material_cost, labor_hours: a.labor_hours, cost_code_id: a.cost_code_id, qty: num(pickQty) || 1 })
    setPick(''); setPickQty('1')
  }
  const removeLine = (i) => { const l = lines[i]; if (l.id) setGone((g) => [...g, l.id]); setLines((x) => x.filter((_, j) => j !== i)); setDirty(true) }
  const save = async () => {
    for (const k of NUMS) if (!Number.isFinite(parseNum(est[k] === '' ? 0 : est[k]))) { toast('Check the numbers: one of them isn’t a number.', 'bad'); return false }
    for (const l of lines) for (const k of LINE_NUMS) if (!Number.isFinite(parseNum(l[k] === '' ? 0 : l[k]))) { toast(`Check the numbers on “${l.description || 'a line'}”.`, 'bad'); return false }
    setBusy(true)
    const ok = await act(toast, async () => {
      const head = Object.fromEntries(HEAD.map((k) => [k, NUMS.includes(k) ? num(est[k]) : est[k]]))
      await q(db('estimates').update(head).eq('id', id))
      if (gone.length) await q(db('estimate_lines').delete().in('id', gone))
      const rows = lines.map((l, i) => ({ estimate_id: id, position: i, assembly_id: l.assembly_id || null, description: l.description || '', phase: l.phase, cost_code_id: l.cost_code_id || null,
        qty: num(l.qty), unit: l.unit || 'ea', material_cost: num(l.material_cost), labor_hours: num(l.labor_hours), kind: l.kind, included: l.kind === 'alternate' ? Boolean(l.included) : true, ...(l.id ? { id: l.id } : {}) }))
      const old = rows.filter((r) => r.id), fresh = rows.filter((r) => !r.id)
      if (old.length) await q(db('estimate_lines').upsert(old))
      if (fresh.length) await q(db('estimate_lines').insert(fresh))
    }, 'Saved')
    setBusy(false)
    if (ok) reload()
    return ok
  }
  const publish = async () => {
    if (dirty && !(await save())) return
    if (!(await askConfirm({ title: 'Send this proposal?', message: 'You get a link to send the customer. Once it’s sent, the estimate is locked; to change it you make a new version.', confirmLabel: 'Create the link' }))) return
    if (await act(toast, () => rpc('proposal_publish', { p_estimate: id }), 'Proposal link created')) reload()
  }
  const revise = async () => { await act(toast, async () => { const nid = await rpc('estimate_revise', { p_id: id }); if (est.job_id && est.status !== 'accepted') await q(db('estimates').update({ job_id: est.job_id }).eq('id', nid)); nav(`/estimates/${nid}`) }, 'New version started') }
  const createJob = async (billing) => { await act(toast, async () => { const jid = await rpc('job_create_from_estimate', { p_estimate: id, p_billing: billing }); nav(`/jobs/${jid}`) }, 'Job created') }
  const live = data.links.find((l) => !l.revoked_at && !l.signed_at && new Date(l.expires_at) > new Date())
  const signed = data.links.find((l) => l.signed_at)
  const nf = (k, label, hint) => <Field key={k} label={label} hint={hint}><input className="input num" inputMode="decimal" disabled={!canEdit} value={est[k] ?? ''} onChange={(e) => set(k, e.target.value)} /></Field>
  const lib = (kind) => data.lib.filter((x) => x.kind === kind)
  return (
    <div className="stack">
      <div><BackLink to="/estimates">Estimates</BackLink>
        <div className="page-head" style={{ marginBottom: 0 }}>
          <div><h1>{est.name} <span className="muted" style={{ fontSize: 16 }}>v{est.version}</span></h1><p><Status map={EST_STATUS} value={est.status} /></p></div>
          <div className="row">
            {canEdit && <button className="btn" disabled={busy || !dirty} onClick={save}>{Icon.save}Save</button>}
            {canEdit && <button className="btn primary" disabled={busy} onClick={publish}>{Icon.send}Send proposal</button>}
            {s.is('owner', 'estimator') && est.status !== 'draft' && est.status !== 'superseded' && <button className="btn" onClick={revise}>{Icon.copy}Revise (new version)</button>}
            {est.status === 'accepted' && !est.job_id && s.is('owner', 'pm', 'estimator') && <button className="btn good" onClick={() => setJobAsk(true)}>Create job</button>}
            {est.job_id && <button className="btn" onClick={() => nav(`/jobs/${est.job_id}`)}>Open job</button>}
          </div>
        </div>
      </div>
      {est.status !== 'draft' && <div className="callout">This estimate was sent, so it’s locked. Use Revise to make a new version.</div>}
      {signed && <div className={`callout ${signed.decision === 'accepted' ? 'good' : 'bad'}`}><strong>{signed.decision === 'accepted' ? 'Accepted' : 'Declined'}</strong> by {signed.signer_name}{signed.signer_title ? `, ${signed.signer_title}` : ''} on {fmtDateTime(signed.signed_at)}.</div>}
      {live && <div className="card"><h2>Proposal link</h2><p className="muted small">Send this to the customer. {live.viewed_at ? `Opened ${fmtDateTime(live.viewed_at)}.` : 'Not opened yet.'}</p><CopyLink link={`${window.location.origin}/sign/${live.token}`} label="Proposal link" /></div>}

      <div className="grid2">
        <div className="card stack">
          <h2>Job</h2>
          <div className="form">
            <Field label="Name" span2><input className="input" disabled={!canEdit} value={est.name} onChange={(e) => set('name', e.target.value)} /></Field>
            <Field label="Customer"><select className="input" disabled={!canEdit} value={est.customer_id || ''} onChange={(e) => set('customer_id', e.target.value || null)}><option value="">—</option>{data.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
            <Field label="Plan"><input className="input" disabled={!canEdit} value={est.plan_name} onChange={(e) => set('plan_name', e.target.value)} /></Field>
            <Field label="Address"><input className="input" disabled={!canEdit} value={est.address} onChange={(e) => set('address', e.target.value)} /></Field>
            <Field label="City"><input className="input" disabled={!canEdit} value={est.city} onChange={(e) => set('city', e.target.value)} /></Field>
          </div>
        </div>
        <div className="card stack">
          <div><h2>Square feet under roof</h2><p className="muted small" style={{ margin: 0 }}>{s.company.sqft_definition} This number sets crew pay.</p></div>
          <div className="form">
            {nf('sqft_living', 'Living area')}{nf('sqft_garage', 'Garage')}{nf('sqft_porch', 'Covered porches')}{nf('sqft_patio', 'Covered patios')}{nf('sqft_other', 'Other under roof')}
            <Field label="Total under roof"><div className="input num" style={{ background: 'var(--sunken)', fontWeight: 700 }}>{sqftUnderRoof(Object.fromEntries(NUMS.map((k) => [k, num(est[k])]))).toLocaleString()}</div></Field>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>Takeoff and pricing</h2>
          {canEdit && <div className="row">
            <select className="input" style={{ width: 260 }} value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Assembly"><option value="">Add from assemblies…</option>{data.assemblies.map((a) => <option key={a.id} value={a.id}>{a.category ? `${a.category}: ` : ''}{a.name}</option>)}</select>
            <input className="input num" style={{ width: 80 }} inputMode="decimal" value={pickQty} onChange={(e) => setPickQty(e.target.value)} aria-label="Quantity" />
            <button className="btn" disabled={!pick} onClick={addAssembly}>Add</button>
            <button className="btn ghost" onClick={() => addLine({})}>{Icon.plus}Blank line</button>
          </div>}
        </div>
        {!lines.length ? <p className="muted">No lines yet. Add device and fixture counts from your assemblies{data.assemblies.length ? '' : ' (set them up under Settings › Lists)'}.</p> : (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th style={{ minWidth: 220 }}>Description</th><th>Phase</th><th className="num">Qty</th><th>Unit</th><th className="num">Material each</th><th className="num">Hours each</th><th>Kind</th><th className="num">Material</th><th className="num">Hours</th><th /></tr></thead>
            <tbody>{lines.map((l, i) => (
              <tr key={l.id || l._new} style={l.kind === 'alternate' && !l.included ? { opacity: .6 } : undefined}>
                <td><input className="input" disabled={!canEdit} value={l.description} onChange={(e) => setLine(i, 'description', e.target.value)} aria-label="Description" /></td>
                <td><select className="input" disabled={!canEdit} value={l.phase} onChange={(e) => setLine(i, 'phase', e.target.value)} aria-label="Phase">{Object.entries(PHASES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                <td><input className="input num" style={{ width: 76 }} inputMode="decimal" disabled={!canEdit} value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} aria-label="Quantity" /></td>
                <td><input className="input" style={{ width: 56 }} disabled={!canEdit} value={l.unit} onChange={(e) => setLine(i, 'unit', e.target.value)} aria-label="Unit" /></td>
                <td><input className="input num" style={{ width: 92 }} inputMode="decimal" disabled={!canEdit} value={l.material_cost} onChange={(e) => setLine(i, 'material_cost', e.target.value)} aria-label="Material cost each" /></td>
                <td><input className="input num" style={{ width: 80 }} inputMode="decimal" disabled={!canEdit} value={l.labor_hours} onChange={(e) => setLine(i, 'labor_hours', e.target.value)} aria-label="Labor hours each" /></td>
                <td><select className="input" disabled={!canEdit} value={l.kind === 'alternate' ? (l.included ? 'alt_in' : 'alt_out') : l.kind} aria-label="Kind"
                  onChange={(e) => { const v = e.target.value; setLines((x) => x.map((r, j) => (j === i ? { ...r, kind: v.startsWith('alt') ? 'alternate' : v, included: v !== 'alt_out' } : r))); setDirty(true) }}>
                  <option value="base">Base</option><option value="allowance">Allowance</option><option value="alt_in">Alternate, included</option><option value="alt_out">Alternate, not included</option></select></td>
                <td className="num">{money2(round2(num(l.qty) * num(l.material_cost)))}</td><td className="num">{round2(num(l.qty) * num(l.labor_hours)).toFixed(2)}</td>
                <td className="acts">{canEdit && <button className="icon-btn" aria-label="Remove line" onClick={() => removeLine(i)}>{Icon.trash}</button>}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </div>

      <div className="grid2">
        <div className="card stack">
          <h2>Bid recap</h2>
          <div className="form">{nf('labor_rate', 'Labor rate', 'per hour')}{nf('burden_pct', 'Labor burden %')}{nf('tax_pct', 'Sales tax on material %')}{nf('permit_fee', 'Permits')}{nf('overhead_pct', 'Overhead %')}{nf('profit_pct', 'Profit %')}</div>
        </div>
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>Totals</h2>
          <div className="recap">
            <span>Material</span><span className="num">{money2(totals.material)}</span><span>Sales tax</span><span className="num">{money2(totals.tax)}</span>
            <span>Labor ({totals.labor_hours.toFixed(2)} hours)</span><span className="num">{money2(totals.labor)}</span><span>Labor burden</span><span className="num">{money2(totals.burden)}</span>
            <span>Permits</span><span className="num">{money2(totals.permit)}</span><span className="muted">Direct cost</span><span className="num muted">{money2(totals.direct)}</span>
            <span>Overhead</span><span className="num">{money2(totals.overhead)}</span><span>Profit</span><span className="num">{money2(totals.profit)}</span>
            <span className="tot">Price</span><span className="num tot">{money2(totals.total)}</span>
            <span className="muted">Per square foot under roof</span><span className="num muted">{totals.per_sqft ? money2(totals.per_sqft) : '—'}</span>
          </div>
          {dirty && <p className="small warn" style={{ marginTop: 8 }}>Not saved yet.</p>}
        </div>
      </div>

      <div className="grid2">
        {[['inclusions', 'Inclusions', 'inclusion'], ['exclusions', 'Exclusions', 'exclusion']].map(([k, label, kind]) => (
          <div className="card stack" key={k}>
            <div className="row between"><h2>{label}</h2>
              {canEdit && lib(kind).length > 0 && <select className="input" style={{ width: 200 }} value="" aria-label={`Add from ${label.toLowerCase()} library`} onChange={(e) => { const t = lib(kind).find((x) => x.id === e.target.value); if (t) set(k, `${est[k] ? `${est[k].trimEnd()}\n` : ''}${t.body}`) }}>
                <option value="">Add from library…</option>{lib(kind).map((x) => <option key={x.id} value={x.id}>{x.body.slice(0, 60)}</option>)}</select>}
            </div>
            <textarea className="input" rows={6} disabled={!canEdit} value={est[k]} onChange={(e) => set(k, e.target.value)} aria-label={label} />
          </div>
        ))}
      </div>
      {jobAsk && (
        <Modal title="Create the job" onClose={() => setJobAsk(false)} footer={<><button className="btn" onClick={() => createJob('invoice')}>Bill by invoice</button><button className="btn primary" onClick={() => createJob('pay_app')}>Bill by pay application</button></>}>
          <p className="muted" style={{ margin: 0 }}>The job takes this estimate’s square footage, contract amount and budget. How will you bill the customer? You can change it later on the job.</p>
        </Modal>
      )}
    </div>
  )
}
