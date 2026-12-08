// In-house hourly employees: who is scheduled where, and the time clock entries the office reviews and approves.
// Subcontractor crews are never here; they take work through work orders.
import { useState } from 'react'
import { Payroll } from './Payroll'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { Crud, FormModal, Loading, PageHead, Tabs, cell } from '../components/forms'
import { Empty, Icon, Pill, askConfirm, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { PHASES } from '../lib/constants'
import { money2, todayISO } from '../lib/format'

const local = (iso) => { if (!iso) return ''; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16) }

export function Time() {
  const s = useSession(); const toast = useToast()
  const seesTime = s.is('owner', 'pm', 'accounting'); const canSchedule = s.is('owner', 'pm', 'scheduler')
  const [tab, setTab] = useState(seesTime ? 'time' : 'schedule'); const [edit, setEdit] = useState(null); const [picked, setPicked] = useState([]); const [tick, setTick] = useState(0)
  const [from, setFrom] = useState(() => { const d = new Date(); d.setDate(d.getDate() - 13); return d.toISOString().slice(0, 10) })
  const { data, loading, error, reload } = useLoad(async () => {
    const [people, jobs, codes, entries] = await Promise.all([
      q(db('profiles').select('id, full_name, email, role, hourly_cost').in('role', ['employee', 'owner', 'pm']).eq('active', true).order('full_name')),
      q(db('job_directory').select('id, number, name, status').order('number', { ascending: false })), q(db('cost_codes').select('id, code, name').eq('active', true).order('code')),
      seesTime ? q(db('time_entries').select('*').gte('clock_in', `${from}T00:00:00`).order('clock_in', { ascending: false })) : [],
    ])
    return { people, jobs, codes, entries }
  }, [from, tick])
  if (loading || error) return <Loading error={error} />
  const who = Object.fromEntries(data.people.map((p) => [p.id, p.full_name || p.email])); const job = Object.fromEntries(data.jobs.map((j) => [j.id, `J-${j.number} ${j.name}`]))
  const employees = data.people.filter((p) => p.role === 'employee'); const empOpts = (employees.length ? employees : data.people).map((p) => [p.id, p.full_name || p.email])
  const jobOpts = data.jobs.filter((j) => !['closed', 'canceled'].includes(j.status)).map((j) => [j.id, `J-${j.number} ${j.name}`]); const codeOpts = data.codes.map((c) => [c.id, `${c.code} ${c.name}`])
  const bump = () => { reload(); setTick((t) => t + 1); setPicked([]) }
  const open = data.entries.filter((e) => e.clock_out && !e.approved_at)
  const saveEntry = async (v) => {
    await rpc('time_entry_save', { p_id: edit.id || null, p_employee: v.employee_id, p_job: v.job_id, p_phase: v.phase, p_cost_code: v.cost_code_id, p_in: new Date(v.clock_in).toISOString(), p_out: v.clock_out ? new Date(v.clock_out).toISOString() : null, p_note: v.note })
    bump()
  }
  const approve = () => act(toast, () => rpc('time_entries_approve', { p_ids: picked.length ? picked : open.map((e) => e.id) }), 'Approved').then((ok) => ok && bump())
  const del = async (e) => { if (await askConfirm({ title: 'Delete this time entry?', confirmLabel: 'Delete', danger: true })) act(toast, () => rpc('time_entry_delete', { p_id: e.id }), 'Deleted').then((ok) => ok && bump()) }
  const hours = data.entries.reduce((a, e) => a + Number(e.hours || 0), 0)
  return (
    <div className="stack">
      <PageHead title="Employees" sub="Schedules and time for in-house hourly employees. Their hours post to each job’s cost." />
      <Tabs tabs={[seesTime && ['time', 'Time clock'], seesTime && ['payroll', 'Hours for pay'], ['schedule', 'Schedule']].filter(Boolean)} value={tab} onChange={setTab} />
      {tab === 'payroll' && <Payroll />}
      {tab === 'time' && <>
        <div className="row between">
          <label className="row">From <input type="date" className="input" style={{ width: 160 }} value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
          <div className="row"><span className="muted">{hours.toFixed(2)} hours · {open.length} to approve</span>
            <button className="btn" disabled={!open.length} onClick={approve}>{Icon.converted}Approve {picked.length ? `${picked.length} selected` : 'all'}</button><button className="btn primary" onClick={() => setEdit({})}>{Icon.plus}Add entry</button></div>
        </div>
        {!data.entries.length ? <Empty>No time in this period. Employees clock in and out from their phones.</Empty> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th /><th>Employee</th><th>Job</th><th>Phase</th><th>In</th><th>Out</th><th className="num">Hours</th><th className="num">Cost</th><th>Status</th><th /></tr></thead>
            <tbody>{data.entries.map((e) => (
              <tr key={e.id}><td>{e.clock_out && !e.approved_at && <input type="checkbox" aria-label="Select" checked={picked.includes(e.id)} onChange={(ev) => setPicked((p) => (ev.target.checked ? [...p, e.id] : p.filter((x) => x !== e.id)))} />}</td>
                <td>{who[e.employee_id] || 'Former employee'}</td><td>{job[e.job_id]}{e.note && <div className="small muted">{e.note}</div>}</td><td>{PHASES[e.phase]}</td>
                <td className="nowrap">{new Date(e.clock_in).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
                <td className="nowrap">{e.clock_out ? new Date(e.clock_out).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : <Pill color="#1F6FEB">On the clock</Pill>}</td>
                <td className="num">{e.hours != null ? Number(e.hours).toFixed(2) : ''}</td><td className="num">{e.hours != null ? money2(e.hours * e.hourly_cost) : ''}</td>
                <td>{e.approved_at ? <Pill color="#16803C">Approved</Pill> : e.clock_out ? <Pill color="#B45309">To approve</Pill> : ''}</td>
                <td className="acts"><button className="icon-btn" aria-label="Edit" onClick={() => setEdit(e)}>{Icon.edit}</button><button className="icon-btn" aria-label="Delete" onClick={() => del(e)}>{Icon.trash}</button></td></tr>))}</tbody></table></div>
        )}
        {edit && <FormModal title={edit.id ? 'Edit time entry' : 'Add time entry'} onClose={() => setEdit(null)} onSave={saveEntry} initial={edit.id ? { ...edit, clock_in: local(edit.clock_in), clock_out: local(edit.clock_out) } : { clock_in: local(new Date().toISOString()) }}
          fields={[{ key: 'employee_id', label: 'Employee', type: 'select', required: true, options: data.people.map((p) => [p.id, p.full_name || p.email]) }, { key: 'job_id', label: 'Job', type: 'select', required: true, options: data.jobs.map((j) => [j.id, `J-${j.number} ${j.name}`]) },
            { key: 'phase', label: 'Phase', type: 'select', required: true, options: PHASES, default: 'rough' }, { key: 'cost_code_id', label: 'Cost code', type: 'select', options: codeOpts },
            { key: 'clock_in', label: 'Clock in', type: 'datetime', required: true }, { key: 'clock_out', label: 'Clock out', type: 'datetime' }, { key: 'note', label: 'Note', span2: true }]}>
          <p className="small muted" style={{ margin: 0 }}>Editing an approved entry sends it back to “to approve”.</p></FormModal>}
      </>}
      {tab === 'schedule' && <Crud table="schedule_items" where={(b) => b.gte('work_date', todayISO().slice(0, 8) + '01')} order="work_date" asc noun="scheduled task" addLabel="Schedule an employee" canWrite={canSchedule}
        empty="Put employees on jobs by day. They see it on their phones."
        fields={[{ key: 'employee_id', label: 'Employee', type: 'select', required: true, options: empOpts }, { key: 'job_id', label: 'Job', type: 'select', required: true, options: jobOpts }, { key: 'work_date', label: 'Day', type: 'date', required: true, default: todayISO() },
          { key: 'hours_planned', label: 'Hours planned', type: 'number', default: 8 }, { key: 'cost_code_id', label: 'Cost code', type: 'select', options: codeOpts }, { key: 'task', label: 'Task', span2: true }]}
        columns={[{ label: 'Day', render: cell.date('work_date') }, { label: 'Employee', render: (r) => who[r.employee_id] }, { label: 'Job', render: (r) => job[r.job_id] }, { key: 'task', label: 'Task' }, { label: 'Hours', num: true, render: (r) => Number(r.hours_planned) }, { label: 'Done', render: (r) => (r.done ? <Pill color="#16803C">Done</Pill> : '') }]} />}
    </div>
  )
}
