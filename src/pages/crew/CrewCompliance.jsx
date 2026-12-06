// What the crew has to keep on file to be sent work and paid: the signed agreement, W-9, insurance certificate and
// each member's license.
import { useState } from 'react'
import { db, q, rpc, useLoad, act, uploadFile, openFile } from '../../lib/db'
import { Crud, Loading, cell } from '../../components/forms'
import { Field, Icon, Pill, useToast } from '../../components/ui'
import { useSession } from '../../lib/session'
import { DOC_KINDS } from '../../lib/constants'
import { fmtDate, fmtDateTime, todayISO } from '../../lib/format'
import { DocUpload } from '../CrewDetail'

const DOC_ST = { submitted: ['With the office for review', '#B45309'], approved: ['Approved', '#16803C'], rejected: ['Rejected', '#B42318'] }

export function CrewCompliance() {
  const s = useSession(); const toast = useToast(); const cid = s.profile.crew_id
  const [tick, setTick] = useState(0); const [add, setAdd] = useState(false); const [name, setName] = useState(''); const [read, setRead] = useState(false)
  const { data, loading, error, reload } = useLoad(async () => {
    const [crew, blockers, docs, co] = await Promise.all([q(db('crews').select('*').eq('id', cid).maybeSingle()), rpc('crew_compliance', { p_crew: cid }), q(db('crew_documents').select('*').eq('crew_id', cid).order('created_at', { ascending: false })), q(db('companies').select('agreement_text, name').maybeSingle())])
    return { crew, blockers, docs, co }
  }, [tick])
  if (loading || error) return <Loading error={error} />
  const bump = () => { reload(); setTick((t) => t + 1) }
  const today = todayISO(); const c = data.crew
  const upload = async (v, file) => {
    if (!file) throw new Error('Choose the file.')
    const up = await uploadFile(`${s.company.id}/crews/${cid}`, file)
    await q(db('crew_documents').insert({ crew_id: cid, kind: v.kind, expires_on: v.expires_on, name: up.name, path: up.path }))
    toast('Sent to the office for review'); bump()
  }
  const sign = () => act(toast, () => rpc('crew_sign_agreement', { p_name: name }), 'Agreement signed').then((ok) => ok && bump())
  return (
    <>
      <h1>Documents</h1>
      {data.blockers.length ? <div className="callout bad"><strong>Needed before you can be sent work or paid:</strong><ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{data.blockers.map((b) => <li key={b}>{b}</li>)}</ul></div>
        : <div className="callout good">Everything is current. You can be sent work and paid.</div>}
      <div className="card stack">
        <div className="row between"><h2>Master subcontract agreement</h2>{c.agreement_signed_at ? <Pill color="#16803C">Signed</Pill> : <Pill color="#B42318">Not signed</Pill>}</div>
        {c.agreement_signed_at ? <p className="muted" style={{ margin: 0 }}>Signed by {c.agreement_signer} on {fmtDateTime(c.agreement_signed_at)}. Each work order you accept is under this agreement.</p>
          : !data.co?.agreement_text ? <p className="muted" style={{ margin: 0 }}>{data.co?.name} hasn’t posted the agreement yet.</p> : <>
            <button className="link-btn" style={{ textAlign: 'left' }} onClick={() => setRead((r) => !r)}>{read ? 'Hide the agreement' : 'Read the agreement'}</button>
            {read && <div className="callout" style={{ whiteSpace: 'pre-wrap', maxHeight: 320, overflowY: 'auto' }}>{data.co.agreement_text}</div>}
            <Field label="Type your full legal name to sign"><input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></Field>
            <div><button className="btn good" disabled={!read || name.trim().length < 2} onClick={sign}>Sign the agreement</button>{!read && <span className="small muted"> Read it first.</span>}</div></>}
        {c.agreement_signed_at && c.agreement_text && <details><summary className="small">The agreement you signed</summary><div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{c.agreement_text}</div></details>}
      </div>
      <div className="card stack">
        <div className="row between"><h2>W-9, insurance and other documents</h2><button className="btn small" onClick={() => setAdd(true)}>{Icon.plus}Upload</button></div>
        {!data.docs.length ? <p className="muted">Upload your W-9 and your insurance certificate. The office reviews each one.</p> : data.docs.map((d) => (
          <div key={d.id} className="row between" style={{ borderBottom: '1px solid var(--line)', paddingBottom: 8 }}>
            <div><button className="link-btn" onClick={() => act(toast, () => openFile(d.path))}>{DOC_KINDS[d.kind]}: {d.name}</button>
              <div className="small muted">Uploaded {fmtDate(d.created_at)}{d.expires_on && <> · <span className={d.expires_on < today ? 'bad' : ''}>expires {fmtDate(d.expires_on)}</span></>}</div>{d.review_note && <div className="small bad">{d.review_note}</div>}</div>
            {cell.pill('status', DOC_ST)(d)}
          </div>))}
      </div>
      <div className="card">
        <Crud compact title="Crew members and licenses" table="crew_members" where={(b) => b.eq('crew_id', cid)} order="name" asc noun="crew member" canDelete={false} base={{ crew_id: cid }} onChange={bump} reloadKey={tick}
          empty="List everyone who works on your crew with their license."
          fields={[{ key: 'name', label: 'Name', required: true }, { key: 'license_type', label: 'License type', placeholder: 'Journeyman, apprentice…' }, { key: 'license_no', label: 'License number' }, { key: 'license_expires', label: 'Expires', type: 'date' }, { key: 'active', label: 'On the crew now', type: 'checkbox', default: true }]}
          columns={[{ key: 'name', label: 'Name' }, { label: 'License', render: (r) => [r.license_type, r.license_no].filter(Boolean).join(' ') || <span className="bad">Missing</span> }, { label: 'Expires', render: (r) => (r.license_expires ? <span className={r.license_expires < today ? 'bad' : ''}>{fmtDate(r.license_expires)}</span> : <span className="bad">Missing</span>) }, { label: 'On crew', render: cell.yes('active') }]} />
      </div>
      {add && <DocUpload onClose={() => setAdd(false)} onSave={upload} kinds={DOC_KINDS} />}
    </>
  )
}
