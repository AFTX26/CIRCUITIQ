import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { db, q, rpc, useLoad } from '../lib/db'
import { FormModal, Loading, PageHead, Status } from '../components/forms'
import { Empty, Icon, Pill } from '../components/ui'
import { useSession } from '../lib/session'
import { CREW_STATUS } from '../lib/constants'
import { money } from '../lib/format'

export const crewFields = [
  { key: 'name', label: 'Crew name', required: true }, { key: 'legal_name', label: 'Legal name', hint: 'as on the W-9' }, { key: 'contact_name', label: 'Contact' }, { key: 'phone', label: 'Phone', type: 'tel' }, { key: 'email', label: 'Email', type: 'email' },
  { key: 'does_rough', label: 'Does rough-in', type: 'checkbox', default: true }, { key: 'does_trim', label: 'Does trim', type: 'checkbox', default: true }, { key: 'notes', label: 'Notes', type: 'textarea' },
]
export const crewRow = (v) => { const { does_rough, does_trim, ...rest } = v; return { ...rest, phases: [does_rough && 'rough', does_trim && 'trim'].filter(Boolean) } }
const pct = (v) => (v == null ? '—' : `${v}%`)

export function Crews() {
  const s = useSession(); const nav = useNavigate(); const [add, setAdd] = useState(false)
  const { data, loading, error } = useLoad(() => rpc('crew_scorecards'), [])
  if (loading || error) return <Loading error={error} />
  const seesPay = s.is('owner', 'pm', 'accounting')
  const create = async (v) => { const row = crewRow(v); if (!row.phases.length) throw new Error('Choose rough-in, trim or both.'); const [c] = await q(db('crews').insert(row).select('id')); nav(`/crews/${c.id}`) }
  return (
    <div className="stack">
      <PageHead title="Crews" sub="Subcontractor crews: onboarding, compliance, rates and how they’re doing.">{s.is('owner', 'pm', 'accounting') && <button className="btn primary" onClick={() => setAdd(true)}>{Icon.plus}New crew</button>}</PageHead>
      {!data.length ? <Empty title="No crews yet">Add each rough-in and trim crew. A crew can be sent work once its W-9, agreement, insurance and licenses are on file.</Empty> : (
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Crew</th><th>Status</th><th>Compliance</th><th className="num">Scheduled now</th><th className="num">Accepts</th><th className="num">On time</th><th className="num">Inspections passed</th><th className="num">Reworks</th>{seesPay && <th className="num">Paid this year</th>}</tr></thead>
          <tbody>{data.map((c) => (
            <tr key={c.crew_id} className="click" onClick={() => nav(`/crews/${c.crew_id}`)}>
              <td><strong>{c.crew_name}</strong></td><td><Status map={CREW_STATUS} value={c.status} /></td>
              <td>{c.blockers.length ? <span title={c.blockers.join('; ')}><Pill color="#B42318">{c.blockers.length} missing</Pill></span> : <Pill color="#16803C">Compliant</Pill>}</td>
              <td className="num">{c.scheduled_now}</td><td className="num">{pct(c.acceptance_rate)}</td><td className="num">{pct(c.on_time_rate)}</td><td className="num">{pct(c.pass_rate)}</td><td className="num">{c.reworks}</td>{seesPay && <td className="num">{money(c.paid_ytd)}</td>}
            </tr>))}</tbody>
        </table></div>
      )}
      {add && <FormModal title="New crew" saveLabel="Create crew" onClose={() => setAdd(false)} onSave={create} fields={crewFields} />}
    </div>
  )
}
