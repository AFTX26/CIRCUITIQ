// One work order, from the office side. Every button calls a database function that checks the role and the
// order's status; pay is always calculated (square feet x rate + approved adders - backcharges).
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act, uploadFile, openFile } from '../lib/db'
import { FormModal, History, Loading, Status } from '../components/forms'
import { BackLink, Icon, askConfirm, askText, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { CREW_INV_STATUS, WO_PHASES, WO_STATUS } from '../lib/constants'
import { fmtDate, fmtDateTime, money2 } from '../lib/format'
import { PayRequest, WoInspection } from './Inspections'
import { WoLinks, checkSchedule, offerFollowers } from '../components/WoLinks'

export function PayBreakdown({ w, adders, backcharges }) {
  return (
    <div className="recap">
      <span>{w.phase === 'other' ? 'Flat amount for this work' : <>{Number(w.sqft).toLocaleString()} sq ft under roof × ${Number(w.rate).toFixed(4).replace(/0{1,2}$/, '')} per sq ft</>}</span><span className="num">{money2(w.base_amount)}</span>
      {adders.filter((a) => a.status === 'approved').map((a) => [<span key={a.id}>{a.name} × {Number(a.qty)}</span>, <span className="num" key={`${a.id}v`}>{money2(a.amount)}</span>])}
      {backcharges.map((b) => [<span key={b.id} className="bad">Backcharge: {b.reason}</span>, <span className="num bad" key={`${b.id}v`}>−{money2(b.amount)}</span>])}
      <span className="tot">Work order pay</span><span className="num tot">{money2(w.total_amount)}</span>
      {Number(w.holdback_amount) > 0 && <><span className="muted">{w.holdback_released_at ? 'Holdback, released' : `Holdback ${Number(w.holdback_pct)}%, released when the inspection passes`}</span><span className="num muted">{money2(w.holdback_amount)}</span></>}
    </div>
  )
}

export function WorkOrderDetail() {
  const { id } = useParams(); const s = useSession(); const toast = useToast()
  const [dlg, setDlg] = useState(null); const [tick, setTick] = useState(0)
  const seesPay = s.is('owner', 'pm', 'scheduler', 'accounting'); const seesInvoices = s.is('owner', 'pm', 'accounting'); const canFlow = s.is('owner', 'pm', 'scheduler'); const canApprove = s.is('owner', 'pm')
  const { data, loading, error, reload } = useLoad(async () => {
    const w = await q(db('work_orders').select('*').eq('id', id).maybeSingle())
    if (!w) return { w: null }
    const [adders, backcharges, files, crews, list, blockers, invoices, inspections] = await Promise.all([
      q(db('work_order_adders').select('*').eq('work_order_id', id).order('created_at')), q(db('work_order_backcharges').select('*').eq('work_order_id', id).order('created_at')),
      q(db('work_order_files').select('*').eq('work_order_id', id).order('created_at')), q(db('crews').select('id, name, phases, status').order('name')),
      q(db('adders').select('*').eq('active', true).order('name')), rpc('crew_compliance', { p_crew: w.crew_id }),
      seesInvoices ? q(db('crew_invoices').select('id, number, kind, amount, status, paid_at').eq('work_order_id', id).order('number')) : [],
      q(db('inspections').select('id, kind, result, scheduled_for, work_order_id').eq('job_id', w.job_id)),
    ])
    return { w, adders, backcharges, files, crews, list, blockers, invoices, inspections }
  }, [id])
  if (loading || error) return <Loading error={error} />
  const { w } = data
  if (!w) return <div className="empty"><h2>Work order not found</h2></div>
  const done = () => { reload(); setTick((t) => t + 1); setDlg(null) }
  const go = (fn, args, ok) => act(toast, () => rpc(fn, args), ok).then((r) => { if (r) done(); return r })
  const crew = data.crews.find((c) => c.id === w.crew_id)
  const st = w.status; const pre = ['draft', 'sent', 'declined', 'expired', 'date_proposed', 'accepted', 'scheduled'].includes(st)
  const requested = data.adders.filter((a) => a.status === 'requested')
  const upload = async (e) => {
    const list = [...e.target.files]; e.target.value = ''
    for (const f of list) await act(toast, async () => { const up = await uploadFile(`${s.company.id}/wo/${id}`, f); await q(db('work_order_files').insert({ work_order_id: id, kind: f.type === 'application/pdf' ? 'plan' : 'photo', ...up })) })
    reload()
  }
  const voidIt = async () => { const r = await askText({ title: 'Void this work order?', label: 'Reason (the crew sees it)', confirmLabel: 'Void' }); if (r != null) go('wo_void', { p_id: id, p_reason: r }, 'Voided') }
  const send = async () => { if (await askConfirm({ title: 'Send to the crew?', message: `${crew?.name} gets a notice and has ${s.company.response_window_hours} hours to accept, decline or propose another date.`, confirmLabel: 'Send' })) go('wo_send', { p_id: id }, 'Sent to the crew') }
  const approve = async (v) => { await rpc('wo_approve', { p_id: id, p_inspection: v.inspection_id }); toast('Approved. The crew’s invoice is ready for them to confirm.'); done() }
  return (
    <div className="stack">
      <div><BackLink to="/work-orders">Work orders</BackLink>
        <div className="page-head" style={{ marginBottom: 0 }}>
          <div><h1>WO-{w.number} {WO_PHASES[w.phase]}{w.revision > 1 && <span className="muted" style={{ fontSize: 16 }}> rev {w.revision}</span>}</h1>
            <p><Link to={`/jobs/${w.job_id}`}>J-{w.job_number} {w.job_name}</Link> · <Link to={`/crews/${w.crew_id}`}>{crew?.name}</Link> · <Status map={WO_STATUS} value={st} /></p></div>
          <div className="row">
            {canFlow && ['draft', 'declined', 'expired'].includes(st) && <button className="btn primary" onClick={send}>{Icon.send}{st === 'draft' ? 'Send to crew' : 'Send again'}</button>}
            {canFlow && st === 'date_proposed' && <><button className="btn good" onClick={async () => { if (!(await checkSchedule(id, w.proposed_start, w.target_start && w.target_end >= w.target_start ? new Date(new Date(`${w.proposed_start}T12:00:00`).getTime() + (new Date(`${w.target_end}T12:00:00`) - new Date(`${w.target_start}T12:00:00`))).toISOString().slice(0, 10) : w.proposed_start))) return; if (await go('wo_confirm_date', { p_id: id, p_ok: true }, 'Date confirmed and scheduled')) { if (await offerFollowers(toast, id, w.number)) done() } }}>Confirm {fmtDate(w.proposed_start)}</button>
              <button className="btn" onClick={() => go('wo_confirm_date', { p_id: id, p_ok: false }, 'Sent back to the crew')}>Can’t use that date</button></>}
            {canFlow && ['accepted', 'scheduled'].includes(st) && <button className={`btn ${st === 'accepted' ? 'primary' : ''}`} onClick={() => setDlg('schedule')}>{Icon.calendar}{st === 'accepted' ? 'Schedule' : 'Reschedule'}</button>}
            {canApprove && st === 'complete' && <><button className="btn good" onClick={() => setDlg('approve')}>{Icon.converted}Approve</button><button className="btn" onClick={() => setDlg('rework')}>Send back for rework</button></>}
            {canFlow && ['draft', 'declined', 'expired'].includes(st) && <button className="btn" onClick={() => setDlg('edit')}>{Icon.edit}Edit</button>}
            {canFlow && pre && <button className="btn" onClick={() => setDlg('reassign')}>Reassign</button>}
            {canApprove && !['invoiced', 'paid', 'void'].includes(st) && <button className="btn ghost" onClick={voidIt}>Void</button>}
          </div>
        </div>
      </div>
      {data.blockers.length > 0 && pre && <div className="callout bad"><strong>{crew?.name} can’t be sent work right now:</strong> {data.blockers.join('; ')}. <Link to={`/crews/${w.crew_id}`}>Open the crew</Link></div>}
      {st === 'sent' && <div className="callout">Waiting for the crew to answer. If they don’t by {fmtDateTime(w.expires_at)}, it’s marked “No answer” so you can send it again or reassign it.</div>}
      {st === 'date_proposed' && <div className="callout warn">The crew can’t make the target date and offers to start <strong>{fmtDate(w.proposed_start)}</strong>.{w.response_note && ` “${w.response_note}”`}</div>}
      {st === 'declined' && <div className="callout bad">The crew declined.{w.response_note && ` “${w.response_note}”`} Reassign it to another crew, or send it again.</div>}
      {st === 'rework' && <div className="callout warn">Sent back for rework: {w.rework_reason}</div>}
      {st === 'complete' && <div className="callout good"><strong>Payment requested</strong> on {fmtDateTime(w.completed_at)}.{w.completed_note && ` “${w.completed_note}”`} Review the photos, then schedule the post-work inspection. Once it is signed off, approve it to release the pay.</div>}
      {['complete', 'invoiced', 'paid'].includes(st) && <PayRequest w={w} />}
      {['accepted', 'scheduled', 'rework', 'complete', 'invoiced', 'paid'].includes(st) && <WoInspection w={w} />}
      {seesPay && st !== 'void' && <WoLinks id={id} reloadKey={tick} onChange={() => setTick((t) => t + 1)} />}
      {requested.length > 0 && canApprove && <div className="callout warn"><strong>Extras the crew requested:</strong>{requested.map((a) => <div className="row between" key={a.id} style={{ marginTop: 6 }}><span>{a.name} × {Number(a.qty)} = {money2(a.amount)}{a.note && <span className="muted"> · {a.note}</span>}</span>
        <span><button className="btn small good" onClick={() => go('wo_adder_decide', { p_adder_row: a.id, p_approve: true }, 'Extra approved')}>Approve</button> <button className="btn small" onClick={() => go('wo_adder_decide', { p_adder_row: a.id, p_approve: false }, 'Extra not approved')}>Don’t approve</button></span></div>)}</div>}

      <div className="grid2">
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>House</h2>
          <dl className="kv"><dt>Address</dt><dd>{[w.address, w.city].filter(Boolean).join(', ') || '—'}</dd><dt>Builder</dt><dd>{w.builder_name || '—'}</dd><dt>Plan</dt><dd>{w.plan_name || '—'}</dd><dt>Subdivision / lot</dt><dd>{[w.subdivision, w.lot].filter(Boolean).join(' / ') || '—'}</dd>
            <dt>Target</dt><dd>{w.target_start ? `${fmtDate(w.target_start)}${w.target_end && w.target_end !== w.target_start ? ` to ${fmtDate(w.target_end)}` : ''}` : '—'}</dd>
            <dt>Scheduled</dt><dd>{w.scheduled_start ? `${fmtDate(w.scheduled_start)}${w.scheduled_end && w.scheduled_end !== w.scheduled_start ? ` to ${fmtDate(w.scheduled_end)}` : ''}` : '—'}</dd>
            {w.accepted_at && <><dt>Accepted</dt><dd>{w.accepted_name}, {fmtDateTime(w.accepted_at)}</dd></>}</dl>
          {w.scope && <><h3 style={{ marginTop: 12 }}>Scope</h3><p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{w.scope}</p></>}
        </div>
        {(
          <div className="card stack">
            <div className="card-head" style={{ marginBottom: 0 }}><h2>Pay</h2>{canApprove && !['paid', 'void'].includes(st) && <div className="row"><button className="btn small" onClick={() => setDlg('adder')}>{Icon.plus}Adder</button>{st !== 'draft' && <button className="btn small" onClick={() => setDlg('backcharge')}>Backcharge</button>}</div>}</div>
            <PayBreakdown w={w} adders={data.adders} backcharges={data.backcharges} />
            {data.invoices.map((i) => <div className="row between small" key={i.id}><span>{i.kind === 'holdback' ? 'Holdback invoice' : 'Crew invoice'} {i.number}</span><span>{money2(i.amount)} · <Status map={CREW_INV_STATUS} value={i.status} /></span></div>)}
          </div>
        )}
      </div>
      <div className="grid2">
        <div className="card">
          <h2 style={{ marginBottom: 6 }}>Checklist</h2>
          {!w.checklist.length ? <p className="muted">No checklist for this phase (set one under Settings › Lists).</p> : <div className="checklist">{w.checklist.map((c, i) => <label key={i} style={{ cursor: 'default' }}><input type="checkbox" checked={Boolean(c.done)} readOnly disabled />{c.item}</label>)}</div>}
        </div>
        <div className="card">
          <div className="card-head"><h2>Plans and photos</h2>{canFlow && <label className="btn small">{Icon.plus}Add for the crew<input type="file" multiple accept="application/pdf,image/*" hidden onChange={upload} /></label>}</div>
          {!data.files.length ? <p className="muted">Add the plans the crew needs. The crew’s completion photos show here too.</p> : <div className="photos">{data.files.map((f) => <button key={f.id} className="ph link-btn" style={{ textAlign: 'left' }} onClick={() => act(toast, () => openFile(f.path))}><strong>{f.kind === 'plan' ? 'Plan' : 'Photo'}</strong>{f.name}<span className="faint">{fmtDate(f.created_at)}</span></button>)}</div>}
        </div>
      </div>
      <div className="card"><h2 style={{ marginBottom: 10 }}>History</h2><History entity="work_order" id={id} reloadKey={tick} /></div>

      {dlg === 'schedule' && <FormModal title="Schedule" saveLabel="Schedule" onClose={() => setDlg(null)} initial={{ start: w.scheduled_start || w.target_start, end: w.scheduled_end || w.target_end }}
        fields={[{ key: 'start', label: 'Start', type: 'date', required: true }, { key: 'end', label: 'Finish', type: 'date' }]} onSave={async (v) => { if (!(await checkSchedule(id, v.start, v.end))) { toast('Not scheduled.'); return } await rpc('wo_schedule', { p_id: id, p_start: v.start, p_end: v.end }); await offerFollowers(toast, id, w.number); done() }} />}
      {dlg === 'edit' && <FormModal title="Edit work order" onClose={() => setDlg(null)} initial={w} fields={[{ key: 'target_start', label: 'Target start', type: 'date' }, { key: 'target_end', label: 'Target finish', type: 'date' }, { key: 'scope', label: 'Scope and notes for the crew', type: 'textarea', rows: 5 }]}
        onSave={async (v) => { await rpc('wo_update_draft', { p_id: id, p_target_start: v.target_start, p_target_end: v.target_end, p_scope: v.scope }); done() }} />}
      {dlg === 'reassign' && <FormModal title="Reassign to another crew" saveLabel="Reassign" onClose={() => setDlg(null)}
        fields={[{ key: 'crew_id', label: 'Crew', type: 'select', required: true, options: data.crews.filter((c) => c.id !== w.crew_id && c.status !== 'inactive' && c.phases.includes(w.phase)).map((c) => [c.id, c.name]) }]}
        onSave={async (v) => { await rpc('wo_reassign', { p_id: id, p_crew: v.crew_id }); toast('Reassigned. Review it and send it to the new crew.'); done() }}>
        <p className="muted small" style={{ margin: 0 }}>The order is re-priced at the new crew’s rate and goes back to draft for you to send. {['accepted', 'scheduled', 'sent', 'date_proposed'].includes(st) && 'The current crew is told it was withdrawn.'}</p></FormModal>}
      {dlg === 'rework' && <FormModal title="Send back for rework" saveLabel="Send back" onClose={() => setDlg(null)} fields={[{ key: 'reason', label: 'What needs to be fixed', type: 'textarea', required: true, rows: 4 }]} onSave={async (v) => { await rpc('wo_rework', { p_id: id, p_reason: v.reason }); done() }} />}
      {dlg === 'approve' && <FormModal title="Approve completed work" saveLabel="Approve and create the crew invoice" onClose={() => setDlg(null)} onSave={approve}
        fields={[{ key: 'inspection_id', label: 'Inspection for this work', type: 'select', none: 'None yet', options: data.inspections.filter((i) => !i.work_order_id || i.work_order_id === id).map((i) => [i.id, `${i.kind} inspection, ${i.result}${i.scheduled_for ? `, ${fmtDate(i.scheduled_for)}` : ''}`]), default: data.inspections.find((i) => i.work_order_id === id)?.id }]}>
        <PayBreakdown w={w} adders={data.adders} backcharges={data.backcharges} />
        <p className="muted small" style={{ margin: 0 }}>Approving freezes this pay into an invoice the crew confirms. Record inspections on the job’s Permits and inspections tab.</p></FormModal>}
      {dlg === 'adder' && <FormModal title="Add an adder" saveLabel="Add" onClose={() => setDlg(null)} fields={[{ key: 'adder_id', label: 'Adder', type: 'select', required: true, options: data.list.map((a) => [a.id, `${a.name} (${money2(a.price)} per ${a.unit})`]) }, { key: 'qty', label: 'Quantity', type: 'number', required: true, default: 1 }, { key: 'note', label: 'Note', span2: true }]}
        onSave={async (v) => { await rpc('wo_adder_add', { p_id: id, p_adder: v.adder_id, p_qty: v.qty, p_note: v.note }); done() }}>
        {!data.list.length && <div className="callout warn">No adders are set up yet. The owner adds the priced list under Settings › Lists.</div>}</FormModal>}
      {dlg === 'backcharge' && <FormModal title="Backcharge" saveLabel="Backcharge" danger onClose={() => setDlg(null)} fields={[{ key: 'amount', label: 'Amount', type: 'money', required: true }, { key: 'reason', label: 'Reason (the crew sees it)', type: 'textarea', required: true }]}
        onSave={async (v) => { await rpc('wo_backcharge', { p_id: id, p_amount: v.amount, p_reason: v.reason }); done() }} />}
    </div>
  )
}
