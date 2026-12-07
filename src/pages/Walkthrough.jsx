// The field walkthrough for one job (database side: migration 0015). Open a plan, pick an item from the list, tap the
// wall. Four kinds of mark: a layout symbol (where a switch, plug or light goes), a change item (an extra, priced
// from the company's list, usually with a photo), an issue (something to correct) and a plain photo. With no plan
// loaded it works as a photo log. The change items become a change order; once the customer approves it, each item
// is closed out here with a photo of it finished (migration 0016). Crews and field employees never see prices.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { db, q, rpc, useLoad, act, uploadFile, openFile, fileUrl } from '../lib/db'
import { preparePhoto } from '../lib/photo'
import { Loading } from '../components/forms'
import { Icon, Modal, Pill, askConfirm, askText, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { fmtDate, money2 } from '../lib/format'

const KINDS = { device: ['Layout', '#1F6FEB', 'Where a device goes'], change: ['Change item', '#B45309', 'An extra to price'], issue: ['Issue', '#B42318', 'Something to correct'], photo: ['Photo', '#5A667B', 'A progress photo'] }
const TAGS = { '': 'General', arrival: 'On arrival', progress: 'End of day' }
const GREEN = '#16803C'
// Takeoff: a sheet's scale is real feet per PDF point (72 points to the inch), so 1/4" = 1'-0" is 1 / (0.25 * 72).
const SCALES = [['1/8" = 1\'-0"', 1 / 8], ['3/16" = 1\'-0"', 3 / 16], ['1/4" = 1\'-0"', 1 / 4], ['3/8" = 1\'-0"', 3 / 8], ['1/2" = 1\'-0"', 1 / 2], ['3/4" = 1\'-0"', 3 / 4], ['1" = 1\'-0"', 1]].map(([label, inches]) => ({ label, fpp: 1 / (inches * 72) }))
const AREAS = { living: ['Living', '#1F6FEB'], garage: ['Garage', '#6D4AD1'], porch: ['Covered porch', '#B45309'], patio: ['Covered patio', '#0E7490'], other: ['Other under roof', '#5A667B'] }
export function measure(kind, pts, size, fpp) {   // pts are fractions of the sheet; size is the sheet in PDF points
  const P = pts.map(([x, y]) => [x * size.w * fpp, y * size.h * fpp])
  if (kind === 'length') return P.slice(1).reduce((n, q, i) => n + Math.hypot(q[0] - P[i][0], q[1] - P[i][1]), 0)
  return Math.abs(P.reduce((n, q, i) => { const r = P[(i + 1) % P.length]; return n + q[0] * r[1] - r[0] * q[1] }, 0)) / 2
}
// the sheet last open on each plan, so the electrical sheet comes back up next time
const recall = (id) => { try { return Number(localStorage.getItem(`ciq-sheet-${id}`)) || 1 } catch { return 1 } }
const remember = (id, n) => { try { localStorage.setItem(`ciq-sheet-${id}`, String(n)) } catch { /* private browsing: just don't remember */ } }

// A plan symbol: a shape with a short code in it, the way they read on an electrical plan.
export function Glyph({ symbol = 'circle:', size = 28, color = '#1F6FEB', solid }) {
  const [shape, text = ''] = symbol.split(':'); const p = { fill: solid ? color : '#fff', stroke: color, strokeWidth: 2.4, strokeLinejoin: 'round' }
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      {shape === 'square' ? <rect x="4" y="4" width="24" height="24" rx="4" {...p} /> : shape === 'diamond' ? <path d="M16 2.5 29.5 16 16 29.5 2.5 16Z" {...p} /> : shape === 'tri' ? <path d="M16 3.5 30 28H2Z" {...p} /> : <circle cx="16" cy="16" r="12.5" {...p} />}
      <text x="16" y={shape === 'tri' ? 23.5 : 20} textAnchor="middle" fontSize={text.length > 2 ? 9 : text.length > 1 ? 11.5 : 14} fontWeight="700" fontFamily="system-ui, sans-serif" fill={solid ? '#fff' : color}>{text}</text>
    </svg>
  )
}

let pdfLib = null
async function pdfjs() {
  if (pdfLib) return pdfLib
  const [m, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.js'), import('pdfjs-dist/legacy/build/pdf.worker.min.js?url')])
  pdfLib = m.default?.getDocument ? m.default : m
  pdfLib.GlobalWorkerOptions.workerSrc = worker.default
  return pdfLib
}

// One plan sheet (a PDF page or an image) with the marks on top. Tap the sheet to place; drag a mark to move it.
function Sheet({ plan, page, setPages, zoom, setZoom, marks, nums, fin, shapes = [], rooms = [], onRoom, draft, onSize, onTap, onOpen, onMove }) {
  const wrap = useRef(null), canvas = useRef(null), stage = useRef(null), pts = useRef(new Map()), pinch = useRef(null), drag = useRef(null)
  const [src, setSrc] = useState(null), [err, setErr] = useState(''), [ratio, setRatio] = useState(0.7), [fit, setFit] = useState(0), [moving, setMoving] = useState(null), [doc, setDoc] = useState(null), [drawing, setDrawing] = useState(false)
  const isPdf = /\.pdf$/i.test(plan.name) || /\.pdf$/i.test(plan.path)
  useEffect(() => { let live = true; setSrc(null); setErr(''); fileUrl(plan.path).then((u) => live && setSrc(u), (e) => live && setErr(e.message)); return () => { live = false } }, [plan.path])
  useEffect(() => { const el = wrap.current; if (!el) return undefined; setFit(el.clientWidth); if (typeof ResizeObserver === 'undefined') return undefined; const ro = new ResizeObserver(() => setFit(el.clientWidth)); ro.observe(el); return () => ro.disconnect() }, [])
  useEffect(() => {
    if (!src || !isPdf) return undefined
    let live = true, task
    pdfjs().then((lib) => { task = lib.getDocument({ url: src, isEvalSupported: false }); return task.promise })
      .then((d) => { if (live) { setDoc(d); setPages(d.numPages) } }).catch((e) => live && setErr(e?.message || 'The plan couldn’t be opened.'))
    return () => { live = false; setDoc(null); task?.destroy?.() }
  }, [src, isPdf, setPages])
  // A full-size sheet has small print: once it is shown larger than the first drawing, draw it again with more pixels.
  const sharp = Math.max(280, fit) * zoom * Math.min(3, window.devicePixelRatio || 1) > 2600
  useEffect(() => {
    if (!doc) return undefined
    let live = true, job
    setDrawing(true)
    doc.getPage(Math.min(page, doc.numPages)).then((pg) => {
      if (!live) return undefined
      const base = pg.getViewport({ scale: 1 }); onSize?.({ w: base.width, h: base.height })
      const vp = pg.getViewport({ scale: Math.min(4, (sharp ? 3600 : 2200) / base.width) })
      const off = document.createElement('canvas'); off.width = vp.width; off.height = vp.height
      job = pg.render({ canvasContext: off.getContext('2d'), viewport: vp })
      return job.promise.then(() => { const c = canvas.current; if (!c || !live) return; c.width = off.width; c.height = off.height; c.getContext('2d').drawImage(off, 0, 0); setRatio(vp.height / vp.width); setDrawing(false) })
    }).catch((e) => { if (live && e?.name !== 'RenderingCancelledException') { setDrawing(false); setErr(e?.message || 'The plan couldn’t be opened.') } })
    return () => { live = false; job?.cancel?.() }
  }, [doc, page, sharp, onSize])
  const at = (e) => { const r = stage.current.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) } }
  // two fingers zoom; one finger (or the mouse) scrolls the page as usual
  const down = (e) => { pts.current.set(e.pointerId, e); if (pts.current.size === 2) { const [a, b] = [...pts.current.values()]; pinch.current = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), z: zoom } } }
  const move = (e) => {
    if (drag.current) { const p = at(e); if (drag.current.moved || Math.hypot(e.clientX - drag.current.sx, e.clientY - drag.current.sy) > 6) { drag.current.moved = true; setMoving({ id: drag.current.id, ...p }) } return }
    if (!pts.current.has(e.pointerId)) return
    pts.current.set(e.pointerId, e)
    if (pinch.current && pts.current.size === 2) { const [a, b] = [...pts.current.values()]; setZoom(Math.min(5, Math.max(0.5, pinch.current.z * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.current.d))) }
  }
  const up = (e) => {
    pts.current.delete(e.pointerId); if (pts.current.size < 2) pinch.current = null
    if (drag.current) { const d = drag.current; drag.current = null; if (d.moved && moving) onMove(d.id, moving.x, moving.y); else if (!d.moved) onOpen(d.id); setMoving(null) }
  }
  const width = Math.max(280, fit) * zoom
  return (
    <div className="sheet-wrap" ref={wrap} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {err ? <div className="callout bad">{err}</div> : !src ? <p className="muted" style={{ padding: 16 }}>Opening the plan…</p> : (
        <div className="sheet" ref={stage} style={{ width, height: isPdf ? width * ratio : undefined }} onClick={(e) => { if (e.target === e.currentTarget || e.target.tagName === 'CANVAS' || e.target.tagName === 'IMG') onTap(at(e)) }}>
          {isPdf && drawing && <span className="drawing">Drawing the sheet…</span>}
          {isPdf ? <canvas ref={canvas} /> : <img src={src} alt={plan.name} draggable={false} onError={() => setErr('The plan image couldn’t be shown.')} />}
          <svg className="shapes" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
            {shapes.map((sh) => (sh.kind === 'area' ? <polygon key={sh.id} points={sh.points.map((q) => q.join(',')).join(' ')} style={{ fill: AREAS[sh.tag]?.[1], stroke: AREAS[sh.tag]?.[1] }} /> : <polyline key={sh.id} points={sh.points.map((q) => q.join(',')).join(' ')} className="run" />))}
            {draft?.length > 0 && <polyline points={draft.map((q) => q.join(',')).join(' ')} className="draft" />}
          </svg>
          {rooms.map((r) => <button key={r.id} type="button" className={`roompin ${r.done ? 'done' : ''}`} style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%` }} onClick={(e) => { e.stopPropagation(); onRoom(r.id) }}>{r.done ? '✓ ' : ''}{r.name}</button>)}
          {draft?.map((q, i) => <span key={i} className="vtx" style={{ left: `${q[0] * 100}%`, top: `${q[1] * 100}%` }} />)}
          {marks.map((m) => { const pos = moving?.id === m.id ? moving : m; return (
            <button key={m.id} type="button" className={`mark k-${m.kind} ${m.status === 'resolved' ? 'done' : ''}`} style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%` }} title={m.label || KINDS[m.kind][0]}
              aria-label={`${KINDS[m.kind][0]}: ${m.label || m.note || 'photo'}`} onPointerDown={(e) => { e.stopPropagation(); drag.current = { id: m.id, sx: e.clientX, sy: e.clientY, moved: false }; e.currentTarget.setPointerCapture?.(e.pointerId) }}>
              {m.kind === 'photo' ? <span className="cam">{Icon.camera}</span> : m.kind === 'issue' ? <Glyph symbol="tri:!" color={KINDS.issue[1]} solid={m.status !== 'resolved'} /> : <Glyph symbol={m.symbol} color={fin[m.id] ? GREEN : KINDS[m.kind][1]} solid={m.kind === 'change'} />}
              {m.kind === 'change' && <i className={fin[m.id] ? 'fin' : ''}>{fin[m.id] ? '✓' : nums[m.id]}</i>}
            </button>) })}
        </div>)}
    </div>
  )
}

// Add or edit one mark.
function MarkForm({ jobId, mark, data, items, folder, workOrderId, onClose, onSaved }) {
  const toast = useToast(); const fileIn = useRef(null)
  const [v, setV] = useState({ kind: mark.kind || 'device', item_id: mark.item_id || '', label: mark.label || '', qty: mark.qty ?? 1, unit_price: mark.unit_price ?? '', location: mark.location || '', note: mark.note || '', tag: mark.tag || '', photo_path: mark.photo_path || null, photo_thumb: mark.photo_thumb || null })
  const [busy, setBusy] = useState(false)
  const set = (k, val) => setV((o) => ({ ...o, [k]: val }))
  const frozen = !!mark.change_order_id, mine = !mark.id || mark.mine || data.can_write, item = items.find((i) => i.id === v.item_id)
  const cats = [...new Set(items.map((i) => i.category))]
  const photo = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
    setBusy(true)
    await act(toast, async () => { const p = await preparePhoto(f); const up = await uploadFile(folder, p.file); setV((o) => ({ ...o, photo_path: up.path, photo_thumb: p.thumb })) })
    setBusy(false)
  }
  const save = async () => {
    const p = { ...(mark.id ? { id: mark.id } : { file_id: mark.file_id || null, page: mark.page || 1, x: mark.x ?? null, y: mark.y ?? null, work_order_id: workOrderId || null, tag: v.kind === 'photo' ? v.tag : '' }),
      kind: v.kind, item_id: v.kind === 'issue' || v.kind === 'photo' ? null : (v.item_id || null), label: v.label, qty: Number(v.qty) || 1, location: v.location, note: v.note, photo_path: v.photo_path, photo_thumb: v.photo_thumb }
    if (data.prices && v.kind === 'change' && v.unit_price !== '' && v.unit_price != null) p.unit_price = Number(v.unit_price)
    if ((v.kind === 'device' || v.kind === 'change') && !v.item_id && !v.label.trim()) { toast('Choose what it is from the list.', 'bad'); return }
    setBusy(true); const ok = await act(toast, () => rpc('walk_save', { p_job: jobId, p })); setBusy(false)
    if (ok) { onSaved(v.kind); onClose() }
  }
  const remove = async () => { if (!(await askConfirm({ title: 'Remove this from the walkthrough?', confirmLabel: 'Remove', danger: true }))) return; if (await act(toast, () => rpc('walk_delete', { p_id: mark.id }))) { onSaved(); onClose() } }
  const readOnly = frozen || !mine
  return (
    <Modal title={mark.id ? (mark.label || KINDS[mark.kind][0]) : 'Add to the walkthrough'} onClose={onClose}
      footer={<>{mark.id && !readOnly && <button className="btn ghost danger" onClick={remove} style={{ marginRight: 'auto' }}>{Icon.trash}Remove</button>}<button className="btn" onClick={onClose}>{readOnly ? 'Close' : 'Cancel'}</button>{!readOnly && <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Working…' : 'Save'}</button>}</>}>
      {frozen && <div className="callout">This item is on change order {mark.change_order?.number} ({mark.change_order?.status}), so it can’t be changed here.</div>}
      {!frozen && !mine && <div className="callout">Added by {mark.by || 'someone else'}. Only the office or the person who added it can change it.</div>}
      <fieldset disabled={readOnly} className="stack" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div className="kinds" role="radiogroup" aria-label="Kind">{Object.entries(KINDS).map(([k, [name, color, hint]]) => (
          <button key={k} type="button" role="radio" aria-checked={v.kind === k} className={v.kind === k ? 'on' : ''} style={{ '--c': color }} onClick={() => set('kind', k)}><b>{name}</b><span>{hint}</span></button>))}</div>
        {(v.kind === 'device' || v.kind === 'change') && <label className="field"><span>What is it</span>
          <select className="input" value={v.item_id} onChange={(e) => { const it = items.find((i) => i.id === e.target.value); setV((o) => ({ ...o, item_id: e.target.value, label: '', unit_price: it?.price ?? '' })) }}>
            <option value="">Choose from the list…</option>{cats.map((c) => <optgroup key={c} label={c}>{items.filter((i) => i.category === c).map((i) => <option key={i.id} value={i.id}>{i.name}{data.prices && v.kind === 'change' ? ` · ${money2(i.price)}` : ''}</option>)}</optgroup>)}</select></label>}
        {(v.kind === 'device' || v.kind === 'change') && (!item || item.name.startsWith('Other')) && <label className="field"><span>Describe it</span><input className="input" value={v.label} onChange={(e) => set('label', e.target.value)} placeholder="What the customer asked for" /></label>}
        {v.kind === 'change' && <div className="grid2">
          <label className="field"><span>How many</span><input className="input" type="number" min="1" step="1" inputMode="numeric" value={v.qty} onChange={(e) => set('qty', e.target.value)} /></label>
          {data.prices && <label className="field"><span>Price each</span><input className="input" type="number" min="0" step="0.01" inputMode="decimal" value={v.unit_price} onChange={(e) => set('unit_price', e.target.value)} /></label>}</div>}
        {v.kind === 'photo' && <label className="field"><span>When</span><select className="input" value={v.tag} onChange={(e) => set('tag', e.target.value)}>{Object.entries(TAGS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>}
        <label className="field"><span>Where</span><input className="input" value={v.location} onChange={(e) => set('location', e.target.value)} placeholder="Kitchen, north wall" /></label>
        <label className="field"><span>{v.kind === 'issue' ? 'What needs correcting' : 'Note'}</span><textarea className="input" rows={2} value={v.note} onChange={(e) => set('note', e.target.value)} /></label>
        <div className="photo-row">
          {v.photo_thumb ? <img src={v.photo_thumb} alt="" onClick={() => v.photo_path && act(toast, () => openFile(v.photo_path))} /> : v.photo_path ? <button type="button" className="link-btn" onClick={() => act(toast, () => openFile(v.photo_path))}>Open the photo</button> : null}
          <input ref={fileIn} type="file" accept="image/*" capture="environment" hidden onChange={photo} />
          <button type="button" className="btn" disabled={busy} onClick={() => fileIn.current.click()}>{Icon.camera}{v.photo_path ? 'Retake photo' : 'Take a photo'}</button>
        </div>
      </fieldset>
    </Modal>
  )
}

// Closing out one change order item: the photo of it finished, next to the photo taken when it was asked for.
// `line` is { id, position, description, location, note, before, after, after_path, done_note, done_at, done_by, mine }.
export function DoneForm({ co, line, folder, office, onClose, onSaved }) {
  const toast = useToast(); const [busy, setBusy] = useState(false), [note, setNote] = useState(line.done_note || ''), [shot, setShot] = useState(null)
  const closed = !!co.completed_at, others = !!line.after && !line.mine && !office, locked = closed || others, after = shot?.thumb || line.after
  const take = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
    setBusy(true)
    await act(toast, async () => { const p = await preparePhoto(f); if (!p.thumb) throw new Error('That photo couldn’t be read. Take it again with the camera.'); const up = await uploadFile(folder, p.file); setShot({ path: up.path, thumb: p.thumb }) })
    setBusy(false)
  }
  const send = async (p, said) => { setBusy(true); const ok = await act(toast, () => rpc('co_line_done', { p_line: line.id, p }), said); setBusy(false); if (ok) { onSaved(); onClose() } }
  const save = () => send({ photo_path: shot ? shot.path : (line.after_path || null), photo_thumb: after, note }, 'Finished photo saved')
  const clear = async () => { if (await askConfirm({ title: 'Take this finished photo back?', message: 'The item goes back to needing its photo.', confirmLabel: 'Take it back', danger: true })) send({ clear: true }, 'Taken back') }
  return (
    <Modal title={`${line.position}. ${line.description}${Number(line.qty) > 1 ? ` × ${Number(line.qty)}` : ''}`} onClose={onClose}
      footer={<>{line.after && !locked && <button className="btn ghost danger" disabled={busy} onClick={clear} style={{ marginRight: 'auto' }}>{Icon.trash}Take it back</button>}<button className="btn" onClick={onClose}>{locked ? 'Close' : 'Cancel'}</button>{!locked && <button className="btn primary" disabled={busy || !after} onClick={save}>{busy ? 'Working…' : 'Save'}</button>}</>}>
      <div className="stack">
        <div className="small muted">CO {co.number}: {co.title}{line.location ? ` · ${line.location}` : ''}</div>
        {line.note && <div className="small">{line.note}</div>}
        <div className="ba">
          <figure>{line.before ? <img src={line.before} alt="Before" /> : <span className="ph">No photo was taken</span>}<figcaption>Before</figcaption></figure>
          <figure>{after ? <img src={after} alt="Finished" /> : <span className="ph">Not taken yet</span>}<figcaption>Finished{line.done_at && !shot ? ` · ${line.done_by}, ${fmtDate(line.done_at)}` : ''}</figcaption></figure>
        </div>
        {closed && <div className="callout good">This change order was closed out {fmtDate(co.completed_at)} by {co.completed_by}.</div>}
        {!closed && others && <div className="callout">Taken by {line.done_by}. Only the office or the person who took it can replace it.</div>}
        {!locked && <label className="btn primary">{Icon.camera}{busy ? 'Working…' : after ? 'Retake the finished photo' : 'Take the finished photo'}<input type="file" accept="image/*" capture="environment" hidden onChange={take} disabled={busy} /></label>}
        {locked ? (line.done_note && <div className="small">{line.done_note}</div>) : <label className="field"><span>Note</span><textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything the office or the customer should know" /></label>}
      </div>
    </Modal>
  )
}

// One room's photos: before work today, end of day, and completion. Each tap of a button is one photo, saved at once.
const WHEN = { arrival: 'Before work today', progress: 'End of day', complete: 'Work complete' }
function RoomPhotos({ room, folder, workOrderId, lead, onClose, onSaved }) {
  const toast = useToast(); const [busy, setBusy] = useState('')
  const take = (tag) => async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
    setBusy(tag)
    if (await act(toast, async () => { const p = await preparePhoto(f); if (!p.thumb) throw new Error('That photo couldn’t be read. Take it again with the camera.'); const up = await uploadFile(folder, p.file)
      await rpc('room_photo', { p_room: room.id, p_tag: tag, p_work_order: workOrderId || null, p_path: up.path, p_thumb: p.thumb }) }, `${room.name}: photo saved`)) onSaved()
    setBusy('')
  }
  const remove = async () => { if (await askConfirm({ title: `Remove ${room.name}?`, message: 'Its photos go with it.', confirmLabel: 'Remove', danger: true }) && await act(toast, () => rpc('walk_delete', { p_id: room.id }))) { onSaved(); onClose() } }
  return (
    <Modal title={room.name} onClose={onClose} footer={<>{room.mine && !room.photos.length && <button className="btn ghost danger" style={{ marginRight: 'auto' }} onClick={remove}>{Icon.trash}Remove room</button>}<button className="btn primary" onClick={onClose}>Done</button></>}>
      {lead ? <p className="muted small">Photos are taken once this lead is a job.</p> : <div className="stack">{Object.entries(WHEN).map(([tag, name]) => { const got = room.photos.filter((ph) => ph.tag === tag && (tag === 'complete' || ph.today)); return (
        <div key={tag} className="roomrow">
          <div className="row between"><b>{name}</b>{got.length > 0 && <Pill color={GREEN}>{got.length} taken</Pill>}</div>
          <div className="pgrid">{got.map((ph) => <span key={ph.id}><img src={ph.thumb} alt={`${room.name}, ${name}`} /><span className="small faint">{ph.by}</span></span>)}
            <label className="btn addshot">{Icon.camera}{busy === tag ? 'Saving…' : 'Take photo'}<input type="file" accept="image/*" capture="environment" hidden onChange={take(tag)} disabled={!!busy} /></label></div>
        </div>) })}</div>}
    </Modal>
  )
}

// jobId, or leadId for a lead's plans: the database takes either id, and the marks move to the job when the lead converts.
export function Walkthrough({ jobId: forJob, leadId, workOrderId, back }) {
  const jobId = forJob || leadId
  const s = useSession(); const toast = useToast(); const planIn = useRef(null)
  const [tick, setTick] = useState(0); const reload = () => setTick((t) => t + 1)
  const { data, loading, error } = useLoad(async () => { const [d, items] = await Promise.all([rpc('walk_get', { p_job: jobId }), rpc('walk_items_list')]); return { ...d, items, takeoff: d.access === 'office' ? await rpc('takeoff_get', { p_job: jobId }) : [], rooms: await rpc('room_status', { p_job: jobId, p_work_order: workOrderId || null }) } }, [jobId, tick])
  const [planId, setPlanId] = useState(null), [page, setPage] = useState(1), [pages, setPages] = useState(1), [zoom, setZoom] = useState(1)
  const [mode, setMode] = useState('device'), [pick, setPick] = useState(''), [edit, setEdit] = useState(null), [tab, setTab] = useState(null), [sel, setSel] = useState(null), [full, setFull] = useState(false), [fix, setFix] = useState(null), [size, setSize] = useState(null), [tool, setTool] = useState('area'), [atype, setAtype] = useState('living'), [draft, setDraft] = useState([]), [room, setRoom] = useState(null)
  const plan = data?.plans.find((p) => p.id === planId) || data?.plans[0]
  useEffect(() => { setPage(plan ? recall(plan.id) : 1); setPages(1); setZoom(1) }, [plan?.id])
  useEffect(() => { setDraft([]) }, [plan?.id, page, mode, tool])
  const onPages = useCallback((n) => { setPages(n); setPage((p) => Math.min(p, n)) }, [])
  const go = (n) => { setPage(n); remember(plan.id, n) }
  const groups = useMemo(() => { const g = {}; for (const m of data?.marks || []) (g[m.kind] ||= []).push(m); return g }, [data])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const { items } = data, marks = data.marks.filter((m) => KINDS[m.kind]), wo = workOrderId || data.work_orders[0]?.id
  // takeoff: this sheet's scale and shapes, and the project's totals
  const canMeasure = data.access === 'office' && s.is('owner', 'estimator', 'pm'), tk = data.takeoff || []
  const onSheet = tk.filter((k) => plan && k.file_id === plan.id && k.page === page), scale = onSheet.find((k) => k.kind === 'scale')
  const sums = Object.fromEntries(Object.keys(AREAS).map((k) => [k, tk.filter((x) => x.kind === 'area' && x.tag === k).reduce((n, x) => n + Number(x.qty), 0)])), roof = Object.values(sums).reduce((n, v) => n + v, 0)
  const setScale = async (label) => { const sc = SCALES.find((x) => x.label === label); if (sc && await act(toast, () => rpc('takeoff_save', { p_job: jobId, p: { kind: 'scale', file_id: plan.id, page, qty: sc.fpp, label } }), 'Scale set for this sheet')) reload() }
  const finish = async () => {
    const qty = measure(tool, draft, size, scale.points.fpp)
    if (await act(toast, () => rpc('takeoff_save', { p_job: jobId, p: { kind: tool, tag: tool === 'area' ? atype : '', file_id: plan.id, page, qty, points: draft } }), tool === 'area' ? `${Math.round(qty).toLocaleString()} sq ft of ${AREAS[atype][0].toLowerCase()}` : `${qty.toFixed(1)} ft`)) { setDraft([]); setTab('takeoff'); reload() }
  }
  const dropShape = async (k) => { if (await act(toast, () => rpc('walk_delete', { p_id: k.id }))) reload() }
  const useSqft = async () => {
    const v = { sqft_living: Math.round(sums.living), sqft_garage: Math.round(sums.garage), sqft_porch: Math.round(sums.porch), sqft_patio: Math.round(sums.patio), sqft_other: Math.round(sums.other) }
    await act(toast, async () => {
      if (!leadId) { await q(db('jobs').update(v).eq('id', jobId)); return }
      const [e] = await q(db('estimates').select('id').eq('lead_id', leadId).eq('status', 'draft').order('created_at', { ascending: false }).limit(1))
      if (!e) throw new Error('Start an estimate on this lead first; the square feet go into it.')
      await q(db('estimates').update(v).eq('id', e.id))
    }, leadId ? 'Square feet put into the draft estimate' : 'Square feet put on the job')
  }
  const folder = leadId ? `${s.company.id}/leads/${leadId}/walk` : data.access === 'crew' ? `${s.company.id}/wo/${wo}/walk` : `${s.company.id}/jobs/${jobId}/walk`
  const here = marks.filter((m) => plan && m.file_id === plan.id && m.page === page && m.x != null)
  const changes = (groups.change || []).filter((m) => !m.change_order_id), chosen = sel ? changes.filter((m) => sel.includes(m.id)) : changes
  const total = chosen.reduce((n, m) => n + Number(m.qty) * Number(m.unit_price || 0), 0)
  const item = items.find((i) => i.id === pick)
  // rooms: marked on the plan once; photos are taken room by room
  const rooms = (data.rooms || []).map((r) => ({ ...r, done: r.photos.some((ph) => ph.tag === 'complete') })), special = mode === 'takeoff' || mode === 'room'
  const addRoom = async (at) => {
    const name = await askText({ title: 'Name this room', label: 'Room', confirmLabel: 'Add room', placeholder: 'Kitchen' }); if (!name) return
    if (await act(toast, () => rpc('room_save', { p_job: jobId, p: { name, ...(at ? { file_id: plan.id, page, x: at.x, y: at.y } : {}) } }), 'Room added')) { setTab('rooms'); reload() }
  }
  const tap = async (p) => {
    if (mode === 'room') { addRoom(p); return }
    if (mode === 'takeoff') { if (!scale) toast('Set this sheet’s scale first.', 'bad'); else if (!size) toast('Takeoff works on PDF plans.', 'bad'); else setDraft((d) => [...d, [Number(p.x.toFixed(5)), Number(p.y.toFixed(5))]]); return }
    const base = { file_id: plan.id, page, x: p.x, y: p.y, kind: mode, item_id: pick || '' }
    if (mode === 'device' && pick) { if (await act(toast, () => rpc('walk_save', { p_job: jobId, p: { ...base, work_order_id: wo || null } }))) reload() } else setEdit({ ...base, unit_price: item?.price ?? '' })
  }
  const addPlan = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
    if (await act(toast, async () => { const up = await uploadFile(`${s.company.id}/${leadId ? 'leads' : 'jobs'}/${jobId}`, f); const [row] = await q(leadId ? db('lead_files').insert({ lead_id: leadId, kind: 'plan', ...up }).select('id') : db('job_files').insert({ job_id: jobId, kind: 'plan', ...up }).select('id')); setPlanId(row.id) }, 'Plan added')) reload()
  }
  const makeCo = async () => {
    const title = await askText({ title: 'Create the change order', message: `${chosen.length} item${chosen.length === 1 ? '' : 's'}${data.prices ? `, ${money2(total)}` : ''}. It’s created as a draft on the job, ready to send for signature.`, label: 'Title', initial: 'Walkthrough changes', confirmLabel: 'Create change order' })
    if (title == null) return
    if (await act(toast, () => rpc('change_order_from_walk', { p_job: jobId, p_title: title, p_ids: chosen.map((m) => m.id) }), 'Change order created. Send it for signature from the job’s Change orders tab.')) { setSel(null); reload() }
  }
  // approved change orders to close out: each item needs a photo of it finished
  const closeout = data.closeout || [], toDo = closeout.filter((c) => !c.completed_at).flatMap((c) => c.lines).filter((l) => !l.after).length
  const lineOf = Object.fromEntries(closeout.flatMap((c) => c.lines.filter((l) => l.mark_id).map((l) => [l.mark_id, { co: c, line: l }])))
  const fin = Object.fromEntries(Object.entries(lineOf).map(([id, x]) => [id, !!x.line.after]))
  const tabNow = tab || (closeout.some((c) => !c.completed_at) ? 'closeout' : 'change')
  const open = (m) => (lineOf[m.id] ? setFix(lineOf[m.id]) : setEdit(m))
  const complete = async (c) => {
    if (!(await askConfirm({ title: `Mark change order ${c.number} complete?`, message: 'Every item has its finished photo. The office is told, and the before and after photos go on the completion report.', confirmLabel: 'Mark complete' }))) return
    if (await act(toast, () => rpc('change_order_complete', { p_id: c.id }), 'Change order closed out')) reload()
  }
  const reopen = async (c) => { if (await act(toast, () => rpc('change_order_reopen', { p_id: c.id }), 'Reopened')) reload() }
  const counts = Object.entries((groups.device || []).reduce((o, m) => { o[m.label] = (o[m.label] || 0) + Number(m.qty); return o }, {})).sort()
  const canPlan = data.access !== 'crew', canCo = s.is('owner', 'pm', 'estimator') && !data.lead
  const Row = ({ m, n }) => (
    <li className="wrow" onClick={() => open(m)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && open(m)}>
      {m.photo_thumb ? <img src={m.photo_thumb} alt="" /> : <span className="ph">{m.kind === 'photo' ? Icon.camera : <Glyph symbol={m.kind === 'issue' ? 'tri:!' : m.symbol} color={KINDS[m.kind][1]} size={30} />}</span>}
      <div><b>{n ? `${n}. ` : ''}{m.label || (m.kind === 'issue' ? 'Issue' : TAGS[m.tag] + ' photo')}{Number(m.qty) > 1 ? ` × ${Number(m.qty)}` : ''}</b>
        <div className="small muted">{[m.location, m.note].filter(Boolean).join(' · ') || (m.x != null ? 'On the plan' : 'Not on a plan')}</div>
        <div className="small faint">{m.by}{m.change_order ? ` · on change order ${m.change_order.number} (${m.change_order.status})` : ''}{fin[m.id] ? ' · finished photo taken' : ''}{m.status === 'resolved' ? ' · resolved' : ''}</div></div>
      {data.prices && m.kind === 'change' && <span className="amt">{money2(Number(m.qty) * Number(m.unit_price))}</span>}
    </li>)
  return (
    <div className={`walk ${full ? 'full' : ''}`}>
      <div className="walk-bar">
        {back && <Link className="back-btn" to={back} style={{ margin: 0 }}>‹ Back</Link>}
        <strong className="job">{data.job.number ? `J-${data.job.number} ` : ''}{data.job.name}</strong>
        {data.plans.length > 1 && <select className="input" aria-label="Plan" value={plan?.id} onChange={(e) => setPlanId(e.target.value)}>{data.plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        {plan && pages > 1 && <span className="pager"><button className="btn small" aria-label="Sheet before" disabled={page <= 1} onClick={() => go(page - 1)}>‹</button><span className="small">Sheet {page} of {pages}</span><button className="btn small" aria-label="Next sheet" disabled={page >= pages} onClick={() => go(page + 1)}>›</button></span>}
        {plan && <span className="pager"><button className="btn small" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.5, z / 1.3))}>−</button><button className="btn small" onClick={() => setZoom(1)}>Fit</button><button className="btn small" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(5, z * 1.3))}>+</button></span>}
        <span className="grow" />
        {canPlan && <><input ref={planIn} type="file" accept="application/pdf,image/*" hidden onChange={addPlan} /><button className="btn small" onClick={() => planIn.current.click()}>{Icon.plus}{data.plans.length ? 'Add a plan' : 'Upload the plan'}</button></>}
        <button className="btn small" onClick={() => setFull(!full)}>{full ? 'Exit full screen' : 'Full screen'}</button>
      </div>
      <div className="walk-modes">
        <div className="seg" role="tablist" aria-label="What a tap adds">{Object.entries(KINDS).map(([k, [name]]) => <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{name}</button>)}<button className={mode === 'room' ? 'on' : ''} onClick={() => setMode('room')}>Rooms</button>{canMeasure && <button className={mode === 'takeoff' ? 'on' : ''} onClick={() => setMode('takeoff')}>Takeoff</button>}</div>
        <span className="small muted hint">{mode === 'room' ? (plan ? 'Tap each room on the plan and name it. Then tap a room to take its photos.' : 'Add the rooms, then take photos room by room.') : mode === 'takeoff' ? (!plan ? 'Upload the plan to measure it.' : !scale ? 'Pick the scale written on this sheet, then trace.' : tool === 'area' ? 'Tap each corner of the area, then Finish.' : 'Tap along the run, then Finish.') : null}</span>
        <span className="small muted hint" hidden={special}>{!plan ? 'No plan yet: add items with the button, each with a photo and a location.' : mode === 'device' ? (pick ? `Tap the plan to place: ${item?.name.replace(/^Add (an? )?/, '')}` : 'Pick a symbol below, then tap the plan.') : `Tap the plan where the ${(KINDS[mode]?.[0] || "").toLowerCase()} is.`}</span>
        <button className="btn small primary" style={{ display: special ? 'none' : undefined }} onClick={() => setEdit({ kind: mode === 'device' ? 'change' : mode, item_id: pick, unit_price: item?.price ?? '' })}>{Icon.plus}Add without the plan</button>
      </div>
      {(mode === 'device' || mode === 'change') && (
        <div className="palette" role="listbox" aria-label="Symbols">{items.filter((i) => !i.name.startsWith('Other')).map((i) => (
          <button key={i.id} type="button" role="option" aria-selected={pick === i.id} className={pick === i.id ? 'on' : ''} onClick={() => setPick(pick === i.id ? '' : i.id)} title={i.name}>
            <Glyph symbol={i.symbol} color={KINDS[mode][1]} size={26} solid={pick === i.id} /><span>{i.name.replace(/^Add (an? )?/, '')}</span></button>))}</div>)}
      {mode === 'takeoff' && plan && (
        <div className="walk-modes tkbar">
          <select className="input" aria-label="Sheet scale" value={scale?.label || ''} onChange={(e) => setScale(e.target.value)}><option value="">Sheet scale…</option>{SCALES.map((x) => <option key={x.label} value={x.label}>{x.label}</option>)}</select>
          <div className="seg"><button className={tool === 'area' ? 'on' : ''} onClick={() => setTool('area')}>Area</button><button className={tool === 'length' ? 'on' : ''} onClick={() => setTool('length')}>Run</button></div>
          {tool === 'area' && <select className="input" aria-label="Kind of area" value={atype} onChange={(e) => setAtype(e.target.value)}>{Object.entries(AREAS).map(([k, [name]]) => <option key={k} value={k}>{name}</option>)}</select>}
          <button className="btn small primary" disabled={draft.length < (tool === 'area' ? 3 : 2)} onClick={finish}>Finish{draft.length > 1 && size && scale ? ` · ${tool === 'area' ? (draft.length > 2 ? `${Math.round(measure('area', draft, size, scale.points.fpp)).toLocaleString()} sq ft` : '') : `${measure('length', draft, size, scale.points.fpp).toFixed(1)} ft`}` : ''}</button>
          <button className="btn small" disabled={!draft.length} onClick={() => setDraft((d) => d.slice(0, -1))}>Undo point</button>
        </div>)}
      <div className="walk-body">
        {plan ? <Sheet key={plan.id} plan={plan} page={page} setPages={onPages} zoom={zoom} setZoom={setZoom} rooms={rooms.filter((r) => plan && r.file_id === plan.id && r.page === page && r.x != null)} onRoom={(rid) => setRoom(rid)} marks={special ? [] : here} shapes={onSheet.filter((k) => k.kind !== 'scale')} draft={mode === 'takeoff' ? draft : null} onSize={setSize} fin={fin} nums={Object.fromEntries((groups.change || []).map((m, i) => [m.id, i + 1]))} onTap={tap} onOpen={(id) => open(marks.find((m) => m.id === id))}
          onMove={async (id, x, y) => { const m = marks.find((k) => k.id === id); if (m.change_order_id || !(m.mine || data.can_write)) return; if (await act(toast, () => rpc('walk_save', { p_job: jobId, p: { id, x, y } }))) reload() }} />
          : <div className="card noplan"><h2>No plan here yet</h2><p className="muted">{canPlan ? 'Upload the electrical plan (PDF or a photo of it) to drop symbols and change items right on the walls. Until then, add items one at a time; each can carry a photo and a location.' : 'The office hasn’t added a plan. You can still add photos, change items and issues.'}</p></div>}
        <aside className="walk-side">
          <div className="tabs" role="tablist">{[closeout.length > 0 && ['closeout', `Close out (${toDo})`], ['change', `Change items (${(groups.change || []).length})`], ['device', `Layout (${(groups.device || []).length})`], ['issue', `Issues (${(groups.issue || []).filter((m) => m.status === 'open').length})`], ['photo', `Photos (${(groups.photo || []).length})`], ['rooms', `Rooms (${rooms.filter((r) => r.done).length}/${rooms.length})`], canMeasure && ['takeoff', 'Takeoff']].filter(Boolean).map(([k, l]) => <button key={k} role="tab" aria-selected={tabNow === k} className={tabNow === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
          {tabNow === 'closeout' && closeout.map((c) => { const left = c.lines.filter((l) => !l.after).length; return (
            <div key={c.id} className="cogroup">
              <div className="cohead"><b>CO {c.number}: {c.title}</b>{c.completed_at ? <Pill color={GREEN}>Complete</Pill> : <span className="small muted">{c.lines.length - left} of {c.lines.length} finished</span>}</div>
              <ul className="wlist">{c.lines.map((l) => (
                <li key={l.id} className="wrow pairrow" role="button" tabIndex={0} onClick={() => setFix({ co: c, line: l })} onKeyDown={(e) => e.key === 'Enter' && setFix({ co: c, line: l })}>
                  <span className="pair">{l.before ? <img src={l.before} alt="Before" /> : <span className="ph" />}{l.after ? <img src={l.after} alt="Finished" /> : <span className="ph todo">{Icon.camera}</span>}</span>
                  <div><b>{l.position}. {l.description}{Number(l.qty) > 1 ? ` × ${Number(l.qty)}` : ''}</b>
                    <div className="small muted">{[l.location, l.note].filter(Boolean).join(' · ')}</div>
                    <div className="small faint">{l.after ? `Finished photo by ${l.done_by}` : 'Needs its finished photo'}</div></div>
                  {data.prices && <span className="amt">{money2(l.amount)}</span>}
                </li>))}</ul>
              {c.completed_at ? <p className="small muted">Closed out {fmtDate(c.completed_at)} by {c.completed_by}. {s.is('owner', 'pm') && <button className="link-btn" onClick={() => reopen(c)}>Reopen</button>}</p>
                : left === 0 ? <button className="btn good" onClick={() => complete(c)}>Mark change order {c.number} complete</button>
                  : <p className="small muted">Take a photo of each item finished. Then the change order can be marked complete.</p>}
            </div>) })}
          {tabNow === 'rooms' && <>
            {!rooms.length ? <p className="muted small">No rooms yet. Choose Rooms above and tap each room on the plan. Photos are then taken and kept room by room.</p>
              : <ul className="wlist">{rooms.map((r) => { const today = r.photos.filter((ph) => ph.today); return (
                <li key={r.id} className="wrow" role="button" tabIndex={0} onClick={() => setRoom(r.id)} onKeyDown={(e) => e.key === 'Enter' && setRoom(r.id)}>
                  {r.photos[0]?.thumb ? <img src={r.photos[0].thumb} alt="" /> : <span className="ph">{Icon.camera}</span>}
                  <div><b>{r.name}</b><div className="small muted">{r.photos.length} photo{r.photos.length === 1 ? '' : 's'}{today.some((ph) => ph.tag === 'arrival') ? ' · before work today ✓' : ''}{today.some((ph) => ph.tag === 'progress') ? ' · end of day ✓' : ''}</div></div>
                  {r.done ? <Pill color={GREEN}>Complete</Pill> : <Pill color="#B45309">Needs completion photo</Pill>}</li>) })}</ul>}
            <button className="btn small" style={{ marginTop: 8 }} onClick={() => addRoom(null)}>{Icon.plus}Add a room</button>
          </>}
          {tabNow === 'takeoff' && <>
            <ul className="counts">{Object.entries(AREAS).map(([k, [name, color]]) => <li key={k}><span><i className="sw" style={{ background: color }} />{name}</span><b>{Math.round(sums[k]).toLocaleString()} sq ft</b></li>)}
              <li className="total"><span>Under roof</span><b>{Math.round(roof).toLocaleString()} sq ft</b></li></ul>
            {roof > 0 && s.is('owner', 'estimator', 'pm') && <button className="btn primary" onClick={useSqft}>{leadId ? 'Put these in the draft estimate' : 'Put these on the job'}</button>}
            {!tk.length && <p className="muted small">Choose Takeoff above, set the sheet’s scale and trace the living area, garage, porches and patios. The total is the square feet under roof.</p>}
            <ul className="wlist" style={{ marginTop: 10 }}>{tk.filter((k) => k.kind !== 'scale').map((k) => <li key={k.id} className="wrow tk"><span className="ph"><i className="sw" style={{ background: k.kind === 'area' ? AREAS[k.tag][1] : '#B42318' }} /></span>
              <div><b>{k.kind === 'area' ? `${AREAS[k.tag][0]}: ${Math.round(k.qty).toLocaleString()} sq ft` : `Run: ${Number(k.qty).toFixed(1)} ft`}</b><div className="small faint">Sheet {k.page} · {k.by}</div></div>
              {canMeasure && <button className="btn small ghost" aria-label="Remove" onClick={() => dropShape(k)}>{Icon.trash}</button>}</li>)}</ul>
          </>}
          {tabNow === 'change' && <>
            {!(groups.change || []).length ? <p className="muted small">Extras the customer asks for go here. Pick the item, tap the wall, take the photo.</p> : (
              <ul className="wlist">{(groups.change || []).map((m, i) => <div key={m.id} className="pickrow">{canCo && !m.change_order_id && <input type="checkbox" aria-label={`Include ${m.label}`} checked={!sel || sel.includes(m.id)} onChange={(e) => { const cur = sel || changes.map((c) => c.id); setSel(e.target.checked ? [...cur, m.id] : cur.filter((x) => x !== m.id)) }} />}<Row m={m} n={i + 1} /></div>)}</ul>)}
            {changes.length > 0 && (canCo ? <div className="cobar"><div><b>{chosen.length} item{chosen.length === 1 ? '' : 's'}</b>{data.prices && <span> · {money2(total)}</span>}</div><button className="btn primary" disabled={!chosen.length} onClick={makeCo}>Create change order</button></div>
              : <p className="small muted">{data.lead ? 'Priced extras noted on the lead. They can go on a change order once this is a job.' : 'The office prices these and sends the change order to the customer.'}</p>)}
          </>}
          {tabNow === 'device' && (!counts.length ? <p className="muted small">Symbols placed on the plan are counted here.</p> : <><ul className="counts">{counts.map(([l, n]) => <li key={l}><span>{l.replace(/^Add (an? )?/, '')}</span><b>{n}</b></li>)}</ul><ul className="wlist">{(groups.device || []).filter((m) => m.note || m.location || m.photo_thumb).map((m) => <Row key={m.id} m={m} />)}</ul></>)}
          {tabNow === 'issue' && (!(groups.issue || []).length ? <p className="muted small">Things to correct, each with a photo and a note.</p> : <ul className="wlist">{groups.issue.map((m) => <div key={m.id} className="pickrow"><Row m={m} />
            {(m.mine || data.can_write) && <button className="btn small" onClick={async () => { if (await act(toast, () => rpc('walk_save', { p_job: jobId, p: { id: m.id, status: m.status === 'open' ? 'resolved' : 'open' } }))) reload() }}>{m.status === 'open' ? 'Resolve' : 'Reopen'}</button>}</div>)}</ul>)}
          {tabNow === 'photo' && (!(groups.photo || []).length ? <p className="muted small">Arrival, end-of-day and progress photos.</p> : <div className="pgrid">{groups.photo.map((m) => <button key={m.id} type="button" onClick={() => setEdit(m)}>{m.photo_thumb ? <img src={m.photo_thumb} alt={m.note || 'Photo'} /> : <span className="ph">{Icon.camera}</span>}<span className="small">{TAGS[m.tag]} · {new Date(m.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span><span className="small faint">{m.by}</span></button>)}</div>)}
        </aside>
      </div>
      {room && rooms.find((r) => r.id === room) && <RoomPhotos room={rooms.find((r) => r.id === room)} folder={folder} workOrderId={wo} lead={data.lead} onClose={() => setRoom(null)} onSaved={reload} />}
      {fix && <DoneForm co={fix.co} line={fix.line} folder={folder} office={data.can_write} onClose={() => setFix(null)} onSaved={reload} />}
      {edit && <MarkForm jobId={jobId} mark={edit} data={data} items={items} folder={folder} workOrderId={wo} onClose={() => setEdit(null)} onSaved={(kind) => { if (kind) setTab(kind); reload() }} />}
    </div>
  )
}
