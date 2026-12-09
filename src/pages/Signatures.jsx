// Out for signature: every proposal, contract and change order that has been sent for an electronic signature, in one
// list. What the customer hasn't opened, what they opened and left, what is waiting for the owner's countersignature,
// and what was signed in the last 30 days. A reminder can be sent from here; the system also sends its own.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { rpc, useLoad, act } from '../lib/db'
import { useSession } from '../lib/session'
import { Loading, PageHead } from '../components/forms'
import { Empty, useToast } from '../components/ui'
import { fmtDate, money2 } from '../lib/format'

const KIND = { proposal: 'Proposal', contract: 'Contract', change_order: 'Change order' }
const STATE = { countersign: ['Signed, needs your countersignature', 'warn'], viewed: ['Opened, not signed', 'warn'], sent: ['Sent, not opened', 'info'], not_sent: ['Link made, not sent', 'muted'], signed: ['Signed', 'good'], declined: ['Declined', 'bad'], expired: ['Expired', 'muted'] }
const ago = (t) => { const d = Math.floor((Date.now() - new Date(t).getTime()) / 86400000); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago` }

export function Signatures() {
  const s = useSession(), toast = useToast(); const [tick, setTick] = useState(0), [show, setShow] = useState('open'), [busy, setBusy] = useState(null)
  const { data, loading, error } = useLoad(() => rpc('sign_tracking'), [tick])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const all = data.rows, open = all.filter((r) => ['countersign', 'viewed', 'sent', 'not_sent'].includes(r.state)), done = all.filter((r) => !open.includes(r))
  const count = (k) => all.filter((r) => r.state === k).length, rows = show === 'open' ? open : done, canSend = s.is('owner', 'pm', 'estimator')
  const remind = async (r) => { setBusy(r.token); if (await act(toast, () => rpc('sign_link_send', { p_token: r.token, p_email: r.sent_to_email || '', p_phone: r.sent_to_phone || '' }), `Reminder sent to ${r.sent_to_email || r.sent_to_phone}`)) setTick((t) => t + 1); setBusy(null) }
  const setDays = (v) => act(toast, () => rpc('sign_reminder_set', { p_days: Number(v) }), Number(v) ? `Reminders go after ${v} days` : 'Automatic reminders are off').then((ok) => ok && setTick((t) => t + 1))
  const waiting = open.filter((r) => r.state !== 'countersign').reduce((t, r) => t + (Number(r.amount) || 0), 0)
  return (
    <div className="stack">
      <PageHead title="Out for signature" sub={data.reminder_days ? `Anything sent and not signed is reminded by itself after ${data.reminder_days} day${data.reminder_days === 1 ? '' : 's'}, twice at most, to the address it was sent to.` : 'Automatic reminders are off. Send them from here.'}>
        {s.is('owner') && <label className="row small" style={{ gap: 6 }}>Remind after <select className="input" style={{ width: 110 }} aria-label="Automatic reminder" value={data.reminder_days} onChange={(e) => setDays(e.target.value)}>{[0, 2, 3, 5, 7, 14].map((d) => <option key={d} value={d}>{d ? `${d} days` : 'Off'}</option>)}{![0, 2, 3, 5, 7, 14].includes(data.reminder_days) && <option value={data.reminder_days}>{data.reminder_days} days</option>}</select></label>}
      </PageHead>
      <div className="grid3">
        <div className={`kpi ${count('countersign') ? 'alert' : ''}`}><div className="k">Waiting on you</div><div className="v">{count('countersign')}</div><div className="s">{count('countersign') ? 'Customer signed; countersign to finish' : 'Nothing to countersign'}</div></div>
        <div className="kpi"><div className="k">Opened, not signed</div><div className={`v ${count('viewed') ? 'warn-t' : ''}`}>{count('viewed')}</div><div className="s">Worth a phone call</div></div>
        <div className="kpi"><div className="k">Waiting on customers</div><div className="v">{count('sent') + count('viewed') + count('not_sent')}</div><div className="s">{waiting ? `${money2(waiting)} in all` : 'Sent or ready to send'}</div></div>
      </div>
      <div className="seg" role="group" aria-label="Show">{[['open', `Waiting (${open.length})`], ['done', `Closed in the last 30 days (${done.length})`]].map(([k, l]) => <button key={k} className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => setShow(k)}>{l}</button>)}</div>
      {!rows.length ? <Empty title={show === 'open' ? 'Nothing is out for signature' : 'Nothing closed lately'}>{show === 'open' ? 'Send a proposal, contract or change order for signature and it shows here until it is signed.' : 'Documents signed, declined or expired in the last 30 days show here.'}</Empty> : (
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Document</th><th>Customer</th><th className="num">Amount</th><th>Sent</th><th>Opened</th><th>Status</th><th /></tr></thead>
          <tbody>{rows.map((r) => { const [label, tone] = STATE[r.state] || [r.state, 'muted']; return (
            <tr key={r.token}>
              <td data-label="Document"><b>{r.open ? <Link to={r.open}>{r.title}</Link> : r.title}</b><div className="small muted">{KIND[r.kind]}{r.signer_label ? ` · ${r.signer_label}` : ''}</div></td>
              <td data-label="Customer">{r.customer || '—'}</td>
              <td data-label="Amount" className="num">{r.amount != null ? money2(r.amount) : '—'}</td>
              <td data-label="Sent">{r.send_count ? <>{ago(r.last_sent_at)}<div className="small muted">{[r.sent_to_email, r.sent_to_phone].filter(Boolean).join(', ')}{r.send_count > 1 ? ` · ${r.send_count} times` : ''}</div></> : <span className="muted">Not sent</span>}</td>
              <td data-label="Opened">{r.viewed_at ? fmtDate(r.viewed_at) : <span className="muted">No</span>}</td>
              <td data-label="Status"><span className={`delta ${tone}`}>{label}</span>{r.signed_at && <div className="small muted">{r.signer_name} · {fmtDate(r.signed_at)}</div>}{!r.signed_at && r.state !== 'expired' && <div className="small muted">Open until {fmtDate(r.expires_at)}</div>}</td>
              <td className="acts wrap">{r.state === 'countersign' && r.open && <Link className="btn small primary" to={r.open}>Countersign</Link>}
                {canSend && ['sent', 'viewed'].includes(r.state) && (r.sent_to_email || r.sent_to_phone) && <button className="btn small" disabled={busy === r.token || r.send_count >= 6} title={r.send_count >= 6 ? 'Sent 6 times already. Call them, or make a new link.' : undefined} onClick={() => remind(r)}>Send a reminder</button>}
                {r.state === 'not_sent' && r.open && <Link className="btn small" to={r.open}>Open to send</Link>}</td>
            </tr>) })}</tbody></table></div>)}
    </div>
  )
}
