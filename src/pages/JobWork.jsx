// Working inside a job: its estimate, its contracts and its schedule. (Database: migration 0017.)
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { Crud, FormModal, Loading, Status, cell } from '../components/forms'
import { CopyLink, Field, Icon, Modal, Pill, askConfirm, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { SendLink } from '../components/SendLink'
import { SignaturePad } from './Sign'
import { CREW_PHASES, EST_STATUS, WO_PHASES, WO_STATUS } from '../lib/constants'
import { fmtDate, fmtDateTime, money2, todayISO } from '../lib/format'
import { BLANKS, blanksLeft, fillContract } from '../lib/contracts'

// ---------- Estimate ----------
export function JobEstimate({ j }) {
  const s = useSession(); const toast = useToast(); const nav = useNavigate()
  const { data, loading, error } = useLoad(async () => {
    const cols = 'id, name, version, status, total, sqft_under_roof, created_at, sent_at, accepted_at'
    const [mine, fromLead] = await Promise.all([q(db('estimates').select(cols).eq('job_id', j.id)), j.lead_id ? q(db('estimates').select(cols).eq('lead_id', j.lead_id)) : []])
    return [...mine, ...fromLead.filter((e) => !mine.some((m) => m.id === e.id))].sort((a, b) => b.created_at.localeCompare(a.created_at))
  }, [j.id])
  if (loading || error) return <Loading error={error} />
  const can = s.is('owner', 'estimator') && !j.estimate_id
  const start = () => act(toast, async () => { const id = await rpc('estimate_start_for_job', { p_job: j.id }); nav(`/estimates/${id}`) }, 'Estimate started')
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><h2>Estimate</h2>{can && <button className="btn primary" onClick={start}>{Icon.plus}{data.length ? 'Start another estimate' : 'Start the estimate'}</button>}</div>
        <p className="muted small" style={{ margin: 0 }}>{j.estimate_id ? 'This job has a signed estimate; it set the contract, the square footage and the budget. Added work is priced with a change order.'
          : 'The estimate starts with this job’s customer, address, plan and square footage. When the customer signs the proposal, it becomes this job’s contract: the amount, the square footage and the budget.'}</p>
      </div>
      {!data.length ? <div className="empty"><h2>No estimate on this job yet</h2><p>{can ? 'Start the estimate here, send the proposal, and the signed price lands on this job.' : 'An estimator starts it from here.'}</p></div>
        : <div className="jobcards">{data.map((e) => (
          <Link key={e.id} className="jobcard" to={`/estimates/${e.id}`}>
            <div className="row between"><strong>{e.name}{e.version > 1 ? ` · v${e.version}` : ''}</strong><Status map={EST_STATUS} value={e.status} /></div>
            <div className="pay-big" style={{ fontSize: 22 }}>{money2(e.total)}</div>
            <div className="small muted">{Number(e.sqft_under_roof).toLocaleString()} sq ft · {e.accepted_at ? `signed ${fmtDate(e.accepted_at)}` : e.sent_at ? `sent ${fmtDate(e.sent_at)}` : `started ${fmtDate(e.created_at)}`}</div>
            {j.estimate_id === e.id && <div><Pill color="#16803C">This job’s contract</Pill></div>}
          </Link>))}</div>}
    </div>
  )
}

// ---------- Contracts ----------
const K_STATUS = { draft: ['Draft', '#5A667B'], sent: ['Sent for signature', '#1F6FEB'], signed: ['Signed', '#16803C'], declined: ['Declined', '#B42318'], void: ['Void', '#5A667B'] }

// On a job (job) or on a lead (lead). A job that came from a lead shows the lead's contracts too: one project.
export function Contracts({ job, lead }) {
  const j = job || { name: lead.title, customer_name: lead.customer_name, address: lead.address, city: lead.city, plan_name: lead.plan_name }
  const key = job ? (job.lead_id ? ['lead_id', job.lead_id] : ['job_id', job.id]) : ['lead_id', lead.id], owner = job ? { job_id: job.id } : { lead_id: lead.id }
  const s = useSession(); const toast = useToast(); const [tick, setTick] = useState(0); const [add, setAdd] = useState(false), [edit, setEdit] = useState(null), [link, setLink] = useState(null), [counter, setCounter] = useState(null), [signer, setSigner] = useState(null)
  const can = s.is('owner', 'pm', 'estimator'); const again = () => setTick((t) => t + 1)
  const { data, loading, error } = useLoad(async () => {
    const [rows, templates] = await Promise.all([q(db('contracts').select('*').eq(key[0], key[1]).order('number')), q(db('contract_templates').select('id, name, body').eq('active', true).order('name'))])
    const links = rows.length ? await q(db('sign_links').select('token, ref_id, created_at, revoked_at, viewed_at, signed_at, decision, signer_name, signer_label, sent_to_email, sent_to_phone').eq('kind', 'contract').in('ref_id', rows.map((r) => r.id)).order('created_at')) : []
    return { rows: rows.map((r) => ({ ...r, link: links.filter((l) => l.ref_id === r.id && (!l.revoked_at || r.status === 'void')).pop(), signers: links.filter((l) => l.ref_id === r.id && !l.revoked_at) })), templates }
  }, [key[1], tick])
  if (loading || error) return <Loading error={error} />
  const url = (t) => `${window.location.origin}/sign/${t}`
  const create = async (v) => {
    const t = data.templates.find((x) => x.id === v.template_id)
    const [row] = await q(db('contracts').insert({ ...owner, title: v.title, body: fillContract(t?.body || '', { company: s.company, job: j }) }).select('*'))
    again(); setEdit(row)
  }
  const send = async (r) => { await act(toast, async () => { const token = await rpc('contract_send', { p_id: r.id }); setLink({ id: r.id, url: url(token) }); again() }, 'Ready to send') }
  const addSigner = async (r, v) => { const token = await rpc('contract_add_signer', { p_id: r.id, p_label: v.label }); setLink({ id: r.id, url: url(token), extra: v.label || 'the added signer' }); again() }
  const dropSigner = async (l) => { if (!(await askConfirm({ title: 'Take this signer off?', message: 'Their link stops working. If everyone else has signed, the contract is signed.', confirmLabel: 'Take them off', danger: true }))) return; if (await act(toast, () => rpc('contract_remove_signer', { p_token: l.token }), 'Signer taken off')) again() }
  const voidIt = async (r) => { if (!(await askConfirm({ title: `Void contract ${r.number}?`, message: r.status === 'sent' ? 'Its signing link stops working.' : '', confirmLabel: 'Void', danger: true }))) return; if (await act(toast, () => q(db('contracts').update({ status: 'void' }).eq('id', r.id)), 'Voided')) again() }
  const remove = async (r) => { if (!(await askConfirm({ title: 'Delete this draft?', confirmLabel: 'Delete', danger: true }))) return; if (await act(toast, () => q(db('contracts').delete().eq('id', r.id)), 'Deleted')) again() }
  const copy = async (r) => { await act(toast, async () => { const [row] = await q(db('contracts').insert({ ...owner, title: r.title, body: r.body }).select('*')); again(); setEdit(row) }, 'Copied to a new draft') }
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><h2>Contracts</h2>{can && <button className="btn primary" onClick={() => setAdd(true)}>{Icon.plus}New contract</button>}</div>
        <p className="muted small" style={{ margin: 0 }}>Write the contract for this {job ? 'job' : 'project'} from one of your templates, send the link, and the customer signs on a phone or computer. The signed copy stays here exactly as it was signed.</p>
      </div>
      {!data.rows.length ? <div className="empty"><h2>No contracts yet</h2><p>{data.templates.length ? 'Start one from a template.' : 'Templates are kept under Settings, Lists, Contract templates. You can also write one from scratch.'}</p></div>
        : data.rows.map((r) => (
          <div className="card" key={r.id}>
            <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}><h2 style={{ margin: 0 }}>{r.number}. {r.title}</h2><Status map={K_STATUS} value={r.status} /></div>
            <p className="small muted" style={{ margin: '4px 0 10px' }}>{r.status === 'signed' ? `Signed by ${r.signed_by_name} on ${fmtDate(r.signed_at)}. ${r.countersigned_at ? `Countersigned by ${r.countersigned_name} on ${fmtDate(r.countersigned_at)}: fully signed.` : 'Waiting for an owner to countersign.'}` : r.status === 'declined' ? `Declined by ${r.signed_by_name}.` : r.status === 'sent' ? (r.signers.length > 1 ? `${r.signers.filter((l) => l.signed_at).length} of ${r.signers.length} signers have signed.` : r.link?.viewed_at ? `Opened by the customer ${fmtDate(r.link.viewed_at)}; not signed yet.` : 'Sent; not opened yet.')
              : r.status === 'draft' ? (blanksLeft(r.body).length ? `Blanks to fill before sending: ${blanksLeft(r.body).join(', ')}` : 'Draft. Read it through, then send it for signature.') : 'Void.'}</p>
            <div className="row" style={{ flexWrap: 'wrap' }}>
              <button className="btn small" onClick={() => setEdit(r)}>{r.status === 'draft' && can ? <>{Icon.edit}Edit</> : 'Read'}</button>
              {can && ['draft', 'sent'].includes(r.status) && <button className="btn small primary" onClick={() => send(r)}>{Icon.send}{r.status === 'sent' ? 'New link' : 'Send for signature'}</button>}
              {r.link && r.status !== 'draft' && <a className="btn small" href={url(r.link.token)} target="_blank" rel="noreferrer">{r.status === 'signed' ? 'Open the signed copy' : 'Open what the customer sees'}</a>}
              {can && r.status === 'sent' && r.signers.length > 0 && r.signers.length < 6 && <button className="btn small" onClick={() => setSigner(r)}>{Icon.plus}Add another signer</button>}
              {r.status === 'signed' && !r.countersigned_at && s.is('owner') && <button className="btn small primary" onClick={() => setCounter(r)}>{Icon.edit}Countersign</button>}
              {can && ['declined', 'void', 'signed'].includes(r.status) && <button className="btn small ghost" onClick={() => copy(r)}>{Icon.copy}Copy to a new draft</button>}
              {can && ['draft', 'sent', 'declined'].includes(r.status) && (r.status === 'draft' ? <button className="btn small ghost danger" onClick={() => remove(r)}>{Icon.trash}Delete</button> : <button className="btn small ghost" onClick={() => voidIt(r)}>Void</button>)}
            </div>
            {r.status === 'sent' && r.signers.length > 1 && <ul className="plain signers">{r.signers.map((l, i) => <li key={l.token} className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><span><b>{l.signer_label || (i === 0 ? 'First signer' : `Signer ${i + 1}`)}</b>: {l.signed_at ? `signed by ${l.signer_name} ${fmtDate(l.signed_at)}` : l.viewed_at ? `opened ${fmtDate(l.viewed_at)}, not signed` : l.sent_to_email || l.sent_to_phone ? `sent to ${l.sent_to_email || l.sent_to_phone}, not opened` : 'link not sent yet'}</span>
              {can && !l.signed_at && <span className="row" style={{ gap: 6 }}><button className="link-btn" onClick={() => setLink({ id: r.id, url: url(l.token), extra: l.signer_label || `signer ${i + 1}` })}>Get the link</button><button className="link-btn" onClick={() => dropSigner(l)}>Take off</button></span>}</li>)}</ul>}
            {link?.id === r.id && <div style={{ marginTop: 12 }}><p className="muted small" style={{ margin: '0 0 6px' }}>{link.extra ? `This link is for ${link.extra} only. Each signer has their own.` : 'Send this link to the customer. You’re told when they sign.'}</p><CopyLink link={link.url} label="Contract link" /><SendLink key={link.url} link={link.url} /></div>}
          </div>))}
      {signer && <FormModal title="Add another signer" saveLabel="Make their link" initial={{ label: '' }} onClose={() => setSigner(null)} onSave={(v) => addSigner(signer, v)} fields={[{ key: 'label', label: 'Who is this for', placeholder: 'Spouse, co-owner, lender', span2: true }]}>
        <p className="muted small" style={{ margin: 0 }}>They get their own link to the same contract. It is signed when everyone has signed, and declined if anyone declines. Up to six signers.</p></FormModal>}
      {counter && <Countersign contract={counter} onClose={() => setCounter(null)} onDone={() => { setCounter(null); again() }} />}
      {add && <FormModal title="New contract" saveLabel="Create draft" onClose={() => setAdd(false)} onSave={create} initial={{ title: 'Electrical work agreement', template_id: data.templates[0]?.id || '' }}
        fields={[{ key: 'template_id', label: 'Start from', type: 'select', options: [...data.templates.map((t) => [t.id, t.name]), ['', 'A blank page']] }, { key: 'title', label: 'Title', required: true }]}>
        <p className="muted small" style={{ margin: 0 }}>The customer, project, address and today’s date are filled in{job ? ', with the contract amount, from this job' : ' from this lead'}. You can edit every word before sending.</p></FormModal>}
      {edit && (edit.status === 'draft' && can
        ? <FormModal title={`Contract ${edit.number}`} wide initial={edit} onClose={() => setEdit(null)} onSave={async (v) => { await q(db('contracts').update({ title: v.title, body: v.body }).eq('id', edit.id)); again() }}
          fields={[{ key: 'title', label: 'Title', required: true, span2: true }, { key: 'body', label: 'Wording', type: 'textarea', rows: 18, span2: true, hint: 'A line starting with # is a heading' }]} />
        : <Modal title={`${edit.number}. ${edit.title}`} wide onClose={() => setEdit(null)} footer={<button className="btn" onClick={() => setEdit(null)}>Close</button>}><ContractBody body={edit.body} /></Modal>)}
    </div>
  )
}

// The owner signs for the company after the customer has. Both signatures then show on the customer's copy.
function Countersign({ contract, onClose, onDone }) {
  const s = useSession(); const toast = useToast(); const [name, setName] = useState(s.profile?.full_name || ''), [title, setTitle] = useState('Owner'), [sig, setSig] = useState(null), [busy, setBusy] = useState(false)
  const go = async () => { setBusy(true); const ok = await act(toast, () => rpc('contract_countersign', { p_id: contract.id, p_name: name, p_title: title, p_signature: sig }), 'Countersigned. The contract is fully signed.'); setBusy(false); if (ok) onDone() }
  return (
    <Modal title={`Countersign: ${contract.title}`} onClose={onClose} footer={<button className="btn good" disabled={busy || name.trim().length < 2 || !sig} onClick={go}>Countersign</button>}>
      <p className="muted" style={{ margin: 0 }}>{contract.signed_by_name} signed on {fmtDate(contract.signed_at)}. Your signature here is the company’s, and it shows on the customer’s copy.</p>
      <div className="form"><Field label="Your full name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></Field><Field label="Title"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></Field></div>
      <Field label="Signature"><SignaturePad onChange={setSig} /></Field>
    </Modal>
  )
}

// Contract wording on a page: lines starting with "# " are headings, the rest reads as written.
export function ContractBody({ body }) {
  return <div className="contract">{String(body || '').split(/\n{2,}/).map((block, i) => {
    const [first, ...rest] = block.split('\n')
    return first.startsWith('# ') ? <div key={i}><h3>{first.slice(2)}</h3>{rest.length > 0 && <p>{rest.join('\n')}</p>}</div> : <p key={i}>{block}</p>
  })}</div>
}
export const CONTRACT_BLANKS = BLANKS

// ---------- Schedule ----------
const day = (v) => (v ? new Date(`${String(v).slice(0, 10)}T12:00:00`) : null)
const KINDS = { underground: 'Underground', rough: 'Rough', service: 'Service', trim: 'Trim', final: 'Final', other: 'Other' }
const RES = { pending: ['Pending', '#5A667B'], passed: ['Passed', '#16803C'], failed: ['Failed', '#B42318'] }

export function JobSchedule({ j, data, reload, go }) {
  const s = useSession(); const [tick, setTick] = useState(0); const [when, setWhen] = useState(null)
  const can = s.is('owner', 'pm', 'scheduler')
  const { data: x, loading, error } = useLoad(async () => {
    const [insp, items, people] = await Promise.all([q(db('inspections').select('id, kind, scheduled_for, result, result_on').eq('job_id', j.id)), q(db('schedule_items').select('id, employee_id, work_date, task, hours_planned, done').eq('job_id', j.id).order('work_date')),
      q(db('profiles').select('id, full_name, email, role').eq('active', true).in('role', ['employee', 'owner', 'pm']))])
    return { insp, items, people }
  }, [j.id, tick])
  if (loading || error) return <Loading error={error} />
  const crewName = Object.fromEntries(data.crews.map((c) => [c.id, c.name])); const who = Object.fromEntries(x.people.map((p) => [p.id, p.full_name || p.email]))
  const emps = x.people.filter((p) => p.role === 'employee'); const empOpts = (emps.length ? emps : x.people).map((p) => [p.id, p.full_name || p.email])
  const wos = data.wos.filter((w) => w.status !== 'void')
  // the timeline: every date this job has, on one line per kind of work
  const rows = [
    ...['rough', 'trim'].map((ph) => { const p = data.phases.find((k) => k.phase === ph); return { label: CREW_PHASES[ph],
      bars: wos.filter((w) => w.phase === ph && (w.scheduled_start || w.target_start)).map((w) => ({ a: day(w.scheduled_start || w.target_start), b: day(w.scheduled_end || w.target_end || w.scheduled_start || w.target_start), color: WO_STATUS[w.status][1], soft: !w.scheduled_start, title: `WO-${w.number} ${crewName[w.crew_id] || ''}: ${WO_STATUS[w.status][0]}` })),
      dots: p ? [p.ready && p.ready_at ? { d: day(p.ready_at), color: '#16803C', title: `Ready ${fmtDate(p.ready_at)}` } : !p.ready && p.expected_ready ? { d: day(p.expected_ready), color: '#B45309', title: `Expected ready ${fmtDate(p.expected_ready)}`, hollow: true } : null].filter(Boolean) : [] } }),
    ...(wos.some((w) => w.phase === 'other') ? [{ label: 'Other work', dots: [], bars: wos.filter((w) => w.phase === 'other' && (w.scheduled_start || w.target_start)).map((w) => ({ a: day(w.scheduled_start || w.target_start), b: day(w.scheduled_end || w.target_end || w.scheduled_start || w.target_start), color: WO_STATUS[w.status][1], soft: !w.scheduled_start, title: `WO-${w.number} ${crewName[w.crew_id] || ''}: ${WO_STATUS[w.status][0]}` })) }] : []),
    { label: 'Inspections', bars: [], dots: x.insp.filter((i) => i.scheduled_for || i.result_on).map((i) => ({ d: day(i.result_on || i.scheduled_for), color: RES[i.result][1], title: `${KINDS[i.kind]} inspection: ${RES[i.result][0]}` })) },
    { label: 'In-house', bars: [], dots: x.items.map((i) => ({ d: day(i.work_date), color: i.done ? '#16803C' : '#1F6FEB', title: `${who[i.employee_id] || 'Employee'}: ${i.task || 'on site'}` })) },
  ]
  const all = [day(todayISO()), day(j.start_date), ...rows.flatMap((r) => [...r.bars.flatMap((b) => [b.a, b.b]), ...r.dots.map((d) => d.d)])].filter(Boolean).map((d) => d.getTime())
  const DAY = 864e5; const from = Math.min(...all) - 4 * DAY, to = Math.max(Math.max(...all) + 4 * DAY, from + 28 * DAY)
  const at = (d) => `${((d.getTime() - from) / (to - from)) * 100}%`
  const ticks = []; for (let t = new Date(from); t.getTime() <= to; t = new Date(t.getTime() + 7 * DAY)) ticks.push(new Date(t))
  const bump = () => { setTick((t) => t + 1); reload() }
  return (
    <div className="stack">
      <div className="card">
        <div className="card-head"><h2>Schedule</h2><span className="small muted">{j.start_date ? `Job start ${fmtDate(j.start_date)}` : 'No start date on the job yet'}</span></div>
        <div className="tl" role="img" aria-label="Job timeline">
          <div className="tl-row tl-head"><span />
            <div className="tl-lane">{ticks.map((t) => <i key={t.getTime()} style={{ left: at(t) }}>{t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</i>)}</div></div>
          {rows.map((r) => (
            <div className="tl-row" key={r.label}><span>{r.label}</span>
              <div className="tl-lane"><b className="today" style={{ left: at(day(todayISO())) }} title="Today" />
                {r.bars.map((b, i) => <em key={i} className={b.soft ? 'soft' : ''} title={b.title} style={{ left: at(b.a), width: `max(8px, calc(${at(new Date(b.b.getTime() + DAY))} - ${at(b.a)}))`, '--c': b.color }} />)}
                {r.dots.map((d, i) => <u key={i} className={d.hollow ? 'hollow' : ''} title={d.title} style={{ left: at(d.d), '--c': d.color }} />)}</div></div>))}
        </div>
        <p className="small muted" style={{ margin: '8px 0 0' }}>Bars are work orders (pale until the crew’s date is confirmed). Dots are ready dates, inspections and in-house days. The line is today.</p>
      </div>
      <div className="grid2">
        {['rough', 'trim'].map((ph) => { const p = data.phases.find((k) => k.phase === ph), w = wos.filter((k) => k.phase === ph).slice(-1)[0]; return (
          <div className="card stack" key={ph}>
            <div className="row between"><h2>{CREW_PHASES[ph]}</h2>{p?.ready ? <Pill color="#16803C">Ready{p.ready_at ? ` since ${fmtDate(p.ready_at)}` : ''}</Pill> : <Pill>{p?.expected_ready ? `Expected ready ${fmtDate(p.expected_ready)}` : 'Not ready'}</Pill>}</div>
            {w ? <>
              <div className="row between"><Link to={`/work-orders/${w.id}`}><strong>WO-{w.number} · {crewName[w.crew_id]}</strong></Link><Status map={WO_STATUS} value={w.status} /></div>
              <div className="small muted">{w.scheduled_start ? `On the calendar ${fmtDate(w.scheduled_start)}${w.scheduled_end && w.scheduled_end !== w.scheduled_start ? ` to ${fmtDate(w.scheduled_end)}` : ''}` : w.target_start ? `Target ${fmtDate(w.target_start)}; waiting on the crew` : 'No date yet'}</div>
              {can && ['accepted', 'scheduled'].includes(w.status) && <div><button className="btn small" onClick={() => setWhen(w)}>{Icon.calendar}{w.status === 'scheduled' ? 'Move the dates' : 'Put it on the calendar'}</button></div>}
            </> : <><p className="small muted" style={{ margin: 0 }}>No work order yet.</p>{can && <div><button className="btn small" onClick={() => go('overview')}>Create it on the Overview tab</button></div>}</>}
          </div>) })}
      </div>
      <Offers j={j} crews={data.crews} can={can} onChange={bump} />
      <Crud title="Inspections" table="inspections" where={(b) => b.eq('job_id', j.id)} order="scheduled_for" asc noun="inspection" canWrite={can} base={{ job_id: j.id }} onChange={bump} empty="No inspections scheduled."
        fields={[{ key: 'kind', label: 'Inspection', type: 'select', required: true, options: KINDS, default: 'rough' }, { key: 'scheduled_for', label: 'Scheduled for', type: 'date' }, { key: 'result', label: 'Result', type: 'select', required: true, options: RES, default: 'pending' }, { key: 'result_on', label: 'Result date', type: 'date' }]}
        columns={[{ label: 'Inspection', render: (r) => KINDS[r.kind] }, { label: 'Scheduled', render: cell.date('scheduled_for') }, { label: 'Result', render: cell.pill('result', RES) }, { label: 'Result date', render: cell.date('result_on') }]} />
      <Crud title="In-house crew days" table="schedule_items" where={(b) => b.eq('job_id', j.id)} order="work_date" asc noun="day" addLabel="Schedule an employee" canWrite={can} base={{ job_id: j.id }} onChange={bump} empty="Put your own employees on this job by day. They see it on their phones."
        fields={[{ key: 'employee_id', label: 'Employee', type: 'select', required: true, options: empOpts }, { key: 'work_date', label: 'Day', type: 'date', required: true, default: todayISO() }, { key: 'hours_planned', label: 'Hours planned', type: 'number', default: 8 }, { key: 'task', label: 'Task', span2: true }]}
        columns={[{ label: 'Day', render: cell.date('work_date') }, { label: 'Employee', render: (r) => who[r.employee_id] }, { key: 'task', label: 'Task' }, { label: 'Hours', num: true, render: (r) => Number(r.hours_planned) }, { label: 'Done', render: (r) => (r.done ? <Pill color="#16803C">Done</Pill> : '') }]} />
      {when && <FormModal title={`WO-${when.number}: dates`} saveLabel="Save dates" initial={{ start: when.scheduled_start || when.target_start || todayISO(), end: when.scheduled_end || '' }} onClose={() => setWhen(null)}
        fields={[{ key: 'start', label: 'Start', type: 'date', required: true }, { key: 'end', label: 'Finish', type: 'date' }]}
        onSave={async (v) => { await rpc('wo_schedule', { p_id: when.id, p_start: v.start, p_end: v.end || null }); bump() }}>
        <p className="muted small" style={{ margin: 0 }}>The crew is told the new dates.</p></FormModal>}
    </div>
  )
}

// ---------- Open work orders ----------
// Offer a piece of work on this job to several crews or individuals, watch the answers come in, and award it to one
// who accepted. Awarding creates the work order, scheduled with the winner. (Database: migration 0023.)
const OFFER_STATUS = { open: ['Open', '#B45309'], awarded: ['Awarded', '#16803C'], withdrawn: ['Withdrawn', '#5A667B'] }
export function Offers({ j, crews, can, onChange }) {
  const toast = useToast(); const [tick, setTick] = useState(0); const [add, setAdd] = useState(false)
  const { data, loading, error } = useLoad(() => rpc('wo_offer_list', { p_job: j.id }), [j.id, tick])
  const done = () => { setTick((t) => t + 1); onChange?.() }
  const award = async (o, c) => {
    if (!(await askConfirm({ title: `Award to ${c.crew}?`, message: `${o.title} goes to ${c.crew} for ${money2(c.pay)}, starting ${fmtDateTime(c.start_at)}. The work order is created and put on their schedule, and anyone else who accepted is told it went to someone else.`, confirmLabel: 'Award' }))) return
    if (await act(toast, () => rpc('wo_offer_award', { p_offer: o.id, p_crew: c.crew_id }), `Awarded to ${c.crew}`)) done()
  }
  const withdraw = async (o) => {
    if (!(await askConfirm({ title: 'Withdraw this offer?', message: 'Nobody is awarded the work and it leaves everyone’s list.', confirmLabel: 'Withdraw', danger: true }))) return
    if (await act(toast, () => rpc('wo_offer_withdraw', { p_offer: o.id }), 'Offer withdrawn')) done()
  }
  return (
    <div className="card stack">
      <div className="card-head"><h2>Open work orders</h2>{can && <button className="btn small" onClick={() => setAdd(true)}>{Icon.plus}Offer work</button>}</div>
      {loading || error ? <Loading error={error} /> : !data.length ? <p className="muted small" style={{ margin: 0 }}>Offer a piece of work on this job to several crews or individuals at once. Each sees the pay and accepts or declines, and you pick who gets it.</p>
        : data.map((o) => { const yes = o.crews.filter((c) => c.response === 'accepted').length, late = o.status === 'open' && o.deadline && new Date(o.deadline) < new Date(); return (
          <div key={o.id} className="offer">
            <div className="row between"><strong>{o.title}{o.phase !== 'other' && o.title !== WO_PHASES[o.phase] ? ` · ${WO_PHASES[o.phase]}` : ''}</strong><Status map={OFFER_STATUS} value={o.status} /></div>
            <div className="small muted">{o.phase === 'other' ? `Flat ${money2(o.amount)}` : 'Paid by the square foot from the rate table'}{o.target_start ? ` · wanted ${fmtDate(o.target_start)}` : ''}{o.deadline ? <> · <span className={late ? 'bad' : ''}>answers due {fmtDateTime(o.deadline)}{late ? ' (passed)' : ''}</span></> : ''} · offered by {o.by}</div>
            {o.scope && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{o.scope}</div>}
            <div className="tbl-wrap"><table className="tbl compact">
              <thead><tr><th>Offered to</th><th>Answer</th><th>Can start</th><th className="num">Pay</th><th /></tr></thead>
              <tbody>{o.crews.map((c) => (
                <tr key={c.crew_id}><td><strong>{c.crew}</strong>{c.note && <div className="small muted">{c.note}</div>}</td>
                  <td>{c.response === 'accepted' ? <Pill color="#16803C">Accepted</Pill> : c.response === 'declined' ? <Pill color="#B42318">Declined</Pill> : <Pill>No answer yet</Pill>}</td>
                  <td>{c.start_at ? fmtDateTime(c.start_at) : ''}</td><td className="num">{c.pay != null ? money2(c.pay) : ''}</td>
                  <td className="num">{can && o.status === 'open' && c.response === 'accepted' && <button className="btn small primary" onClick={() => award(o, c)}>Award</button>}</td></tr>))}</tbody>
            </table></div>
            {o.status === 'open' && <div className="row between small"><span className="muted">{yes ? `${yes} accepted. Award it to one of them, or wait for the rest.` : 'Stays open until you award or withdraw it.'}</span>{can && <button className="link-btn" onClick={() => withdraw(o)}>Withdraw</button>}</div>}
            {o.status === 'awarded' && o.work_order_id && <Link className="small" to={`/work-orders/${o.work_order_id}`}>Open the work order</Link>}
          </div>) })}
      {add && <OfferForm j={j} crews={crews} onClose={() => setAdd(false)} onDone={() => { setAdd(false); done() }} />}
    </div>
  )
}

function OfferForm({ j, crews, onClose, onDone }) {
  const toast = useToast(); const [busy, setBusy] = useState(false)
  const [v, setV] = useState({ phase: 'other', title: '', scope: '', amount: '', target_start: '', deadline: '', all: true, picked: [] })
  const set = (k) => (e) => setV((o) => ({ ...o, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))
  const able = crews.filter((c) => c.status !== 'inactive' && (v.phase === 'other' || c.phases.includes(v.phase)))
  const flat = v.phase === 'other', ok = (flat ? v.title.trim() && Number(v.amount) > 0 : true) && (v.all ? able.length > 0 : v.picked.some((id) => able.some((c) => c.id === id)))
  const save = async () => {
    setBusy(true)
    const good = await act(toast, () => rpc('wo_offer_create', { p_job: j.id, p: { phase: v.phase, title: v.title, scope: v.scope, amount: flat ? Number(v.amount) : null, target_start: v.target_start || null, deadline: v.deadline ? new Date(v.deadline).toISOString() : null, crews: v.all ? [] : v.picked.filter((id) => able.some((c) => c.id === id)) } }), 'Offer sent')
    setBusy(false); if (good) onDone()
  }
  return (
    <Modal title="Offer work on this job" onClose={onClose} dirty={!!(v.title || v.scope)} footer={<button className="btn primary" disabled={busy || !ok} onClick={save}>Send the offer</button>}>
      <p className="muted small" style={{ margin: 0 }}>{j.name}{j.address ? ` · ${[j.address, j.city].filter(Boolean).join(', ')}` : ''}. The customer and address carry over to the work order.</p>
      <div className="form">
        <Field label="Kind of work"><select className="input" value={v.phase} onChange={set('phase')}><option value="other">Other work, flat amount</option><option value="rough">Rough-in, by the square foot</option><option value="trim">Trim, by the square foot</option></select></Field>
        {flat ? <Field label="Pays"><input className="input num" inputMode="decimal" value={v.amount} onChange={set('amount')} placeholder="0.00" /></Field>
          : <Field label="Pays"><div className="small muted" style={{ paddingTop: 8 }}>{Number(j.sqft_under_roof).toLocaleString()} sq ft × each one’s rate, or the company bracket</div></Field>}
        <Field label={flat ? 'What the work is' : 'Title'} hint={flat ? '' : 'optional'} span2><input className="input" value={v.title} onChange={set('title')} placeholder={flat ? 'Hang 6 ceiling fans' : WO_PHASES[v.phase]} /></Field>
        <Field label="Scope and notes" span2><textarea className="input" rows={3} value={v.scope} onChange={set('scope')} /></Field>
        <Field label="Start wanted"><input className="input" type="date" value={v.target_start} onChange={set('target_start')} /></Field>
        <Field label="Answers due by" hint="you are alerted if nobody is awarded by then"><input className="input" type="datetime-local" value={v.deadline} onChange={set('deadline')} /></Field>
      </div>
      <fieldset className="stack gap-s" style={{ border: 0, padding: 0, margin: 0 }}><legend className="small" style={{ fontWeight: 600 }}>Offer it to</legend>
        <label className="check"><input type="checkbox" checked={v.all} onChange={set('all')} />Everyone who does this work ({able.length})</label>
        {!v.all && (able.length ? able.map((c) => <label className="check" key={c.id}><input type="checkbox" checked={v.picked.includes(c.id)} onChange={(e) => setV((o) => ({ ...o, picked: e.target.checked ? [...o.picked, c.id] : o.picked.filter((x) => x !== c.id) }))} />{c.name}</label>) : <p className="muted small" style={{ margin: 0 }}>No crew or individual does this kind of work yet.</p>)}
      </fieldset>
    </Modal>
  )
}
