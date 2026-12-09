// The selection studio. The customer's page (a private link, no login): the options the contractor offered for
// their house, a quantity and a room for each, a running total, and a button that turns the picks into a change
// order to review and sign. JobSelections is the office's side on the job's Change orders tab.
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase, configured } from '../lib/supabase'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { CopyLink, Field, Icon, Modal, askConfirm, useToast } from '../components/ui'
import { fmtDate, money2 } from '../lib/format'

const n = (v) => Number(v) || 0

export function Select() {
  const { token } = useParams(), nav = useNavigate(); const [d, setD] = useState(null), [err, setErr] = useState(null), [pick, setPick] = useState({}), [name, setName] = useState(''), [busy, setBusy] = useState(false), [msg, setMsg] = useState('')
  useEffect(() => { (async () => {
    if (!configured) { setErr('This site isn’t connected yet.'); return }
    const { data, error } = await supabase.rpc('selection_get', { p_token: token }); if (error) setErr(error.message); else { setD(data); setPick(Object.fromEntries((data.options || []).map((o) => [o.id, { qty: n(o.qty), room: o.room || '' }]))) }
  })() }, [token])
  if (err) return <div className="auth"><div className="card"><h2>Something went wrong</h2><p className="muted">{err}</p></div></div>
  if (!d) return <div className="auth"><p className="muted">Loading…</p></div>
  if (d.state === 'missing') return <div className="auth"><div className="card"><h2>This link isn’t valid</h2><p className="muted">Ask your electrical contractor to send a new one.</p></div></div>
  const co = d.company || {}, open = d.state === 'open', cats = [...new Set(d.options.map((o) => o.category || 'Options'))]
  const total = d.options.reduce((t, o) => t + Math.round(n(pick[o.id]?.qty) * n(o.price) * 100) / 100, 0), count = d.options.filter((o) => n(pick[o.id]?.qty) > 0).length
  const set = (id, k, v) => setPick((p) => ({ ...p, [id]: { ...p[id], [k]: v } }))
  const step = (o, by) => set(o.id, 'qty', Math.max(0, Math.min(500, n(pick[o.id]?.qty) + by)))
  const send = async () => {
    setBusy(true); setMsg('')
    const { data, error } = await supabase.rpc('selection_submit', { p_token: token, p_picks: d.options.map((o) => ({ id: o.id, qty: n(pick[o.id]?.qty), room: pick[o.id]?.room || '' })), p_name: name })
    setBusy(false); if (error) { setMsg(error.message); return }
    nav(`/sign/${data.sign}`)
  }
  return (
    <div style={{ padding: '24px 14px 120px' }}>
      <div className="doc stack">
        <div className="row between"><div><strong style={{ fontSize: 18 }}>{co.name}</strong><div className="small muted">{[co.phone, co.email].filter(Boolean).join(' · ')}</div></div><div className="small muted">For {d.customer}</div></div>
        <div><h1>{d.title}</h1><div className="muted">{[d.job, d.address].filter(Boolean).join(' · ')}</div></div>
        {d.intro && <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{d.intro}</p>}
        {!open && <div className="callout" role="status">{d.state === 'converted' ? <>These selections were sent in by <b>{d.submitted_name}</b> on {fmtDate(d.submitted_at)}: {money2(d.total)}. {d.sign ? <a href={`/sign/${d.sign}`}>Review and sign the change order</a> : 'The change order has been signed or is with the office.'}</> : 'These selections are closed. Call the office to make changes.'}</div>}
        {cats.map((cat) => <section key={cat} className="stack gap-s"><h2 style={{ margin: 0 }}>{cat}</h2>{d.options.filter((o) => (o.category || 'Options') === cat).map((o) => { const qv = n(pick[o.id]?.qty); return (
          <div key={o.id} className={`card opt ${qv > 0 ? 'on' : ''}`} style={{ boxShadow: 'none' }}>
            <div className="row between" style={{ gap: 10, alignItems: 'start' }}><div><b>{o.name}</b>{o.blurb && <div className="small muted">{o.blurb}</div>}<div className="small">{money2(o.price)} {o.unit === 'ea' ? 'each' : `per ${o.unit}`}</div></div>
              {open ? <div className="row stepper" style={{ gap: 6 }}><button type="button" className="btn" aria-label={`One fewer ${o.name}`} disabled={qv <= 0} onClick={() => step(o, -1)}>−</button><input className="input num" style={{ width: 64 }} inputMode="decimal" aria-label={`How many: ${o.name}`} value={qv || ''} placeholder="0" onChange={(e) => set(o.id, 'qty', Math.max(0, Math.min(500, n(e.target.value))))} /><button type="button" className="btn" aria-label={`One more ${o.name}`} onClick={() => step(o, 1)}>+</button></div>
                : <b>{qv > 0 ? `× ${qv}` : '—'}</b>}</div>
            {qv > 0 && <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}>{open ? <input className="input" style={{ maxWidth: 320 }} aria-label={`Where: ${o.name}`} placeholder="Where? (room or spot)" value={pick[o.id]?.room || ''} onChange={(e) => set(o.id, 'room', e.target.value)} maxLength={120} /> : <span className="small muted">{pick[o.id]?.room}</span>}<b>{money2(qv * n(o.price))}</b></div>}
          </div>) })}</section>)}
        {open && <div className="card stack gap-s" style={{ boxShadow: 'none' }}>
          <div className="row between"><strong>{count ? `${count} chosen` : 'Nothing chosen yet'}</strong><strong style={{ fontSize: 20 }}>{money2(total)}</strong></div>
          <Field label="Your full name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></Field>
          {msg && <p className="bad" style={{ margin: 0 }}>{msg}</p>}
          <button className="btn primary big" disabled={busy || !count || name.trim().length < 2} onClick={send}>Continue to review and sign</button>
          <p className="small muted" style={{ margin: 0 }}>Next you see these as a change order to your contract. Nothing is added until you sign it there.</p></div>}
      </div>
    </div>
  )
}

const ST = { open: ['Waiting on the customer', 'info'], converted: ['Sent in', 'good'], closed: ['Closed', 'muted'] }
export function JobSelections({ j, can, onChange }) {
  const toast = useToast(); const [tick, setTick] = useState(0), [start, setStart] = useState(false), [link, setLink] = useState(null)
  const { data } = useLoad(() => rpc('selection_list', { p_job: j.id }), [j.id, tick])
  const again = () => { setTick((t) => t + 1); onChange?.() }
  const url = (t) => `${window.location.origin}/select/${t}`
  const close = async (s) => { if (await askConfirm({ title: 'Close these selections?', message: 'The customer’s link stops taking picks.', confirmLabel: 'Close them' })) act(toast, () => rpc('selection_close', { p_id: s.id }), 'Closed').then((ok) => ok && again()) }
  if (!data) return null
  return (
    <div className="card stack gap-s">
      <div className="card-head"><h2>Selection studio</h2>{can && !['closed', 'canceled'].includes(j.status) && <button className="btn" onClick={() => setStart(true)}>{Icon.plus}Offer options to the customer</button>}</div>
      <p className="muted small" style={{ margin: 0 }}>Send the customer a page of options and upgrades from your price book. What they pick becomes a change order for them to sign.</p>
      {data.map((s) => { const [l, t] = ST[s.status]; const chosen = s.options.filter((o) => n(o.qty) > 0); return (
        <div key={s.id} className="stack gap-s" style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
          <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><span><b>{s.title}</b> <span className="small muted">· {s.options.length} option{s.options.length === 1 ? '' : 's'} · made {fmtDate(s.created_at)}{s.status === 'open' ? (s.viewed_at ? ` · opened ${fmtDate(s.viewed_at)}` : ' · not opened yet') : ''}</span></span><span className={`delta ${t}`}>{l}</span></div>
          {s.status === 'converted' && <div className="small">{s.submitted_name} chose {chosen.map((o) => `${n(o.qty)} × ${o.name}`).join(', ')}: <b>{money2(s.total)}</b>. Change order {s.change_order?.number} is {s.change_order?.status === 'sent' ? 'waiting for their signature' : s.change_order?.status || 'gone'}.</div>}
          {s.status === 'open' && can && <div className="row" style={{ gap: 6 }}><button className="btn small" onClick={() => setLink(s.token)}>Get the link</button><button className="btn small ghost" onClick={() => close(s)}>Close</button></div>}
          {link === s.token && <CopyLink link={url(s.token)} label="Selection link" />}
        </div>) })}
      {start && <StartSelection j={j} onClose={() => setStart(false)} onDone={(s) => { setStart(false); setLink(s.token); again() }} />}
    </div>
  )
}

function StartSelection({ j, onClose, onDone }) {
  const toast = useToast(); const [title, setTitle] = useState('Options and upgrades'), [intro, setIntro] = useState(''), [busy, setBusy] = useState(false), [on, setOn] = useState(null)
  const { data } = useLoad(() => q(db('price_items').select('id, name, category, price, unit, selectable').eq('active', true).order('category').order('name')), [])
  const picked = on || new Set((data || []).filter((i) => i.selectable).map((i) => i.id))
  const flip = (id) => { const s = new Set(picked); if (s.has(id)) s.delete(id); else s.add(id); setOn(s) }
  const go = async () => { setBusy(true); await act(toast, async () => onDone(await rpc('selection_start', { p_job: j.id, p_title: title, p_intro: intro, p_items: [...picked] })), 'Ready to send'); setBusy(false) }
  return (
    <Modal title={`Offer options: ${j.name}`} onClose={onClose} footer={<button className="btn primary" disabled={busy || !picked.size} onClick={go}>Make the customer’s page</button>}>
      <Field label="Heading the customer sees"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <Field label="A note to them" hint="optional"><textarea className="input" rows={2} value={intro} onChange={(e) => setIntro(e.target.value)} placeholder="Pick anything you’d like added before we trim out. Prices are installed." /></Field>
      <div><div className="small muted" style={{ marginBottom: 6 }}>What to offer ({picked.size} chosen). Items marked “Offer in the selection studio” in the price book start ticked.</div>
        {!data ? <p className="muted">Loading…</p> : !data.length ? <p className="muted">The price book is empty. Add items under Service calls, Price book.</p> : <div className="stack" style={{ gap: 4, maxHeight: 280, overflow: 'auto' }}>{data.map((i) => <label key={i.id} className="check"><input type="checkbox" checked={picked.has(i.id)} onChange={() => flip(i.id)} /><span>{i.name} <span className="small muted">{i.category ? `· ${i.category} ` : ''}· {money2(i.price)}</span></span></label>)}</div>}</div>
    </Modal>
  )
}
