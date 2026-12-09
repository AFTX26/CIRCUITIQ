// One login, several companies: the list in the account menu to switch between them, an invitation waiting for
// someone who already has a login, the owner's "add another company", and the people who are away in another one.
import { useState } from 'react'
import { rpc, useLoad, act } from '../lib/db'
import { pending } from '../lib/offline'
import { ROLES } from '../lib/constants'
import { Field, useToast } from './ui'

export async function switchCompany(id) {
  if (pending().length) throw new Error('Some things are still waiting to send. Get a signal and let them send before switching.')
  await rpc('company_switch', { p_company: id })
  try { for (const k of Object.keys(localStorage)) if (k.startsWith('ciq-cache-')) localStorage.removeItem(k) } catch { /* storage off */ }
  window.location.assign('/')
}

// Rows for the account menu. Shows nothing for someone with one company and no invitation.
export function CompanyMenu() {
  const toast = useToast(); const [busy, setBusy] = useState(false)
  const { data, reload } = useLoad(() => rpc('my_companies'), [])
  const others = (data?.companies || []).filter((c) => !c.current)
  if (!others.length && !data?.invite) return null
  const go = async (c) => { setBusy(true); await act(toast, () => switchCompany(c.id)); setBusy(false) }
  const accept = async () => { setBusy(true); if (await act(toast, () => rpc('invite_accept'), `You’re now in ${data.invite.company} too`)) reload(); setBusy(false) }
  return (
    <div style={{ borderBottom: '1px solid var(--line)', padding: '6px 0' }}>
      {others.length > 0 && <div className="small faint" style={{ padding: '4px 14px' }}>Switch company</div>}
      {others.map((c) => <button key={c.id} className="item link-btn" disabled={busy || !c.active} style={{ width: '100%', textAlign: 'left', color: 'var(--ink)' }} onClick={() => go(c)}>
        {c.name}<span className="small muted"> · {c.active ? ROLES[c.role] : 'login off'}</span>{c.unread > 0 && <span className="delta warn" style={{ marginLeft: 6 }}>{c.unread} new</span>}</button>)}
      {data?.invite && <div style={{ padding: '6px 14px' }}><div className="small">You’re invited to <b>{data.invite.company}</b> as {ROLES[data.invite.role] || data.invite.role}.</div><button className="btn small primary" style={{ marginTop: 6 }} disabled={busy} onClick={accept}>Accept</button></div>}
    </div>
  )
}

// For a login that was turned off in one company but still works in another.
export function OtherCompanies() {
  const toast = useToast(); const { data } = useLoad(() => rpc('my_companies'), [])
  const others = (data?.companies || []).filter((c) => !c.current && c.active)
  if (!others.length) return null
  return <div className="stack gap-s" style={{ marginTop: 12 }}><p className="muted" style={{ margin: 0 }}>You also work in:</p>{others.map((c) => <button key={c.id} className="btn" onClick={() => act(toast, () => switchCompany(c.id))}>Go to {c.name}</button>)}</div>
}

export function AddCompany() {
  const toast = useToast(); const [name, setName] = useState(''), [made, setMade] = useState(null), [busy, setBusy] = useState(false)
  const make = async () => { setBusy(true); await act(toast, async () => { const id = await rpc('company_create', { p_name: name }); setMade({ id, name: name.trim() }); setName('') }, 'Company added'); setBusy(false) }
  return (
    <div className="card stack" style={{ maxWidth: 720 }}>
      <h2 style={{ margin: 0 }}>Another company</h2>
      <p className="muted" style={{ margin: 0 }}>Run a second company from this same login. It starts empty, with its own customers, jobs, crews, people and books; nothing is shared between companies. Switch between them from your name at the top right.</p>
      <div className="row" style={{ gap: 8, alignItems: 'end', flexWrap: 'wrap' }}><Field label="Company name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Second Electric LLC" /></Field><button className="btn" disabled={busy || name.trim().length < 2} onClick={make}>Add the company</button></div>
      {made && <div className="callout" role="status"><b>{made.name}</b> is ready. <button className="link-btn" onClick={() => act(toast, () => switchCompany(made.id))}>Switch to it now</button></div>}
    </div>
  )
}

export function AwayPeople() {
  const toast = useToast(); const { data, reload } = useLoad(() => rpc('company_away'), [])
  if (!data?.length) return null
  const set = (p, on) => act(toast, () => rpc('company_away_set', { p_user: p.user_id, p_active: on }), on ? 'Login turned on' : 'Login turned off').then((ok) => ok && reload())
  return (
    <div className="card stack gap-s"><h3 style={{ margin: 0 }}>Working in another company right now</h3>
      <p className="small muted" style={{ margin: 0 }}>These people belong to this company too. They are back in the list above when they switch back, and are still sent this company’s notifications meanwhile.</p>
      <ul className="plain">{data.map((p) => <li key={p.user_id} className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><span><b>{p.full_name || p.email}</b> <span className="muted small">{p.email} · {ROLES[p.role]}{p.active ? '' : ' · login off'}</span></span>
        <button className="link-btn" onClick={() => set(p, !p.active)}>{p.active ? 'Turn their login here off' : 'Turn it back on'}</button></li>)}</ul>
    </div>
  )
}
