// The crew lead's home and pay screens. A crew lead sees only their own crew's work orders, invoices and payments;
// the database returns nothing else to this login.
import { MyWork } from '../../components/MyWork'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { db, q, rpc, useLoad } from '../../lib/db'
import { Loading, Status } from '../../components/forms'
import { Field, Modal, useToast } from '../../components/ui'
import { useSession } from '../../lib/session'
import { CREW_INV_STATUS, WO_PHASES, WO_STATUS } from '../../lib/constants'
import { dayISO, fmtDate, fmtDateTime, money2, todayISO } from '../../lib/format'
import { InvoiceDetail } from '../Payables'
import { NotifyPrefs } from '../../components/Shell'

const sum = (l, k = 'amount') => l.reduce((a, x) => a + Number(x[k]), 0)

function WoCard({ w, note }) {
  return (
    <Link to={`/crew/work-orders/${w.id}`} className="wo-card" style={{ '--c': WO_STATUS[w.status][1] }}>
      <div className="row between"><strong>{WO_PHASES[w.phase]} · {w.address || w.job_name}</strong><Status map={WO_STATUS} value={w.status} /></div>
      <div className="row between small"><span className="muted">{w.builder_name}{w.plan_name && ` · ${w.plan_name}`} · WO-{w.number}</span><strong>{money2(w.total_amount)}</strong></div>
      {note && <div className="small" style={{ marginTop: 4 }}>{note}</div>}
    </Link>
  )
}

// Work offered to several crews at once. Accepting says "I'll take it, starting then"; the office picks who gets it.
function OfferCard({ o, onDone }) {
  const toast = useToast(); const [open, setOpen] = useState(false); const [start, setStart] = useState(o.target_start ? `${o.target_start}T07:00` : ''); const [note, setNote] = useState(''); const [busy, setBusy] = useState(false)
  const send = async (accept) => {
    setBusy(true)
    try { await rpc('wo_offer_respond', { p_offer: o.id, p_accept: accept, p_start: accept ? new Date(start).toISOString() : null, p_note: note }); toast(accept ? 'Sent. The office picks who gets it and you’ll get a notice either way.' : 'Declined.'); setOpen(false); onDone() } catch (e) { toast(e.message, 'bad') } finally { setBusy(false) }
  }
  return (
    <div className="wo-card" style={{ '--c': o.response === 'accepted' ? '#16803C' : o.response === 'declined' ? '#5A667B' : '#B45309' }}>
      <div className="row between"><strong>{o.title} · {o.address || o.job}</strong><strong>{money2(o.pay)}</strong></div>
      <div className="small muted">{[o.city, o.sqft ? `${Number(o.sqft).toLocaleString()} sq ft under roof` : 'Flat amount', o.target_start ? `start wanted ${fmtDate(o.target_start)}` : ''].filter(Boolean).join(' · ')}</div>
      {o.scope && <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{o.scope}</div>}
      <div className="small" style={{ marginTop: 4 }}>{o.response === 'accepted' ? <span className="good">You accepted, starting {fmtDateTime(o.start_at)}. Waiting for the office to pick.</span> : o.response === 'declined' ? <span className="muted">You declined.</span> : o.deadline ? <span className="warn">Answer by {fmtDateTime(o.deadline)}</span> : 'Offered to more than one crew. The office picks from those who accept.'}</div>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn small primary" onClick={() => setOpen(true)}>{o.response === 'accepted' ? 'Change my start' : 'Accept'}</button>
        {o.response !== 'declined' && <button className="btn small" disabled={busy} onClick={() => send(false)}>{o.response === 'accepted' ? 'Take it back' : 'Decline'}</button>}
      </div>
      {open && <Modal title={`Accept: ${o.title}`} onClose={() => setOpen(false)} footer={<button className="btn good" disabled={busy || !start} onClick={() => send(true)}>Accept for {money2(o.pay)}</button>}>
        <Field label="Date and time you would start"><input className="input" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Note to the office" hint="optional"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <p className="small muted" style={{ margin: 0 }}>Accepting doesn’t make it yours yet. The office awards it to one of the crews who accept, and you can take your answer back until then.</p>
      </Modal>}
    </div>
  )
}

export function CrewHome() {
  const s = useSession()
  const [prefs, setPrefs] = useState(false); const [tick, setTick] = useState(0)
  const { data, loading, error } = useLoad(async () => {
    const [wos, blockers, crew, offers] = await Promise.all([q(db('work_orders').select('*').order('created_at', { ascending: false })), rpc('crew_compliance', { p_crew: s.profile.crew_id }), q(db('crews').select('name, status').eq('id', s.profile.crew_id).maybeSingle()), rpc('wo_offer_list', {})])
    return { wos, blockers, crew, offers: offers || [] }
  }, [tick])
  if (loading || error) return <Loading error={error} />
  const by = (...st) => data.wos.filter((w) => st.includes(w.status))
  const answer = by('sent').sort((a, b) => a.expires_at.localeCompare(b.expires_at))
  const coming = by('scheduled', 'rework', 'accepted', 'date_proposed').sort((a, b) => (a.scheduled_start || a.proposed_start || '9').localeCompare(b.scheduled_start || b.proposed_start || '9'))
  const waiting = by('complete'); const today = todayISO()
  const done = by('invoiced', 'paid').slice(0, 8)
  return (
    <>
      <div><h1>{data.crew?.name}</h1><p className="muted" style={{ margin: 0 }}>Hi {(s.profile.full_name || '').split(' ')[0]}. Here’s your work.</p></div>
      {!s.profile.notify_sms && <div className="callout">Want new work orders by text? <button className="link-btn" onClick={() => setPrefs(true)}>Turn on text messages</button> so one doesn’t expire while you’re on a job.</div>}
      {prefs && <NotifyPrefs onClose={() => setPrefs(false)} />}
      {data.blockers.length > 0 && <Link to="/crew/compliance" className="callout bad" style={{ color: 'inherit', display: 'block' }}><strong>You can’t be sent new work or paid until this is fixed:</strong> {data.blockers.join('; ')}. Tap to fix it.</Link>}
      {data.offers.length > 0 && <section className="stack gap-s"><h2>Open work you can take</h2>{data.offers.map((o) => <OfferCard key={o.id} o={o} onDone={() => setTick((t) => t + 1)} />)}</section>}
      {answer.length > 0 && <section className="stack gap-s"><h2>Needs your answer</h2>{answer.map((w) => <WoCard key={w.id} w={w} note={<span className="warn">Answer by {fmtDateTime(w.expires_at)}{w.target_start && ` · start ${fmtDate(w.target_start)}`}</span>} />)}</section>}
      <MyWork />
      <section className="stack gap-s"><h2>Coming up</h2>
        {!coming.length && <p className="muted">Nothing scheduled. New work orders show up here and you get a notice.</p>}
        {coming.map((w) => <WoCard key={w.id} w={w} note={w.status === 'rework' ? <span className="bad">Rework: {w.rework_reason}</span> : w.status === 'date_proposed' ? `You offered ${fmtDate(w.proposed_start)}. Waiting for the office.` : w.scheduled_start ? <span className={w.scheduled_start <= today ? 'good' : ''}>{w.scheduled_start === today ? 'Starts today' : `Start ${fmtDate(w.scheduled_start)}`}{w.scheduled_end && w.scheduled_end !== w.scheduled_start && `, finish ${fmtDate(w.scheduled_end)}`}</span> : 'Accepted. The office is setting the date.'} />)}
      </section>
      {waiting.length > 0 && <section className="stack gap-s"><h2>Waiting on the office</h2>{waiting.map((w) => <WoCard key={w.id} w={w} note={`Payment requested ${fmtDate(dayISO(w.completed_at))}. Waiting on the inspection and approval.`} />)}</section>}
      {done.length > 0 && <section className="stack gap-s"><h2>Recently approved</h2>{done.map((w) => <WoCard key={w.id} w={w} />)}</section>}
    </>
  )
}

// Work finished by a Wednesday is paid the Friday of the following week, which leaves time for the post-work inspection.
export function payDate(completedAt) {
  const d = new Date(completedAt); d.setHours(12, 0, 0, 0)
  d.setDate(d.getDate() + ((3 - d.getDay() + 7) % 7) + 9)
  return d
}

export function CrewPay() {
  const toast = useToast(); const [open, setOpen] = useState(null); const [name, setName] = useState(''); const [busy, setBusy] = useState(false)
  const { data, loading, error, reload } = useLoad(async () => {
    const [invoices, wos, co, insp] = await Promise.all([q(db('crew_invoices').select('*').order('number', { ascending: false })), q(db('work_orders').select('id, number, status, total_amount, holdback_amount, holdback_released_at, address, phase, job_name, scheduled_start, target_start, completed_at').order('number', { ascending: false })), q(db('companies').select('waiver_text, pay_cycle').maybeSingle()), rpc('work_inspection_list', {})])
    return { invoices, wos, co, insp: (insp || []).filter((i) => Number(i.fee) > 0) }
  }, [])
  if (loading || error) return <Loading error={error} />
  const inv = data.invoices; const st = (...x) => inv.filter((i) => x.includes(i.status))
  const year = String(new Date().getFullYear()); const month = todayISO().slice(0, 7)
  const paid = st('paid'); const pendingApproval = data.wos.filter((w) => w.status === 'complete')
  const held = data.wos.filter((w) => ['invoiced', 'paid'].includes(w.status) && Number(w.holdback_amount) > 0 && !w.holdback_released_at)
  const confirm = async () => {
    setBusy(true)
    try { await rpc('crew_invoice_confirm', { p_id: open.id, p_signer: name }); toast('Confirmed. It goes into the next payment run.'); setOpen(null); setName(''); reload() } catch (e) { toast(e.message, 'bad') } finally { setBusy(false) }
  }
  const live = data.wos.filter((w) => !['draft', 'void', 'declined', 'expired'].includes(w.status))
  const ahead = live.filter((w) => ['sent', 'date_proposed', 'accepted', 'scheduled', 'rework'].includes(w.status)), owed = live.filter((w) => ['complete', 'invoiced'].includes(w.status))
  return (
    <>
      <div><h1>Crew Payments</h1><p className="muted" style={{ margin: 0 }}>Schedule and pay: your work, invoices and payments.</p></div>
      <div className={`pay-hero ${st('pending_confirm').length ? 'todo' : ''}`}>
        <div><span className="small">Balance ready to pay</span><b>{money2(sum(st('confirmed', 'scheduled')))}</b><span className="small">{st('confirmed', 'scheduled').length ? `Confirmed invoices: ${st('confirmed', 'scheduled').map((i) => `WO-${i.detail?.work_order}`).join(', ')}` : 'Nothing confirmed and waiting'}</span></div>
        {st('pending_confirm').length > 0 && <button className="btn primary" onClick={() => { setOpen(st('pending_confirm')[0]); setName('') }}>Confirm {money2(sum(st('pending_confirm')))}</button>}
      </div>
      <div className="grid2">
        <div className="kpi"><div className="k">Work scheduled ahead</div><div className="v">{money2(sum(ahead, 'total_amount'))}</div><div className="s">{ahead.length} work order{ahead.length === 1 ? '' : 's'} not finished yet</div></div>
        <div className="kpi"><div className="k">Finished, not paid yet</div><div className="v">{money2(sum(owed, 'total_amount'))}</div><div className="s">Finished by a Wednesday, paid the Friday of the next week, once the inspection is signed off</div></div>
      </div>
      <div className="card" style={{ margin: '14px 0' }}>
        <h2>All your work</h2>
        {!live.length ? <p className="muted">No work orders yet.</p> : <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Work order</th><th>Where</th><th>Start</th><th>Status</th><th className="num">Pays</th><th>Pay date</th></tr></thead>
          <tbody>{live.map((w) => (
            <tr key={w.id}><td><Link to={`/crew/work-orders/${w.id}`}><strong>WO-{w.number}</strong> {WO_PHASES[w.phase]}</Link></td><td>{w.job_name}<div className="small muted">{w.address}</div></td>
              <td>{w.scheduled_start ? <>{fmtDate(w.scheduled_start)}<div className="small muted">confirmed</div></> : w.target_start ? <>{fmtDate(w.target_start)}<div className="small muted">estimated</div></> : '—'}</td>
              <td><Status map={WO_STATUS} value={w.status} /></td><td className="num">{money2(w.total_amount)}</td>
              <td>{w.status === 'paid' ? 'Paid' : w.completed_at ? fmtDate(payDate(w.completed_at).toISOString()) : ''}</td></tr>))}</tbody>
        </table></div>}
      </div>
      <h2>Pay</h2>
      <div className="grid2">
        <div className="kpi"><div className="k">Waiting for approval</div><div className="v">{money2(sum(pendingApproval, 'total_amount'))}</div><div className="s">Work you marked complete</div></div>
        <div className={`kpi ${st('pending_confirm').length ? 'alert' : ''}`}><div className="k">For you to confirm</div><div className="v">{money2(sum(st('pending_confirm')))}</div><div className="s">{st('pending_confirm').length ? 'Confirm below to get paid' : 'Nothing to confirm'}</div></div>
        <div className="kpi"><div className="k">Scheduled for payment</div><div className="v">{money2(sum(st('confirmed', 'scheduled')))}</div><div className="s">Paid {{ weekly: 'weekly', biweekly: 'every two weeks', semimonthly: 'twice a month', monthly: 'monthly' }[data.co?.pay_cycle] || ''}</div></div>
        <div className="kpi"><div className="k">Paid this year</div><div className="v">{money2(sum(paid.filter((i) => dayISO(i.paid_at).startsWith(year))))}</div><div className="s">{money2(sum(paid.filter((i) => dayISO(i.paid_at).startsWith(month))))} this month</div></div>
      </div>
      {data.insp.length > 0 && <div className="card" style={{ margin: '14px 0' }}>
        <div className="card-head"><h2>Inspection fees</h2><span className="small muted">{money2(sum(data.insp.filter((i) => i.status === 'done' && !i.fee_paid_at), 'fee'))} earned, not paid yet · {money2(sum(data.insp.filter((i) => i.fee_paid_at), 'fee'))} paid</span></div>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Inspection</th><th>Job</th><th>Status</th><th className="num">Fee</th></tr></thead>
          <tbody>{data.insp.map((i) => <tr key={i.id}><td>{i.kind === 'pre' ? 'Pre-work walk' : 'Post-work inspection'}{i.work_order && <div className="small muted">{i.work_order}</div>}</td><td>{i.job}</td>
            <td>{i.fee_paid_at ? `Paid ${fmtDate(i.fee_paid_at)}` : i.status === 'done' ? `Signed off ${fmtDate(i.signed_at)}; waiting to be paid` : `Scheduled ${fmtDate(i.scheduled_for)}`}</td><td className="num">{money2(i.fee)}</td></tr>)}</tbody></table></div>
      </div>}
      {held.length > 0 && <div className="callout">Holdback of {money2(sum(held, 'holdback_amount'))} on {held.length} work order{held.length > 1 ? 's' : ''} is released when the inspection passes.</div>}
      <section className="stack gap-s"><h2>Invoices</h2>
        {!inv.length && <p className="muted">When the office approves completed work, your invoice is made for you from the square footage, rate and extras. You confirm it here.</p>}
        {inv.map((i) => (
          <button key={i.id} className="wo-card" style={{ '--c': CREW_INV_STATUS[i.status][1], textAlign: 'left', cursor: 'pointer', width: '100%' }} onClick={() => { setOpen(i); setName('') }}>
            <div className="row between"><strong>Invoice {i.number}{i.kind === 'holdback' && ' · holdback'}</strong><strong>{money2(i.amount)}</strong></div>
            <div className="row between small"><span className="muted">WO-{i.detail?.work_order} {WO_PHASES[i.detail?.phase]} · {i.detail?.address}</span><Status map={CREW_INV_STATUS} value={i.status} /></div>
            {i.status === 'paid' && <div className="small good">Paid {fmtDate(dayISO(i.paid_at))}</div>}
          </button>))}
      </section>
      {open && (
        <Modal title={`Invoice ${open.number}`} onClose={() => setOpen(null)} footer={open.status === 'pending_confirm' ? <button className="btn good" disabled={busy || name.trim().length < 2} onClick={confirm}>Confirm and sign</button> : null}>
          <p className="muted" style={{ margin: 0 }}>WO-{open.detail?.work_order} {WO_PHASES[open.detail?.phase]} · {open.detail?.address}</p>
          <InvoiceDetail i={open} />
          {open.status === 'pending_confirm' ? <>
            <div className="callout"><strong>Lien waiver for this payment</strong><div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{data.co?.waiver_text || 'By confirming, you agree this invoice is correct for the work described.'}</div></div>
            <Field label="Type your full legal name to confirm the invoice and sign"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></Field>
            <p className="small muted" style={{ margin: 0 }}>If something looks wrong, don’t confirm. Call the office so they can correct it first.</p></>
            : open.waiver_signed_at && <div className="callout good small">Confirmed and signed by {open.waiver_name} on {fmtDateTime(open.waiver_signed_at)}.{open.status === 'paid' && ` Paid ${fmtDate(dayISO(open.paid_at))}.`}</div>}
        </Modal>
      )}
    </>
  )
}
