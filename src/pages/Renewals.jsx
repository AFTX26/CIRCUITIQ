// Everything with an expiry date in one place: the company's own licenses, insurance, bonds and registrations, each
// crew's insurance and licenses, and open permits. The company's items are kept here; the others are kept where they
// live (the crew's page, the job's permits) and each row links there.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { useSession } from '../lib/session'
import { FormModal, Loading, PageHead } from '../components/forms'
import { Empty, Icon, askConfirm, useToast } from '../components/ui'
import { fmtDate } from '../lib/format'

const KIND = { license: 'License', insurance: 'Insurance', bond: 'Bond', registration: 'Registration', vehicle: 'Vehicle', other: 'Other' }
const SOURCE = { company: 'Company', crew: 'Crew', crew_member: 'Crew member', permit: 'Permit' }
const FIELDS = [
  { key: 'name', label: 'What it is', required: true, span2: true, placeholder: 'Electrical contractor license' },
  { key: 'kind', label: 'Kind', type: 'select', required: true, default: 'license', options: KIND },
  { key: 'expires_on', label: 'Expires', type: 'date', required: true },
  { key: 'holder', label: 'Whose it is', placeholder: 'The company, a person, a truck' },
  { key: 'number', label: 'Number' }, { key: 'authority', label: 'Issued by', placeholder: 'TDLR, the insurer, the county' },
  { key: 'notes', label: 'Notes', type: 'textarea' },
]
const when = (d) => (d < 0 ? `Expired ${-d} day${d === -1 ? '' : 's'} ago` : d === 0 ? 'Expires today' : `${d} day${d === 1 ? '' : 's'} left`)
const tone = (d) => (d < 0 ? 'bad' : d <= 30 ? 'warn' : d <= 90 ? 'info' : 'muted')

export function Renewals() {
  const s = useSession(); const toast = useToast(); const can = s.is('owner', 'pm', 'accounting')
  const [tick, setTick] = useState(0), [edit, setEdit] = useState(null), [show, setShow] = useState('all')
  const { data, loading, error } = useLoad(async () => { const [list, own] = await Promise.all([rpc('renewals_list'), q(db('company_renewals').select('*'))]); return { list, own } }, [tick])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const own = Object.fromEntries(data.own.map((r) => [r.id, r])), all = data.list
  const lapsed = all.filter((r) => r.days < 0), soon = all.filter((r) => r.days >= 0 && r.days <= 30), next = all.filter((r) => r.days > 30 && r.days <= 90)
  const rows = show === 'all' ? all : all.filter((r) => (show === 'company' ? r.source === 'company' : show === 'crews' ? r.source.startsWith('crew') : r.source === 'permit'))
  const del = async (r) => { if (await askConfirm({ title: 'Remove this item?', message: r.what, confirmLabel: 'Remove', danger: true })) act(toast, () => q(db('company_renewals').delete().eq('id', r.id)), 'Removed').then((ok) => ok && setTick((t) => t + 1)) }
  return (
    <div className="stack">
      <PageHead title="Licenses, insurance and permits" sub="Everything with an expiry date. Reminders go out at 30, 14, 7 and 1 days, on the day, and weekly once something has lapsed.">
        {can && <button className="btn primary" onClick={() => setEdit({})}>{Icon.plus}Add a company item</button>}
      </PageHead>
      <div className="grid3">
        <div className={`kpi ${lapsed.length ? 'alert' : ''}`}><div className="k">Expired</div><div className="v">{lapsed.length}</div><div className="s">{lapsed.length ? 'Renew these first' : 'Nothing has lapsed'}</div></div>
        <div className="kpi"><div className="k">Due in 30 days</div><div className={`v ${soon.length ? 'warn-t' : ''}`}>{soon.length}</div><div className="s">Start the renewal now</div></div>
        <div className="kpi"><div className="k">Due in 31 to 90 days</div><div className="v">{next.length}</div><div className="s">Coming up</div></div>
      </div>
      <div className="seg" role="group" aria-label="Show">{[['all', `All (${all.length})`], ['company', 'Company'], ['crews', 'Crews'], ['permits', 'Permits']].map(([k, l]) => <button key={k} className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => setShow(k)}>{l}</button>)}</div>
      {!rows.length ? <Empty title="Nothing here yet">{show === 'permits' ? 'Give a permit an expiry date on its job’s Permits tab and it shows here.' : 'Add the company’s contractor license, master electrician license, liability and workers’ compensation policies, bonds, city registrations and vehicle registrations, each with its expiry date.'}</Empty> : (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Item</th><th>For</th><th>Kind</th><th>Expires</th><th>Status</th><th /></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.source + r.id + r.what + r.who}><td><b>{r.what}</b>{r.detail && <div className="small muted">{r.detail}</div>}</td>
              <td>{r.source === 'company' ? (r.who || <span className="muted">The company</span>) : <Link to={r.link}>{r.who}</Link>}</td>
              <td>{r.source === 'company' ? KIND[r.kind] : SOURCE[r.source]}</td><td>{fmtDate(r.expires_on)}</td><td><span className={`delta ${tone(r.days)}`}>{when(r.days)}</span></td>
              <td className="acts wrap">{r.source === 'company' ? (can && own[r.id] && <><button className="btn small ghost" onClick={() => setEdit(own[r.id])}>Edit</button> <button className="btn small ghost" onClick={() => del(r)}>Remove</button></>) : <Link className="btn small ghost" to={r.link}>Open</Link>}</td></tr>))}</tbody></table></div>)}
      <p className="small faint" style={{ margin: 0 }}>When something is renewed, edit it and enter the new date. A crew’s insurance and licenses are updated on the crew’s page, and a permit’s date on its job. Closed permits and inactive crews are left out.</p>
      {edit && <FormModal title={edit.id ? 'Company item' : 'Add a company item'} fields={FIELDS} initial={edit} onClose={() => setEdit(null)}
        onSave={async (v) => { await q(edit.id ? db('company_renewals').update(v).eq('id', edit.id) : db('company_renewals').insert(v)); setTick((t) => t + 1) }} />}
    </div>
  )
}
