// The plan takeoff workspace, built to work the way MyDeskCRM's does (database: migration 0026). A plan PDF opened at
// full quality, one named sheet per page with its own scale (a standard scale, one read from the sheet, or calibrated
// from two points), and count, area, distance and perimeter tools. Everything measured belongs to a takeoff item;
// totals update as you go, feed the square feet under roof and the material order sheet, and export to a spreadsheet.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { db, q, rpc, fileUrl, act, uploadFile } from '../lib/db'
import { Loading } from '../components/forms'
import { Field, Icon, Modal, askConfirm, useToast } from '../components/ui'
import { pdfjs } from './Walkthrough'
import { COLORS, FACTOR_FIELDS, KINDS, SCALES, centroid, constrain, describeFactors, dist, findScaleInText, fmtFeet, fmtQty, isSuggested, measure, paperOf, parseFeet, pathLength, polyArea, snap, suggestLabel, totals } from '../lib/takeoff'
import { findOnSheet } from '../lib/findLike'
import { markedPdf } from '../lib/takeoffExport'
import { useSession } from '../lib/session'
import '../styles/takeoff.css'

const TOOLS = [['select', 'Select', 'V'], ['count', 'Count', 'C'], ['area', 'Area', 'A'], ['length', 'Distance', 'D'], ['perimeter', 'Perimeter', 'P']]
// Markup: drawn on the sheet with an Apple Pencil, a finger or a mouse. It measures nothing.
const INK_TOOLS = [['pen', 'Pen', 'N'], ['highlight', 'Highlighter', 'H'], ['note', 'Note', 'T'], ['erase', 'Eraser', 'E']]
const INK = INK_TOOLS.map(([k]) => k), INK_COLORS = [['#D92D20', 'Red'], ['#1570EF', 'Blue'], ['#079455', 'Green'], ['#101828', 'Black']]
const INK_HINT = { pen: 'Draw on the sheet. With an Apple Pencil, your finger moves the sheet.', highlight: 'Drag across what you want to highlight.', note: 'Tap where the note goes.', erase: 'Tap a stroke or a note to erase it.' }
// Fewer points, same shape: drop any point that sits within `tol` of the line between its neighbours.
const thin = (pts, tol) => { if (pts.length < 3) return pts; const out = [pts[0]]; for (let i = 1; i < pts.length - 1; i++) { const a = out[out.length - 1], b = pts[i], c = pts[i + 1], L = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1; if (Math.abs((c[0] - a[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (c[1] - a[1])) / L > tol || Math.hypot(b[0] - a[0], b[1] - a[1]) > tol * 40) out.push(b) } out.push(pts[pts.length - 1]); return out }
const ico = (d, extra) => <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">{d}{extra}</svg>
const TOOL_ICON = {
  select: ico(<path d="M4 3l11 6-5 1.5L8 16z" />), count: ico(<><circle cx="6" cy="6" r="2.6" /><circle cx="14" cy="7" r="2.6" /><circle cx="9" cy="14" r="2.6" /></>),
  area: ico(<path d="M3 6l7-3 7 5-2 9H5z" fill="currentColor" fillOpacity=".15" />), length: ico(<><path d="M3 15L17 5" /><path d="M3 12v6M17 2v6" /></>),
  perimeter: ico(<path d="M3 16l3-10 6 3 5-6" />),
  pen: ico(<path d="M3 17l1-4L14 3l3 3L7 16z" />), highlight: ico(<><path d="M4 14l8-9 3 3-8 9H4z" fill="currentColor" fillOpacity=".25" /><path d="M3 18h14" /></>),
  note: ico(<><path d="M4 4h12v9l-3 3H4z" /><path d="M7 8h6M7 11h4" /></>), erase: ico(<><path d="M8 16l-4-4 8-8 5 5-7 7z" /><path d="M8 16h9" /></>),
}
const ROOF = { living: 'Living area', garage: 'Garage', porch: 'Porch', patio: 'Patio', other: 'Other under roof' }
const sheetName = (s) => s?.sheet_no || `Page ${s?.page}`
const cleanLabel = (l) => String(l || '').replace(/ \(from the sheet\)$/, '')
const round = (p) => [Number(p[0].toFixed(2)), Number(p[1].toFixed(2))]
const minPts = { area: 3, perimeter: 2, length: 2, calibrate: 2 }
const boxOf = (a, b) => ({ x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(b[0] - a[0]), h: Math.abs(b[1] - a[1]) })

export function Takeoff() {
  const { id } = useParams(); const where = useLocation().pathname; const toast = useToast()
  const shell = where.startsWith('/crew') ? '/crew' : where.startsWith('/field') ? '/field' : ''
  const [tick, setTick] = useState(0)
  const { data, loading, error } = useLoad2(() => rpc('takeoff_load', { p_job: id }), [id, tick])
  const [sheets, setSheets] = useState([]), [marks, setMarks] = useState([]), [items, setItems] = useState([])
  useEffect(() => { if (data) { setSheets(data.sheets); setMarks(data.marks); setItems(data.items) } }, [data])
  if (!data) return <div className="tw"><div className="tw-msg">{error ? <><h2>This takeoff can’t be opened</h2><p>{error}</p><Link className="btn" to={shell || '/'}>Back</Link></> : loading ? <Loading /> : null}</div></div>
  const back = shell || (data.lead ? `/leads/${id}?tab=walk` : `/jobs/${id}?tab=walk`)
  if (!data.files.length) return (
    <div className="tw"><div className="tw-msg"><h2>No plan to measure yet</h2><p>Upload the plan as a PDF on {data.lead ? 'the project’s Plans and files tab' : 'the job’s Plans and walkthrough tab'}, then open the takeoff again.</p><Link className="btn primary" to={back}>Back to {data.job.name}</Link></div></div>)
  return <Workspace key={id} id={id} data={data} back={back} sheets={sheets} setSheets={setSheets} marks={marks} setMarks={setMarks} items={items} setItems={setItems} toast={toast} reload={() => setTick((t) => t + 1)} />
}

// useLoad that keeps the last data while reloading, so the workspace doesn't blink.
function useLoad2(load, deps) {
  const [st, setSt] = useState({ data: null, loading: true, error: '' })
  useEffect(() => { let live = true; setSt((s) => ({ ...s, loading: true })); load().then((d) => live && setSt({ data: d, loading: false, error: '' }), (e) => live && setSt((s) => ({ ...s, loading: false, error: e.message }))); return () => { live = false } }, deps)
  return st
}

function Workspace({ id, data, back, sheets, setSheets, marks, setMarks, items, setItems, toast, reload }) {
  const can = data.can_edit; const session = useSession()
  const [file, setFile] = useState(data.files[0]), [doc, setDoc] = useState(null), [docErr, setDocErr] = useState(''), [page, setPage] = useState(1)
  const [size, setSize] = useState(null), [zoom, setZoom] = useState(0), [tool, setTool] = useState('select'), [active, setActive] = useState({}), [draft, setDraft] = useState(null), [hover, setHover] = useState(null)
  const [sel, setSel] = useState(null), [hidden, setHidden] = useState({}), [leftOpen, setLeftOpen] = useState(() => window.innerWidth > 900), [rightOpen, setRightOpen] = useState(() => window.innerWidth > 900)
  const [calib, setCalib] = useState(null), [labelEdit, setLabelEdit] = useState(false), [itemEdit, setItemEdit] = useState(null), [busy, setBusy] = useState(false)
  const [zoneDraft, setZoneDraft] = useState(null), [zoneAsk, setZoneAsk] = useState(null), [find, setFind] = useState(null), [reviewAt, setReviewAt] = useState(null), [exporting, setExporting] = useState(false)
  const [ink, setInk] = useState([]), [inkColor, setInkColor] = useState(INK_COLORS[0][0]), [liveInk, setLive] = useState(null), [noteAt, setNoteAt] = useState(null); const stroke = useRef(null), penSeen = useRef(false)
  const touches = useRef(new Map()), pinch = useRef(null), skipClick = useRef(false)   // two fingers on the sheet: pinch to zoom, and move it
  useEffect(() => { let on = true; rpc('takeoff_ink_list', { p_job: id }).then((r) => on && setInk(r || [])).catch(() => {}); return () => { on = false } }, [id])
  const wrap = useRef(null), canvas = useRef(null), undo = useRef([]), shift = useRef(false), pan = useRef(null), renderTask = useRef(null)

  // ---------------------------------------------------------------- the plan
  const wantPage = useRef(null)   // the page to land on when the plan file changes (going to a revision)
  useEffect(() => {
    let live = true, task; setDoc(null); setDocErr(''); setPage(wantPage.current || 1); wantPage.current = null; setZoom(0); setSize(null)
    fileUrl(file.path).then((url) => pdfjs().then((lib) => { task = lib.getDocument({ url, isEvalSupported: false }); return task.promise }))
      .then((d) => live && setDoc(d), (e) => live && setDocErr(/pdf/i.test(file.name) ? `The plan couldn’t be opened. ${e?.message || ''}` : 'Takeoff works on PDF plans. Upload the plan as a PDF.'))
    return () => { live = false; task?.destroy?.() }
  }, [file.path])
  const fileSheets = useMemo(() => Array.from({ length: doc?.numPages || 0 }, (_, i) => sheets.find((s) => s.file_path === file.path && s.page === i + 1) || { page: i + 1, file_path: file.path, sheet_no: '', title: '', scale: null, scale_label: '', zones: [] }), [doc, sheets, file.path])
  const sheet = fileSheets[page - 1] || null
  const saveSheet = useCallback(async (patch, okMsg) => {
    try {
      const sid = await rpc('takeoff_sheet_save', { p_job: id, p: { file_path: file.path, page, ...patch } })
      setSheets((all) => { const cur = all.find((s) => s.id === sid); const next = { ...(cur || { id: sid, file_path: file.path, page, sheet_no: '', title: '', scale: null, scale_label: '', scale_method: '', zones: [] }), ...(patch.auto && cur ? {} : patch) }; delete next.auto; return cur ? all.map((s) => (s.id === sid ? next : s)) : [...all, next] })
      if (okMsg) toast(okMsg); return sid
    } catch (e) { toast(e.message, 'bad'); return null }
  }, [id, file.path, page, setSheets, toast])
  // Open a page: its size, and the first time, its name and scale read from the sheet itself.
  useEffect(() => {
    if (!doc) return undefined
    let live = true
    doc.getPage(page).then(async (pg) => {
      const vp = pg.getViewport({ scale: 1 }); if (!live) return
      setSize({ w: vp.width, h: vp.height }); setDraft(null); setSel(null); setFind(null); setZoneDraft(null)
      if (!can || sheets.some((s) => s.file_path === file.path && s.page === page)) return
      let label = {}, found = null
      try {
        const tc = await pg.getTextContent()
        const words = tc.items.map((t) => { const [x, y] = vp.convertToViewportPoint(t.transform[4], t.transform[5]); return { str: t.str, x, y, h: Math.abs(t.transform[3]) || t.height || 0 } })
        label = suggestLabel(words, vp.width, vp.height); found = findScaleInText(tc.items.map((t) => t.str).join(' '))
      } catch { /* a scanned sheet has no text: name and scale it by hand */ }
      if (!live) return
      const small = paperOf(vp.width, vp.height).small
      await saveSheet({ sheet_no: label.sheet_no || '', title: label.title || '', auto: true, page_w: Number(vp.width.toFixed(2)), page_h: Number(vp.height.toFixed(2)), ...(found && !small ? { scale: found.scale, scale_label: `${found.label} (from the sheet)`, scale_method: 'sheet' } : {}) })
    }).catch(() => {})
    return () => { live = false }
  }, [doc, page])
  const W = size?.w || 0, H = size?.h || 0
  const fit = useCallback(() => { const el = wrap.current; if (el && W) setZoom(Math.max(0.05, Math.min((el.clientWidth - 32) / W, (el.clientHeight - 32) / H))) }, [W, H])
  useEffect(() => { if (W && !zoom) fit() }, [W, zoom, fit])
  useEffect(() => {
    if (!doc || !zoom || !W) return undefined
    let live = true
    const t = setTimeout(() => doc.getPage(page).then(async (pg) => {
      const dpr = window.devicePixelRatio || 1; let s = zoom * dpr; const cap = 5200 / Math.max(W, H); if (s > cap) s = cap
      const vp = pg.getViewport({ scale: s }); const off = document.createElement('canvas'); off.width = Math.round(vp.width); off.height = Math.round(vp.height)
      renderTask.current?.cancel?.(); renderTask.current = pg.render({ canvasContext: off.getContext('2d'), viewport: vp })
      await renderTask.current.promise
      const c = canvas.current; if (!c || !live) return
      c.width = off.width; c.height = off.height; c.getContext('2d').drawImage(off, 0, 0)
    }).catch(() => {}), 60)
    return () => { live = false; clearTimeout(t) }
  }, [doc, page, zoom, W, H])
  const zoomAt = (nz, cx, cy) => {
    const el = wrap.current; if (!el || !zoom) return
    nz = Math.max(0.05, Math.min(8, nz)); const r = el.getBoundingClientRect()
    const ax = cx ?? r.width / 2, ay = cy ?? r.height / 2, px = (el.scrollLeft + ax - 16) / zoom, py = (el.scrollTop + ay - 16) / zoom
    setZoom(nz); requestAnimationFrame(() => { el.scrollLeft = px * nz + 16 - ax; el.scrollTop = py * nz + 16 - ay })
  }
  useEffect(() => {
    const el = wrap.current; if (!el) return undefined
    const onWheel = (e) => { if (!(e.ctrlKey || e.metaKey)) return; e.preventDefault(); const r = el.getBoundingClientRect(); zoomAt(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - r.left, e.clientY - r.top) }
    el.addEventListener('wheel', onWheel, { passive: false }); return () => el.removeEventListener('wheel', onWheel)
  })

  // ---------------------------------------------------------------- items, marks and totals
  const itemById = useMemo(() => Object.fromEntries(items.map((i) => [i.id, i])), [items])
  const live = items.filter((i) => i.active)
  const sheetMarks = sheet?.id ? marks.filter((m) => m.sheet_id === sheet.id) : []
  // plan revisions: the sheet this one replaced, and how each quantity changed between the two
  const [revAsk, setRevAsk] = useState(false), [goTo, setGoTo] = useState(null)
  const prevSheet = sheet?.prev_sheet_id ? sheets.find((x) => x.id === sheet.prev_sheet_id) : null
  const revChanges = useMemo(() => {
    if (!prevSheet) return []
    const a = totals(marks.filter((m) => m.sheet_id === prevSheet.id), [{ ...prevSheet, superseded: false }], items), b = totals(marks.filter((m) => m.sheet_id === sheet.id), sheets, items)
    return items.map((it) => ({ it, was: a[it.id]?.marks ? a[it.id].result : null, now: b[it.id]?.marks ? b[it.id].result : null })).filter((x) => x.was || x.now)
  }, [prevSheet, sheet, marks, sheets, items])
  useEffect(() => { if (!goTo) return; const f = data.files.find((x) => x.path === goTo.path); if (f) { if (f.path !== file.path) { wantPage.current = goTo.page; setFile(f) } else { setPage(goTo.page); setZoom(0) } } setGoTo(null) }, [goTo, data.files])   // eslint-disable-line react-hooks/exhaustive-deps
  const revise = async (v) => { setBusy(true); const ok = await act(toast, () => rpc('takeoff_revise', { p_sheet: sheet.id, p: v }), 'Marks carried over to the revision. Re-measure only what changed.'); setBusy(false); if (ok) { setRevAsk(false); reload(); setGoTo({ path: v.file_path, page: v.page }) } }
  const undoRevision = async () => { if (!(await askConfirm({ title: 'Take this revision back?', message: 'The revised sheet and the marks on it are removed, and the earlier sheet counts again.', confirmLabel: 'Take it back' }))) return; setBusy(true); const ok = await act(toast, () => rpc('takeoff_revise_undo', { p_sheet: sheet.id }), 'Revision taken back'); setBusy(false); if (ok) { if (prevSheet) setGoTo({ path: prevSheet.file_path, page: prevSheet.page }); reload() } }
  const jobTotals = useMemo(() => totals(marks, sheets, items), [marks, sheets, items])
  const sheetTotals = useMemo(() => totals(sheetMarks, sheets, items), [sheetMarks, sheets, items])
  const itemFor = (kind) => itemById[active[kind]] || live.find((i) => i.kind === kind) || null
  const roof = Object.keys(ROOF).map((k) => [k, Math.round(live.filter((i) => i.roof_part === k).reduce((n, i) => n + (jobTotals[i.id]?.result.unit === 'SF' ? jobTotals[i.id].result.qty : 0), 0))])
  const roofTotal = roof.reduce((n, [, v]) => n + v, 0)
  const ensureSheet = async () => sheet?.id || saveSheet({ page_w: W, page_h: H })
  const sheetInk = sheet?.id ? ink.filter((k) => k.sheet_id === sheet.id) : []
  const saveInk = async (k) => {
    try { const sid = await ensureSheet(); if (!sid) return null
      const kid = await rpc('takeoff_ink_save', { p: { ...k, sheet_id: sid } }); setInk((all) => [...all, { id: kid, sheet_id: sid, body: '', ...k }]); undo.current.push({ ink: kid }); return kid
    } catch (e) { toast(e.message, 'bad'); return null }
  }
  const eraseInk = async (ids) => { if (await act(toast, () => rpc('takeoff_ink_delete', { p_ids: ids }))) setInk((all) => all.filter((x) => !ids.includes(x.id))) }
  const rawPt = (e) => { const r = wrap.current.querySelector('.tw-page').getBoundingClientRect(); return [Number(Math.max(0, Math.min(W, (e.clientX - r.left) / zoom)).toFixed(1)), Number(Math.max(0, Math.min(H, (e.clientY - r.top) / zoom)).toFixed(1))] }
  const saveMark = async (m) => {
    try {
      const sid = m.sheet_id || await ensureSheet(); if (!sid) return null
      const mid = await rpc('takeoff_mark_save', { p: { ...m, sheet_id: sid } })
      setMarks((all) => (m.id ? all.map((x) => (x.id === mid ? { ...x, ...m } : x)) : [...all, { id: mid, sheet_id: sid, deduct: false, note: '', kind: itemById[m.item_id].kind, ...m }]))
      return mid
    } catch (e) { toast(e.message, 'bad'); return null }
  }
  const removeMark = async (mid) => { if (await act(toast, () => rpc('takeoff_mark_delete', { p_id: mid }))) { setMarks((all) => all.filter((x) => x.id !== mid)); setSel(null) } }
  const addCount = async (p) => {
    const it = itemFor('count'); if (!it) return toast('Add a count item first.', 'bad')
    const cur = sheetMarks.find((m) => m.kind === 'count' && m.item_id === it.id && !isSuggested(m))
    if (cur) { const prev = cur.points; if (await saveMark({ id: cur.id, points: [...cur.points, p] })) undo.current.push({ id: cur.id, points: prev }) }
    else { const mid = await saveMark({ item_id: it.id, points: [p] }); if (mid) undo.current.push({ id: mid }) }
    return null
  }
  const finishDraft = async (d = draft) => {
    if (!d || d.points.length < minPts[d.kind]) return
    setDraft(null); setHover(null)
    if (d.kind === 'calibrate') return setCalib(d.points)
    const it = itemFor(d.kind); if (!it) return toast(`Add ${d.kind === 'area' ? 'an area' : 'a distance'} item first.`, 'bad')
    const mid = await saveMark({ item_id: it.id, points: d.points }); if (mid) undo.current.push({ id: mid })
    return null
  }
  const doUndo = async () => {
    if (draft?.points.length) return setDraft({ ...draft, points: draft.points.slice(0, -1) })
    const u = undo.current.pop(); if (!u) return toast('Nothing to undo.')
    if (u.ink) return eraseInk([u.ink])
    if (u.points) await saveMark({ id: u.id, points: u.points }); else await removeMark(u.id)
    return null
  }
  const pickTool = (k) => { setDraft(null); setHover(null); setSel(null); setFind(null); setZoneDraft(null); setTool(k) }
  const startCalibrate = () => { setSel(null); setTool('calibrate'); setDraft({ kind: 'calibrate', points: [] }); toast('Click two points a known distance apart') }

  // ---------------------------------------------------------------- find all like this, and its suggestions
  const suggestions = marks.filter(isSuggested)
  const startFind = (itemId, at) => { setDraft(null); setSel(null); setFind((f) => ({ itemId, at, box: f?.box || 36, busy: false })) }
  const runFind = async () => {
    const f = find, it = f && itemById[f.itemId]; if (!f || !it || !doc || !sheet?.id) return
    setFind({ ...f, busy: true })
    try {
      const skip = sheetMarks.filter((m) => m.item_id === it.id && m.kind === 'count').flatMap((m) => m.points)
      const res = await findOnSheet(doc, file.path, { page_index: page - 1 }, { at: f.at, box: f.box, exclude: [], skip })
      window.__tkLastFind = { ms: res.ms, found: res.matches.length }
      if (!res.matches.length) { toast('Nothing else like it on this sheet. Try a bigger or smaller box, or click a cleaner copy of the symbol.'); setFind({ ...f, busy: false }); return }
      const made = await rpc('takeoff_suggest', { p_sheet: sheet.id, p_item: it.id, p_points: res.matches.slice(0, 300).map((m) => ({ x: m.x, y: m.y, score: m.score })) })
      setMarks((all) => [...all, ...made]); setFind(null); setRightOpen(true)
      setReviewAt([...made].sort((a, b) => (a.points[0][1] - b.points[0][1]) || (a.points[0][0] - b.points[0][0]))[0]?.id || null)
      toast(`${made.length} more found. Accept the right ones; they don’t count until you do.`)
    } catch (e) { toast(e.message, 'bad'); setFind({ ...f, busy: false }) }
  }
  const decide = async (ids, accept) => {
    if (!ids.length) return
    try { await rpc('takeoff_suggest_decide', { p_ids: ids, p_accept: accept })
      setMarks((all) => (accept ? all.map((m) => (ids.includes(m.id) ? { ...m, status: '' } : m)) : all.filter((m) => !ids.includes(m.id))))
      const left = suggestions.filter((m) => !ids.includes(m.id)); setReviewAt(left.find((m) => m.sheet_id === sheet?.id)?.id || left[0]?.id || null)
    } catch (e) { toast(e.message, 'bad') }
  }
  const exportPdf = async () => {
    setExporting(true)
    try {
      const f = await markedPdf({ file, sheets, marks, items, pdfjs, ink })
      const url = URL.createObjectURL(f); Object.assign(document.createElement('a'), { href: url, download: f.name }).click(); setTimeout(() => URL.revokeObjectURL(url), 4000)
      let saved = false
      if (data.can_items) try { const up = await uploadFile(`${session.company.id}/${data.lead ? 'leads' : 'jobs'}/${id}`, f); await q(data.lead ? db('lead_files').insert({ lead_id: id, kind: 'doc', ...up }) : db('job_files').insert({ job_id: id, kind: 'doc', ...up })); saved = true } catch { /* too big or not allowed: the download is still theirs */ }
      toast(saved ? `Downloaded, and saved to the ${data.lead ? 'project' : 'job'}’s files as “${f.name}”` : `Downloaded “${f.name}”`)
    } catch (e) { toast(e.message, 'bad') }
    setExporting(false)
  }

  // ---------------------------------------------------------------- pointer and keys
  const snapPts = useMemo(() => sheetMarks.filter((m) => m.kind !== 'count').flatMap((m) => m.points), [sheetMarks])
  const pt = (e) => {
    const r = wrap.current.querySelector('.tw-page').getBoundingClientRect(); let p = [(e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom]
    const last = draft?.points[draft.points.length - 1]
    if ((e.shiftKey || shift.current) && last && tool !== 'count') p = constrain(last, p); else if (tool !== 'count') p = snap(p, [...snapPts, ...(draft?.points || [])], 8 / zoom)
    return round([Math.max(0, Math.min(W, p[0])), Math.max(0, Math.min(H, p[1]))])
  }
  const onClick = (e) => {
    if (skipClick.current) { skipClick.current = false; return }   // the finger lifted at the end of a pinch isn't a tap
    if (!can || !zoom || !e.target.closest('.tw-page') || pan.current?.moved) return
    if (tool === 'zone') return
    if (INK.includes(tool)) { if (tool === 'note') setNoteAt(rawPt(e)); return }
    if (find) { if (!find.busy) setFind({ ...find, at: pt(e) }); return }
    if (tool === 'select') { if (!e.target.closest('.tw-shape')) setSel(null); return }
    const p = pt(e)
    if (tool === 'count') { addCount(p); return }
    const d = draft?.kind === tool ? draft : { kind: tool, points: [] }
    const lastP = d.points[d.points.length - 1]; if (lastP && dist(lastP, p) < 0.5) return
    const next = { ...d, points: [...d.points, p] }
    if ((tool === 'length' || tool === 'calibrate') && next.points.length === 2) finishDraft(next); else setDraft(next)
  }
  const onDbl = () => { if (draft && (draft.kind === 'area' || draft.kind === 'perimeter')) finishDraft() }
  const twoFingers = () => { const [a, b] = [...touches.current.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }
  const onDown = (e) => {
    skipClick.current = false
    if (e.pointerType === 'touch') {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (touches.current.size === 2 && zoom) { stroke.current = null; setLive(null); pan.current = null; setZoneDraft(null); setHover(null); pinch.current = { ...twoFingers(), z: zoom, busy: false }; return }
      if (touches.current.size > 2) return
    }
    if (tool === 'zone' && zoom && e.target.closest('.tw-page')) { const p = pt(e); setZoneDraft({ from: p, to: p }); return }
    if (e.pointerType === 'pen') penSeen.current = true
    if ((tool === 'pen' || tool === 'highlight') && can && zoom) {
      // once a Pencil has been used, a finger moves the sheet instead of drawing, so a resting hand leaves no marks
      if (e.pointerType === 'touch' && penSeen.current) { pan.current = { x: e.clientX, y: e.clientY, l: wrap.current.scrollLeft, t: wrap.current.scrollTop, moved: false }; return }
      if (!e.target.closest('.tw-page')) return
      pan.current = null; stroke.current = { id: e.pointerId, pts: [rawPt(e)] }; try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* not a capturable pointer */ } setLive(stroke.current.pts); return
    }
    if (tool === 'select' && !e.target.closest('.tw-shape')) pan.current = { x: e.clientX, y: e.clientY, l: wrap.current.scrollLeft, t: wrap.current.scrollTop, moved: false }; else pan.current = null }
  const onMove = (e) => {
    if (e.pointerType === 'touch' && touches.current.has(e.pointerId)) touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pinch.current) {
      const g = pinch.current, el = wrap.current; if (touches.current.size < 2 || g.busy || !el) return
      const now = twoFingers(), r = el.getBoundingClientRect(), nz = Math.max(0.05, Math.min(8, g.z * now.d / g.d))
      // keep the spot that was between the fingers under them: that zooms about the pinch and lets two fingers drag the sheet
      const px = (el.scrollLeft + g.x - r.left - 16) / zoom, py = (el.scrollTop + g.y - r.top - 16) / zoom
      g.busy = true; g.x = now.x; g.y = now.y; g.d = now.d; g.z = nz; setZoom(nz)
      requestAnimationFrame(() => { el.scrollLeft = px * nz + 16 - (now.x - r.left); el.scrollTop = py * nz + 16 - (now.y - r.top); g.busy = false })
      return
    }
    if (stroke.current) {
      if (e.pointerId !== stroke.current.id) return
      const pts = stroke.current.pts
      const many = e.nativeEvent?.getCoalescedEvents?.() || []   // every sample the Pencil took since the last frame, when the browser has them
      for (const ev of many.length ? many : [e]) { const p = rawPt(ev), last = pts[pts.length - 1]; if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= 0.8 / zoom && pts.length < 2900) pts.push(p) }
      setLive([...pts]); return
    }
    if (zoneDraft && e.buttons && e.target.closest('.tw-page')) { setZoneDraft({ ...zoneDraft, to: pt(e) }); return }
    if (pan.current && e.buttons) { const dx = e.clientX - pan.current.x, dy = e.clientY - pan.current.y; if (Math.abs(dx) + Math.abs(dy) > 4) pan.current.moved = true; wrap.current.scrollLeft = pan.current.l - dx; wrap.current.scrollTop = pan.current.t - dy; return }
    if (draft && zoom && e.target.closest('.tw-page')) setHover(pt(e))
  }
  const onUp = (e) => {
    if (e?.pointerType === 'touch') touches.current.delete(e.pointerId)
    if (pinch.current) { if (touches.current.size < 2) { pinch.current = null; skipClick.current = true } return }
    if (stroke.current) { const s = stroke.current; if (e && e.pointerId !== s.id) return; stroke.current = null; setLive(null)
      const pts = thin(s.pts, 0.35 / zoom); if (pts.length >= 2) saveInk({ kind: tool === 'highlight' ? 'highlight' : 'pen', color: inkColor, points: pts }); return }
    if (!zoneDraft) return; const z = boxOf(zoneDraft.from, zoneDraft.to); setZoneDraft(null); if (z.w > 12 && z.h > 12) setZoneAsk(z); else toast('Drag a box around the detail.') }
  useEffect(() => {
    const down = (e) => {
      if (e.key === 'Shift') shift.current = true
      if (e.target.closest?.('input, textarea, select, [role=dialog]')) return
      const t = [...TOOLS, ...INK_TOOLS].find(([, , k]) => k.toLowerCase() === e.key.toLowerCase())
      if (reviewAt && can && e.key.toLowerCase() === 'a') decide([reviewAt], true)
      else if (t && can && !e.ctrlKey && !e.metaKey) pickTool(t[0])
      else if (e.key === 'Escape') { setDraft(null); setHover(null); setSel(null); setFind(null); setZoneDraft(null); if (tool === 'calibrate' || tool === 'zone') setTool('select') }
      else if (reviewAt && can && e.key.toLowerCase() === 'r') decide([reviewAt], false)
      else if (e.key === 'Enter') finishDraft()
      else if (e.key === 'Backspace' && draft?.points.length) { e.preventDefault(); setDraft({ ...draft, points: draft.points.slice(0, -1) }) }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && sel && can) { e.preventDefault(); deleteSelected() }
      else if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) && can) { e.preventDefault(); doUndo() }
    }
    const up = (e) => { if (e.key === 'Shift') shift.current = false }
    window.addEventListener('keydown', down); window.addEventListener('keyup', up); return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  })
  const selMark = marks.find((m) => m.id === sel?.id)
  const deleteSelected = async () => {
    if (!selMark) return
    if (selMark.kind === 'count' && sel.dot != null && selMark.points.length > 1) { await saveMark({ id: selMark.id, points: selMark.points.filter((_, i) => i !== sel.dot) }); setSel(null) } else await removeMark(selMark.id)
  }

  // ---------------------------------------------------------------- drawing
  const sw = 2 / (zoom || 1), fs = 12 / (zoom || 1)
  const drawMark = (m) => {
    const it = itemById[m.item_id]; if (!it || hidden[it.id]) return null
    if (isSuggested(m)) { const p = m.points[0]; return (
      <g key={m.id} className={`tw-sug${reviewAt === m.id ? ' cur' : ''}`} onClick={(e) => { e.stopPropagation(); setReviewAt(m.id); setRightOpen(true) }}>
        <circle cx={p[0]} cy={p[1]} r={(reviewAt === m.id ? 13 : 10) / zoom} className="tw-sug-ring" strokeWidth={sw} strokeDasharray={`${4 / zoom} ${3 / zoom}`} /></g>) }
    const isSel = sel?.id === m.id, c = it.color, v = measure(m, sheet), pick = tool === 'select' ? ' pick' : ''
    const choose = (dot) => (e) => { if (tool !== 'select') return; e.stopPropagation(); setSel({ id: m.id, dot }) }
    if (m.kind === 'count') return (
      <g key={m.id} className={`tw-shape${pick}${isSel ? ' sel' : ''}`}>{m.points.map((p, i) => <g key={i} onClick={choose(i)}>
        <circle cx={p[0]} cy={p[1]} r={7 / zoom} fill={c} fillOpacity=".85" stroke="#fff" strokeWidth={sw * 0.75} className={isSel && sel.dot === i ? 'dot-sel' : ''} />
        <text x={p[0]} y={p[1] + fs * 0.32} fontSize={fs * 0.8} textAnchor="middle" fill="#fff" fontWeight="700" pointerEvents="none">{i + 1}</text></g>)}</g>)
    const d = m.points.map((p) => p.join(',')).join(' ')
    if (m.kind === 'area') { const [cx, cy] = centroid(m.points); return (
      <g key={m.id} className={`tw-shape${pick}${isSel ? ' sel' : ''}`} onClick={choose()}>
        <polygon points={d} fill={c} fillOpacity={m.deduct ? 0.08 : 0.22} stroke={c} strokeWidth={sw} strokeDasharray={m.deduct ? `${6 / zoom} ${4 / zoom}` : undefined} />
        <text x={cx} y={cy} fontSize={fs} textAnchor="middle" className="tw-lbl" style={{ fill: c }}>{v ? `${m.deduct ? '−' : ''}${Math.round(Math.abs(v.sf)).toLocaleString()} SF` : 'No scale'}</text></g>) }
    const mid = m.points[Math.floor((m.points.length - 1) / 2)], nx = m.points[Math.floor((m.points.length - 1) / 2) + 1] || mid
    return (
      <g key={m.id} className={`tw-shape${pick}${isSel ? ' sel' : ''}`} onClick={choose()}>
        <polyline points={d} fill="none" stroke="transparent" strokeWidth={sw * 6} /><polyline points={d} fill="none" stroke={c} strokeWidth={sw * 1.4} strokeLinecap="round" />
        {m.points.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r={3 / zoom} fill={c} />)}
        <text x={(mid[0] + nx[0]) / 2} y={(mid[1] + nx[1]) / 2 - 5 / zoom} fontSize={fs} textAnchor="middle" className="tw-lbl" style={{ fill: c }}>{v ? fmtFeet(v.lf) : 'No scale'}</text></g>)
  }
  const draftPts = draft ? [...draft.points, ...(hover ? [hover] : [])] : []
  const draftItem = draft && draft.kind !== 'calibrate' ? itemFor(draft.kind) : null, dc = draftItem?.color || '#7A5AF8'
  const draftNow = () => {
    if (!draft || draftPts.length < 2) return ''
    const s = Number(sheet?.scale) || 0
    if (draft.kind === 'calibrate') return ''
    if (!s) return 'No scale on this sheet yet'
    return draft.kind === 'area' ? (draftPts.length > 2 ? `${Math.round(polyArea(draftPts) * s * s).toLocaleString()} SF` : '') : fmtFeet(pathLength(draftPts) * s)
  }
  const scaled = Number(sheet?.scale) > 0, paper = size ? paperOf(W, H) : null

  // ---------------------------------------------------------------- exports and the job
  const downloadCsv = () => {
    const rows = [['Item', 'Type', 'Sheet', 'Measured', 'Measured unit', 'Quantity', 'Unit', 'Factors', 'Marks', 'Not scaled']]
    const sById = Object.fromEntries(sheets.map((s) => [s.id, s]))
    for (const it of items) { const x = jobTotals[it.id]; if (!x?.marks) continue
      for (const [sid, q] of Object.entries(x.sheetResults)) rows.push([it.name, KINDS[it.kind].label, [sheetName(sById[sid]), sById[sid]?.title].filter(Boolean).join(' '), q.raw, q.rawUnit, q.qty, q.unit, describeFactors(it), marks.filter((m) => m.item_id === it.id && m.sheet_id === sid).length, ''])
      rows.push([`${it.name} total`, KINDS[it.kind].label, 'All sheets', x.result.raw, x.result.rawUnit, x.result.qty, x.result.unit, describeFactors(it), x.marks, x.unscaled || '']) }
    const esc = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
    const url = URL.createObjectURL(new Blob(['﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }))
    Object.assign(document.createElement('a'), { href: url, download: `${data.job.name.replace(/[^\w -]+/g, '').trim() || 'Job'} takeoff.csv` }).click(); setTimeout(() => URL.revokeObjectURL(url), 2000)
  }
  const applySqft = async () => {
    if (!(await askConfirm({ title: 'Put these square feet on the job?', message: `${roofTotal.toLocaleString()} sq ft under roof: ${roof.filter(([, v]) => v).map(([k, v]) => `${ROOF[k].toLowerCase()} ${v.toLocaleString()}`).join(', ')}. This replaces the job’s square feet, which crew pay is figured from.`, confirmLabel: 'Put on the job' }))) return
    setBusy(true); if (await act(toast, () => rpc('takeoff_apply_sqft', { p_job: id }), 'Square feet under roof updated on the job')) reload(); setBusy(false)
  }
  // A lead has no job yet: the square feet go into its draft estimate, where the price is worked out.
  const toEstimate = async () => {
    const v = Object.fromEntries(roof.map(([k, n]) => [`sqft_${k}`, n]))
    setBusy(true)
    await act(toast, async () => {
      const [e] = await q(db('estimates').select('id').eq('lead_id', id).eq('status', 'draft').order('created_at', { ascending: false }).limit(1))
      if (!e) throw new Error('Start an estimate on this lead first; the square feet go into it.')
      await q(db('estimates').update(v).eq('id', e.id))
    }, 'Square feet put into the draft estimate')
    setBusy(false)
  }
  const onJob = data.job.sqft_living != null ? ['living', 'garage', 'porch', 'patio', 'other'].reduce((n, k) => n + Number(data.job[`sqft_${k}`] || 0), 0) : null
  const used = live.filter((i) => jobTotals[i.id]?.marks), unused = live.filter((i) => !jobTotals[i.id]?.marks)

  return (
    <div className="tw" onContextMenu={(e) => { if (draft) { e.preventDefault(); finishDraft() } }}>
      <header className="tw-bar">
        <div className="tw-left">
          <Link className="btn small ghost" to={back} aria-label={`Back to ${data.job.name}`}>{Icon.close}<span>Close</span></Link>
          <button className="btn small ghost" onClick={() => setLeftOpen((v) => !v)} aria-pressed={leftOpen}>Sheets</button>
          {sheet && <button className="tw-title" disabled={!can} onClick={() => setLabelEdit(true)} title="Rename this sheet"><b>{sheetName(sheet)}</b> <span>{sheet.title}</span></button>}
        </div>
        {can && <div className="tw-tools" role="toolbar" aria-label="Takeoff tools">
          {TOOLS.map(([k, l, key]) => <button key={k} className={`tw-tool ${tool === k ? 'on' : ''}`} onClick={() => pickTool(k)} title={`${l} (${key})`} aria-pressed={tool === k}>{TOOL_ICON[k]}<span>{l}</span></button>)}
          <span className="tw-sep" aria-hidden="true" />
          {INK_TOOLS.map(([k, l, key]) => <button key={k} className={`tw-tool ink ${tool === k ? 'on' : ''}`} onClick={() => pickTool(k)} title={`${l} (${key})`} aria-pressed={tool === k}>{TOOL_ICON[k]}<span>{l}</span></button>)}
          {['pen', 'highlight', 'note'].includes(tool) && <span className="tw-swatches" role="group" aria-label="Markup color">{INK_COLORS.map(([c, n]) => <button key={c} type="button" className={inkColor === c ? 'on' : ''} style={{ background: c }} aria-label={n} aria-pressed={inkColor === c} onClick={() => setInkColor(c)} />)}</span>}
        </div>}
        <div className="tw-right">
          {can && sheet && <ScaleButton sheet={sheet} paper={paper} onCalibrate={startCalibrate} onZone={() => { pickTool('zone'); toast('Drag a box around the detail') }} onPreset={(s) => saveSheet({ scale: s.scale, scale_label: s.label, scale_method: 'preset' }, `Scale set to ${s.label}`)} />}
          <div className="tw-zoom"><button className="icon-btn" onClick={() => zoomAt(zoom / 1.25)} aria-label="Zoom out">−</button><span className="small">{Math.round(zoom * 100)}%</span><button className="icon-btn" onClick={() => zoomAt(zoom * 1.25)} aria-label="Zoom in">+</button>
            <button className="btn small ghost" onClick={fit}>Fit</button></div>
          {can && <button className="btn small ghost" onClick={doUndo} title="Undo (Ctrl+Z)">{Icon.history}<span>Undo</span></button>}
          <button className="btn small ghost" onClick={() => setRightOpen((v) => !v)} aria-pressed={rightOpen}>Totals</button>
        </div>
      </header>

      <div className="tw-body">
        {leftOpen && (
          <aside className="tw-side tw-sheets" aria-label="Sheets">
            {data.files.length > 1 && <select className="input" value={file.id} onChange={(e) => setFile(data.files.find((f) => f.id === e.target.value))} aria-label="Plan set">{data.files.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>}
            {!doc && !docErr && <p className="small muted">Opening the plans…</p>}
            <ol>{fileSheets.map((s) => { const n = s.id ? marks.filter((m) => m.sheet_id === s.id && !isSuggested(m)).length : 0; return (
              <li key={s.page}><button className={`tw-sheet ${s.page === page ? 'on' : ''}`} onClick={() => { setPage(s.page); setZoom(0) }}>
                <Thumb doc={doc} k={`${file.path}:${s.page}`} page={s.page} />
                <span><b>{sheetName(s)}{s.rev_label && <i className="tw-rev">{s.rev_label}</i>}{s.superseded && <i className="tw-rev old">Replaced</i>}</b><span className="small">{s.title}</span><span className="small faint">{s.scale ? cleanLabel(s.scale_label) : 'No scale'}{n ? ` · ${n} marked` : ''}</span></span></button></li>) })}</ol>
            {can && sheet?.id && !sheet.superseded && <button className="btn small" onClick={() => setRevAsk(true)}>New revision of this sheet…</button>}
            {can && sheet?.prev_sheet_id && !sheet.superseded && <button className="btn small ghost" disabled={busy} onClick={undoRevision}>Take this revision back</button>}
          </aside>)}

        <div className="tw-stage">
          <main className={`tw-canvas tool-${find ? 'count' : tool}${can ? '' : ' view-only'}`} ref={wrap} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onClick={onClick} onDoubleClick={onDbl}>
            {docErr ? <div className="tw-msg">{docErr}</div> : !doc || !sheet || !zoom ? <div className="tw-msg">Opening the plans…</div> : (
              <div className="tw-page" style={{ width: W * zoom, height: H * zoom }}>
                <canvas ref={canvas} style={{ width: W * zoom, height: H * zoom }} />
                <svg viewBox={`0 0 ${W} ${H}`} width={W * zoom} height={H * zoom}>
                  {(sheet.zones || []).map((z, i) => <g key={`z${i}`} pointerEvents="none"><rect x={z.x} y={z.y} width={z.w} height={z.h} className="tw-zone" strokeWidth={sw} /><text x={z.x + 4 / zoom} y={z.y + 14 / zoom} fontSize={fs} className="tw-lbl" style={{ fill: '#7A5AF8' }}>{z.label}</text></g>)}
                  {zoneDraft && (() => { const z = boxOf(zoneDraft.from, zoneDraft.to); return <rect x={z.x} y={z.y} width={z.w} height={z.h} className="tw-zone" strokeWidth={sw} /> })()}
                  {find && <rect x={find.at[0] - find.box / 2} y={find.at[1] - find.box / 2} width={find.box} height={find.box} className="tw-find-box" strokeWidth={sw * 1.2} strokeDasharray={`${5 / zoom} ${3 / zoom}`} pointerEvents="none" />}
                  {sheetMarks.filter((m) => m.kind === 'area').map(drawMark)}{sheetMarks.filter((m) => m.kind !== 'area' && m.kind !== 'count').map(drawMark)}{sheetMarks.filter((m) => m.kind === 'count').map(drawMark)}
                  <g className={`tw-ink${tool === 'erase' && can ? ' erasing' : ''}`} pointerEvents={tool === 'erase' && can ? 'auto' : 'none'}>
                    {sheetInk.map((k) => { const gone = tool === 'erase' && can ? (e) => { e.stopPropagation(); eraseInk([k.id]) } : undefined, nf = Math.max(W, H) / 70
                      if (k.kind === 'note') { const [x, y] = k.points[0], w = Math.min(k.body.length, 44) * nf * 0.56 + nf; return <g key={k.id} onClick={gone}><title>{`${k.body} (${k.by || 'note'})`}</title><rect x={x} y={y - nf * 1.1} width={w} height={nf * 1.6} rx={nf * 0.25} fill="#FFFBEB" stroke={k.color} strokeWidth={nf * 0.08} /><text x={x + nf * 0.5} y={y} fontSize={nf} fill={k.color} fontWeight="600">{k.body.length > 44 ? `${k.body.slice(0, 43)}…` : k.body}</text></g> }
                      return <polyline key={k.id} onClick={gone} points={k.points.map((p) => p.join(',')).join(' ')} fill="none" stroke={k.color} strokeLinecap="round" strokeLinejoin="round" strokeWidth={Math.max(W, H) / (k.kind === 'highlight' ? 90 : 700)} strokeOpacity={k.kind === 'highlight' ? 0.35 : 1} /> })}
                    {liveInk && liveInk.length > 1 && <polyline points={liveInk.map((p) => p.join(',')).join(' ')} fill="none" stroke={inkColor} strokeLinecap="round" strokeLinejoin="round" strokeWidth={Math.max(W, H) / (tool === 'highlight' ? 90 : 700)} strokeOpacity={tool === 'highlight' ? 0.35 : 1} />}
                  </g>
                  {draft && draftPts.length > 0 && <g pointerEvents="none">
                    {draft.kind === 'area' && draftPts.length > 2 ? <polygon points={draftPts.map((p) => p.join(',')).join(' ')} fill={dc} fillOpacity=".15" stroke={dc} strokeWidth={sw} strokeDasharray={`${5 / zoom} ${3 / zoom}`} />
                      : <polyline points={draftPts.map((p) => p.join(',')).join(' ')} fill="none" stroke={dc} strokeWidth={sw * 1.4} strokeDasharray={`${5 / zoom} ${3 / zoom}`} />}
                    {draft.points.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r={4 / zoom} className="tw-handle" />)}</g>}
                </svg>
              </div>)}
          </main>
          {sheet && can && doc && !scaled && tool !== 'calibrate' && <div className="tw-banner">No scale on this sheet yet. Counts work now; for lengths and areas, pick the scale or <button className="link-btn" onClick={startCalibrate}>calibrate it</button>.</div>}
          {sheet && can && scaled && paper?.small && sheet.scale_method !== 'calibrated' && <div className="tw-banner warn">This page is {paper.name}, which is usually a reduced print. A written scale may measure wrong; <button className="link-btn" onClick={startCalibrate}>calibrate it</button> from a known dimension.</div>}
          {sheet?.superseded && <div className="tw-banner warn">This sheet was replaced by a newer revision. Its marks are kept for reference and don’t count in the totals.</div>}
          {!can && <div className="tw-banner">You can look at this takeoff. Measuring is for the office and whoever is assigned the pre-work walk.</div>}
          {find && <div className="tw-find" role="group" aria-label="Find all like this"><div><b>Find all like this</b> <span className="small">· {itemById[find.itemId]?.name}</span></div>
            <p className="small" style={{ margin: 0 }}>{find.busy ? 'Looking over the whole sheet…' : 'The dashed box should hold one whole symbol. Click a clean one on the plan to use it instead.'}</p>
            {!find.busy && <div className="tw-find-row"><span className="small">Box</span><button type="button" className="icon-btn" aria-label="Smaller box" disabled={find.box <= 8} onClick={() => setFind({ ...find, box: Math.max(8, find.box - 4) })}>−</button><span className="small tw-find-size">{find.box} pt</span><button type="button" className="icon-btn" aria-label="Bigger box" disabled={find.box >= 120} onClick={() => setFind({ ...find, box: Math.min(120, find.box + 4) })}>+</button></div>}
            <div className="tw-find-row"><button type="button" className="btn small primary" disabled={find.busy} onClick={runFind}>{find.busy ? 'Looking…' : 'Find'}</button><button type="button" className="btn small ghost" disabled={find.busy} onClick={() => setFind(null)}>Cancel</button><span className="small faint">The title block and symbol legends are skipped.</span></div></div>}
          {can && INK.includes(tool) && <div className="tw-hint">{INK_HINT[tool]} Markup doesn’t change any quantity.{sheetInk.length > 0 && tool === 'erase' && <> <button className="link-btn" onClick={async () => { if (await askConfirm({ title: 'Erase all markup on this sheet?', message: `${sheetInk.length} stroke${sheetInk.length === 1 ? '' : 's'} and notes. The measurements stay.`, confirmLabel: 'Erase it all', danger: true })) eraseInk(sheetInk.map((k) => k.id)) }}>Erase everything on this sheet</button></>}</div>}
          {can && tool !== 'select' && !INK.includes(tool) && !find && <div className="tw-hint">{tool === 'calibrate' ? 'Click two points a known distance apart (a dimension string or a door width).' : tool === 'zone' ? 'Drag a box around the detail drawn at a different scale.' : `${KINDS[tool].verb}.${tool !== 'count' ? ' Shift keeps lines straight; Backspace takes back a point.' : ''}`}
            {tool !== 'calibrate' && tool !== 'zone' && <> Measuring: <b>{itemFor(tool)?.name || 'no item yet'}</b></>}{draftNow() && <> · <b>{draftNow()}</b></>}
            {draft && (draft.kind === 'area' || draft.kind === 'perimeter') && draft.points.length >= minPts[draft.kind] && <> <button className="link-btn" onClick={() => finishDraft()}>Finish</button></>}</div>}
        </div>

        {rightOpen && (
          <aside className="tw-side tw-totals" aria-label="Totals">
            {selMark && <SelectedPanel m={selMark} sel={sel} can={can} item={itemById[selMark.item_id]} items={live} sheet={sheet} onChange={(p) => saveMark({ id: selMark.id, ...p })} onDelete={deleteSelected} onClose={() => setSel(null)}
              onFind={can && selMark.kind === 'count' && !isSuggested(selMark) ? () => startFind(selMark.item_id, sel.dot != null ? selMark.points[sel.dot] : selMark.points[selMark.points.length - 1]) : null} />}
            {suggestions.length > 0 && <Review suggestions={suggestions} itemById={itemById} sheets={sheets} current={reviewAt} can={can} onPick={(m) => { setReviewAt(m.id); const sh = sheets.find((x) => x.id === m.sheet_id); if (sh && sh.page !== page && sh.file_path === file.path) { setPage(sh.page); setZoom(0) } }} onDecide={decide} />}
            <div className="tw-tot-head"><b>Items</b><span className="small muted">this sheet · whole job</span></div>
            {!used.length && <p className="small muted">Pick an item below, then measure it on the plan. Each item has a name and color you reuse on every sheet and job.</p>}
            {prevSheet && revChanges.length > 0 && <div className="tw-revbox"><b>Changes from {prevSheet.rev_label || 'the earlier sheet'} to {sheet.rev_label || 'this revision'}</b>
              <ul>{revChanges.map(({ it, was, now }) => { const d = (now?.qty || 0) - (was?.qty || 0), u = (now || was).unit; return <li key={it.id}><span>{it.name}</span><span className={Math.abs(d) < 0.005 ? 'faint' : d > 0 ? 'good' : 'bad'}>{Math.abs(d) < 0.005 ? 'no change' : `${fmtQty(was?.qty || 0, u)} → ${fmtQty(now?.qty || 0, u)}`}</span></li> })}</ul></div>}
            <ItemList list={used} {...{ jobTotals, sheetTotals, active, tool, can, hidden, setHidden }} canItems={data.can_items} onUse={(it) => { setActive((a) => ({ ...a, [it.kind]: it.id })); if (can && tool !== it.kind) pickTool(it.kind) }} onEdit={setItemEdit} />
            {unused.length > 0 && <><div className="tw-tot-head" style={{ marginTop: 6 }}><b className="small">Not measured yet</b></div>
              <ItemList list={unused} {...{ jobTotals, sheetTotals, active, tool, can, hidden, setHidden }} canItems={data.can_items} onUse={(it) => { setActive((a) => ({ ...a, [it.kind]: it.id })); if (can && tool !== it.kind) pickTool(it.kind) }} onEdit={setItemEdit} /></>}
            {data.can_items && <button className="btn small" onClick={() => setItemEdit({ kind: TOOLS.some(([k]) => k === tool) && tool !== 'select' ? tool : 'count' })}>{Icon.plus}New item</button>}
            <div className="tw-selected" style={{ marginTop: 'auto' }}>
              <div className="row between"><b>Under roof</b><b>{roofTotal.toLocaleString()} sq ft</b></div>
              <div className="small muted">{roof.filter(([, v]) => v).map(([k, v]) => `${ROOF[k]}: ${v.toLocaleString()}`).join(' · ') || 'Trace the living area, garage, porches and patios to get the square feet under roof.'}</div>
              {onJob != null && <div className="small muted">On the job now: {onJob.toLocaleString()} sq ft</div>}
              {data.can_job && roofTotal > 0 && (data.job.sqft_locked ? <div className="small muted">The job’s square feet are locked because a work order was issued. To change them, use Revise square footage on the job.</div>
                : <button className="btn small primary" disabled={busy} onClick={applySqft}>Put these on the job</button>)}
              {data.lead && data.can_items && roofTotal > 0 && <button className="btn small primary" disabled={busy} onClick={toEstimate}>Put these in the draft estimate</button>}
            </div>
            <button className="btn small" disabled={!used.length} onClick={downloadCsv}>{Icon.download}Download the spreadsheet</button>
            <button className="btn small" disabled={(!used.length && !ink.length) || exporting} onClick={exportPdf}>{Icon.file}{exporting ? 'Drawing the plans…' : 'Marked-up plans (PDF)'}</button>
          </aside>)}
      </div>

      {noteAt && <NoteModal onClose={() => setNoteAt(null)} onSave={async (body) => { const at = noteAt; setNoteAt(null); await saveInk({ kind: 'note', color: inkColor, points: [at], body }) }} />}
      {calib && <CalibModal onClose={() => { setCalib(null); setTool('select') }} onSet={async (ft) => { const d = dist(calib[0], calib[1]); if (await saveSheet({ scale: ft / d, scale_label: `Calibrated (${fmtFeet(ft)})`, scale_method: 'calibrated' }, 'Scale calibrated for this sheet')) { setCalib(null); setTool('select') } }} />}
      {zoneAsk && sheet && <ZoneModal sheet={sheet} onClose={() => { setZoneAsk(null); setTool('select') }} onSave={async (sc) => { if (await saveSheet({ zones: [...(sheet.zones || []), { ...zoneAsk, scale: sc.scale, label: sc.label }] }, `Detail set to ${sc.label}`)) { setZoneAsk(null); setTool('select') } }}
        onRemove={(i) => saveSheet({ zones: (sheet.zones || []).filter((_, k) => k !== i) }, 'Detail removed')} />}
      {revAsk && sheet && <ReviseModal sheet={sheet} files={data.files} busy={busy} onClose={() => setRevAsk(false)} onSave={revise} />}
      {labelEdit && sheet && <LabelModal sheet={sheet} onClose={() => setLabelEdit(false)} onSave={async (v) => { if (await saveSheet(v, 'Sheet renamed')) setLabelEdit(false) }} />}
      {itemEdit && <ItemModal item={itemEdit} onClose={() => setItemEdit(null)} onSaved={(it) => { setItems((all) => (all.some((x) => x.id === it.id) ? all.map((x) => (x.id === it.id ? it : x)) : [...all, it])); setActive((a) => ({ ...a, [it.kind]: it.id })); setItemEdit(null) }} toast={toast} />}
    </div>
  )
}

function ItemList({ list, jobTotals, sheetTotals, active, tool, can, canItems, hidden, setHidden, onUse, onEdit }) {
  return (
    <ul className="tw-items">{list.map((it) => { const jt = jobTotals[it.id], st = sheetTotals[it.id]; return (
      <li key={it.id} className={active[it.kind] === it.id && tool === it.kind ? 'on' : ''}>
        <button className="tw-item" onClick={() => onUse(it)} title={can ? `Measure ${it.name}` : it.name}>
          <span className="dot" style={{ background: it.color }} />
          <span className="nm"><b>{it.name}</b><span className="small faint">{KINDS[it.kind].label}{describeFactors(it) ? ` · ${describeFactors(it)}` : ''}</span></span>
          {jt?.marks > 0 && <span className="q"><span className="small">{st?.marks ? fmtQty(st.result.qty, st.result.unit) : '—'}</span><b>{fmtQty(jt.result.qty, jt.result.unit)}</b></span>}
        </button>
        {canItems && <button className="icon-btn" aria-label={`Edit ${it.name}`} title="Name, color and factors" onClick={() => onEdit(it)}>{Icon.edit}</button>}
        {jt?.marks > 0 && <button className="icon-btn eye" aria-label={hidden[it.id] ? `Show ${it.name}` : `Hide ${it.name}`} onClick={() => setHidden((h) => ({ ...h, [it.id]: !h[it.id] }))}>{hidden[it.id] ? '○' : '●'}</button>}
        {jt?.unscaled > 0 && <span className="small bad tw-unscaled">{jt.unscaled} on sheets with no scale</span>}
        {jt?.result.warn && <span className="small bad tw-unscaled">Deductions are bigger than the area</span>}
      </li>) })}</ul>)
}

const thumbs = new Map()
function Thumb({ doc, k, page }) {
  const [src, setSrc] = useState(thumbs.get(k) || null); const ref = useRef(null)
  useEffect(() => {
    if (src || !doc || typeof IntersectionObserver === 'undefined') return undefined
    const io = new IntersectionObserver(async ([e]) => {
      if (!e.isIntersecting) return
      io.disconnect()
      try { const pg = await doc.getPage(page); const vp = pg.getViewport({ scale: 120 / pg.getViewport({ scale: 1 }).width }); const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height
        await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise; const url = c.toDataURL('image/jpeg', 0.7); thumbs.set(k, url); setSrc(url) } catch { /* leave it blank */ }
    })
    io.observe(ref.current); return () => io.disconnect()
  }, [doc, k])
  return <span className="tw-thumb" ref={ref}>{src ? <img src={src} alt="" /> : null}</span>
}

function ScaleButton({ sheet, paper, onPreset, onCalibrate, onZone }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="tw-scale">
      <button className={`btn small ${sheet.scale ? '' : 'primary'}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}>{sheet.scale ? `Scale: ${cleanLabel(sheet.scale_label)}` : 'Set the scale'}</button>
      {open && <div className="tw-pop" role="menu" onMouseLeave={() => setOpen(false)}>
        <button role="menuitem" onClick={() => { setOpen(false); onCalibrate() }}><b>Calibrate from two points</b><span className="small muted">Most accurate: click a known dimension</span></button>
        <button role="menuitem" onClick={() => { setOpen(false); onZone() }}><b>A detail at a different scale…</b><span className="small muted">Drag a box around it{(sheet.zones || []).length ? ` · ${sheet.zones.length} on this sheet` : ''}</span></button>
        {sheet.scale_method === 'sheet' && <p className="small muted" style={{ margin: '6px 10px' }}>This scale was read from the sheet. Check it against a dimension.</p>}
        {paper && <p className="small muted" style={{ margin: '6px 10px' }}>Page: {paper.name}{paper.small ? '. Probably a reduced print: calibrate.' : ''}</p>}
        {['Architectural', 'Engineering'].map((k) => <div key={k}><div className="tw-pop-h">{k}</div>
          {SCALES.filter((s) => s.kind === k).map((s) => <button key={s.label} role="menuitem" className={sheet.scale_label?.startsWith(s.label) ? 'on' : ''} onClick={() => { setOpen(false); onPreset(s) }}>{s.label}</button>)}</div>)}
      </div>}
    </div>)
}

function NoteModal({ onClose, onSave }) {
  const [v, setV] = useState('')
  return (
    <Modal title="Note on the sheet" onClose={onClose} footer={<button className="btn primary" disabled={!v.trim()} onClick={() => onSave(v.trim())}>Put it on the sheet</button>}>
      <Field label="Note"><input className="input" autoFocus value={v} maxLength={300} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) onSave(v.trim()) }} placeholder="Move the panel to this wall" /></Field>
    </Modal>
  )
}
function CalibModal({ onClose, onSet }) {
  const [val, setVal] = useState(''); const ft = parseFeet(val)
  return (
    <Modal title="How far apart are those two points?" onClose={onClose} footer={<button className="btn primary" disabled={!(ft > 0)} onClick={() => onSet(ft)}>Set the scale</button>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (ft > 0) onSet(ft) }}>
        <Field label="Real distance" hint={`e.g. 24' 6", 24-6 or 24.5`}><input className="input" value={val} onChange={(e) => setVal(e.target.value)} autoFocus placeholder={`24' 6"`} /></Field>
        {ft > 0 && <p className="small muted" style={{ margin: 0 }}>{fmtFeet(ft)}. Use the longest dimension you can for the best accuracy.</p>}
      </form>
    </Modal>)
}

function LabelModal({ sheet, onClose, onSave }) {
  const [f, setF] = useState({ sheet_no: sheet.sheet_no || '', title: sheet.title || '' })
  return (
    <Modal title="Name this sheet" onClose={onClose} footer={<button className="btn primary" onClick={() => onSave({ sheet_no: f.sheet_no.trim(), title: f.title.trim() })}>Save</button>}>
      <div className="form"><Field label="Sheet number"><input className="input" value={f.sheet_no} onChange={(e) => setF({ ...f, sheet_no: e.target.value })} placeholder="E1.1" autoFocus /></Field>
        <Field label="Title" span2><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="First floor electrical plan" /></Field></div>
    </Modal>)
}

function SelectedPanel({ m, sel, can, item, items, sheet, onChange, onDelete, onClose, onFind }) {
  const v = measure(m, sheet); const same = items.filter((i) => i.kind === m.kind || (['length', 'perimeter'].includes(i.kind) && ['length', 'perimeter'].includes(m.kind)))
  const dot = m.kind === 'count' && sel.dot != null
  return (
    <div className="tw-selected">
      <div className="row between"><b>{dot ? `${item?.name} #${sel.dot + 1}` : item?.name}</b><button className="icon-btn" aria-label="Close" onClick={onClose}>{Icon.close}</button></div>
      <div className="small">{m.kind === 'count' ? `${m.points.length} counted on this sheet` : !v ? 'Set this sheet’s scale to measure it' : m.kind === 'area' ? `${Math.round(Math.abs(v.sf)).toLocaleString()} SF · ${fmtFeet(v.lf)} around` : fmtFeet(v.lf)}</div>
      {can && <>
        <Field label="Item"><select className="input" value={m.item_id} onChange={(e) => onChange({ item_id: e.target.value })}>{same.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></Field>
        {m.kind === 'area' && <label className="check"><input type="checkbox" checked={m.deduct} onChange={(e) => onChange({ deduct: e.target.checked })} />Take this area out (a cut-out or opening)</label>}
        <Field label="Note"><input className="input" defaultValue={m.note} key={m.id} onBlur={(e) => e.target.value !== m.note && onChange({ note: e.target.value })} placeholder="First floor" /></Field>
        {onFind && <button className="btn small" onClick={onFind} title="Find the rest of this symbol on the sheet">{Icon.search}Find all like this</button>}
        <button className="btn small danger" onClick={onDelete}>{Icon.trash}{dot && m.points.length > 1 ? 'Remove this one' : 'Delete'}</button></>}
    </div>)
}

function ItemModal({ item, onClose, onSaved, toast }) {
  const isNew = !item.id
  const [f, setF] = useState({ name: item.name || '', kind: item.kind || 'count', color: item.color || COLORS[0], factors: { ...(item.factors || {}) }, roof_part: item.roof_part || '', material_phase: item.material_phase || '', active: item.active !== false })
  const [busy, setBusy] = useState(false)
  const setFac = (k, v) => setF((o) => ({ ...o, factors: { ...o.factors, [k]: v } }))
  const save = async () => {
    setBusy(true)
    try { const p = { ...f, id: item.id, roof_part: f.kind === 'area' ? f.roof_part : '' }; const nid = await rpc('takeoff_item_save', { p })
      const factors = Object.fromEntries(Object.entries(f.factors).filter(([k, v]) => (k === 'unit' ? v === 'SQ' && f.kind === 'area' && !(Number(f.factors.depth) > 0) : (FACTOR_FIELDS[f.kind] || []).some(([x]) => x === k) && Number(v) > 0)).map(([k, v]) => [k, k === 'unit' ? v : Number(v)]))
      onSaved({ ...item, ...f, id: nid, factors, roof_part: f.kind === 'area' ? f.roof_part || null : null, material_phase: f.material_phase || null, sort: item.sort ?? 9999 }); toast(isNew ? 'Item added' : 'Item saved') } catch (e) { toast(e.message, 'bad') }
    setBusy(false)
  }
  return (
    <Modal title={isNew ? 'New takeoff item' : `Edit ${item.name}`} onClose={onClose} dirty={f.name !== (item.name || '')} footer={<button className="btn primary" disabled={busy || !f.name.trim()} onClick={save}>{isNew ? 'Add item' : 'Save'}</button>}>
      <div className="form">
        <Field label="Name" span2><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Recessed cans" autoFocus /></Field>
        {isNew && <Field label="Measured as" span2><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value, factors: {} })}>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v.label} ({v.unit})</option>)}</select></Field>}
        {(FACTOR_FIELDS[f.kind] || []).map(([k, label, hint]) => <Field key={k} label={label} hint={hint}><input className="input num" inputMode="decimal" value={f.factors[k] ?? ''} onChange={(e) => setFac(k, e.target.value)} /></Field>)}
        {f.kind === 'area' && <Field label="Counts toward sq ft under roof as"><select className="input" value={f.roof_part} onChange={(e) => setF({ ...f, roof_part: e.target.value })}><option value="">Doesn’t count</option>{Object.entries(ROOF).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>}
        <Field label="On the material order sheet"><select className="input" value={f.material_phase} onChange={(e) => setF({ ...f, material_phase: e.target.value })}><option value="">Not on it</option><option value="rough">Rough-in materials</option><option value="trim">Trim-out materials</option></select></Field>
      </div>
      <div><div className="small" style={{ fontWeight: 600 }}>Color</div><div className="tw-colors">{COLORS.map((c) => <button key={c} type="button" className={f.color === c ? 'on' : ''} style={{ background: c }} aria-label={`Color ${c}`} onClick={() => setF({ ...f, color: c })} />)}</div></div>
      {!isNew && <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />In use (untick to retire it from the list; what was measured stays)</label>}
    </Modal>)
}

function ZoneModal({ sheet, onClose, onSave, onRemove }) {
  const [preset, setPreset] = useState(SCALES[6].label)
  return (
    <Modal title="Scale for this detail" onClose={onClose} footer={<button className="btn primary" onClick={() => onSave(SCALES.find((s) => s.label === preset))}>Use this scale</button>}>
      <p className="small muted" style={{ margin: 0 }}>Anything you start measuring inside the box uses this scale; the rest of the sheet keeps {cleanLabel(sheet.scale_label) || 'its own'}.</p>
      <Field label="Detail scale"><select className="input" value={preset} onChange={(e) => setPreset(e.target.value)}>{SCALES.map((s) => <option key={s.label}>{s.label}</option>)}</select></Field>
      {(sheet.zones || []).length > 0 && <div className="small">Details on this sheet: {sheet.zones.map((z, i) => <span key={i} className="tw-zchip">{z.label} <button className="link-btn" onClick={() => onRemove(i)}>remove</button></span>)}</div>}
    </Modal>)
}

// What "find all like this" found, waiting for a yes or no. Nothing here counts until it is accepted.
function Review({ suggestions, itemById, sheets, current, can, onPick, onDecide }) {
  const groups = []
  for (const m of suggestions) { let g = groups.find((x) => x.item?.id === m.item_id); if (!g) groups.push(g = { item: itemById[m.item_id], rows: [] }); g.rows.push(m) }
  const sName = (id) => { const s = sheets.find((x) => x.id === id); return s ? sheetName(s) : '' }
  return (
    <div className="tw-review compact">
      <div className="tw-tot-head"><b>Suggestions to review</b><span className="small muted">{suggestions.length} left</span></div>
      {groups.map((g) => (
        <div key={g.item?.id} className="tw-rev-group">
          <div className="tw-rev-h"><span className="dot" style={{ background: g.item?.color }} /><b>{g.item?.name}</b><span className="small faint">{g.rows.length}</span></div>
          {can && <div className="row" style={{ gap: 6 }}><button type="button" className="btn small" onClick={() => onDecide(g.rows.map((m) => m.id), true)}>Accept all {g.rows.length}</button><button type="button" className="btn small ghost" onClick={() => onDecide(g.rows.map((m) => m.id), false)}>Reject all</button></div>}
          <ul className="tw-rev-list">{g.rows.map((m, i) => (
            <li key={m.id} className={`tw-rev-row ${m.id === current ? 'on' : ''}`}>
              <button type="button" className="tw-rev-pick" onClick={() => onPick(m)} title="Show it on the plan"><span>#{i + 1} <span className="small faint">{sName(m.sheet_id)}</span></span><span className="small faint">{m.confidence != null ? `${Math.round(Number(m.confidence) * 100)}% sure` : 'suggested'}</span></button>
              {can && <button type="button" className="icon-btn tw-rev-ok" aria-label={`Accept suggestion ${i + 1}`} title="Accept (A)" onClick={() => onDecide([m.id], true)}>✓</button>}
              {can && <button type="button" className="icon-btn tw-rev-no" aria-label={`Reject suggestion ${i + 1}`} title="Reject (R)" onClick={() => onDecide([m.id], false)}>✕</button>}
            </li>))}</ul>
        </div>))}
      <p className="small faint" style={{ margin: '4px 2px' }}>Suggestions show dashed on the plan and don’t count in totals, exports or the material sheet until accepted. A accepts, R rejects.</p>
    </div>)
}

// A revised sheet from the designer: which plan and page it is. The scale, detail boxes and marks carry over.
function ReviseModal({ sheet, files, busy, onClose, onSave }) {
  const next = (() => { const m = /([A-Z])$/.exec(sheet.rev_label || ''); return m && m[1] !== 'Z' ? `Rev ${String.fromCharCode(m[1].charCodeAt(0) + 1)}` : 'Rev B' })()
  const other = files.find((f) => f.path !== sheet.file_path) || files[0]
  const [f, setF] = useState({ file_path: other.path, page: other.path === sheet.file_path ? sheet.page + 1 : sheet.page, rev_label: next })
  const [pages, setPages] = useState(null)   // how many pages the chosen plan has, so a page that isn't there can't be picked
  useEffect(() => {
    let live = true, task; setPages(null)
    fileUrl(f.file_path).then((url) => pdfjs().then((lib) => { task = lib.getDocument({ url, isEvalSupported: false }); return task.promise })).then((d) => { if (live) setPages(d.numPages); task?.destroy?.() }, () => live && setPages(0))
    return () => { live = false }
  }, [f.file_path])
  const same = f.file_path === sheet.file_path && Number(f.page) === sheet.page, ok = Number.isInteger(Number(f.page)) && Number(f.page) >= 1 && !same && pages > 0 && Number(f.page) <= pages
  return (
    <Modal title={`New revision of ${sheetName(sheet)}`} onClose={onClose} footer={<button className="btn primary" disabled={busy || !ok} onClick={() => onSave({ ...f, page: Number(f.page) })}>Carry the takeoff over</button>}>
      <p style={{ margin: 0 }}>Pick the revised page. This sheet’s scale, detail boxes and every mark are copied onto it, so you only re-measure what changed. This sheet stays for reference and stops counting.</p>
      <Field label="Revised plan"><select className="input" value={f.file_path} onChange={(e) => setF({ ...f, file_path: e.target.value })}>{files.map((x) => <option key={x.id} value={x.path}>{x.name}</option>)}</select></Field>
      <div className="form"><Field label="Page in that plan" hint={pages == null ? 'opening the plan…' : pages ? `it has ${pages} page${pages === 1 ? '' : 's'}` : 'this plan couldn’t be opened'}><input className="input" inputMode="numeric" value={f.page} onChange={(e) => setF({ ...f, page: e.target.value })} /></Field>
        <Field label="Call it"><input className="input" value={f.rev_label} onChange={(e) => setF({ ...f, rev_label: e.target.value })} placeholder="Rev B" /></Field></div>
      {same && <p className="small bad" style={{ margin: 0 }}>That is this same page. Upload the revised plan to the job’s plans first, then pick it here.</p>}
      <p className="small muted" style={{ margin: 0 }}>The revised page should be the same sheet size as this one, so the marks land in the same place. If the drawing moved on the page, move the marks after.</p>
    </Modal>
  )
}
