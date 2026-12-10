// Owner-only settings: the company, the rules for crew work orders and pay, people and invitations, and the lists
// the rest of the system picks from.
import { BackupCard } from './History'
import { Automations } from './Automations'
import { AddCompany, AwayPeople } from '../components/Companies'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { Crud, FormFields, FormModal, Loading, PageHead, Tabs, cell, useForm } from '../components/forms'
import { Icon, Pill, askConfirm, useToast } from '../components/ui'
import { MaterialMap } from './Materials'
import { AssemblyParts, MaterialsCrud } from './MaterialsList'
import { useSession } from '../lib/session'
import { Glyph } from './Walkthrough'
import { CREW_PHASES, PHASES, ROLES } from '../lib/constants'
import { cleanEmail } from '../lib/format'
import { BLANKS, STARTER } from '../lib/contracts'

function SettingsForm({ fields, note }) {
  const s = useSession(); const toast = useToast(); const form = useForm(fields, s.company); const [busy, setBusy] = useState(false)
  const save = async () => {
    const r = form.read(); if (r.error) { toast(r.error, 'bad'); return }
    setBusy(true); if (await act(toast, () => q(db('companies').update(r.values).eq('id', s.company.id)), 'Saved')) await s.reload(); setBusy(false)
  }
  return <div className="card stack">{note}<FormFields fields={fields} form={form} /><div><button className="btn primary" disabled={busy} onClick={save}>{Icon.save}Save</button></div></div>
}

const COMPANY = [
  { key: 'name', label: 'Company name', required: true }, { key: 'license_no', label: 'Contractor license number' }, { key: 'phone', label: 'Phone', type: 'tel' }, { key: 'email', label: 'Email', type: 'email' }, { key: 'address', label: 'Address', span2: true },
  { key: 'text_signup_url', label: 'Text sign-up page', hint: 'the page on your website where customers agree to get texts', placeholder: 'https://yourcompany.com/text-messages/', span2: true },
  { key: 'timezone', label: 'Time zone', type: 'select', required: true, options: { 'America/Chicago': 'Central', 'America/New_York': 'Eastern', 'America/Denver': 'Mountain', 'America/Phoenix': 'Arizona', 'America/Los_Angeles': 'Pacific' } },
  { key: 'default_labor_rate', label: 'Estimate default: labor rate per hour', type: 'money' }, { key: 'default_burden_pct', label: 'Estimate default: labor burden %', type: 'number' }, { key: 'default_overhead_pct', label: 'Estimate default: overhead %', type: 'number' },
  { key: 'default_profit_pct', label: 'Estimate default: profit %', type: 'number' }, { key: 'default_tax_pct', label: 'Estimate default: sales tax on material %', type: 'number' },
  { key: 'proposal_terms', label: 'Terms printed on every proposal', type: 'textarea', rows: 6 },
  { key: 'share_locations', label: 'Show clocked-in employees on a map', type: 'checkbox', span2: true, hint: 'their phone shares its position while they are clocked in; they are told' },
]
const CREWPAY = [
  { key: 'sqft_definition', label: 'What counts as square feet under roof', type: 'textarea', rows: 2, hint: 'shown on estimates and jobs' },
  { key: 'response_window_hours', label: 'Hours a crew has to answer a work order', type: 'number', min: 1, required: true }, { key: 'holdback_pct', label: 'Holdback % released when the inspection passes', type: 'number', min: 0, hint: '0 = no holdback' },
  { key: 'pay_cycle', label: 'Crew pay cycle', type: 'select', required: true, options: { weekly: 'Weekly', biweekly: 'Every two weeks', semimonthly: 'Twice a month', monthly: 'Monthly' } }, { key: 'reminder_days', label: 'Days ahead to warn of an expiring document', type: 'number', min: 1, required: true },
  { key: 'ten99_threshold', label: '1099 reporting threshold', type: 'money', hint: 'confirm with your CPA' }, { key: 'require_photos_on_complete', label: 'Crews must add a photo to mark work complete', type: 'checkbox' },
  { key: 'inspection_fee', label: 'Inspection fee paid to a crew or person paid per job', type: 'money' }, { key: 'require_post_inspection', label: 'A work order is paid only after its post-work inspection is signed off', type: 'checkbox' },
  { key: 'require_w9', label: 'A W-9 is required', type: 'checkbox' }, { key: 'require_agreement', label: 'A signed master agreement is required', type: 'checkbox' }, { key: 'require_coi', label: 'A current insurance certificate is required', type: 'checkbox' }, { key: 'require_licenses', label: 'Current licenses for every crew member are required', type: 'checkbox' },
  { key: 'agreement_text', label: 'Master subcontract agreement (crew leads read and sign this)', type: 'textarea', rows: 10 }, { key: 'waiver_text', label: 'Lien waiver signed with each crew invoice', type: 'textarea', rows: 6 },
]

function People() {
  const s = useSession(); const toast = useToast(); const [edit, setEdit] = useState(null); const tick = 0
  const { data, loading, error, reload } = useLoad(async () => { const [people, crews, mail] = await Promise.all([q(db('profiles').select('*').order('full_name')), q(db('crews').select('id, name').order('name')), q(db('outbox').select('status, error').eq('channel', 'email').order('created_at', { ascending: false }).limit(1)).catch(() => [])]); return { people, crews, mailOff: mail[0]?.status === 'skipped' } }, [tick])
  if (loading || error) return <Loading error={error} />
  const crew = Object.fromEntries(data.crews.map((c) => [c.id, c.name]))
  const office = Object.fromEntries(Object.entries(ROLES).filter(([k]) => k !== 'crew_lead'))
  const save = async (v) => { await q(db('profiles').update(v).eq('id', edit.id)); reload(); if (edit.id === s.user.id) s.reload() }
  return (
    <div className="stack">
      {data.mailOff && <div className="callout warn" role="status"><strong>Email isn’t connected yet, so invitations are not being emailed.</strong> The person can still join now: have them create an account at {window.location.origin} with the exact email address you invite, and they come in with the role you chose. To connect email, see Email and text.</div>}
      <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Login</th><th /></tr></thead>
        <tbody>{data.people.map((p) => <tr key={p.id}><td><strong>{p.full_name || '—'}</strong></td><td>{p.email}</td><td>{ROLES[p.role]}{p.crew_id && <span className="muted small"> · {crew[p.crew_id]}</span>}</td><td>{p.active ? <Pill color="#16803C">On</Pill> : <Pill>Off</Pill>}</td>
          <td className="acts"><button className="icon-btn" aria-label="Edit" onClick={() => setEdit(p)}>{Icon.edit}</button></td></tr>)}</tbody></table></div>
      <AwayPeople />
      <Crud title="Invitations" table="invites" where={(b) => b.is('accepted_at', null)} order="created_at" noun="invitation" addLabel="Invite someone" reloadKey={tick}
        empty="Invite office staff and field employees here. Invite a crew lead from the crew’s own page."
        beforeSave={(v) => ({ ...v, email: cleanEmail(v.email).toLowerCase() })}
        fields={[{ key: 'full_name', label: 'Name', required: true }, { key: 'email', label: 'Email', required: true }, { key: 'role', label: 'Role', type: 'select', required: true, options: office, default: 'employee' }, { key: 'hourly_cost', label: 'Loaded hourly cost', type: 'money', hint: 'employees, for job costing' }]}
        columns={[{ key: 'full_name', label: 'Name' }, { key: 'email', label: 'Email' }, { label: 'Role', render: (r) => <>{ROLES[r.role]}{r.crew_id && <span className="muted small"> · {crew[r.crew_id]}</span>}</> }, { label: 'Invited', render: cell.date('created_at') },
          { label: '', render: (r) => <button className="link-btn" onClick={(e) => { e.stopPropagation(); act(toast, () => rpc('invite_resend', { p_id: r.id }), 'Invitation emailed again') }}>Email again</button> }]} />
      <p className="small faint">Each invitation is emailed to the person. They create their account at {window.location.origin} with the invited email address and confirm it; they then join with the role you chose. If the email didn’t arrive, check Email and text in Settings.</p>
      {edit && <FormModal title={edit.full_name || edit.email} initial={edit} onClose={() => setEdit(null)} onSave={save}
        fields={[{ key: 'full_name', label: 'Name' }, { key: 'phone', label: 'Phone', type: 'tel' }, ...(edit.role === 'crew_lead' ? [] : [{ key: 'role', label: 'Role', type: 'select', required: true, options: office }]),
          { key: 'hourly_cost', label: 'Loaded hourly cost', type: 'money', hint: 'for job costing' }, { key: 'active', label: 'Login is on', type: 'checkbox' }]} />}
    </div>
  )
}

// Contract wording kept as templates. Blanks in double braces are filled in from the job when a contract is made.
function ContractTemplates() {
  const toast = useToast(); const [tick, setTick] = useState(0)
  const { data } = useLoad(() => q(db('contract_templates').select('id')), [tick])
  const starter = () => act(toast, () => q(db('contract_templates').insert(STARTER)), 'Starter agreement added').then(() => setTick((t) => t + 1))
  return (
    <div className="stack">
      <div className="callout">Write a template once and start each job’s contract from it. These blanks are filled in for you: {Object.keys(BLANKS).map((k) => `{{${k}}}`).join(', ')}. A line starting with # is a heading.
        {data && !data.length && <div style={{ marginTop: 8 }}><button className="btn small primary" onClick={starter}>{Icon.plus}Add the starter agreement</button> <span className="small muted">General wording to edit. Have your attorney review it before you use it.</span></div>}</div>
      <Crud title="Contract templates" table="contract_templates" order="name" asc noun="template" reloadKey={tick} onChange={() => setTick((t) => t + 1)} empty="No templates yet."
        fields={[{ key: 'name', label: 'Name', required: true, span2: true }, { key: 'body', label: 'Wording', type: 'textarea', rows: 18, span2: true }, { key: 'active', label: 'In use', type: 'checkbox', default: true }]}
        columns={[{ key: 'name', label: 'Template' }, { label: 'Length', render: (r) => `${r.body.split(/\s+/).filter(Boolean).length} words` }, { label: 'In use', render: cell.yes('active') }]} />
    </div>
  )
}

function Checklists() {
  const toast = useToast(); const [tick, setTick] = useState(0)
  const { data, loading, error } = useLoad(() => q(db('checklist_templates').select('*')), [tick])
  const [text, setText] = useState({})
  if (loading || error) return <Loading error={error} />
  const save = async (phase) => {
    const items = (text[phase] ?? '').split('\n').map((x) => x.trim()).filter(Boolean); const row = data.find((r) => r.phase === phase)
    await act(toast, () => (row ? q(db('checklist_templates').update({ items }).eq('id', row.id)) : q(db('checklist_templates').insert({ phase, items }))), 'Saved'); setTick((t) => t + 1)
  }
  return <div className="grid2">{Object.entries(CREW_PHASES).map(([ph, label]) => { const cur = (data.find((r) => r.phase === ph)?.items || []).join('\n'); return (
    <div className="card stack" key={ph}><div><h2>{label} checklist</h2><p className="muted small" style={{ margin: 0 }}>One item per line. Copied onto each new work order; the crew ticks every item before marking the work complete.</p></div>
      <textarea className="input" rows={8} value={text[ph] ?? cur} onChange={(e) => setText((t) => ({ ...t, [ph]: e.target.value }))} aria-label={`${label} checklist`} /><div><button className="btn" onClick={() => save(ph)}>{Icon.save}Save</button></div></div>) })}</div>
}

function Lists() {
  const [which, setWhich] = useState('adders')
  const { data: codes } = useLoad(() => q(db('cost_codes').select('id, code, name').order('code')), [])
  const codeOpts = (codes || []).map((c) => [c.id, `${c.code} ${c.name}`])
  const [parts, setParts] = useState(null), [partsTick, setPartsTick] = useState(0)
  return (
    <div className="stack">
      <div className="seg" style={{ flexWrap: 'wrap' }}>{[['adders', 'Adders'], ['walk', 'Walkthrough and change-order prices'], ['assemblies', 'Assemblies'], ['materials', 'Materials'], ['checklists', 'Checklists'], ['codes', 'Cost codes'], ['stages', 'Lead stages'], ['scope', 'Inclusions and exclusions'], ['contracts', 'Contract templates']].map(([k, l]) => <button key={k} className={which === k ? 'on' : ''} onClick={() => setWhich(k)}>{l}</button>)}</div>
      {which === 'adders' && <Crud title="Adders" table="adders" order="name" asc noun="adder" empty="The priced extras outside the base rate: fixtures over the standard count, service upgrades, high ceilings, return trips."
        fields={[{ key: 'name', label: 'Adder', required: true }, { key: 'unit', label: 'Unit', default: 'ea' }, { key: 'price', label: 'Price paid to the crew, per unit', type: 'money', required: true }, { key: 'active', label: 'In use', type: 'checkbox', default: true }]}
        columns={[{ key: 'name', label: 'Adder' }, { key: 'unit', label: 'Unit' }, { label: 'Price', num: true, render: cell.money('price') }, { label: 'In use', render: cell.yes('active') }]} />}
      {which === 'walk' && <Crud title="Walkthrough and change-order price list" table="walk_items" order="position" asc noun="item" empty="The items an electrician can drop on a plan or add to a change order in the field, with the price you charge the customer. Open any job's Plans and walkthrough tab once and a standard list is added for you to edit."
        fields={[{ key: 'name', label: 'Item', required: true, span2: true, placeholder: 'Add duplex receptacle' }, { key: 'category', label: 'Group', default: 'Other' }, { key: 'symbol', label: 'Plan symbol', default: 'circle:', hint: 'shape:letters, e.g. circle:R, square:S3, diamond:C, tri:TV' },
          { key: 'price', label: 'Price to the customer, each', type: 'money', required: true }, { key: 'position', label: 'Order in the list', type: 'number', default: 100 }, { key: 'active', label: 'In use', type: 'checkbox', default: true }]}
        columns={[{ label: '', render: (r) => <Glyph symbol={r.symbol} size={24} /> }, { key: 'name', label: 'Item' }, { key: 'category', label: 'Group' }, { label: 'Price', num: true, render: cell.money('price') }, { label: 'In use', render: cell.yes('active') }]} />}
      {which === 'walk' && <MaterialMap />}
      {which === 'materials' && <MaterialsCrud />}
      {parts && <AssemblyParts assembly={parts} onClose={() => { setParts(null); setPartsTick((t) => t + 1) }} />}
      {which === 'assemblies' && <Crud reloadKey={partsTick} rowActions={(r) => <button className="btn small ghost" onClick={(e) => { e.stopPropagation(); setParts(r) }}>Parts</button>} title="Assemblies" table="assemblies" order="name" asc noun="assembly" empty="An assembly is one installed thing priced as a unit: its material cost and the labor hours to install it. Estimates are built from these."
        fields={[{ key: 'name', label: 'Assembly', required: true, span2: true }, { key: 'category', label: 'Category' }, { key: 'phase', label: 'Phase', type: 'select', required: true, options: PHASES, default: 'rough' }, { key: 'unit', label: 'Unit', default: 'ea' },
          { key: 'material_cost', label: 'Material cost each', type: 'money', hint: 'worked out from its parts once it has any' }, { key: 'labor_hours', label: 'Labor hours each', type: 'number' }, { key: 'cost_code_id', label: 'Cost code', type: 'select', options: codeOpts }, { key: 'active', label: 'In use', type: 'checkbox', default: true }]}
        columns={[{ key: 'name', label: 'Assembly' }, { key: 'category', label: 'Category' }, { label: 'Phase', render: (r) => PHASES[r.phase] }, { label: 'Material', num: true, render: cell.money('material_cost') }, { label: 'Hours', num: true, render: (r) => Number(r.labor_hours) }, { label: 'In use', render: cell.yes('active') }]} />}
      {which === 'checklists' && <Checklists />}
      {which === 'codes' && <Crud title="Cost codes" table="cost_codes" order="code" asc noun="cost code"
        fields={[{ key: 'code', label: 'Code', required: true }, { key: 'name', label: 'Name', required: true }, { key: 'kind', label: 'Kind', type: 'select', required: true, options: { labor: 'In-house labor', sub: 'Subcontract crew', material: 'Material', other: 'Other' }, default: 'other' }, { key: 'active', label: 'In use', type: 'checkbox', default: true }]}
        columns={[{ key: 'code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'kind', label: 'Kind' }, { label: 'In use', render: cell.yes('active') }]} />}
      {which === 'stages' && <Crud title="Lead stages" table="lead_stages" order="position" asc noun="stage"
        fields={[{ key: 'name', label: 'Stage', required: true }, { key: 'position', label: 'Order', type: 'number' }, { key: 'color', label: 'Color', placeholder: '#1F6FEB' }, { key: 'is_won', label: 'This stage means won', type: 'checkbox' }, { key: 'is_lost', label: 'This stage means lost', type: 'checkbox' }]}
        columns={[{ label: 'Stage', render: (r) => <Pill color={r.color}>{r.name}</Pill> }, { key: 'position', label: 'Order' }, { label: '', render: (r) => (r.is_won ? 'Won' : r.is_lost ? 'Lost' : '') }]} />}
      {which === 'contracts' && <ContractTemplates />}
      {which === 'scope' && <Crud title="Inclusions and exclusions" table="scope_library" order="position" asc noun="item" empty="Standard wording to drop into a proposal’s inclusions and exclusions."
        fields={[{ key: 'kind', label: 'Kind', type: 'select', required: true, options: { inclusion: 'Inclusion', exclusion: 'Exclusion' }, default: 'exclusion' }, { key: 'position', label: 'Order', type: 'number' }, { key: 'body', label: 'Wording', type: 'textarea', required: true }]}
        columns={[{ label: 'Kind', render: (r) => (r.kind === 'inclusion' ? 'Inclusion' : 'Exclusion') }, { key: 'body', label: 'Wording' }]} />}
    </div>
  )
}

// Email and text: where messages go out from, a test for each, and the log of what was sent (public.outbox).
const OUT_STATUS = { queued: ['Waiting', '#B45309'], sending: ['Sending', '#1F6FEB'], sent: ['Sent', '#16803C'], failed: ['Failed', '#B42318'], skipped: ['Not sent', '#5A667B'] }
function Delivery() {
  const s = useSession(); const toast = useToast()
  const { data, loading, error, reload } = useLoad(() => q(db('outbox').select('id, channel, to_addr, subject, status, error, created_at, sent_at').order('created_at', { ascending: false }).limit(40)), [])
  if (loading || error) return <Loading error={error} />
  const last = (ch) => data.find((r) => r.channel === ch && r.status !== 'queued' && r.status !== 'sending')
  const state = (ch) => { const r = last(ch); return !r ? ['Not tried yet', undefined] : r.status === 'sent' ? ['Working', '#16803C'] : r.status === 'skipped' ? ['Not connected', '#B45309'] : ['Last send failed', '#B42318'] }
  const test = async (ch) => { if (await act(toast, () => rpc('outbox_test', { p_channel: ch }), 'Test queued. It goes out within a minute; reload this page to see the result.')) reload() }
  return (
    <div className="stack">
      <div className="grid2">
        {[['email', 'Email', `Notifications and invitations. Your test goes to ${s.user.email}.`, 'Email me a test'], ['sms', 'Text messages', 'Sent only to numbers that agreed: crews and staff under their own Notifications, customers on your text sign-up page.', 'Text me a test']].map(([ch, name, sub, label]) => (
          <div className="card stack" key={ch}><div className="row between"><h2>{name}</h2><Pill color={state(ch)[1]}>{state(ch)[0]}</Pill></div>
            <p className="muted" style={{ margin: 0 }}>{sub}</p>
            {last(ch)?.status !== 'sent' && last(ch)?.error && <p className="small" style={{ margin: 0 }}>{last(ch).error}</p>}
            <div><button className="btn" onClick={() => test(ch)}>{label}</button></div></div>))}
      </div>
      <div className="callout">Messages are sent by the <strong>send-outbox</strong> function in your Supabase project, once a minute. Email uses Resend and texts use Twilio. To connect them, add these under Edge Functions, Secrets in Supabase: <code>RESEND_API_KEY</code> and <code>MAIL_FROM</code> (an address on a domain verified in Resend, such as “CircuitIQ &lt;notify@yourdomain.com&gt;”) for email; <code>TWILIO_ACCOUNT_SID</code>, <code>TWILIO_FROM</code> (your Twilio number or messaging service id) and a restricted API key that can create messages (<code>TWILIO_API_KEY_SID</code> and <code>TWILIO_API_KEY_SECRET</code>; the account’s <code>TWILIO_AUTH_TOKEN</code> works in their place) for texts. Until then everything still shows under the bell in the app.</div>
      <TextConsents />
      <div className="card"><div className="card-head"><h2>Recent messages</h2><button className="link-btn" onClick={reload}>Reload</button></div>
        {!data.length ? <p className="muted">Nothing has been sent yet.</p> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>When</th><th>To</th><th>Subject</th><th>Status</th></tr></thead>
            <tbody>{data.map((r) => <tr key={r.id}><td className="nowrap">{new Date(r.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
              <td>{r.channel === 'sms' ? 'Text ' : ''}{r.to_addr}</td><td>{r.subject}</td>
              <td><Pill color={OUT_STATUS[r.status][1]}>{OUT_STATUS[r.status][0]}</Pill>{r.status !== 'sent' && r.error && <div className="small faint">{r.error}</div>}</td></tr>)}</tbody></table></div>)}
      </div>
    </div>
  )
}

// Who agreed to get texts, and how (public.sms_consents, migration 0067). The office can stop a number that asked by phone.
function TextConsents() {
  const s = useSession(); const toast = useToast()
  const { data, loading, error, reload } = useLoad(() => rpc('sms_consents_list'), [])
  if (loading || error) return <Loading error={error} />
  const stop = async (r) => { if (await act(toast, () => rpc('sms_consent_end', { p_id: r.id }), `No more texts to ${r.phone}`)) reload() }
  return (
    <div className="card"><div className="card-head"><h2>Who agreed to texts</h2></div>
      <p className="muted" style={{ marginTop: 0 }}>A text only goes to a number on this list. Customers agree on your text sign-up page{s.company?.text_signup_url ? <> (<a href={s.company.text_signup_url} target="_blank" rel="noreferrer">open it</a>)</> : ' (add its address under Company)'}; crews and staff agree by turning on “Text me” under their own Notifications. Anyone can stop by replying STOP.</p>
      {!data.length ? <p className="muted">Nobody has agreed yet.</p> : (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Number</th><th>Name</th><th>How</th><th>Agreed</th><th>Status</th><th></th></tr></thead>
          <tbody>{data.map((r) => <tr key={r.id}><td className="nowrap" data-label="Number">{r.phone}</td><td data-label="Name">{r.name}</td><td data-label="How">{r.source === 'web' ? 'Sign-up page' : 'Own Notifications'}</td>
            <td className="nowrap" data-label="Agreed">{new Date(r.agreed_at).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}</td>
            <td data-label="Status">{r.ended_at ? <Pill color="#5A667B">{r.ended_how || 'Stopped'}</Pill> : <Pill color="#16803C">Getting texts</Pill>}</td>
            <td>{!r.ended_at && <button className="btn small" onClick={() => stop(r)}>Stop texts</button>}</td></tr>)}</tbody></table></div>)}
    </div>
  )
}

// Sample data: a builder's worth of houses at every stage, to explore or to train on. Everything it adds is tracked
// in the database, so removing it leaves the company's own records alone (demo_load / demo_clear, migration 0012).
function SampleData() {
  const toast = useToast()
  const { data, loading, error, reload } = useLoad(() => rpc('demo_status'), [])
  const [busy, setBusy] = useState(false)
  if (loading || error) return <Loading error={error} />
  const run = async (fn, ok) => { setBusy(true); await act(toast, () => rpc(fn), ok); setBusy(false); reload() }
  const remove = async () => {
    if (!(await askConfirm({ title: 'Remove the sample data?', message: 'The sample houses, crews, work orders, crew pay and invoices are deleted. Records you entered yourself stay, and so does any sample builder or crew you attached your own work to.', confirmLabel: 'Remove sample data', danger: true }))) return
    run('demo_clear', 'Sample data removed')
  }
  return (
    <div className="card stack" style={{ maxWidth: 720 }}>
      <h2>Sample data</h2>
      {data.loaded
        ? <><div className="callout warn"><strong>Sample data is loaded:</strong> {data.jobs} houses and {data.crews} crews. Remove it before you start entering real work, so reports and numbering are your own.</div>
          <div><button className="btn danger" disabled={busy} onClick={remove}>{busy ? 'Working…' : 'Remove sample data'}</button></div></>
        : <><p className="muted" style={{ margin: 0 }}>Load two builders, four crews and eight houses at every stage, from a proposal out for signature to a finished house that has been paid for. It shows how work orders, crew pay, billing and job costing fit together, and comes out again with one click.</p>
          <p className="muted small" style={{ margin: 0 }}>The sample crews have no logins and their documents have no files behind them. To try the crew side, invite a crew lead under People.</p>
          <div><button className="btn primary" disabled={busy} onClick={() => run('demo_load', 'Sample data loaded')}>{busy ? 'Loading…' : 'Load sample data'}</button></div></>}
    </div>
  )
}

export function Settings() {
  const [sp] = useSearchParams()
  const [tab, setTab] = useState(sp.get('tab') || 'company')
  return (
    <div className="stack">
      <PageHead title="Settings" />
      <Tabs tabs={[['company', 'Company'], ['crewpay', 'Crew work orders and pay'], ['people', 'People'], ['lists', 'Lists'], ['delivery', 'Email and text'], ['auto', 'Automations'], ['data', 'Backup and history'], ['sample', 'Sample data']]} value={tab} onChange={setTab} />
      {tab === 'company' && <SettingsForm fields={COMPANY} />}
      {tab === 'company' && <AddCompany />}
      {tab === 'crewpay' && <Crud title="Crew pay by house size" table="crew_rate_tiers" order="effective_on" noun="bracket" addLabel="Add a bracket"
        empty="No brackets. Each crew then needs its own rate under Crews, Rates."
        fields={[{ key: 'phase', label: 'Phase', type: 'select', required: true, options: CREW_PHASES, default: 'rough' }, { key: 'over_sqft', label: 'For houses over (sq ft under roof)', type: 'number', required: true, default: 0, hint: '0 = from the first square foot' },
          { key: 'rate_per_sqft', label: 'Rate per sq ft', type: 'number', required: true }, { key: 'effective_on', label: 'Takes effect', type: 'date', required: true, hint: 'To change rates, add a full new set with a new date. Work orders already issued keep their rate.' }]}
        columns={[{ label: 'Phase', render: (r) => CREW_PHASES[r.phase] }, { label: 'House size', render: (r) => (Number(r.over_sqft) === 0 ? 'From 0 sq ft' : `Over ${Number(r.over_sqft).toLocaleString()} sq ft`) }, { label: 'Rate', num: true, render: (r) => `$${Number(r.rate_per_sqft).toFixed(2)} / sq ft` }, { label: 'Takes effect', render: cell.date('effective_on') }]}>
      </Crud>}
      {tab === 'crewpay' && <div className="callout">The bracket a house falls in sets the rate for the whole house: 3,000 sq ft of rough-in at $0.95 pays $2,850. A crew with its own rate under Crews, Rates is paid that instead. The newest set of brackets in effect on the day a work order is priced is the one used.</div>}
      {tab === 'crewpay' && <SettingsForm fields={CREWPAY} note={<div className="callout">These rules apply to new work orders. The agreement and lien waiver wording should come from your attorney; nothing is supplied here. A crew’s signature stores the exact wording they signed.</div>} />}
      {tab === 'people' && <People />}
      {tab === 'lists' && <Lists />}
      {tab === 'delivery' && <Delivery />}
      {tab === 'auto' && <Automations />}
      {tab === 'data' && <BackupCard />}
      {tab === 'sample' && <SampleData />}
    </div>
  )
}
