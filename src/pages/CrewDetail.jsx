// One crew from the office side: what's missing before it can be sent work, its documents and licenses, its rates,
// its crew lead login, and its scorecard.
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act, uploadFile, openFile } from '../lib/db'
import { Crud, FormModal, History, Loading, Status, cell } from '../components/forms'
import { BackLink, Icon, Pill, askText, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { CREW_PHASES, CREW_STATUS, DOC_KINDS } from '../lib/constants'
import { cleanEmail, fmtDate, fmtDateTime, fmtPhone, todayISO } from '../lib/format'
import { crewFields, crewRow } from './Crews'

const DOC_ST = { submitted: ['Needs review', '#B45309'], approved: ['Approved', '#16803C'], rejected: ['Rejected', '#B42318'] }

export function CrewDetail() {
  const { id } = useParams(); const s = useSession(); const toast = useToast()
  const [tick, setTick] = useState(0); const [dlg, setDlg] = useState(null)
  const canWrite = s.is('owner', 'pm', 'accounting'); const seesRates = s.is('owner', 'pm', 'accounting')
  const { data, loading, error, reload } = useLoad(async () => {
    const [crew, blockers, leads, invites, customers, score] = await Promise.all([
      q(db('crews').select('*').eq('id', id).maybeSingle()), rpc('crew_compliance', { p_crew: id }),
      q(db('profiles').select('id, full_name, email, phone, active').eq('crew_id', id)), s.is('owner') ? q(db('invites').select('*').eq('crew_id', id).is('accepted_at', null)) : [],
      q(db('customers').select('id, name').order('name')), rpc('crew_scorecards'),
    ])
    return { crew, blockers, leads, invites, customers, score: score.find((x) => x.crew_id === id) }
  }, [id, tick])
  if (loading || error) return <Loading error={error} />
  const c = data.crew
  if (!c) return <div className="empty"><h2>Crew not found</h2></div>
  const bump = () => { reload(); setTick((t) => t + 1) }
  const today = todayISO(); const cust = Object.fromEntries(data.customers.map((x) => [x.id, x.name]))
  const review = async (d, status) => {
    let note = ''
    if (status === 'rejected') { note = await askText({ title: 'Reject this document', label: 'What’s wrong with it (the crew sees this)', confirmLabel: 'Reject' }); if (note == null) return }
    if (await act(toast, () => q(db('crew_documents').update({ status, review_note: note }).eq('id', d.id)), status === 'approved' ? 'Approved' : 'Rejected')) bump()
  }
  const upload = async (v, file) => {
    if (!file) throw new Error('Choose the file.')
    const up = await uploadFile(`${s.company.id}/crews/${id}`, file)
    await q(db('crew_documents').insert({ crew_id: id, kind: v.kind, expires_on: v.expires_on, name: up.name, path: up.path, status: 'approved' }))
    bump()
  }
  const invite = async (v) => { await q(db('invites').insert({ email: cleanEmail(v.email).toLowerCase(), full_name: v.full_name, role: 'crew_lead', crew_id: id })); bump() }
  const sc = data.score
  return (
    <div className="stack">
      <div><BackLink to="/crews">Crews</BackLink>
        <div className="page-head" style={{ marginBottom: 0 }}>
          <div><h1>{c.name}</h1><p>{c.legal_name && `${c.legal_name} · `}{c.phases.map((p) => CREW_PHASES[p]).join(' and ')} · <Status map={CREW_STATUS} value={c.status} /></p></div>
          <div className="row">
            {canWrite && c.status === 'onboarding' && <button className="btn good" disabled={data.blockers.length > 0} onClick={() => act(toast, () => rpc('crew_activate', { p_crew: id }), 'Crew is active').then((ok) => ok && bump())}>Activate</button>}
            {canWrite && c.status === 'active' && <button className="btn ghost" onClick={() => act(toast, () => q(db('crews').update({ status: 'inactive' }).eq('id', id)), 'Marked inactive').then((ok) => ok && bump())}>Make inactive</button>}
            {canWrite && c.status === 'inactive' && <button className="btn" onClick={() => act(toast, () => q(db('crews').update({ status: 'onboarding' }).eq('id', id)), 'Back in onboarding').then((ok) => ok && bump())}>Bring back</button>}
            {canWrite && <button className="btn" onClick={() => setDlg('edit')}>{Icon.edit}Edit</button>}
          </div>
        </div>
      </div>
      {data.blockers.length > 0 ? <div className="callout bad"><strong>Can’t be sent work or paid until:</strong><ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{data.blockers.map((b) => <li key={b}>{b}</li>)}</ul></div>
        : <div className="callout good">Compliant: W-9, agreement, insurance and licenses are all current.</div>}
      {sc && <div className="grid4">
        <div className="kpi"><div className="k">Accepts</div><div className="v">{sc.acceptance_rate == null ? '—' : `${sc.acceptance_rate}%`}</div><div className="s">{sc.accepted} accepted · {sc.declined} declined · {sc.expired} no answer</div></div>
        <div className="kpi"><div className="k">On time</div><div className="v">{sc.on_time_rate == null ? '—' : `${sc.on_time_rate}%`}</div><div className="s">{sc.completed} completed</div></div>
        <div className="kpi"><div className="k">Inspections passed</div><div className="v">{sc.pass_rate == null ? '—' : `${sc.pass_rate}%`}</div><div className="s">{sc.inspections} inspected</div></div>
        <div className="kpi"><div className="k">Reworks</div><div className="v">{sc.reworks}</div><div className="s"><Link to={`/work-orders?status=all&crew=${id}`}>All work orders</Link></div></div>
      </div>}
      <div className="grid2">
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>Contact and agreement</h2>
          <dl className="kv"><dt>Contact</dt><dd>{c.contact_name || '—'}</dd><dt>Phone</dt><dd>{fmtPhone(c.phone) || '—'}</dd><dt>Email</dt><dd>{c.email || '—'}</dd>
            <dt>Master agreement</dt><dd>{c.agreement_signed_at ? <>Signed by {c.agreement_signer}, {fmtDateTime(c.agreement_signed_at)}</> : <span className="bad">Not signed. The crew lead signs it in the crew portal.</span>}</dd></dl>
          {c.notes && <p className="muted" style={{ whiteSpace: 'pre-wrap', marginTop: 10 }}>{c.notes}</p>}
        </div>
        <div className="card">
          <div className="card-head"><h2>Crew lead login</h2>{s.is('owner') && <button className="btn small" onClick={() => setDlg('invite')}>{Icon.plus}Invite crew lead</button>}</div>
          {data.leads.map((l) => <div key={l.id} className="row between" style={{ padding: '4px 0' }}><span><strong>{l.full_name || l.email}</strong> <span className="muted small">{l.email}</span></span>{l.active ? <Pill color="#16803C">Active</Pill> : <Pill>Turned off</Pill>}</div>)}
          {data.invites.map((i) => <div key={i.id} className="row between" style={{ padding: '4px 0' }}><span>{i.full_name || i.email} <span className="muted small">{i.email}</span></span><Pill color="#B45309">Invited, not signed up yet</Pill></div>)}
          {!data.leads.length && !data.invites.length && <p className="muted">No login yet. The crew lead needs one to accept work orders{s.is('owner') ? '.' : '; the owner sends the invitation.'}</p>}
          <p className="small faint" style={{ marginTop: 8 }}>One login per crew. The crew lead sees only this crew’s work orders, schedule, invoices and documents.</p>
        </div>
      </div>
      <div className="card">
        <div className="card-head"><h2>Documents</h2>{canWrite && <button className="btn small" onClick={() => setDlg('doc')}>{Icon.plus}Add a document</button>}</div>
        <Crud compact table="crew_documents" where={(b) => b.eq('crew_id', id)} order="created_at" noun="document" canWrite={false} canDelete={canWrite} reloadKey={tick} onChange={bump}
          empty="The crew lead uploads the W-9 and insurance certificate in the crew portal, or add them here."
          columns={[{ label: 'Document', render: (r) => (canWrite ? <button className="link-btn" onClick={() => act(toast, () => openFile(r.path))}>{DOC_KINDS[r.kind]}: {r.name}</button> : <span>{DOC_KINDS[r.kind]}: {r.name}</span>) },
            { label: 'Expires', render: (r) => (r.expires_on ? <span className={r.expires_on < today ? 'bad' : ''}>{fmtDate(r.expires_on)}</span> : '') }, { label: 'Status', render: (r) => <>{cell.pill('status', DOC_ST)(r)}{r.review_note && <div className="small muted">{r.review_note}</div>}</> }, { label: 'Added', render: cell.date('created_at') }]}
          rowActions={(r) => canWrite && r.status === 'submitted' && <><button className="btn small good" onClick={() => review(r, 'approved')}>Approve</button> <button className="btn small" onClick={() => review(r, 'rejected')}>Reject</button></>} />
      </div>
      <Crud title="Crew members and licenses" table="crew_members" where={(b) => b.eq('crew_id', id)} order="name" asc noun="crew member" canWrite={canWrite} base={{ crew_id: id }} onChange={bump} reloadKey={tick}
        empty="List everyone on the crew with their license. An expired license blocks new work orders and payments."
        fields={[{ key: 'name', label: 'Name', required: true }, { key: 'license_type', label: 'License type', placeholder: 'Journeyman, apprentice…' }, { key: 'license_no', label: 'License number' }, { key: 'license_expires', label: 'Expires', type: 'date' }, { key: 'active', label: 'On the crew now', type: 'checkbox', default: true }]}
        columns={[{ key: 'name', label: 'Name' }, { key: 'license_type', label: 'License' }, { key: 'license_no', label: 'Number' }, { label: 'Expires', render: (r) => (r.license_expires ? <span className={r.license_expires < today ? 'bad' : ''}>{fmtDate(r.license_expires)}</span> : <span className="bad">Missing</span>) }, { label: 'On crew', render: cell.yes('active') }]} />
      {seesRates && <Crud title="Rates per square foot under roof" table="crew_rates" where={(b) => b.eq('crew_id', id)} order="effective_on" noun="rate" addLabel="Add rate" canWrite={s.is('owner')} base={{ crew_id: id }} reloadKey={tick}
        empty="No rates yet. A work order can’t be created for a phase until the crew has a rate for it."
        fields={[{ key: 'phase', label: 'Phase', type: 'select', required: true, options: CREW_PHASES, default: c.phases[0] }, { key: 'rate_per_sqft', label: 'Rate per sq ft', type: 'number', required: true, min: 0.0001 },
          { key: 'effective_on', label: 'Effective from', type: 'date', required: true, default: today }, { key: 'customer_id', label: 'Only for this builder', type: 'select', none: 'All builders', options: data.customers.map((x) => [x.id, x.name]) }, { key: 'plan_name', label: 'Only for this plan', hint: 'blank = all plans' }]}
        beforeSave={(v) => ({ ...v, plan_name: v.plan_name || null })}
        columns={[{ label: 'Phase', render: (r) => CREW_PHASES[r.phase] }, { label: 'Rate per sq ft', num: true, render: (r) => `$${Number(r.rate_per_sqft).toFixed(4).replace(/0{1,2}$/, '')}` }, { label: 'Effective from', render: (r) => <>{fmtDate(r.effective_on)}{r.effective_on > today && <span className="muted small"> · not yet</span>}</> },
          { label: 'Applies to', render: (r) => [cust[r.customer_id], r.plan_name].filter(Boolean).join(' · ') || 'All work' }]} />}
      {seesRates && <p className="small faint">A work order uses the rate in force the day it’s created: the most specific match (builder and plan) wins, then the latest effective date. To change a rate, add a new one with its start date; past work orders keep the rate they were created with.</p>}
      <div className="card"><h2 style={{ marginBottom: 10 }}>History</h2><History entity="crew" id={id} reloadKey={tick} /></div>
      {dlg === 'edit' && <FormModal title="Edit crew" fields={crewFields} initial={{ ...c, does_rough: c.phases.includes('rough'), does_trim: c.phases.includes('trim') }} onClose={() => setDlg(null)}
        onSave={async (v) => { const row = crewRow(v); if (!row.phases.length) throw new Error('Choose rough-in, trim or both.'); await q(db('crews').update(row).eq('id', id)); bump() }} />}
      {dlg === 'invite' && <FormModal title="Invite the crew lead" saveLabel="Create invitation" onClose={() => setDlg(null)} onSave={invite} fields={[{ key: 'full_name', label: 'Name', required: true }, { key: 'email', label: 'Email', required: true }]}>
        <p className="muted small" style={{ margin: 0 }}>They create their account at {window.location.origin} with this email address. After they confirm it, they land in this crew’s portal. Tell them to expect it; this version doesn’t send the invitation email for you.</p></FormModal>}
      {dlg === 'doc' && <DocUpload onClose={() => setDlg(null)} onSave={upload} />}
    </div>
  )
}

export function DocUpload({ onClose, onSave, kinds = DOC_KINDS }) {
  const [file, setFile] = useState(null)
  return (
    <FormModal title="Add a document" saveLabel="Upload" onClose={onClose} onSave={(v) => onSave(v, file)}
      fields={[{ key: 'kind', label: 'Document', type: 'select', required: true, options: kinds, default: 'coi' }, { key: 'expires_on', label: 'Expires', type: 'date', hint: 'insurance and licenses' }]}>
      <label className="field"><span>File <em className="hint">PDF or photo</em></span><input className="input" type="file" accept="application/pdf,image/*" onChange={(e) => setFile(e.target.files[0] || null)} /></label>
    </FormModal>
  )
}
