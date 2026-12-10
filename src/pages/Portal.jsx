// The builder's page, opened from a private link with no login: each of their houses, where it stands, what is on
// the calendar, inspections, permits, change orders and invoices. PortalLink is the office's side: make the link,
// copy or email it, see whether it has been opened, turn it off.
import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase, configured } from '../lib/supabase'
import { rpc, useLoad, act } from '../lib/db'
import { Loading } from '../components/forms'
import { CopyLink, Field, Modal, askConfirm, useToast } from '../components/ui'
import { fmtDate, fmtDateTime, money2 } from '../lib/format'

const STAGE = { pre_construction: 'Getting ready', rough_in: 'Rough-in', trim: 'Trim-out', final: 'Final', closed: 'Complete' }
const STEPS = ['pre_construction', 'rough_in', 'trim', 'final', 'closed']
const PHASE = { rough: 'Rough-in', trim: 'Trim-out' }
const INSP = { underground: 'Underground', rough: 'Rough-in', service: 'Service', trim: 'Trim', final: 'Final', other: 'Other' }
const n = (v) => Number(v) || 0

export function Portal() {
  const { token } = useParams(); const [d, setD] = useState(null), [err, setErr] = useState(null)
  useEffect(() => { (async () => {
    if (!configured) { setErr('This site isn’t connected yet.'); return }
    const { data, error } = await supabase.rpc('portal_get', { p_token: token }); if (error) setErr(error.message); else setD(data)
  })() }, [token])
  if (err) return <div className="auth"><div className="card"><h2>Something went wrong</h2><p className="muted">{err}</p></div></div>
  if (!d) return <div className="auth"><p className="muted">Loading…</p></div>
  if (d.state !== 'open') return <div className="auth"><div className="card"><h2>This link isn’t valid</h2><p className="muted">Ask your electrical contractor to send a new one.</p></div></div>
  const co = d.company || {}, waiting = d.jobs.flatMap((j) => j.change_orders.filter((o) => o.status === 'sent' && o.sign)), owed = d.jobs.flatMap((j) => j.invoices.filter((i) => i.status === 'sent'))
  return (
    <div style={{ padding: '24px 14px 60px' }}>
      <div className="doc stack">
        <div className="row between"><div><strong style={{ fontSize: 18 }}>{co.name}</strong><div className="small muted">{[co.phone, co.email].filter(Boolean).join(' · ')}</div></div><div className="small muted">Prepared for {d.customer}</div></div>
        <div><h1>Your projects</h1><div className="muted">{d.jobs.length} house{d.jobs.length === 1 ? '' : 's'}{waiting.length ? ` · ${waiting.length} change order${waiting.length === 1 ? '' : 's'} waiting on you` : ''}{owed.length ? ` · ${money2(owed.reduce((t, i) => t + n(i.total), 0))} in open invoices` : ''}</div></div>
        {!d.jobs.length && <p className="muted">Nothing is under way right now.</p>}
        {d.jobs.map((j) => { const at = STEPS.indexOf(j.status); return (
          <section key={j.number} className="card stack gap-s" style={{ boxShadow: 'none' }}>
            <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}><div><h2 style={{ margin: 0 }}>{j.name}</h2><div className="small muted">{[j.address, j.city].filter(Boolean).join(', ')}{j.subdivision ? ` · ${j.subdivision}` : ''}{j.lot ? ` · Lot ${j.lot}` : ''} · Job {j.number}</div></div>
              <span className={`delta ${j.status === 'closed' ? 'good' : 'info'}`}>{STAGE[j.status] || j.status}</span></div>
            <div className="life portal-life" role="list" aria-label="Where this house stands">{STEPS.map((k, i) => { const st = i < at || j.status === 'closed' ? 'done' : i === at ? 'now' : ''; return <div key={k} role="listitem" className={`life-step ${st}`}><i aria-hidden="true">{st === 'done' ? '✓' : ''}</i><b>{STAGE[k]}</b></div> })}</div>
            {j.work.length > 0 && <div><h3>On the calendar</h3><ul className="plain">{j.work.map((w, i) => <li key={i}><b>{PHASE[w.phase]}</b>: {w.state === 'done' ? `done${w.done_on ? ` ${fmtDate(w.done_on)}` : ''}` : w.start ? `${fmtDate(w.start)}${w.end && w.end !== w.start ? ` to ${fmtDate(w.end)}` : ''}${w.state === 'under way' ? ', under way' : ''}` : 'not scheduled yet'}</li>)}</ul></div>}
            {j.inspections.length > 0 && <div><h3>City inspections</h3><ul className="plain">{j.inspections.map((x, i) => <li key={i}><b>{INSP[x.kind] || x.kind}</b>: {x.result === 'passed' ? `passed${x.result_on ? ` ${fmtDate(x.result_on)}` : ''}` : x.result === 'failed' ? `did not pass${x.result_on ? ` ${fmtDate(x.result_on)}` : ''}; a re-inspection will be scheduled` : x.scheduled_for ? `scheduled for ${fmtDate(x.scheduled_for)}` : 'not scheduled yet'}</li>)}</ul></div>}
            {j.permits.length > 0 && <div><h3>Permits</h3><ul className="plain">{j.permits.map((p, i) => <li key={i}><b>{p.kind}</b>{p.number ? ` ${p.number}` : ''}{p.authority ? `, ${p.authority}` : ''}: {p.status}{p.issued_on ? ` ${fmtDate(p.issued_on)}` : ''}</li>)}</ul></div>}
            {j.change_orders.length > 0 && <div><h3>Change orders</h3><div className="tbl-wrap"><table className="tbl compact"><tbody>{j.change_orders.map((o) => (
              <tr key={o.number}><td>#{o.number} {o.title}</td><td className="num">{money2(o.amount)}</td><td>{o.status === 'approved' ? `Approved${o.approved_at ? ` ${fmtDate(o.approved_at)}` : ''}` : o.status === 'declined' ? 'Declined' : o.sign ? <Link className="btn small primary" to={`/sign/${o.sign}`}>Review and sign</Link> : 'Waiting on you'}</td></tr>))}</tbody></table></div></div>}
            {j.invoices.length > 0 && <div><h3>Invoices</h3><div className="tbl-wrap"><table className="tbl compact"><tbody>{j.invoices.map((v) => (
              <tr key={v.number}><td>INV-{v.number} {v.title}</td><td>{fmtDate(v.issue_date)}</td><td className="num">{money2(v.total)}</td><td>{v.status === 'paid' ? `Paid${v.paid_on ? ` ${fmtDate(v.paid_on)}` : ''}` : v.due_date ? `Due ${fmtDate(v.due_date)}` : 'Open'}</td></tr>))}</tbody></table></div></div>}
            {n(j.contract) > 0 && <div className="small muted">Contract with approved change orders: {money2(j.contract)}.</div>}
          </section>) })}
        <p className="small muted">This page is kept up to date by {co.name}. Questions: {[co.phone, co.email].filter(Boolean).join(' or ') || 'call the office'}. The link is private to you; anyone who has it can see this page.</p>
      </div>
    </div>
  )
}

export function PortalLink({ customer, onClose }) {
  const toast = useToast(); const [tick, setTick] = useState(0), [email, setEmail] = useState(customer.email || ''), [busy, setBusy] = useState(false)
  const { data: l, loading, error } = useLoad(() => rpc('portal_link', { p_customer: customer.id }), [customer.id, tick])
  const run = async (fn, msg) => { setBusy(true); const ok = await act(toast, fn, msg); setBusy(false); if (ok) setTick((t) => t + 1) }
  const off = async () => { if (await askConfirm({ title: 'Turn this link off?', message: 'The link stops working at once. The next time you open this, a new link is made.', confirmLabel: 'Turn it off', danger: true })) { await run(() => rpc('portal_revoke', { p_customer: customer.id }), 'Turned off'); onClose() } }
  return (
    <Modal title={`Builder page for ${customer.name}`} onClose={onClose}>
      {loading && !l ? <Loading /> : error ? <Loading error={error} /> : <>
        <p className="muted" style={{ margin: 0 }}>A private page, no login, showing this customer each of their houses: where it stands, what is on the calendar, city inspections, permits, change orders (with the link to sign any waiting on them) and the invoices you have sent. Nothing about your costs or crews.</p>
        <CopyLink link={`${window.location.origin}/portal/${l.token}`} label="Builder page link" />
        <div className="small muted">{l.views ? `Opened ${l.views} time${l.views === 1 ? '' : 's'}, last ${fmtDateTime(l.last_viewed_at)}.` : 'Not opened yet.'}{l.sent_to ? ` Last emailed to ${l.sent_to} on ${fmtDate(l.last_sent_at)}.` : ''}{l.expires_at ? ` The link works until ${fmtDate(l.expires_at)}; emailing it starts a fresh 180 days.` : ''}</div>
        <Field label="Email it to"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="super@builder.com" /></Field>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><button className="btn primary" disabled={busy || !email.trim()} onClick={() => run(() => rpc('portal_link_send', { p_customer: customer.id, p_email: email }), 'Emailed')}>Email the link</button>
          <a className="btn" href={`/portal/${l.token}`} target="_blank" rel="noreferrer">See what they see</a><button className="btn ghost" disabled={busy} onClick={off}>Turn the link off</button></div></>}
    </Modal>
  )
}
