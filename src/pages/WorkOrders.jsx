import { useNavigate, useSearchParams } from 'react-router-dom'
import { db, q, useLoad } from '../lib/db'
import { Loading, PageHead, Status } from '../components/forms'
import { Empty } from '../components/ui'
import { useSession } from '../lib/session'
import { CREW_PHASES, WO_STATUS } from '../lib/constants'
import { fmtDate, money2 } from '../lib/format'

export function WorkOrders() {
  const s = useSession(); const nav = useNavigate(); const [sp, setSp] = useSearchParams()
  const status = sp.get('status') || 'open'; const crew = sp.get('crew') || ''
  const { data, loading, error } = useLoad(async () => {
    const [wos, crews] = await Promise.all([q(db('work_orders').select('id, number, revision, phase, status, crew_id, job_id, job_number, job_name, address, total_amount, scheduled_start, target_start, sent_at').order('number', { ascending: false })), q(db('crews').select('id, name').order('name'))])
    return { wos, crews }
  }, [])
  if (loading || error) return <Loading error={error} />
  const crewName = Object.fromEntries(data.crews.map((c) => [c.id, c.name]))
  const want = status === 'open' ? Object.keys(WO_STATUS).filter((k) => !['paid', 'void'].includes(k)) : status === 'all' ? Object.keys(WO_STATUS) : status.split(',')
  const rows = data.wos.filter((w) => want.includes(w.status) && (!crew || w.crew_id === crew))
  const set = (k, v) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: true }) }
  const seesPay = s.is('owner', 'pm', 'scheduler', 'accounting')
  return (
    <div className="stack">
      <PageHead title="Work orders" sub="Create a work order from a job once the house is ready for that phase.">
        <select className="input" style={{ width: 210 }} value={status} onChange={(e) => set('status', e.target.value)} aria-label="Status"><option value="open">Open</option><option value="all">All</option>{Object.entries(WO_STATUS).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}
          {!['open', 'all'].includes(status) && !WO_STATUS[status] && <option value={status}>Filtered</option>}</select>
        <select className="input" style={{ width: 180 }} value={crew} onChange={(e) => set('crew', e.target.value)} aria-label="Crew"><option value="">All crews</option>{data.crews.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      </PageHead>
      {!rows.length ? <Empty title="No work orders here">Open a job, mark the house ready for rough-in or trim, and create the work order there.</Empty> : (
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th>Work order</th><th>House</th><th>Crew</th><th>Status</th><th>Date</th>{seesPay && <th className="num">Pay</th>}</tr></thead>
          <tbody>{rows.map((w) => (
            <tr key={w.id} className="click" onClick={() => nav(`/work-orders/${w.id}`)}>
              <td><strong>WO-{w.number}</strong> {CREW_PHASES[w.phase]}{w.revision > 1 && <span className="muted small"> · rev {w.revision}</span>}</td><td>J-{w.job_number} {w.address || w.job_name}</td><td>{crewName[w.crew_id]}</td>
              <td><Status map={WO_STATUS} value={w.status} /></td><td>{w.scheduled_start ? fmtDate(w.scheduled_start) : w.target_start ? <span className="muted">Target {fmtDate(w.target_start)}</span> : ''}</td>
              {seesPay && <td className="num">{money2(w.total_amount)}</td>}
            </tr>))}</tbody>
        </table></div>
      )}
    </div>
  )
}
