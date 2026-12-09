// What a customer sees from a proposal or change order link: the document as it was sent, and a place to sign.
// A completion report link (a closed-out change order, every item before and after) is the same page with nothing to sign.
// No account; the link's token is the only key, and the two database functions used here are the only ones a
// visitor can call.
import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { supabase, configured } from '../lib/supabase'
import { Field, useToast } from '../components/ui'
import { fmtDate, fmtDateTime, money2 } from '../lib/format'
import { PHASES } from '../lib/constants'
import { ContractBody } from './JobWork'

export function SignaturePad({ onChange }) {
  const ref = useRef(null); const drawing = useRef(false); const used = useRef(false)
  useEffect(() => {
    const c = ref.current; const r = c.getBoundingClientRect(); const d = window.devicePixelRatio || 1
    c.width = r.width * d; c.height = r.height * d
    const ctx = c.getContext('2d'); ctx.scale(d, d); ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#121C33'
  }, [])
  const pos = (e) => { const r = ref.current.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
  const down = (e) => { e.preventDefault(); drawing.current = true; ref.current.setPointerCapture(e.pointerId); const ctx = ref.current.getContext('2d'); const [x, y] = pos(e); ctx.beginPath(); ctx.moveTo(x, y) }
  const move = (e) => { if (!drawing.current) return; const ctx = ref.current.getContext('2d'); const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); used.current = true }
  const up = () => { if (!drawing.current) return; drawing.current = false; onChange(used.current ? ref.current.toDataURL('image/png') : null) }
  const clear = () => { const c = ref.current; c.getContext('2d').clearRect(0, 0, c.width, c.height); used.current = false; onChange(null) }
  return (
    <div>
      <canvas ref={ref} className="sign-pad" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} aria-label="Draw your signature here" />
      <button type="button" className="link-btn small" onClick={clear}>Clear</button>
    </div>
  )
}

export function Sign() {
  const { token } = useParams(); const toast = useToast()
  const [d, setD] = useState(null); const [err, setErr] = useState(''); const [name, setName] = useState(''); const [title, setTitle] = useState(''); const [sig, setSig] = useState(null); const [busy, setBusy] = useState(false); const [agree, setAgree] = useState(false)
  const load = async () => {
    if (!configured) { setErr('This site isn’t connected yet.'); return }
    const { data, error } = await supabase.rpc('sign_get', { p_token: token })
    if (error) setErr(error.message); else setD(data)
  }
  useEffect(() => { load() }, [token]) // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (decision) => {
    if (name.trim().length < 2) { toast('Type your full name.', 'bad'); return }
    if (decision === 'accepted' && !sig) { toast('Draw your signature to accept.', 'bad'); return }
    setBusy(true)
    const { error } = await supabase.rpc('sign_submit', { p_token: token, p_decision: decision, p_name: name, p_title: title, p_signature: decision === 'accepted' ? sig : null, p_consent: decision === 'accepted' ? agree : null })
    setBusy(false)
    if (error) toast(error.message, 'bad'); else load()
  }
  if (err) return <div className="auth"><div className="card"><h2>Something went wrong</h2><p className="muted">{err}</p></div></div>
  if (!d) return <div className="auth"><p className="muted">Loading…</p></div>
  if (d.state === 'missing') return <div className="auth"><div className="card"><h2>This link isn’t valid</h2><p className="muted">Ask the contractor to send it again.</p></div></div>
  const s = d.snapshot; const co = s.company || {}
  return (
    <div style={{ padding: '24px 14px 60px' }}>
      <div className="doc stack">
        <div className="row between"><div><strong style={{ fontSize: 18 }}>{co.name}</strong><div className="small muted">{[co.address, co.phone, co.email].filter(Boolean).join(' · ')}{co.license_no && <> · License {co.license_no}</>}</div></div>
          <button className="btn small no-print" onClick={() => window.print()}>Print</button></div>
        {d.kind === 'proposal' ? <>
          <div><h1>Proposal: {s.title}</h1><div className="muted">{[s.address, s.city].filter(Boolean).join(', ')}{s.plan_name && ` · Plan: ${s.plan_name}`}{s.customer?.name && ` · For ${s.customer.name}`}</div></div>
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Scope of work</th><th>Phase</th><th className="num">Qty</th></tr></thead>
            <tbody>{(s.lines || []).filter((l) => l.kind !== 'alternate' || l.included).map((l, i) => <tr key={i}><td>{l.description}{l.kind === 'allowance' && <span className="muted small"> (allowance)</span>}</td><td>{PHASES[l.phase]}</td><td className="num">{Number(l.qty).toLocaleString()} {l.unit}</td></tr>)}</tbody></table></div>
          {(s.lines || []).some((l) => l.kind === 'alternate' && !l.included) && <div><h3>Alternates not included in the price</h3><ul>{s.lines.filter((l) => l.kind === 'alternate' && !l.included).map((l, i) => <li key={i}>{l.description}</li>)}</ul></div>}
          <div className="row between" style={{ borderTop: '2px solid var(--ink)', paddingTop: 10 }}><strong style={{ fontSize: 18 }}>Price</strong><strong style={{ fontSize: 22 }}>{money2(s.total)}</strong></div>
          {Number(s.sqft_under_roof) > 0 && <div className="small muted">{Number(s.sqft_under_roof).toLocaleString()} square feet under roof.</div>}
          {s.inclusions && <div><h3>Included</h3><div className="pre">{s.inclusions}</div></div>}
          {s.exclusions && <div><h3>Not included</h3><div className="pre">{s.exclusions}</div></div>}
          {s.terms && <div><h3>Terms</h3><div className="pre">{s.terms}</div></div>}
        </> : d.kind === 'contract' ? <>
          <div><h1>{s.title}</h1><div className="muted">{[s.customer, s.job, s.address].filter(Boolean).join(' · ')}</div></div>
          <ContractBody body={s.body} />
          <div className="small muted">Sent by {s.sent_by} for {co.name} on {fmtDate(s.sent_at)}.</div>
        </> : d.kind === 'co_report' ? <>
          <div><div className="eyebrow">Completion report</div><h1>{s.title}</h1><div className="muted">{s.job}{s.address && ` · ${s.address}`}</div></div>
          <div className="callout good">Completed {fmtDate(s.completed_at)} by {s.completed_by}.{s.approved_by && <> Approved by {s.approved_by}{s.approved_at && ` on ${fmtDate(s.approved_at)}`}.</>}</div>
          {s.description && <div className="pre">{s.description}</div>}
          <div className="report">{(s.lines || []).map((l, i) => <div className="rline" key={i}>
            <div className="row between"><b>{i + 1}. {l.description}{Number(l.qty) > 1 ? ` × ${Number(l.qty)}` : ''}</b><span className="amt">{money2(l.amount)}</span></div>
            {(l.location || l.note) && <div className="small muted">{[l.location, l.note].filter(Boolean).join(' · ')}</div>}
            <div className="ba">
              <figure>{l.before ? <img src={l.before} alt="Before" /> : <span className="ph">No photo was taken</span>}<figcaption>Before</figcaption></figure>
              <figure>{l.after ? <img src={l.after} alt="Finished" /> : <span className="ph">No photo</span>}<figcaption>Finished{l.done_at && ` · ${fmtDate(l.done_at)}${l.done_by ? `, ${l.done_by}` : ''}`}</figcaption></figure>
            </div>
            {l.done_note && <div className="small">{l.done_note}</div>}</div>)}</div>
          <div className="row between" style={{ borderTop: '2px solid var(--ink)', paddingTop: 10 }}><strong style={{ fontSize: 18 }}>Change order total</strong><strong style={{ fontSize: 22 }}>{money2(s.amount)}</strong></div>
        </> : <>
          <div><h1>{s.title}</h1><div className="muted">{s.job}{s.address && ` · ${s.address}`}</div></div>
          {s.description && <div className="pre">{s.description}</div>}
          {s.lines?.length > 0 && <div className="colines">{s.lines.map((l, i) => <div className="coline" key={i}>{l.photo ? <img src={l.photo} alt="" /> : <span className="ph" />}
            <div><b>{i + 1}. {l.description}{Number(l.qty) > 1 ? ` × ${Number(l.qty)}` : ''}</b>{l.location && <div className="small">{l.location}</div>}{l.note && <div className="small muted">{l.note}</div>}
              {Number(l.qty) > 1 && <div className="small muted">{money2(l.unit_price)} each</div>}</div>
            <div className="amt">{money2(l.amount)}</div></div>)}</div>}
          <div className="row between" style={{ borderTop: '2px solid var(--ink)', paddingTop: 10 }}><strong style={{ fontSize: 18 }}>{Number(s.amount) < 0 ? 'Credit' : 'Added to the contract'}</strong><strong style={{ fontSize: 22 }}>{money2(s.amount)}</strong></div>
          <div className="small muted">Contract before this change: {money2(s.contract_amount)}. After: {money2(Number(s.contract_amount) + Number(s.amount))}.</div>
        </>}
        {d.kind === 'co_report' ? (d.state !== 'open' && <div className="callout warn">{d.state === 'expired' ? 'This link has expired. Ask the contractor for a new one.' : 'This report was replaced or reopened. Ask the contractor for the current link.'}</div>) : d.state === 'open' ? (
          <div className="card stack no-print">
            <h2>Sign</h2>
            <div className="form"><Field label="Your full name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></Field><Field label="Title" hint="optional"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></Field></div>
            <Field label="Signature"><SignaturePad onChange={setSig} /></Field>
            {d.kind === 'contract' && ((d.cosigners || []).length > 0 || d.waiting > 0) && <p className="small" style={{ margin: 0 }}>{d.label ? `You are signing as: ${d.label}. ` : ''}{(d.cosigners || []).length > 0 ? `Already signed: ${d.cosigners.map((c) => c.name).join(', ')}. ` : ''}{d.waiting > 0 ? `${d.waiting === 1 ? 'One other person signs' : `${d.waiting} other people sign`} this contract too.` : ''}</p>}
            <p className="small muted" style={{ margin: 0 }}>By accepting, you agree to this {d.kind === 'proposal' ? 'proposal' : d.kind === 'contract' ? 'contract' : 'change order'} and that your typed name and drawn signature are your electronic signature.</p>
            <label className="check consent"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><span>I agree to sign this document electronically and to receive my copy electronically. I can ask {d.snapshot?.company?.name || 'the contractor'} for a paper copy instead.</span></label>
            <div className="row"><button className="btn good" disabled={busy || !agree} onClick={() => submit('accepted')}>Accept and sign</button><button className="btn ghost" disabled={busy} onClick={() => submit('declined')}>Decline</button></div>
          </div>
        ) : <div className={`callout ${d.state === 'accepted' ? 'good' : d.state === 'declined' ? 'bad' : 'warn'}`}>
          {d.state === 'accepted' && <>Accepted and signed by <strong>{d.signer_name}</strong> on {fmtDateTime(d.signed_at)}.
            {d.signature && <div className="sigblock"><img src={d.signature} alt={`Signature of ${d.signer_name}`} /><div><strong>{d.signer_name}</strong>{d.signer_title && <span>, {d.signer_title}</span>}</div><div className="small muted">Signed electronically {fmtDateTime(d.signed_at)}</div></div>}
            {(d.cosigners || []).map((c, i) => c.signature && <div className="sigblock" key={i}><img src={c.signature} alt={`Signature of ${c.name}`} /><div><strong>{c.name}</strong>{c.title && <span>, {c.title}</span>}</div><div className="small muted">Signed electronically {fmtDateTime(c.at)}</div></div>)}
            {d.waiting > 0 && <p className="small muted" style={{ margin: '6px 0 0' }}>{d.waiting === 1 ? 'One other signer still has' : `${d.waiting} other signers still have`} to sign before this contract is complete.</p>}
            {d.kind === 'contract' && (d.countersign ? <div className="sigblock"><img src={d.countersign.signature} alt={`Signature of ${d.countersign.name}`} /><div><strong>{d.countersign.name}</strong>{d.countersign.title && <span>, {d.countersign.title}</span>}<span> for {d.snapshot?.company?.name}</span></div><div className="small muted">Countersigned electronically {fmtDateTime(d.countersign.at)}. This contract is fully signed.</div></div> : <div className="small muted" style={{ marginTop: 8 }}>Waiting for {d.snapshot?.company?.name || 'the contractor'} to countersign. This page will show both signatures once they have.</div>)}</>}
          {d.state === 'accepted' && <div className="no-print" style={{ marginTop: 10 }}><button className="btn small" disabled={busy} onClick={async () => { setBusy(true); try { const { signedPdf } = await import('../lib/signedPdf'); await signedPdf(d) } catch (e) { setErr(`The PDF couldn’t be made: ${e.message}`) } setBusy(false) }}>{busy ? 'Making the PDF…' : 'Download the signed PDF'}</button><span className="small muted"> The document, the signature{d.countersign ? 's' : ''} and a certificate page.</span></div>}
          {d.state === 'declined' && <>Declined by <strong>{d.signer_name}</strong> on {fmtDateTime(d.signed_at)}.</>}
          {d.state === 'expired' && 'This link has expired. Ask the contractor for a new one.'}
          {d.state === 'revoked' && 'This version was replaced. Ask the contractor for the current link.'}
        </div>}
      </div>
    </div>
  )
}
