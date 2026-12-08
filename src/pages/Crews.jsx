import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { db, q, rpc, useLoad } from '../lib/db'
import { FormModal, Loading, PageHead, Status } from '../components/forms'
import { Empty, Icon, Pill } from '../components/ui'
import { useSession } from '../lib/session'
import { CREW_STATUS } from '../lib/constants'
import { money } from '../lib/format'

export const crewFields = [
  { key: 'name', label: 'Crew name', required: true }, { key: 'legal_name', label: 'Legal name', hint: 'as on the W-9' }, { key: 'tax_class', label: 'Tax class, from the W-9', type: 'select', none: 'Not known', options: { individual: 'Individual or sole proprietor', partnership: 'Partnership', llc: 'LLC', corporation: 'Corporation (C or S)' }, hint: 'a corporation generally gets no 1099' }, { key: 'contact_name', label: 'Contact' }, { key: 'specialty', label: 'Kind of work', placeholder: 'Residential, Commercial, Service…', hint: 'colors the schedule' }, { key: 'headcount', label: 'People on the crew', type: 'number', default: 1, hint: 'for the manpower line' }, { key: 'phone', label: 'Phone', type: 'tel' }, { key: 'email', label: 'Email', type: 'email' },
  { key: 'does_rough', label: 'Does rough-in', type: 'checkbox', default: true }, { key: 'does_trim', label: 'Does trim', type: 'checkbox', default: true }, { key: 'notes', label: 'Notes', type: 'textarea' },
]
export const crewRow = (v) => { const { does_rough, does_trim, ...rest } = v; return { ...rest, phases: [does_rough && 'rough', does_trim && 'trim'].filter(Boolean) } }
const pct = (v) => (v == null ? '—' : `${v}%`)

export function Crews() {
  const s = useSession(); const nav = useNavigate(); const [add, setAdd] = useState(false), [one, setOne] = useState(false)
  const { data, loading, error } = useLoad(() => rpc('crew_scorecards'), [])
  if (loading || error) return <Loading error={error} />
  const seesPay = s.is('owner', 'pm', 'accounting')
  const create = async (v) => { const row = crewRow(v); if (!row.phases.length) throw new Error('Choose rough-in, trim or both.'); const [c] = await q(db('crews').insert(row).select('id')); nav(`/crews/${c.id}`) }
  // An individual who takes work orders is a crew of one: the crew record and their invitation, in one step.
  const createOne = async (v) => {
    const phases = [v.does_rough && 'rough', v.does_trim && 'trim'].filter(Boolean); if (!phases.length) throw new Error('Choose rough-in, trim or both.')
    const [c] = await q(db('crews').insert({ name: v.full_name, legal_name: v.full_name, contact_name: v.full_name, phone: v.phone || '', email: (v.email || '').trim().toLowerCase(), phases, notes: 'Individual' }).select('id'))
    await q(db('invites').insert({ email: v.email.trim().toLowerCase(), role: 'crew_lead', full_name: v.full_name, crew_id: c.id }))
    nav(`/crews/${c.id}`)
  }
  return (
    <div className="stack">
      <PageHead title="Crews and individuals" sub="Everyone paid by the work order, a crew or one person: onboarding, compliance, rates and how they’re doing. An individual works exactly like a crew.">
        {s.is('owner') && <button className="btn" onClick={() => setOne(true)}>{Icon.plus}Add an individual</button>}{s.is('owner', 'pm', 'accounting') && <button className="btn primary" onClick={() => setAdd(true)}>{Icon.plus}New crew</button>}</PageHead>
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
      {one && <FormModal title="Add an individual" saveLabel="Add and invite" onClose={() => setOne(false)} onSave={createOne}
        fields={[{ key: 'full_name', label: 'Name', required: true }, { key: 'email', label: 'Email', type: 'email', required: true, hint: 'their sign-in' }, { key: 'phone', label: 'Phone', type: 'tel' },
          { key: 'does_rough', label: 'Does rough-in', type: 'checkbox', default: true }, { key: 'does_trim', label: 'Does trim', type: 'checkbox', default: true }]}>
        <p className="muted small" style={{ margin: 0 }}>They are set up as a crew of one and invited to sign in. Work orders, photos, inspections, pay and paperwork work the same as for a crew.</p></FormModal>}
      {add && <FormModal title="New crew" saveLabel="Create crew" onClose={() => setAdd(false)} onSave={create} fields={crewFields} />}
    </div>
  )
}
