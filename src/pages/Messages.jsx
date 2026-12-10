// Messages: what was said to each customer. Send an email or a text from here, log a call or a reply, keep a note.
// Automatic messages (signing links, the builder page) that went to the customer's addresses show in the thread too.
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { useSession } from '../lib/session'
import { Loading, PageHead } from '../components/forms'
import { Empty, Field, useToast } from '../components/ui'
import { fmtDateTime } from '../lib/format'

const KINDS = [['email', 'Email'], ['sms', 'Text'], ['call_out', 'Log a call I made'], ['call_in', 'Log a call from them'], ['reply_email', 'Log an email from them'], ['reply_sms', 'Log a text from them'], ['note', 'Note']]
const WHAT = { email: 'Email', sms: 'Text', call: 'Call', note: 'Note' }
const STATUS = { queued: ['Sending', 'info'], sending: ['Sending', 'info'], sent: ['Sent', 'good'], failed: ['Not delivered', 'bad'], skipped: ['Not sent: not connected', 'warn'] }

export function Messages() {
  const s = useSession(), toast = useToast(); const [sp, setSp] = useSearchParams(); const cid = sp.get('c') || ''
  const [tick, setTick] = useState(0), [find, setFind] = useState(''), [busy, setBusy] = useState(false)
  const [f, setF] = useState({ kind: 'email', to: '', subject: '', body: '', job_id: '' }); const set = (k) => (e) => setF((o) => ({ ...o, [k]: e.target.value }))
  const { data, loading, error } = useLoad(async () => {
    const [m, customers] = await Promise.all([rpc('messages_list', { p_customer: cid || null }), q(db('customers').select('id, name').eq('active', true).order('name'))])
    // which of this customer's numbers have agreed to texts (migration 0067)
    const phones = m.customer ? [m.customer.phone, ...m.customer.contacts.map((k) => k.phone)].filter(Boolean) : []
    const texts = m.customer && s.is('owner', 'pm', 'estimator', 'scheduler', 'accounting') ? await rpc('sms_consent_status', { p_phones: phones }) : { agreed: [], signup_url: '' }
    return { ...m, customers, texts }
  }, [cid, tick])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const c = data.customer, sends = f.kind === 'email' || f.kind === 'sms'
  const open = (id) => { setSp(id ? { c: id } : {}, { replace: true }); setF({ kind: 'email', to: '', subject: '', body: '', job_id: '' }) }
  const send = async () => { setBusy(true); if (await act(toast, () => rpc('message_add', { p: { ...f, customer_id: cid } }), f.kind === 'email' ? 'Email on its way' : f.kind === 'sms' ? 'Text on its way' : 'Saved')) { setF((o) => ({ ...o, subject: '', body: '' })); setTick((t) => t + 1) } setBusy(false) }
  const digits = (v) => String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '')
  const known = c ? [c.phone, ...c.contacts.map((k) => k.phone)].filter(Boolean) : []
  // a number typed in that isn't one of the customer's own is checked when it's sent
  const textTo = f.to.trim() || c?.phone || '', textOk = !!textTo && (data.texts.agreed.some((a) => digits(a) === digits(textTo)) || (!!f.to.trim() && !known.some((a) => digits(a) === digits(textTo))))
  const invite = async () => { setBusy(true); if (await act(toast, () => rpc('sms_consent_invite', { p_email: c.email, p_customer: cid }), 'Sign-up form emailed')) setTick((t) => t + 1); setBusy(false) }
  const threads = data.threads.filter((t) => !find.trim() || t.name.toLowerCase().includes(find.trim().toLowerCase()))
  const addrs = c ? (f.kind === 'email' ? [c.email, ...c.contacts.map((k) => k.email)] : [c.phone, ...c.contacts.map((k) => k.phone)]).filter(Boolean) : []
  return (
    <div className="stack">
      <PageHead title="Messages" sub="Emails and texts to customers, and the calls and notes you log. A customer’s reply to an email goes to your company’s email address." />
      <div className="inbox">
        <aside className="card inbox-list" aria-label="Customers">
          <select className="input" aria-label="Start with a customer" value="" onChange={(e) => e.target.value && open(e.target.value)}><option value="">Write to a customer…</option>{data.customers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          {data.threads.length > 6 && <input className="input" type="search" aria-label="Find a customer" placeholder="Find" value={find} onChange={(e) => setFind(e.target.value)} />}
          {!threads.length ? <p className="muted small" style={{ margin: 0 }}>Nothing yet. Pick a customer above to start.</p> : threads.map((t) => (
            <button key={t.id} type="button" className={`inbox-row ${t.id === cid ? 'on' : ''}`} aria-pressed={t.id === cid} onClick={() => open(t.id)}><span className="row between"><b>{t.name}</b><span className="small muted">{fmtDateTime(t.last_at).split(',')[0]}</span></span>
              <span className="small muted">{t.last_direction === 'in' ? 'Them: ' : t.last_direction === 'note' ? 'Note: ' : ''}{t.last_body}</span></button>))}
        </aside>
        <section className="card inbox-thread">
          {!c ? <Empty title="Pick a customer">Their emails, texts, calls and notes show here, oldest first.</Empty> : <>
            <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><div><h2 style={{ margin: 0 }}><Link to={`/customers/${c.id}`}>{c.name}</Link></h2><div className="small muted">{[c.email, c.phone].filter(Boolean).join(' · ') || 'No email or phone on file'}</div></div></div>
            <ol className="msgs">{!data.thread.length && <li className="muted small">Nothing has been said yet.</li>}{data.thread.map((m) => { const [sl, st] = STATUS[m.status] || []; return (
              <li key={m.id} className={`msg ${m.direction}`}>
                <div className="small muted">{m.auto ? 'Automatic' : m.direction === 'in' ? `${WHAT[m.channel]} from them, logged by ${m.created_name}` : m.direction === 'note' ? `Note by ${m.created_name}` : `${WHAT[m.channel]} by ${m.created_name}`}{m.addr && m.direction === 'out' ? ` to ${m.addr}` : ''} · {fmtDateTime(m.created_at)}{m.job ? ` · ${m.job}` : ''}</div>
                {m.subject && <b>{m.subject}</b>}<div className="msg-body">{m.auto ? (m.body || '').split('\n')[0] : m.body}</div>
                {sl && <span className={`delta ${st}`}>{sl}</span>}{m.status === 'failed' && m.error && <span className="small bad"> {m.error}</span>}</li>) })}</ol>
            {s.is('owner', 'pm', 'estimator', 'scheduler', 'accounting') && <div className="composer stack gap-s">
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <select className="input" style={{ width: 210 }} aria-label="Kind of message" value={f.kind} onChange={(e) => setF((o) => ({ ...o, kind: e.target.value, to: '' }))}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                {sends && <><input className="input" style={{ width: 240 }} aria-label="Send to" list="msg-addrs" placeholder={f.kind === 'email' ? c.email || 'Email address' : c.phone || 'Mobile number'} value={f.to} onChange={set('to')} /><datalist id="msg-addrs">{addrs.map((a) => <option key={a} value={a} />)}</datalist></>}
                {c.jobs.length > 0 && <select className="input" style={{ width: 220 }} aria-label="About job" value={f.job_id} onChange={set('job_id')}><option value="">Not about one job</option>{c.jobs.map((j) => <option key={j.id} value={j.id}>{j.label}</option>)}</select>}
              </div>
              {(f.kind === 'email' || f.kind === 'reply_email') && <Field label="Subject"><input className="input" value={f.subject} onChange={set('subject')} /></Field>}
              <Field label={sends ? 'Message' : f.kind === 'note' ? 'Note' : 'What was said'}><textarea className="input" rows={f.kind === 'sms' ? 3 : 5} value={f.body} onChange={set('body')} maxLength={f.kind === 'sms' ? 600 : 4000} /></Field>
              {f.kind === 'sms' && !textOk && <div className="callout small" role="status">{textTo ? `${textTo} hasn’t agreed to texts yet, so a text can’t go to it. ` : 'There’s no mobile number to text. '}
                {!data.texts.signup_url ? 'Add your text sign-up page under Settings, Company, then email it to them.' : c.email ? <button type="button" className="link-btn" disabled={busy} onClick={invite}>Email them the text sign-up form</button> : `Send them your sign-up page: ${data.texts.signup_url}`}</div>}
              <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><span className="small muted">{f.kind === 'email' ? 'Signed with your name and the company’s. Replies go to the company’s email address, not here.' : f.kind === 'sms' ? 'Texts go only to numbers that agreed to them, once texting is connected under Settings, Email and text.' : 'Nothing is sent; this is for the record.'}</span>
                <button className="btn primary" disabled={busy || !f.body.trim() || (f.kind === 'email' && !f.subject.trim()) || (f.kind === 'sms' && !textOk)} onClick={send}>{f.kind === 'email' ? 'Send email' : f.kind === 'sms' ? 'Send text' : 'Save'}</button></div>
            </div>}</>}
        </section>
      </div>
    </div>
  )
}
