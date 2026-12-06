// One application for payment (G702 summary and G703 continuation sheet). The database works out every figure and
// freezes them when the application is submitted; this screen only collects work completed and materials stored.
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { Loading, Status } from '../components/forms'
import { BackLink, Field, Icon, askConfirm, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { INV_STATUS } from '../lib/constants'
import { fmtDate, money2 } from '../lib/format'
import { parseNum } from '../lib/money'

export function PayApp() {
  const { id } = useParams(); const s = useSession(); const toast = useToast(); const nav = useNavigate()
  const [entry, setEntry] = useState({}); const [dirty, setDirty] = useState(false)
  const { data, loading, error, reload } = useLoad(async () => {
    const app = await q(db('pay_apps').select('*').eq('id', id).maybeSingle())
    if (!app) return { app: null }
    const [t, job] = await Promise.all([rpc('pay_app_totals', { p_id: id }), q(db('job_directory').select('id, number, name, address, city, customer_name').eq('id', app.job_id).maybeSingle())])
    return { app, t, job }
  }, [id])
  useEffect(() => { if (data?.t) { setEntry(Object.fromEntries(data.t.lines.map((l) => [l.sov_line_id, { e: String(l.this_period), f: String(l.stored) }]))); setDirty(false) } }, [data])
  if (loading || error) return <Loading error={error} />
  const { app, t, job } = data
  if (!app) return <div className="empty"><h2>Application not found</h2></div>
  const draft = app.status === 'draft'
  const set = (lid, k, v) => { setEntry((x) => ({ ...x, [lid]: { ...x[lid], [k]: v } })); setDirty(true) }
  const save = async () => {
    const rows = []
    for (const l of t.lines) {
      const e = parseNum(entry[l.sov_line_id]?.e || '0'), f = parseNum(entry[l.sov_line_id]?.f || '0')
      if (!Number.isFinite(e) || !Number.isFinite(f)) { toast(`Check the amounts on “${l.description}”.`, 'bad'); return false }
      rows.push({ pay_app_id: id, sov_line_id: l.sov_line_id, this_period: e, stored: f })
    }
    const ok = await act(toast, () => q(db('pay_app_lines').upsert(rows, { onConflict: 'pay_app_id,sov_line_id' })), 'Saved')
    if (ok) reload()
    return ok
  }
  const patch = (p) => act(toast, () => q(db('pay_apps').update(p).eq('id', id))).then((ok) => ok && reload())
  const submit = async () => {
    if (dirty && !(await save())) return
    if (!(await askConfirm({ title: `Submit application no. ${app.number}?`, message: 'The figures are frozen and an invoice is created for the payment due. A submitted application can’t be edited.', confirmLabel: 'Submit' }))) return
    if (await act(toast, () => rpc('pay_app_submit', { p_id: id }), 'Submitted. The invoice is under Billing.')) reload()
  }
  const del = async () => { if (await askConfirm({ title: 'Delete this draft application?', confirmLabel: 'Delete', danger: true })) act(toast, () => q(db('pay_apps').delete().eq('id', id)), 'Deleted').then((ok) => ok && nav(`/jobs/${app.job_id}`)) }
  const showRet = t.show_retainage
  const Row = ({ n, label, v, strong }) => <><span style={strong ? { fontWeight: 700 } : undefined}>{n}. {label}</span><span className="num" style={strong ? { fontWeight: 700 } : undefined}>{money2(v)}</span></>
  let n = 0; const next = () => ++n
  return (
    <div className="stack">
      <div className="no-print"><BackLink to={`/jobs/${app.job_id}`}>J-{job?.number} {job?.name}</BackLink></div>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div><h1>Application for payment no. {app.number}</h1><p>{job?.customer_name} · {[job?.address, job?.city].filter(Boolean).join(', ')} · <Status map={INV_STATUS} value={app.status} /></p></div>
        <div className="row no-print">
          {draft && <button className="btn" disabled={!dirty} onClick={save}>{Icon.save}Save</button>}
          {draft && <button className="btn primary" onClick={submit}>{Icon.send}Submit</button>}
          {draft && <button className="btn ghost" onClick={del}>Delete</button>}
          <button className="btn" onClick={() => window.print()}>Print</button>
        </div>
      </div>
      <div className="grid2">
        <div className="card">
          <h2 style={{ marginBottom: 10 }}>Summary (G702)</h2>
          <div className="recap">
            {Row({ n: next(), label: 'Original contract sum', v: t.original_contract_sum })}
            {Row({ n: next(), label: 'Net change by change orders', v: t.net_change_orders })}
            {Row({ n: next(), label: 'Contract sum to date', v: t.contract_sum_to_date })}
            {Row({ n: next(), label: 'Total completed and stored to date (column G)', v: t.completed_stored })}
            {showRet && Row({ n: next(), label: `Retainage (${Number(t.retainage_pct)}%)`, v: t.retainage })}
            {showRet && Row({ n: next(), label: 'Total earned less retainage', v: t.earned_less_retainage })}
            {Row({ n: next(), label: 'Less previous payments', v: t.previous_payments })}
            {Row({ n: next(), label: 'Current payment due', v: t.current_payment_due, strong: true })}
            {Row({ n: next(), label: showRet ? 'Balance to finish, including retainage' : 'Balance to finish', v: t.balance_to_finish })}
          </div>
        </div>
        <div className="card stack">
          <h2>Application</h2>
          <div className="form">
            <Field label="Period to">{draft ? <input type="date" className="input" value={app.period_to} onChange={(e) => e.target.value && patch({ period_to: e.target.value })} /> : <div className="input">{fmtDate(app.period_to)}</div>}</Field>
            <Field label="Retainage %">{draft && s.is('owner', 'pm', 'accounting') ? <input className="input num" inputMode="decimal" defaultValue={app.retainage_pct} onBlur={(e) => { const v = parseNum(e.target.value || '0'); if (Number.isFinite(v) && v !== Number(app.retainage_pct)) patch({ retainage_pct: v }) }} /> : <div className="input num">{Number(app.retainage_pct)}</div>}</Field>
          </div>
          {draft && <label className="check"><input type="checkbox" checked={app.show_retainage} onChange={(e) => patch({ show_retainage: e.target.checked })} />Show the retainage lines on this application</label>}
          <p className="small muted" style={{ margin: 0 }}>The retainage lines are optional and chosen per job. They always show when retainage is held.{app.submitted_at && ` Submitted ${fmtDate(app.submitted_at)}.`}</p>
        </div>
      </div>
      <div className="tbl-wrap"><table className="tbl">
        <thead><tr><th>A. Description of work</th><th className="num">C. Scheduled value</th><th className="num">D. Previous applications</th><th className="num">E. This period</th><th className="num">F. Materials stored</th><th className="num">G. Completed and stored</th><th className="num">%</th><th className="num">H. Balance to finish</th></tr></thead>
        <tbody>{t.lines.map((l) => (
          <tr key={l.sov_line_id}><td>{l.description}</td><td className="num">{money2(l.scheduled_value)}</td><td className="num">{money2(l.previous)}</td>
            <td className="num">{draft ? <input className="input num" style={{ width: 120 }} inputMode="decimal" value={entry[l.sov_line_id]?.e ?? ''} onChange={(e) => set(l.sov_line_id, 'e', e.target.value)} aria-label={`This period, ${l.description}`} /> : money2(l.this_period)}</td>
            <td className="num">{draft ? <input className="input num" style={{ width: 120 }} inputMode="decimal" value={entry[l.sov_line_id]?.f ?? ''} onChange={(e) => set(l.sov_line_id, 'f', e.target.value)} aria-label={`Materials stored, ${l.description}`} /> : money2(l.stored)}</td>
            <td className="num">{money2(l.total)}</td><td className="num">{l.pct}%</td><td className="num">{money2(l.balance)}</td></tr>))}</tbody>
        <tfoot><tr><td>Totals</td><td className="num">{money2(t.contract_sum_to_date)}</td><td className="num">{money2(t.previous_work)}</td><td className="num">{money2(t.this_period)}</td><td className="num">{money2(t.stored)}</td><td className="num">{money2(t.completed_stored)}</td>
          <td className="num">{Number(t.contract_sum_to_date) ? `${(Number(t.completed_stored) / Number(t.contract_sum_to_date) * 100).toFixed(1)}%` : ''}</td><td className="num">{money2(Number(t.contract_sum_to_date) - Number(t.completed_stored))}</td></tr></tfoot>
      </table></div>
      {draft && dirty && <p className="small warn no-print">Not saved yet. The summary updates when you save.</p>}
    </div>
  )
}
