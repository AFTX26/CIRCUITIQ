// Email or text a signing link to the customer straight from the app, and send it again as a reminder.
import { useState } from 'react'
import { rpc } from '../lib/db'
import { Field, Icon, useToast } from './ui'

export function SendLink({ link, email = '', phone = '' }) {
  const toast = useToast(); const token = String(link || '').split('/sign/')[1] || ''
  const [f, setF] = useState({ email, phone, note: '' }); const [busy, setBusy] = useState(false); const [sent, setSent] = useState(null)
  const set = (k) => (e) => setF((o) => ({ ...o, [k]: e.target.value }))
  const send = async () => {
    setBusy(true)
    try { const r = await rpc('sign_link_send', { p_token: token, p_email: f.email, p_phone: f.phone, p_note: f.note }); setSent({ ...r, email: f.email.trim(), to: [f.email.trim(), r.text_skipped ? '' : f.phone.trim()].filter(Boolean).join(' and ') }); toast(r.reminder ? 'Reminder sent' : 'Sent to the customer') }
    catch (e) { toast(e.message, 'bad') }
    setBusy(false)
  }
  // A text only goes to a number that agreed to texts (migration 0067); the customer agrees on the company's sign-up page.
  const invite = async () => { setBusy(true); try { await rpc('sms_consent_invite', { p_email: sent.email }); setSent((o) => ({ ...o, invited: true })); toast('Sign-up form emailed') } catch (e) { toast(e.message, 'bad') } setBusy(false) }
  if (!token) return null
  return (
    <div className="send-link stack gap-s">
      <strong className="small">Or send it from here</strong>
      <div className="form"><Field label="Customer’s email"><input className="input" type="email" value={f.email} onChange={set('email')} autoComplete="off" placeholder="name@example.com" /></Field>
        <Field label="Mobile number" hint="for a text, if they’ve agreed to texts"><input className="input" type="tel" value={f.phone} onChange={set('phone')} autoComplete="off" placeholder="(214) 555-0100" /></Field></div>
      <Field label="A note to go with it" hint="optional"><input className="input" value={f.note} onChange={set('note')} maxLength={600} /></Field>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}><button type="button" className="btn primary small" disabled={busy || (!f.email.trim() && !f.phone.trim())} onClick={send}>{Icon.send}{busy ? 'Sending…' : sent ? 'Send a reminder' : 'Email or text the link'}</button>
        {sent && <span className="small good" role="status">{sent.reminder ? 'Reminder' : 'Link'} sent to {sent.to}. You’re told when they sign.</span>}</div>
      {sent?.text_skipped && <div className="callout small" role="status">Not texted: that number hasn’t agreed to texts yet. {sent.invited ? 'The sign-up form is on its way to them.' : <button type="button" className="link-btn" disabled={busy} onClick={invite}>Email them the text sign-up form</button>}</div>}
    </div>
  )
}
