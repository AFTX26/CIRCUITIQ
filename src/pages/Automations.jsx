// Automations: rules the owner writes. "When this happens, do that": tell people in the office, or email the
// customer. Each rule acts once per record; every run is listed.
import { useState } from 'react'
import { db, q, useLoad, act } from '../lib/db'
import { Loading } from '../components/forms'
import { Empty, Field, Icon, Modal, askConfirm, useToast } from '../components/ui'
import { ROLES } from '../lib/constants'
import { fmtDateTime } from '../lib/format'

const WHEN = { job_status: 'A job moves to a stage', inspection_result: 'A city inspection gets a result', change_order_approved: 'A change order is approved', work_order_complete: 'A crew marks a work order complete', proposal_accepted: 'A proposal is accepted', invoice_overdue: 'An invoice is overdue' }
const STAGE = { rough_in: 'Rough-in', trim: 'Trim-out', final: 'Final', closed: 'Closed' }
const OFFICE = ['owner', 'pm', 'estimator', 'scheduler', 'accounting']
const EXAMPLES = [
  { name: 'Bill the rough-in when a job reaches trim', trigger: 'job_status', param: 'trim', action: 'notify', roles: ['accounting'], subject: '{job} is at trim: bill the rough-in', body: '{customer}, {address}.' },
  { name: 'Tell the builder an inspection passed', trigger: 'inspection_result', param: 'passed', action: 'email_customer', roles: ['owner'], subject: 'Inspection passed at {address}', body: 'Hello {customer},\n\nThe {what} on {date} at {address}. We will be in touch about the next step.\n\nThank you,\n{company}' },
  { name: 'Failed inspection: tell the project manager', trigger: 'inspection_result', param: 'failed', action: 'notify', roles: ['owner', 'pm'], subject: '{what} at {job}', body: 'Schedule the fix and the re-inspection.' },
  { name: 'Invoice 7 days late: remind the customer', trigger: 'invoice_overdue', param: '7', action: 'email_customer', roles: ['owner'], subject: 'A reminder about our invoice for {address}', body: 'Hello {customer},\n\nOur invoice for {job} ({amount}) was due {date}. If it is already on its way, thank you.\n\n{company}' },
]
const says = (a) => `When ${a.trigger === 'job_status' ? `a job moves to ${STAGE[a.param] || 'any stage'}` : a.trigger === 'inspection_result' ? `an inspection ${a.param || 'gets a result'}` : a.trigger === 'invoice_overdue' ? `an invoice is ${a.param || 1} day${String(a.param) === '1' ? '' : 's'} overdue` : WHEN[a.trigger].toLowerCase()}, ${a.action === 'notify' ? `tell ${a.roles.map((r) => ROLES[r] || r).join(', ')}` : 'email the customer'}.`

export function Automations() {
  const toast = useToast(); const [tick, setTick] = useState(0), [edit, setEdit] = useState(null)
  const { data, loading, error } = useLoad(async () => { const [rules, runs] = await Promise.all([q(db('automations').select('*').order('created_at')), q(db('automation_runs').select('id, automation_id, label, result, detail, at').order('id', { ascending: false }).limit(30))]); return { rules, runs } }, [tick])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const again = () => setTick((t) => t + 1), name = Object.fromEntries(data.rules.map((r) => [r.id, r.name]))
  const toggle = (r) => act(toast, () => q(db('automations').update({ active: !r.active }).eq('id', r.id)), r.active ? 'Turned off' : 'Turned on').then(again)
  const remove = async (r) => { if (await askConfirm({ title: 'Delete this rule?', message: r.name, confirmLabel: 'Delete', danger: true })) act(toast, () => q(db('automations').delete().eq('id', r.id)), 'Deleted').then(again) }
  return (
    <div className="stack">
      <div className="card stack gap-s">
        <div className="card-head"><h2>Automations</h2><button className="btn primary" onClick={() => setEdit({ name: '', trigger: 'job_status', param: 'trim', action: 'notify', roles: ['owner'], subject: '', body: '', active: true })}>{Icon.plus}New rule</button></div>
        <p className="muted small" style={{ margin: 0 }}>When something happens, tell people in the office or email the customer, without anyone having to remember. A rule acts once for each job, inspection, change order or invoice. Nothing runs until you add a rule.</p>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}><span className="small muted">Start from an example:</span>{EXAMPLES.map((x) => <button key={x.name} className="btn small" onClick={() => setEdit({ ...x, active: true })}>{x.name}</button>)}</div>
      </div>
      {!data.rules.length ? <Empty title="No rules yet">Pick an example above, or write your own.</Empty> : data.rules.map((r) => (
        <div className="card" key={r.id}><div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}><div><strong>{r.name}</strong><div className="small muted">{says(r)}</div><div className="small faint">{r.run_count ? `Ran ${r.run_count} time${r.run_count === 1 ? '' : 's'}, last ${fmtDateTime(r.last_run_at)}` : 'Hasn’t run yet'}</div></div>
          <div className="row" style={{ gap: 6 }}><span className={`delta ${r.active ? 'good' : 'muted'}`}>{r.active ? 'On' : 'Off'}</span><button className="btn small" onClick={() => toggle(r)}>{r.active ? 'Turn off' : 'Turn on'}</button><button className="icon-btn" aria-label={`Edit ${r.name}`} onClick={() => setEdit(r)}>{Icon.edit}</button><button className="icon-btn" aria-label={`Delete ${r.name}`} onClick={() => remove(r)}>{Icon.trash}</button></div></div></div>))}
      {data.runs.length > 0 && <div className="card"><h3 style={{ marginTop: 0 }}>Recent runs</h3><div className="tbl-wrap"><table className="tbl compact"><thead><tr><th>When</th><th>Rule</th><th>For</th><th>Result</th></tr></thead>
        <tbody>{data.runs.map((r) => <tr key={r.id}><td data-label="When">{fmtDateTime(r.at)}</td><td data-label="Rule">{name[r.automation_id] || 'Rule'}</td><td data-label="For">{r.label}</td><td data-label="Result"><span className={`delta ${r.result === 'done' ? 'good' : r.result === 'failed' ? 'bad' : 'warn'}`}>{r.result === 'done' ? 'Done' : r.result === 'failed' ? 'Failed' : 'Skipped'}</span> <span className="small muted">{r.detail}</span></td></tr>)}</tbody></table></div></div>}
      {edit && <RuleForm rule={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); again() }} />}
    </div>
  )
}

function RuleForm({ rule, onClose, onDone }) {
  const toast = useToast(); const [f, setF] = useState({ ...rule }), [busy, setBusy] = useState(false); const set = (k) => (e) => setF((o) => ({ ...o, [k]: e.target.value }))
  const setTrigger = (e) => { const t = e.target.value; setF((o) => ({ ...o, trigger: t, param: t === 'job_status' ? 'trim' : t === 'inspection_result' ? 'passed' : t === 'invoice_overdue' ? '7' : '' })) }
  const role = (r) => setF((o) => ({ ...o, roles: o.roles.includes(r) ? o.roles.filter((x) => x !== r) : [...o.roles, r] }))
  const ok = f.name.trim() && f.subject.trim() && (f.action === 'notify' ? f.roles.length > 0 : f.body.trim()) && (f.trigger !== 'invoice_overdue' || Number(f.param) >= 1)
  const save = async () => { setBusy(true); const row = { name: f.name.trim(), trigger: f.trigger, param: String(f.param || ''), action: f.action, roles: f.roles.length ? f.roles : ['owner'], subject: f.subject, body: f.body, active: f.active !== false }
    if (await act(toast, () => q(rule.id ? db('automations').update(row).eq('id', rule.id) : db('automations').insert(row)), 'Saved')) onDone(); setBusy(false) }
  return (
    <Modal title={rule.id ? 'Edit the rule' : 'New rule'} onClose={onClose} footer={<button className="btn primary" disabled={busy || !ok} onClick={save}>Save the rule</button>}>
      <Field label="Name"><input className="input" value={f.name} onChange={set('name')} placeholder="Bill the rough-in when a job reaches trim" /></Field>
      <div className="grid2">
        <Field label="When"><select className="input" value={f.trigger} onChange={setTrigger}>{Object.entries(WHEN).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        {f.trigger === 'job_status' && <Field label="Stage"><select className="input" value={f.param} onChange={set('param')}>{Object.entries(STAGE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>}
        {f.trigger === 'inspection_result' && <Field label="Result"><select className="input" value={f.param} onChange={set('param')}><option value="passed">Passed</option><option value="failed">Failed</option></select></Field>}
        {f.trigger === 'invoice_overdue' && <Field label="Days past due"><input className="input" type="number" min="1" max="120" value={f.param} onChange={set('param')} /></Field>}
      </div>
      <Field label="Then"><select className="input" value={f.action} onChange={set('action')}><option value="notify">Tell people in the office</option><option value="email_customer">Email the customer</option></select></Field>
      {f.action === 'notify' && <fieldset className="stack gap-s" style={{ border: 0, padding: 0, margin: 0 }}><legend className="small muted">Who is told</legend><div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>{OFFICE.map((r) => <label key={r} className="check"><input type="checkbox" checked={f.roles.includes(r)} onChange={() => role(r)} />{ROLES[r]}</label>)}</div></fieldset>}
      <Field label={f.action === 'notify' ? 'What it says' : 'Subject'}><input className="input" value={f.subject} onChange={set('subject')} /></Field>
      <Field label={f.action === 'notify' ? 'More detail' : 'The email'} hint={f.action === 'notify' ? 'optional' : undefined}><textarea className="input" rows={f.action === 'notify' ? 2 : 7} value={f.body} onChange={set('body')} /></Field>
      <p className="small muted" style={{ margin: 0 }}>These are filled in for you: {'{customer}'}, {'{job}'}, {'{address}'}, {'{company}'}, {'{what}'} (what happened){f.trigger === 'invoice_overdue' || f.trigger === 'change_order_approved' ? ', {amount}' : ''}{f.trigger === 'invoice_overdue' || f.trigger === 'inspection_result' ? ', {date}' : ''}.{f.action === 'email_customer' ? ' The email goes to the address on the customer’s record, signed with your company’s name, and shows under Messages.' : ''}</p>
    </Modal>
  )
}
