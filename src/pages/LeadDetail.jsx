// One lead, as a project: where it is and who to call, its plans, site visits and walkthroughs, the log of notes,
// calls and emails, its estimates and proposals, and its contracts. It becomes a job from here, and everything on
// this page follows it. (Database: migration 0017.)
import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act, uploadFile, openFile, removeFile } from '../lib/db'
import { FormModal, History, Loading, Status, Tabs } from '../components/forms'
import { BackLink, Icon, Pill, askConfirm, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { EST_STATUS, JOB_STATUS } from '../lib/constants'
import { fmtDate, fmtSize, money, money2 } from '../lib/format'
import { leadFields } from './Leads'
import { Contracts } from './JobWork'
import { Walkthrough } from './Walkthrough'

export const VISITS = { site_visit: 'Site visit', walkthrough: 'Walkthrough', meeting: 'Meeting', call: 'Call' }
const LOGS = { note: 'Note', call: 'Call', email: 'Email', text: 'Text', meeting: 'Meeting' }
const pad = (n) => String(n).padStart(2, '0')
const toLocal = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}` }
export const fmtWhen = (iso) => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export function LeadDetail() {
  const { id } = useParams(); const s = useSession(); const toast = useToast(); const nav = useNavigate(); const [sp] = useSearchParams()
  const [tab, setTab] = useState(sp.get('tab') || 'overview'); const [tick, setTick] = useState(0); const [edit, setEdit] = useState(false)
  const again = () => setTick((t) => t + 1)
  const { data, loading, error } = useLoad(async () => {
    const lead = await q(db('leads').select('*').eq('id', id).maybeSingle())
    if (!lead) return { lead: null }
    const [stages, customers, people, contacts, jobs, estimates, visits, files] = await Promise.all([
      q(db('lead_stages').select('*').order('position')), q(db('customers').select('id, name, phone, email, address').order('name')),
      q(db('profiles').select('id, full_name, role').in('role', ['owner', 'estimator', 'pm']).eq('active', true)),
      lead.customer_id ? q(db('contacts').select('*').eq('customer_id', lead.customer_id).order('name')) : [],
      q(db('jobs').select('id, number, name, status').eq('lead_id', id)),
      q(db('estimates').select('id, name, version, status, total, sqft_under_roof, created_at, sent_at, accepted_at, job_id').eq('lead_id', id).order('version', { ascending: false })),
      q(db('lead_visits').select('*').eq('lead_id', id).order('at')), q(db('lead_files').select('*').eq('lead_id', id).order('created_at', { ascending: false })),
    ])
    return { lead, stages, customers, people, contacts, job: jobs[0], estimates, visits, files }
  }, [id, tick])
  if (loading || error) return <Loading error={error} />
  if (!data.lead) return <div className="empty"><h2>Lead not found</h2></div>
  const { lead: l, stages, customers, people, job, estimates } = data
  const can = s.is('owner', 'estimator', 'pm'); const stage = stages.find((x) => x.id === l.stage_id); const customer = customers.find((c) => c.id === l.customer_id)
  const signed = estimates.find((e) => e.status === 'accepted' && !e.job_id)
  const setStage = (sid) => { const st = stages.find((x) => x.id === sid); act(toast, () => q(db('leads').update({ stage_id: sid, closed_at: st?.is_won || st?.is_lost ? (l.closed_at || new Date().toISOString()) : null }).eq('id', l.id)), `Moved to ${st?.name}`).then(again) }
  const convert = async () => {
    if (!(await askConfirm({ title: 'Make this an active job?', message: signed ? 'The signed proposal sets the job’s contract, square footage and budget. The plans, contracts and history come with it.' : 'The job starts with this lead’s customer, address, plans and contracts. There is no signed proposal yet, so the contract amount starts at zero; a proposal signed later sets it.', confirmLabel: 'Create the job' }))) return
    await act(toast, async () => { const jid = signed ? await rpc('job_create_from_estimate', { p_estimate: signed.id, p_billing: 'invoice' }) : await rpc('lead_to_job', { p_lead: l.id }); nav(`/jobs/${jid}`) }, 'Job created')
  }
  const tabs = [['overview', 'Overview'], ['plans', `Plans and files (${data.files.length})`], !job && ['walk', 'Plan walkthrough'], ['estimates', `Estimates and proposals (${estimates.length})`], ['contracts', 'Contracts']].filter(Boolean)
  return (
    <div className="stack">
      <div><BackLink to="/leads">Leads</BackLink>
        <div className="page-head" style={{ marginBottom: 0 }}>
          <div><h1>{l.title}</h1><p>{customer ? <Link to={`/customers/${customer.id}`}>{customer.name}</Link> : 'No customer yet'}{l.address && ` · ${[l.address, l.city].filter(Boolean).join(', ')}`} · {stage ? <Pill color={stage.color}>{stage.name}</Pill> : <Pill>No stage</Pill>}</p></div>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {can && <button className="btn" onClick={() => setEdit(true)}>{Icon.edit}Edit</button>}
            {job ? <Link className="btn primary" to={`/jobs/${job.id}`}>Open job J-{job.number}</Link> : can && <button className="btn good" onClick={convert}>Convert to a job</button>}
          </div>
        </div>
      </div>
      {job && <div className="callout good">This lead is now job <Link to={`/jobs/${job.id}`}>J-{job.number} {job.name}</Link> (<Status map={JOB_STATUS} value={job.status} />). Its plans, contracts and estimates carried over.</div>}
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'overview' && <Overview data={data} can={can} stage={stage} customer={customer} setStage={setStage} again={again} tick={tick} />}
      {tab === 'walk' && !job && <Walkthrough leadId={l.id} />}
      {tab === 'plans' && <Plans l={l} files={data.files} can={can} again={again} />}
      {tab === 'estimates' && <Estimates l={l} estimates={estimates} again={again} />}
      {tab === 'contracts' && <Contracts lead={{ ...l, customer_name: customer?.name }} />}
      {edit && <FormModal title="Edit lead" wide fields={leadFields(customers, stages, people)} initial={l} onClose={() => setEdit(false)}
        onSave={async (v) => { const st = stages.find((x) => x.id === v.stage_id); await q(db('leads').update({ ...v, closed_at: st?.is_won || st?.is_lost ? (l.closed_at || new Date().toISOString()) : null }).eq('id', l.id)); again() }} />}
    </div>
  )
}

function Overview({ data, can, stage, customer, setStage, again, tick }) {
  const toast = useToast(); const { lead: l, stages, people, contacts, visits } = data
  const [visit, setVisit] = useState(null); const [kind, setKind] = useState('note'); const [text, setText] = useState(''); const [busy, setBusy] = useState(false)
  const who = Object.fromEntries(people.map((p) => [p.id, p.full_name || p.role]))
  const saveVisit = async (v) => {
    const row = { kind: v.kind, at: new Date(v.at).toISOString(), assigned_to: v.assigned_to || null, notes: v.notes || '', done: !!v.done, outcome: v.outcome || '' }
    if (visit.id) await q(db('lead_visits').update(row).eq('id', visit.id)); else await q(db('lead_visits').insert({ ...row, lead_id: l.id }))
    again()
  }
  const dropVisit = async (v) => { if (!(await askConfirm({ title: 'Remove this from the schedule?', confirmLabel: 'Remove', danger: true }))) return; if (await act(toast, () => q(db('lead_visits').delete().eq('id', v.id)))) again() }
  const log = async () => { setBusy(true); const ok = await act(toast, () => rpc('lead_log', { p_lead: l.id, p_kind: kind, p_text: text }), 'Logged'); setBusy(false); if (ok) { setText(''); again() } }
  const next = new Date(Date.now() + 864e5); next.setHours(9, 0, 0, 0)
  return (
    <div className="stack">
      <div className="grid2">
        <div className="card">
          <div className="card-head"><h2>Project</h2>{can && <select className="input" style={{ width: 'auto' }} aria-label="Stage" value={l.stage_id || ''} onChange={(e) => setStage(e.target.value)}>{stages.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</div>
          <dl className="kv">
            <dt>Address</dt><dd>{[l.address, l.city].filter(Boolean).join(', ') || '—'}</dd><dt>Plan</dt><dd>{l.plan_name || '—'}</dd><dt>Estimated value</dt><dd>{Number(l.est_value) > 0 ? money(l.est_value) : '—'}</dd>
            <dt>Estimator</dt><dd>{who[l.estimator_id] || '—'}</dd><dt>Next follow-up</dt><dd>{fmtDate(l.next_follow_up) || '—'}</dd><dt>Source</dt><dd>{l.source || '—'}</dd>
            {stage?.is_lost && <><dt>Reason lost</dt><dd>{l.lost_reason || '—'}</dd></>}
          </dl>
          {l.notes && <p className="muted" style={{ marginTop: 10, whiteSpace: 'pre-wrap' }}>{l.notes}</p>}
        </div>
        <div className="card">
          <div className="card-head"><h2>Contact</h2>{customer && <Link className="btn small" to={`/customers/${customer.id}`}>Open customer</Link>}</div>
          {!customer ? <p className="muted small">No customer on this lead yet. Edit the lead to choose one.</p> : <>
            <p style={{ margin: '0 0 6px' }}><strong>{customer.name}</strong></p>
            <p className="small" style={{ margin: 0 }}>{customer.phone && <a href={`tel:${customer.phone}`}>{customer.phone}</a>}{customer.phone && customer.email && ' · '}{customer.email && <a href={`mailto:${customer.email}`}>{customer.email}</a>}</p>
            {customer.address && <p className="small muted" style={{ margin: '2px 0 0' }}>{customer.address}</p>}
            {contacts.length > 0 && <ul className="people">{contacts.map((c) => <li key={c.id}><strong>{c.name}</strong>{c.title && <span className="muted"> · {c.title}</span>}
              <div className="small">{c.phone && <a href={`tel:${c.phone}`}>{c.phone}</a>}{c.phone && c.email && ' · '}{c.email && <a href={`mailto:${c.email}`}>{c.email}</a>}</div></li>)}</ul>}
            {!contacts.length && !customer.phone && !customer.email && <p className="muted small">No phone or email on file. Add contacts on the customer’s page.</p>}</>}
        </div>
      </div>
      <div className="card">
        <div className="card-head"><h2>Site visits and walkthroughs</h2>{can && <button className="btn small primary" onClick={() => setVisit({ kind: 'site_visit', at: toLocal(next.toISOString()), assigned_to: l.estimator_id || '' })}>{Icon.calendar}Schedule</button>}</div>
        {!visits.length ? <p className="muted small" style={{ margin: 0 }}>Nothing scheduled. Put the site visit or the walkthrough with the customer on the calendar; whoever it is assigned to is told.</p>
          : <ul className="visits">{visits.map((v) => { const late = !v.done && new Date(v.at) < new Date(); return (
            <li key={v.id} className={v.done ? 'done' : ''}>
              <div><strong>{VISITS[v.kind]}</strong> · <span className={late ? 'bad' : ''}>{fmtWhen(v.at)}</span>{v.assigned_to && <span className="muted"> · {who[v.assigned_to] || 'Assigned'}</span>} {v.done ? <Pill color="#16803C">Done</Pill> : late ? <Pill color="#B42318">Past due</Pill> : null}
                {(v.notes || v.outcome) && <div className="small muted">{[v.notes, v.outcome && `Outcome: ${v.outcome}`].filter(Boolean).join(' · ')}</div>}</div>
              {can && <span className="row">{!v.done && <button className="btn small" onClick={() => setVisit({ ...v, at: toLocal(v.at), done: true })}>Mark done</button>}<button className="btn small ghost" aria-label="Edit" onClick={() => setVisit({ ...v, at: toLocal(v.at) })}>{Icon.edit}</button><button className="btn small ghost" aria-label="Remove" onClick={() => dropVisit(v)}>{Icon.trash}</button></span>}
            </li>) })}</ul>}
      </div>
      <div className="card stack">
        <h2 style={{ margin: 0 }}>Notes, calls and emails</h2>
        <div className="seg" role="radiogroup" aria-label="Kind of entry">{Object.entries(LOGS).map(([k, name]) => <button key={k} role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{name}</button>)}</div>
        <textarea className="input" rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label="What happened" placeholder={kind === 'email' ? 'Paste the email, or say what was sent and what they answered' : kind === 'call' ? 'Who you talked to and what was said' : 'What happened, what was said, what comes next'} />
        <div><button className="btn primary" disabled={busy || !text.trim()} onClick={log}>Add to the log</button></div>
        <History entity="lead" id={l.id} reloadKey={tick} />
      </div>
      {visit && <FormModal title={visit.id ? 'Visit' : 'Schedule a visit'} initial={visit} onClose={() => setVisit(null)} onSave={saveVisit} saveLabel={visit.id ? 'Save' : 'Schedule'}
        fields={[{ key: 'kind', label: 'What', type: 'select', required: true, options: VISITS }, { key: 'at', label: 'When', type: 'datetime', required: true }, { key: 'assigned_to', label: 'Who goes', type: 'select', options: people.map((p) => [p.id, p.full_name || p.role]) },
          { key: 'notes', label: 'Notes', type: 'textarea', span2: true, placeholder: 'Gate code, who to meet, what to bring' }, ...(visit.id ? [{ key: 'done', label: 'Done', type: 'checkbox' }, { key: 'outcome', label: 'Outcome', span2: true, placeholder: 'What was decided' }] : [])]} />}
    </div>
  )
}

function Plans({ l, files, can, again }) {
  const s = useSession(); const toast = useToast(); const [busy, setBusy] = useState(false)
  const upload = async (e) => {
    const list = [...e.target.files]; e.target.value = ''; setBusy(true)
    for (const f of list) await act(toast, async () => { const up = await uploadFile(`${s.company.id}/leads/${l.id}`, f); await q(db('lead_files').insert({ lead_id: l.id, kind: f.type === 'application/pdf' ? 'plan' : 'photo', ...up })) })
    setBusy(false); again()
  }
  const del = async (f) => { if (!(await askConfirm({ title: 'Delete this file?', confirmLabel: 'Delete', danger: true }))) return; await removeFile(f.path); if (await act(toast, () => q(db('lead_files').delete().eq('id', f.id)))) again() }
  return (
    <div className="card">
      <div className="card-head"><h2>Plans and files</h2>{can && <label className="btn primary">{Icon.plus}{busy ? 'Uploading…' : 'Add plans or photos'}<input type="file" accept="application/pdf,image/*" multiple hidden onChange={upload} disabled={busy} /></label>}</div>
      <p className="muted small" style={{ margin: '0 0 10px' }}>The builder’s plans and any photos from the site. Open a plan under Plan walkthrough to drop symbols on it with the customer. Plans and marks go with the lead into the job.</p>
      {!files.length ? <p className="muted">No plans yet.</p> : <ul className="filelist">{files.map((f) => (
        <li key={f.id}><button className="link-btn" onClick={() => act(toast, () => openFile(f.path))}>{f.kind === 'plan' ? Icon.file : Icon.image}{f.name}</button>
          <span className="small muted">{f.kind === 'plan' ? 'Plan' : 'Photo'} · {fmtSize(f.size)} · {fmtDate(f.created_at)}</span>{can && <button className="btn small ghost" aria-label={`Delete ${f.name}`} onClick={() => del(f)}>{Icon.trash}</button>}</li>))}</ul>}
    </div>
  )
}

function Estimates({ l, estimates }) {
  const s = useSession(); const toast = useToast(); const nav = useNavigate()
  const start = () => act(toast, async () => {
    const c = s.company
    const [e] = await q(db('estimates').insert({ lead_id: l.id, customer_id: l.customer_id, name: l.title, address: l.address, city: l.city, plan_name: l.plan_name,
      labor_rate: c.default_labor_rate, burden_pct: c.default_burden_pct, overhead_pct: c.default_overhead_pct, profit_pct: c.default_profit_pct, tax_pct: c.default_tax_pct }).select('id'))
    nav(`/estimates/${e.id}`)
  }, 'Estimate started')
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><h2>Estimates and proposals</h2>{s.is('owner', 'estimator') && <button className="btn primary" onClick={start}>{Icon.plus}Start an estimate</button>}</div>
        <p className="muted small" style={{ margin: 0 }}>The takeoff (square feet under roof) and the pricing are done in the estimate. The proposal is sent from it for signature, and a signed proposal moves this lead to won.</p>
      </div>
      {!estimates.length ? <div className="empty"><h2>No estimate yet</h2><p>Start one; it opens with this lead’s customer, address and plan.</p></div>
        : <div className="jobcards">{estimates.map((e) => (
          <Link key={e.id} className="jobcard" to={`/estimates/${e.id}`}>
            <div className="row between"><strong>{e.name}{e.version > 1 ? ` · v${e.version}` : ''}</strong><Status map={EST_STATUS} value={e.status} /></div>
            <div className="pay-big" style={{ fontSize: 22 }}>{money2(e.total)}</div>
            <div className="small muted">{Number(e.sqft_under_roof).toLocaleString()} sq ft · {e.accepted_at ? `proposal signed ${fmtDate(e.accepted_at)}` : e.sent_at ? `proposal sent ${fmtDate(e.sent_at)}` : `started ${fmtDate(e.created_at)}; proposal not sent`}</div>
          </Link>))}</div>}
    </div>
  )
}
