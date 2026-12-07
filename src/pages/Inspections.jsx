// Pre-work and post-work inspections (migration 0022). The office schedules one on a work order and assigns it;
// the person assigned sees it wherever they are in the app, walks the work, takes photos and signs off.
import { useState } from 'react'
import { db, q, rpc, useLoad, act, uploadFile } from '../lib/db'
import { preparePhoto } from '../lib/photo'
import { FormModal } from '../components/forms'
import { Icon, Modal, Pill, askConfirm, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { fmtDate, money2 } from '../lib/format'

const when = (iso) => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const KIND = { pre: 'Pre-work inspection', post: 'Post-work inspection' }
const pad = (n) => String(n).padStart(2, '0')

// On a work order, for the office: schedule the post-work inspection, see its sign-off and photos, pay the fee.
export function WoInspection({ w, onChange }) {
  const s = useSession(); const toast = useToast(); const [tick, setTick] = useState(0); const [add, setAdd] = useState(false)
  const can = s.is('owner', 'pm', 'scheduler'); const again = () => { setTick((t) => t + 1); onChange?.() }
  const { data } = useLoad(async () => ({ list: await rpc('work_inspection_list', { p_work_order: w.id }), people: can ? await q(db('profiles').select('id, full_name, email, role').eq('active', true).order('full_name')) : [] }), [w.id, tick])
  if (!data) return null
  const d = new Date(Date.now() + 864e5); d.setHours(9, 0, 0, 0)
  const start = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:00`
  const open = data.list.find((i) => i.status === 'scheduled'), done = data.list.filter((i) => i.status === 'done')
  return (
    <div className="card stack">
      <div className="card-head"><h2>Post-work inspection</h2>{can && !open && <button className="btn small primary" onClick={() => setAdd(true)}>{Icon.calendar}Schedule</button>}</div>
      {!data.list.length && <p className="muted small" style={{ margin: 0 }}>Assign someone to walk the finished work. When they sign off, with photos, this work order is released to be paid{s.company.require_post_inspection ? '; it can’t be approved before that' : ''}.</p>}
      {data.list.map((i) => (
        <div key={i.id} className="insp">
          <div className="row between" style={{ flexWrap: 'wrap', gap: 6 }}><strong>{i.who} · {when(i.scheduled_for)}</strong>{i.status === 'done' ? <Pill color="#16803C">Signed off</Pill> : <Pill color="#B45309">Scheduled</Pill>}</div>
          {i.status === 'done' && <div className="small">Signed off by {i.signed_name} on {fmtDate(i.signed_at)}.{i.note && ` “${i.note}”`}</div>}
          {i.photos.length > 0 && <div className="pgrid">{i.photos.map((ph, k) => <img key={k} src={ph.thumb} alt="Inspection" />)}</div>}
          <div className="row small" style={{ flexWrap: 'wrap' }}><span className="muted">{Number(i.fee) > 0 ? `Inspection fee ${money2(i.fee)}${i.fee_paid_at ? `, paid ${fmtDate(i.fee_paid_at)}` : ''}` : 'No inspection fee'}</span>
            {i.status === 'done' && Number(i.fee) > 0 && !i.fee_paid_at && s.is('owner', 'accounting') && <button className="btn small" onClick={async () => { if (await act(toast, () => rpc('work_inspection_fee_paid', { p_id: i.id }), 'Fee marked paid')) again() }}>Mark the fee paid</button>}
            {i.status === 'scheduled' && can && <button className="btn small ghost" onClick={async () => { if (await askConfirm({ title: 'Cancel this inspection?', confirmLabel: 'Cancel it', danger: true }) && await act(toast, () => rpc('work_inspection_cancel', { p_id: i.id }))) again() }}>Cancel</button>}</div>
        </div>))}
      {done.length > 0 && !open && <div className="callout good">Inspection signed off. This work order is released to be paid.</div>}
      {add && <FormModal title="Schedule the post-work inspection" saveLabel="Schedule" onClose={() => setAdd(false)} initial={{ at: start, fee: '' }}
        fields={[{ key: 'assigned', label: 'Who walks it', type: 'select', required: true, options: data.people.map((p) => [p.id, `${p.full_name || p.email}${p.role === 'crew_lead' ? ' (crew)' : ''}`]) }, { key: 'at', label: 'When', type: 'datetime', required: true },
          { key: 'fee', label: 'Inspection fee', type: 'money', hint: `blank = ${money2(s.company.inspection_fee ?? 150)} for a crew, nothing for an employee` }]}
        onSave={async (v) => { await rpc('work_inspection_schedule', { p_job: w.job_id, p_work_order: w.id, p_kind: 'post', p_assigned: v.assigned, p_at: new Date(v.at).toISOString(), p_fee: Number(v.fee) > 0 ? Number(v.fee) : null }); again() }} />}
    </div>
  )
}

// Wherever the signed-in person is: the inspections assigned to them that are still to do.
export function MyInspections() {
  const toast = useToast(); const s = useSession(); const [tick, setTick] = useState(0); const [doing, setDoing] = useState(null), [shots, setShots] = useState([]), [note, setNote] = useState(''), [busy, setBusy] = useState(false)
  const { data } = useLoad(() => rpc('work_inspection_list'), [tick])
  const mine = (data || []).filter((i) => i.status === 'scheduled')
  if (!mine.length) return null
  const take = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
    setBusy(true)
    await act(toast, async () => { const p = await preparePhoto(f); if (!p.thumb) throw new Error('That photo couldn’t be read. Take it again with the camera.'); const up = await uploadFile(`${s.company.id}/${doing.work_order_id ? `wo/${doing.work_order_id}` : `jobs/${doing.job_id}`}/inspection`, p.file).catch(() => ({ path: null })); setShots((x) => [...x, { thumb: p.thumb, path: up.path }]) })
    setBusy(false)
  }
  const sign = async () => { setBusy(true); const ok = await act(toast, () => rpc('work_inspection_done', { p_id: doing.id, p_note: note, p_photos: shots }), 'Signed off. The office has been told.'); setBusy(false); if (ok) { setDoing(null); setShots([]); setNote(''); setTick((t) => t + 1) } }
  return (
    <div className="card stack myinsp">
      <h2 style={{ margin: 0 }}>Inspections assigned to you</h2>
      {mine.map((i) => (
        <div key={i.id} className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div><strong>{KIND[i.kind]}: {i.job}</strong><div className="small muted">{when(i.scheduled_for)}{i.address ? ` · ${[i.address, i.city].filter(Boolean).join(', ')}` : ''}{i.work_order ? ` · ${i.work_order}` : ''}{Number(i.fee) > 0 ? ` · pays ${money2(i.fee)}` : ''}</div></div>
          <button className="btn primary" onClick={() => { setDoing(i); setShots([]); setNote('') }}>Walk it and sign off</button>
        </div>))}
      {doing && <Modal title={`${KIND[doing.kind]}: ${doing.job}`} onClose={() => setDoing(null)}
        footer={<><button className="btn" onClick={() => setDoing(null)}>Not yet</button><button className="btn good" disabled={busy || !shots.length} onClick={sign}>{busy ? 'Working…' : 'Sign off'}</button></>}>
        <div className="stack">
          <p className="muted small" style={{ margin: 0 }}>{doing.kind === 'post' ? 'Walk the finished work. Take photos as you go; they are the record that you walked it. Signing off releases this work to be paid.' : 'Walk the job with the plan before work starts and take photos as you go.'}</p>
          <div className="pgrid">{shots.map((ph, k) => <img key={k} src={ph.thumb} alt="Inspection" />)}
            <label className="btn addshot">{Icon.camera}{busy ? 'Saving…' : 'Take photo'}<input type="file" accept="image/*" capture="environment" hidden onChange={take} disabled={busy} /></label></div>
          <label className="field"><span>Notes</span><textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything not complete, or that the office should know" /></label>
        </div>
      </Modal>}
    </div>
  )
}
