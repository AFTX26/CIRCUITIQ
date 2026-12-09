// Safety and quality. One log: toolbox talks, incidents, near misses, hazards and quality deficiencies. The field
// reports from the phone; the office follows each one to a close and can print the log.
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db, q, useLoad, act } from '../lib/db'
import { useSession } from '../lib/session'
import { FormModal, Loading, PageHead } from '../components/forms'
import { Empty, Field, Icon, Modal, askConfirm, useToast } from '../components/ui'
import { fmtDate, todayISO } from '../lib/format'
import { ExportButtons } from './Reports'

export const SR_KIND = { toolbox_talk: 'Toolbox talk', incident: 'Incident', near_miss: 'Near miss', hazard: 'Hazard', deficiency: 'Quality deficiency' }
export const SR_SEVERITY = { first_aid: 'First aid only', medical: 'Medical treatment', lost_time: 'Lost time', property: 'Property damage only' }
// The form a report is made on; the field uses the same one with fewer kinds.
export const recordFields = ({ kinds, jobs, crews }) => [
  { key: 'kind', label: 'What is it', type: 'select', required: true, default: Object.keys(kinds)[0], options: kinds },
  { key: 'happened_on', label: 'Date', type: 'date', required: true, default: todayISO() },
  { key: 'title', label: 'In a few words', required: true, span2: true, placeholder: 'Ladder safety · Cut hand on a box edge · Boxes set too deep' },
  { key: 'job_id', label: 'Job', type: 'select', options: jobs.map((j) => [j.id, `J-${j.number} ${j.name}`]), none: 'No job' },
  { key: 'severity', label: 'How bad (an incident)', type: 'select', options: SR_SEVERITY, none: 'Not an incident, or nobody hurt' },
  ...(crews ? [{ key: 'crew_id', label: 'Whose work (a deficiency)', type: 'select', options: crews.map((c) => [c.id, c.name]), none: 'Not a crew’s work' }] : []),
  { key: 'people', label: 'Who was there or involved', span2: true, placeholder: 'Names, separated by commas' },
  { key: 'details', label: 'What happened, or what was covered', type: 'textarea', rows: 4 },
]
const dayNum = (iso) => Math.floor(new Date(`${iso}T12:00:00`).getTime() / 864e5)

export function Safety() {
  const s = useSession(); const toast = useToast(); const [sp] = useSearchParams(); const can = s.is('owner', 'pm', 'scheduler')
  const [tick, setTick] = useState(0), [kind, setKind] = useState('all'), [openOnly, setOpenOnly] = useState(false), [add, setAdd] = useState(false), [view, setView] = useState(null)
  const { data, loading, error } = useLoad(async () => { const [rows, jobs, crews] = await Promise.all([q(db('site_records').select('*').order('happened_on', { ascending: false }).order('created_at', { ascending: false }).limit(500)),
    q(db('job_directory').select('id, number, name, status').order('number', { ascending: false })), q(db('crews').select('id, name').order('name')).catch(() => [])]); return { rows, jobs, crews } }, [tick])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const job = Object.fromEntries(data.jobs.map((j) => [j.id, `J-${j.number} ${j.name}`])), crew = Object.fromEntries(data.crews.map((c) => [c.id, c.name])), today = todayISO(), wantJob = sp.get('job')
  const all = wantJob ? data.rows.filter((r) => r.job_id === wantJob) : data.rows
  const injuries = all.filter((r) => r.kind === 'incident' && ['medical', 'lost_time'].includes(r.severity)), last = injuries[0]?.happened_on
  const month = today.slice(0, 7), talks = all.filter((r) => r.kind === 'toolbox_talk' && r.happened_on.startsWith(month)).length
  const open = all.filter((r) => r.status === 'open'), rows = all.filter((r) => (kind === 'all' || r.kind === kind) && (!openOnly || r.status === 'open'))
  const again = () => { setAdd(false); setView(null); setTick((t) => t + 1) }
  const report = () => ({ title: 'Safety and Quality Log', subtitle: `${kind === 'all' ? 'Everything' : SR_KIND[kind]}${openOnly ? ', open only' : ''}${wantJob ? ` · ${job[wantJob] || ''}` : ''} · printed ${fmtDate(today)}`, basis: 'Reported in CircuitIQ',
    columns: [{ label: 'Date', width: 1 }, { label: 'Kind', width: 1.2 }, { label: 'What', width: 3 }, { label: 'Job', width: 2 }, { label: 'Severity', width: 1.2 }, { label: 'Status', width: 0.8 }, { label: 'What was done', width: 3 }],
    rows: rows.map((r) => ({ kind: 'row', indent: 0, cells: [fmtDate(r.happened_on), SR_KIND[r.kind], r.title, job[r.job_id] || '', SR_SEVERITY[r.severity] || '', r.status === 'open' ? 'Open' : 'Closed', r.action || ''] })) })
  return (
    <div className="stack">
      <PageHead title="Safety and quality" sub={wantJob ? `For ${job[wantJob] || 'one job'}.` : 'Toolbox talks, incidents, near misses, hazards and quality deficiencies, each followed to a close.'}>
        {wantJob && <Link className="btn small" to="/safety">All jobs</Link>}
        <ExportButtons build={report} />
        {can && <button className="btn primary" onClick={() => setAdd(true)}>{Icon.plus}Add a record</button>}
      </PageHead>
      <div className="grid4">
        <div className="kpi"><div className="k">Days since an injury</div><div className="v">{last ? dayNum(today) - dayNum(last) : '—'}</div><div className="s">{last ? `Last on ${fmtDate(last)}: medical treatment or lost time` : 'None on record'}</div></div>
        <div className={`kpi ${open.filter((r) => r.kind !== 'deficiency').length ? 'alert' : ''}`}><div className="k">Open safety items</div><div className="v">{open.filter((r) => r.kind !== 'deficiency').length}</div><div className="s">Incidents, near misses and hazards not closed</div></div>
        <div className="kpi"><div className="k">Toolbox talks this month</div><div className={`v ${talks ? '' : 'warn-t'}`}>{talks}</div><div className="s">{talks ? 'On record' : 'None logged yet this month'}</div></div>
        <div className="kpi"><div className="k">Open deficiencies</div><div className="v">{open.filter((r) => r.kind === 'deficiency').length}</div><div className="s">Quality items waiting on a fix</div></div>
      </div>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div className="seg" role="group" aria-label="Kind">{[['all', 'All'], ...Object.entries(SR_KIND)].map(([k, l]) => <button key={k} className={kind === k ? 'on' : ''} aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>)}</div>
        <label className="check" style={{ minHeight: 0 }}><input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />Open only</label>
      </div>
      {!rows.length ? <Empty title="Nothing here">{all.length ? 'Nothing matches.' : 'Log each toolbox talk, and every incident or near miss the day it happens. Field employees can report from their phones.'}</Empty> : (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Date</th><th>Kind</th><th>What</th><th>Job</th><th>By</th><th>Status</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id} className="click" onClick={() => setView(r)}><td>{fmtDate(r.happened_on)}</td><td>{SR_KIND[r.kind]}{r.severity && <div className={`small ${['medical', 'lost_time'].includes(r.severity) ? 'bad' : 'muted'}`}>{SR_SEVERITY[r.severity]}</div>}</td>
              <td><b>{r.title}</b>{r.crew_id && <div className="small muted">{crew[r.crew_id]}</div>}</td><td>{job[r.job_id] || <span className="muted">—</span>}</td><td>{r.created_name}</td>
              <td><span className={`delta ${r.status === 'open' ? 'warn' : 'good'}`}>{r.kind === 'toolbox_talk' ? 'Held' : r.status === 'open' ? 'Open' : 'Closed'}</span></td></tr>))}</tbody></table></div>)}
      {add && <FormModal title="Add a record" fields={recordFields({ kinds: SR_KIND, jobs: data.jobs.filter((j) => !['closed', 'canceled'].includes(j.status)), crews: data.crews })} initial={{ job_id: wantJob || '' }} onClose={() => setAdd(false)}
        onSave={async (v) => { await q(db('site_records').insert({ ...v, severity: v.kind === 'incident' ? v.severity || '' : '', crew_id: v.kind === 'deficiency' ? v.crew_id : null })); toast('Recorded'); again() }} />}
      {view && <Record r={view} job={job} crew={crew} can={can} owner={s.is('owner')} onClose={() => setView(null)} onDone={again} />}
    </div>
  )
}

function Record({ r, job, crew, can, owner, onClose, onDone }) {
  const toast = useToast(); const [action, setAction] = useState(r.action || ''), [busy, setBusy] = useState(false)
  const run = async (fn, msg) => { setBusy(true); const ok = await act(toast, fn, msg); setBusy(false); if (ok) onDone() }
  const del = async () => { if (await askConfirm({ title: 'Delete this record?', message: 'A safety record is normally kept. Delete it only if it was entered by mistake.', confirmLabel: 'Delete', danger: true })) run(() => q(db('site_records').delete().eq('id', r.id)), 'Deleted') }
  const talk = r.kind === 'toolbox_talk'
  return (
    <Modal wide title={`${SR_KIND[r.kind]}: ${r.title}`} onClose={onClose} dirty={action !== (r.action || '')}
      footer={can && !talk ? (r.status === 'open' ? <button className="btn primary" disabled={busy || !action.trim()} onClick={() => run(() => q(db('site_records').update({ status: 'closed', action }).eq('id', r.id)), 'Closed')}>Close it</button>
        : <button className="btn" disabled={busy} onClick={() => run(() => q(db('site_records').update({ status: 'open' }).eq('id', r.id)), 'Opened again')}>Open it again</button>) : null}>
      <div className="small muted">{fmtDate(r.happened_on)}{r.job_id ? ` · ${job[r.job_id] || ''}` : ''}{r.crew_id ? ` · ${crew[r.crew_id] || ''}` : ''}{r.severity ? ` · ${SR_SEVERITY[r.severity]}` : ''} · reported by {r.created_name || 'someone'}</div>
      {r.details && <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{r.details}</p>}
      {r.people && <div><span className="small muted">{talk ? 'Attended: ' : 'Involved: '}</span>{r.people}</div>}
      {!talk && (can && r.status === 'open' ? <Field label="What was done about it" hint="needed to close it"><textarea className="input" rows={3} value={action} onChange={(e) => setAction(e.target.value)} placeholder="Corrective action, who did it, and anything changed so it doesn’t happen again" /></Field>
        : r.action ? <div><span className="small muted">What was done: </span><span style={{ whiteSpace: 'pre-wrap' }}>{r.action}</span></div> : <div className="small muted">Nothing recorded yet about what was done.</div>)}
      {r.closed_at && !talk && <div className="small muted">Closed by {r.closed_name} on {fmtDate(r.closed_at)}.</div>}
      {can && r.status === 'open' && !talk && action !== (r.action || '') && <div><button className="btn small" disabled={busy} onClick={() => run(() => q(db('site_records').update({ action }).eq('id', r.id)), 'Saved')}>Save the note and leave it open</button></div>}
      {owner && <div><button className="btn small ghost" disabled={busy} onClick={del}>Delete this record</button></div>}
    </Modal>
  )
}
