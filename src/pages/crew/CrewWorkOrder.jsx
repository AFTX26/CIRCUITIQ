// One work order as the crew lead sees it: what the job is, what it pays and why, and the one thing to do next
// (answer it, work the checklist, mark it complete).
import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act, uploadFile, openFile } from '../../lib/db'
import { FormModal, History, Loading, Status } from '../../components/forms'
import { BackLink, Field, Icon, Modal, askConfirm, useToast } from '../../components/ui'
import { payDate } from './CrewPortal'
import { MaterialSheet } from '../Materials'
import { useSession } from '../../lib/session'
import { preparePhoto } from '../../lib/photo'
import { WO_PHASES, WO_STATUS } from '../../lib/constants'
import { fmtDate, fmtDateTime, money2, todayISO, dayISO } from '../../lib/format'
import { PayBreakdown } from '../WorkOrderDetail'

// One tap: camera, then the photo is on the job with this work order, the time and who took it.
function DayPhoto({ w, tag, label }) {
  const s = useSession(); const toast = useToast(); const [busy, setBusy] = useState(false); const [done, setDone] = useState(false)
  const take = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
    setBusy(true)
    const ok = await act(toast, async () => { const p = await preparePhoto(f); const up = await uploadFile(`${s.company.id}/wo/${w.id}/walk`, p.file)
      await rpc('walk_save', { p_job: w.job_id, p: { kind: 'photo', tag, work_order_id: w.id, photo_path: up.path, photo_thumb: p.thumb } }) }, 'Photo saved to the job')
    setBusy(false); if (ok) setDone(true)
  }
  return <label className={`btn grow ${done ? '' : 'primary'}`}>{Icon.camera}{busy ? 'Saving…' : done ? `${label} saved. Take another` : label}<input type="file" accept="image/*" capture="environment" hidden onChange={take} disabled={busy} /></label>
}

export function CrewWorkOrder() {
  const { id } = useParams(); const s = useSession(); const toast = useToast()
  const [dlg, setDlg] = useState(null); const [note, setNote] = useState(''); const [date, setDate] = useState(''); const [checks, setChecks] = useState([]); const [busy, setBusy] = useState(false); const [tick, setTick] = useState(0)
  const { data, loading, error, reload } = useLoad(async () => {
    const w = await q(db('work_orders').select('*').eq('id', id).maybeSingle())
    if (!w) return { w: null }
    const [adders, backcharges, files, list] = await Promise.all([q(db('work_order_adders').select('*').eq('work_order_id', id).order('created_at')), q(db('work_order_backcharges').select('*').eq('work_order_id', id)),
      q(db('work_order_files').select('*').eq('work_order_id', id).order('created_at')), q(db('adders').select('*').eq('active', true).order('name'))])
    return { w, adders, backcharges, files, list }
  }, [id])
  const saving = useRef(Promise.resolve()); const latest = useRef(null)
  useEffect(() => { if (data?.w) { latest.current = null; setChecks(data.w.checklist.map((c) => Boolean(c.done))) } }, [data])
  if (loading || error) return <Loading error={error} />
  const { w } = data
  if (!w) return <><BackLink to="/crew">Work</BackLink><div className="empty"><h2>This work order isn’t yours anymore</h2><p>The office may have reassigned or canceled it.</p></div></>
  const done = () => { reload(); setTick((t) => t + 1); setDlg(null); setNote('') }
  const respond = async (action) => {
    setBusy(true)
    try {
      const r = await rpc('wo_respond', { p_id: id, p_action: action, p_proposed_start: action === 'propose' ? date : null, p_note: note })
      toast(r === 'expired' ? 'The time to answer ran out. The office has been told.' : action === 'accept' ? 'Accepted' : action === 'decline' ? 'Declined' : 'Date sent to the office', r === 'expired' ? 'bad' : undefined); done()
    } catch (e) { toast(e.message, 'bad') } finally { setBusy(false) }
  }
  const accept = async () => { if (await askConfirm({ title: 'Accept this work order?', message: `You agree to do this ${WO_PHASES[w.phase].toLowerCase()} for ${money2(w.total_amount)} under your master agreement${w.target_start ? `, starting ${fmtDate(w.target_start)}` : ''}.`, confirmLabel: 'Accept' })) respond('accept') }
  // Ticks are saved one after another, in the order tapped, so a slow connection can't save an older state last.
  const tickItem = (i, v) => {
    const next = (latest.current || checks).map((c, k) => (k === i ? v : c)); latest.current = next; setChecks(next)
    saving.current = saving.current.then(() => act(toast, () => rpc('wo_checklist', { p_id: id, p_checklist: next.map((d) => ({ done: d })) }))).then((ok) => { if (!ok) { latest.current = null; reload() } })
  }
  const upload = async (e) => {
    const list = [...e.target.files]; e.target.value = ''; setBusy(true)
    for (const f of list) await act(toast, async () => { const up = await uploadFile(`${s.company.id}/wo/${id}`, f); await q(db('work_order_files').insert({ work_order_id: id, kind: 'photo', ...up })) })
    setBusy(false); reload()
  }
  const complete = async () => { await saving.current; if (await act(toast, () => rpc('wo_complete', { p_id: id, p_note: note }), 'Payment requested. The office reviews the photos and schedules the inspection.')) done() }
  const st = w.status; const working = ['scheduled', 'rework'].includes(st); const allDone = checks.every(Boolean)
  const plans = data.files.filter((f) => f.kind !== 'photo'); const photos = data.files.filter((f) => f.kind === 'photo')
  const map = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([w.address, w.city].filter(Boolean).join(', '))}`
  return (
    <>
      <div><BackLink to="/crew">Work</BackLink>
        <div className="row between"><h1>{WO_PHASES[w.phase]}</h1><Status map={WO_STATUS} value={st} /></div>
        <p className="muted" style={{ margin: 0 }}>WO-{w.number}{w.revision > 1 && `, revision ${w.revision}`} · {w.builder_name}</p></div>

      {st === 'sent' && <div className="card stack">
        <div><strong>Answer by {fmtDateTime(w.expires_at)}</strong>{w.revision > 1 && <div className="warn small">This work order was revised. Review the square footage and pay, then answer again.</div>}</div>
        <button className="btn good big" disabled={busy} onClick={accept}>Accept{w.target_start && ` · start ${fmtDate(w.target_start)}`}</button>
        <div className="row"><button className="btn grow" disabled={busy} onClick={() => setDlg('propose')}>Propose another date</button><button className="btn grow" disabled={busy} onClick={() => setDlg('decline')}>Decline</button></div>
      </div>}
      {st === 'date_proposed' && <div className="callout">You offered to start {fmtDate(w.proposed_start)}. Waiting for the office to confirm.</div>}
      {st === 'accepted' && <div className="callout good">Accepted. The office will set the date.</div>}
      {st === 'rework' && <div className="callout bad"><strong>Rework needed:</strong> {w.rework_reason}</div>}
      {st === 'complete' && <div className="callout good">You requested payment on {fmtDateTime(w.completed_at)}. Next: the office reviews your photos and the post-work inspection is walked. Once it is signed off, expect payment {fmtDate(dayISO(payDate(w.completed_at)))}.</div>}
      {['declined', 'expired', 'void'].includes(st) && <div className="callout warn">{st === 'declined' ? 'You declined this work order.' : st === 'expired' ? 'The time to answer ran out.' : 'The office canceled this work order.'}</div>}
      {['invoiced', 'paid'].includes(st) && <div className="callout good">Approved{st === 'paid' ? ' and paid' : ''}. See the invoice under Pay.</div>}

      <div className="card">
        <div className="row between"><h2>{w.address || w.job_name}</h2><a className="btn small" href={map} target="_blank" rel="noreferrer">Map</a></div>
        <dl className="kv" style={{ marginTop: 8 }}>
          {w.city && <><dt>City</dt><dd>{w.city}</dd></>}{(w.subdivision || w.lot) && <><dt>Subdivision / lot</dt><dd>{[w.subdivision, w.lot].filter(Boolean).join(' / ')}</dd></>}
          <dt>Builder</dt><dd>{w.builder_name || '—'}</dd><dt>Plan</dt><dd>{w.plan_name || '—'}</dd>
          <dt>{w.scheduled_start ? 'Scheduled' : 'Target dates'}</dt><dd>{(w.scheduled_start || w.target_start) ? `${fmtDate(w.scheduled_start || w.target_start)}${(w.scheduled_end || w.target_end) && (w.scheduled_end || w.target_end) !== (w.scheduled_start || w.target_start) ? ` to ${fmtDate(w.scheduled_end || w.target_end)}` : ''}` : 'Not set yet'}</dd>
        </dl>
        {w.scope && <><h3 style={{ marginTop: 12 }}>Scope</h3><p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{w.scope}</p></>}
        {plans.length > 0 && <><h3 style={{ marginTop: 12 }}>Plans</h3>{plans.map((f) => <div key={f.id}><button className="link-btn" onClick={() => act(toast, () => openFile(f.path))}>{Icon.file} {f.name}</button></div>)}</>}
      </div>

      <div className="card stack">
        <div className="row between"><h2>Pay</h2><span className="pay-big">{money2(w.total_amount)}</span></div>
        <PayBreakdown w={w} adders={data.adders} backcharges={data.backcharges} />
        {data.adders.filter((a) => a.status !== 'approved').map((a) => <div key={a.id} className="row between small"><span>{a.name} × {Number(a.qty)} ({money2(a.amount)})</span><span className={a.status === 'rejected' ? 'bad' : 'warn'}>{a.status === 'rejected' ? 'Not approved' : 'Waiting for the office'}</span></div>)}
        {['accepted', 'scheduled', 'rework', 'complete'].includes(st) && <div><button className="btn small" onClick={() => setDlg('extra')}>{Icon.plus}Request an extra</button></div>}
      </div>

      {w.phase !== 'other' && !['sent', 'declined', 'expired'].includes(st) && <MaterialSheet jobId={w.job_id} only={w.phase} compact />}
      {(working || st === 'complete') && <div className="card">
        <h2>Checklist</h2>
        {!w.checklist.length ? <p className="muted">No checklist on this work order.</p> : <div className="checklist">{w.checklist.map((c, i) => <label key={i}><input type="checkbox" checked={Boolean(checks[i])} disabled={!working} onChange={(e) => tickItem(i, e.target.checked)} />{c.item}</label>)}</div>}
      </div>}
      {(working || photos.length > 0) && <div className="card stack">
        <div className="row between"><h2>Photos</h2>{working && <label className="btn small">{Icon.camera}{busy ? 'Uploading…' : 'Add photos'}<input type="file" accept="image/*" multiple hidden onChange={upload} disabled={busy} /></label>}</div>
        {!photos.length ? <p className="muted">Add photos of the finished work{s.company?.require_photos_on_complete ? ' (required to mark it complete)' : ''}.</p> : <div className="photos">{photos.map((f) => <button key={f.id} className="ph link-btn" style={{ textAlign: 'left' }} onClick={() => act(toast, () => openFile(f.path))}>{f.name}<span className="faint">{fmtDate(f.created_at)}</span></button>)}</div>}
      </div>}
      {working && <div className="card stack">
        <h2>Finished? Request payment</h2>
        <p className="small muted" style={{ margin: 0 }}>This sends your finished photos, room by room, and the photos from when you arrived to the office. Work finished by Wednesday is paid the Friday of the following week, after the post-work inspection is signed off.</p>
        <Field label="Note for the office" hint="optional"><textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <button className="btn good big" disabled={!allDone} onClick={complete}>Request payment</button>
        {!allDone && <p className="small muted" style={{ margin: 0 }}>Tick every checklist item first.</p>}
      </div>}
      {['scheduled', 'complete', 'rework', 'invoiced', 'paid'].includes(st) && <div className="card stack"><h2>Photos and the plan</h2>
        <p className="muted small" style={{ margin: 0 }}>Take a photo when you arrive and another when you finish for the day. Extras the customer asks for and anything that needs correcting go on the plan. Approved change orders are closed out there too, with a photo of each item finished. If the rooms are marked on the plan, tap each room and take its photos; the work order can’t be marked complete until every room has a completion photo.</p>
        <div className="row"><DayPhoto w={w} tag="arrival" label="Arrival photo" /><DayPhoto w={w} tag="progress" label="End-of-day photo" /></div>
        <Link className="btn" to={`/crew/work-orders/${id}/walk`}>Open the plan, walkthrough and change orders</Link></div>}
      <div className="card"><h2 style={{ marginBottom: 10 }}>History</h2><History entity="work_order" id={id} reloadKey={tick} /></div>

      {dlg === 'propose' && <Modal title="Propose another start date" onClose={() => setDlg(null)} footer={<button className="btn primary" disabled={busy || !date} onClick={() => respond('propose')}>Send to the office</button>}>
        <Field label="The day you can start"><input type="date" className="input" min={todayISO()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Note" hint="optional"><textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <p className="small muted" style={{ margin: 0 }}>If the office confirms, the work is scheduled on that date at the pay shown.</p></Modal>}
      {dlg === 'decline' && <Modal title="Decline this work order" onClose={() => setDlg(null)} footer={<button className="btn danger" disabled={busy} onClick={() => respond('decline')}>Decline</button>}>
        <Field label="Reason" hint="optional, helps the office"><textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field></Modal>}
      {dlg === 'extra' && <FormModal title="Request an extra" saveLabel="Send request" onClose={() => setDlg(null)} onSave={async (v) => { await rpc('wo_adder_request', { p_id: id, p_adder: v.adder_id, p_qty: v.qty, p_note: v.note }); toast('Sent to the office'); done() }}
        fields={[{ key: 'adder_id', label: 'Extra', type: 'select', required: true, options: data.list.map((a) => [a.id, `${a.name} (${money2(a.price)} per ${a.unit})`]) }, { key: 'qty', label: 'Quantity', type: 'number', required: true, default: 1 }, { key: 'note', label: 'What and where', type: 'textarea' }]}>
        <p className="small muted" style={{ margin: 0 }}>{data.list.length ? 'It adds to your pay only after the office approves it.' : 'The office hasn’t set up a list of extras yet. Call them about added work.'}</p></FormModal>}
    </>
  )
}
