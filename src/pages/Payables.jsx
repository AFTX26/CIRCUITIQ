// Crew pay: invoices created when work is approved, payment runs, and the year-end 1099 totals.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { db, q, rpc, useLoad, act } from '../lib/db'
import { FormModal, Loading, PageHead, Status, Tabs } from '../components/forms'
import { Empty, Icon, Modal, Pill, useToast } from '../components/ui'
import { useSession } from '../lib/session'
import { CREW_INV_STATUS, WO_PHASES } from '../lib/constants'
import { fmtDate, fmtDateTime, money2, todayISO } from '../lib/format'

export function InvoiceDetail({ i }) {
  const d = i.detail || {}
  return (
    <div className="recap">
      {i.kind === 'holdback' ? <><span>Holdback released, WO-{d.work_order} ({Number(d.holdback_pct)}%)</span><span className="num">{money2(d.holdback)}</span></> : <>
        <span>{Number(d.sqft).toLocaleString()} sq ft × ${Number(d.rate)}</span><span className="num">{money2(d.base)}</span>
        {(d.adders || []).map((a, k) => [<span key={`a${k}`}>{a.name} × {a.qty}</span>, <span className="num" key={`av${k}`}>{money2(a.amount)}</span>])}
        {(d.backcharges || []).map((b, k) => [<span key={`b${k}`} className="bad">Backcharge: {b.reason}</span>, <span className="num bad" key={`bv${k}`}>−{money2(b.amount)}</span>])}
        {Number(d.holdback) > 0 && <><span className="muted">Less holdback {Number(d.holdback_pct)}%</span><span className="num muted">−{money2(d.holdback)}</span></>}</>}
      <span className="tot">Invoice</span><span className="num tot">{money2(i.amount)}</span>
    </div>
  )
}

export function Payables() {
  const s = useSession(); const toast = useToast(); const canPay = s.is('owner', 'accounting')
  const [tab, setTab] = useState('invoices'); const [dlg, setDlg] = useState(null); const [year, setYear] = useState(new Date().getFullYear()); const [filter, setFilter] = useState('open')
  const { data, loading, error, reload } = useLoad(async () => {
    const [invoices, crews, runs] = await Promise.all([q(db('crew_invoices').select('*').order('number', { ascending: false })), q(db('crews').select('id, name').order('name')), canPay ? q(db('payment_runs').select('*').order('number', { ascending: false })) : []])
    return { invoices, crews, runs }
  }, [])
  const ten99 = useLoad(() => (canPay ? rpc('crew_1099', { p_year: year }) : []), [year])
  const fees = useLoad(() => rpc('work_inspection_fees'), [])
  if (loading || error) return <Loading error={error} />
  const crew = Object.fromEntries(data.crews.map((c) => [c.id, c.name]))
  const rows = data.invoices.filter((i) => (filter === 'open' ? !['paid', 'void'].includes(i.status) : filter === 'all' ? true : i.status === filter))
  const ready = data.invoices.filter((i) => i.status === 'confirmed')
  const sum = (list) => list.reduce((a, i) => a + Number(i.amount), 0)
  const feeSum = (list) => list.reduce((a, i) => a + Number(i.fee), 0)
  const feeList = fees.data || [], feesReady = feeList.filter((f) => f.status === 'done' && !f.fee_paid_at && !f.payment_run_id), feesInRun = feeList.filter((f) => f.payment_run_id && !f.fee_paid_at)
  const again = () => { reload(); fees.reload() }
  const createRun = async (v) => {
    const r = await rpc('payment_run_create', { p_pay_date: v.pay_date })
    const n = r.added + (r.fees || 0), what = [r.added ? `${r.added} invoice${r.added > 1 ? 's' : ''}` : '', r.fees ? `${r.fees} inspection fee${r.fees > 1 ? 's' : ''}` : ''].filter(Boolean).join(' and ')
    toast(n ? `Payment run created with ${what}${r.held ? `. ${r.held} held: the crew’s insurance, license or paperwork has lapsed.` : ''}` : r.held ? `Nothing to pay: ${r.held} held because the crew’s insurance, license or paperwork has lapsed.` : 'Nothing is ready to pay.', n ? undefined : 'bad')
    again(); setTab('runs')
  }
  const run = dlg?.run; const runItems = run ? data.invoices.filter((i) => i.payment_run_id === run.id) : [], runFees = run ? feeList.filter((f) => f.payment_run_id === run.id) : []
  return (
    <div className="stack">
      <PageHead title="Crew pay" sub="Crews are paid through payables: approved work becomes an invoice, the crew confirms it and signs the lien waiver, and it’s paid in a payment run.">
        {canPay && <button className="btn primary" disabled={!ready.length && !feesReady.length} onClick={() => setDlg({ create: true })}>{Icon.plus}Payment run{ready.length + feesReady.length > 0 && ` (${ready.length + feesReady.length} ready)`}</button>}
      </PageHead>
      <div className="grid3">
        <div className="kpi"><div className="k">Waiting for the crew to confirm</div><div className="v">{money2(sum(data.invoices.filter((i) => i.status === 'pending_confirm')))}</div></div>
        <div className="kpi"><div className="k">Confirmed, ready to pay</div><div className="v">{money2(sum(ready) + feeSum(feesReady))}</div>{feesReady.length > 0 && <div className="s">with {money2(feeSum(feesReady))} in inspection fees</div>}</div>
        <div className="kpi"><div className="k">In an open payment run</div><div className="v">{money2(sum(data.invoices.filter((i) => i.status === 'scheduled')) + feeSum(feesInRun))}</div></div>
      </div>
      <Tabs tabs={[['invoices', 'Crew invoices'], ['fees', `Inspection fees${(fees.data || []).some((f) => f.status === 'done' && !f.fee_paid_at) ? ` (${(fees.data || []).filter((f) => f.status === 'done' && !f.fee_paid_at).length})` : ''}`], canPay && ['runs', 'Payment runs'], canPay && ['1099', '1099 totals']].filter(Boolean)} value={tab} onChange={setTab} />
      {tab === 'invoices' && <>
        <div className="row"><select className="input" style={{ width: 240 }} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Status"><option value="open">Not paid yet</option><option value="all">All</option>{Object.entries(CREW_INV_STATUS).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select></div>
        {!rows.length ? <Empty>No crew invoices here. One is created each time a completed work order is approved.</Empty> : (
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Invoice</th><th>Crew</th><th>Work order</th><th>Status</th><th>Lien waiver</th><th className="num">Amount</th></tr></thead>
            <tbody>{rows.map((i) => <tr key={i.id} className="click" onClick={() => setDlg({ invoice: i })}><td><strong>{i.number}</strong>{i.kind === 'holdback' && <span className="muted small"> · holdback</span>}</td><td>{crew[i.crew_id]}</td>
              <td>WO-{i.detail?.work_order} {WO_PHASES[i.detail?.phase]} · {i.detail?.address}</td><td><Status map={CREW_INV_STATUS} value={i.status} /></td><td>{i.waiver_signed_at ? `Signed by ${i.waiver_name}` : '—'}</td><td className="num">{money2(i.amount)}</td></tr>)}</tbody></table></div>
        )}</>}
      {tab === 'runs' && (!data.runs.length ? <Empty>No payment runs yet. A run gathers every confirmed invoice and every signed-off inspection fee from a compliant crew.</Empty> : (
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Run</th><th>Pay date</th><th>Status</th><th>Paid by</th><th className="num">Total</th></tr></thead>
          <tbody>{data.runs.map((r) => <tr key={r.id} className="click" onClick={() => setDlg({ run: r })}><td><strong>Run {r.number}</strong></td><td>{fmtDate(r.pay_date)}</td><td>{r.status === 'paid' ? <Pill color="#16803C">Paid {fmtDate(r.paid_at)}</Pill> : <Pill color="#B45309">Open</Pill>}</td>
            <td>{[r.method, r.reference].filter(Boolean).join(' · ')}</td><td className="num">{money2(r.total)}</td></tr>)}</tbody></table></div>))}
      {tab === 'fees' && (fees.loading && !fees.data ? <Loading /> : !(fees.data || []).length ? <Empty>No inspection fees yet. A pre-work or post-work inspection walked by a crew or individual carries the fee set in Settings.</Empty> : (
        <div className="stack">
          <div className="grid2"><div className="kpi"><div className="k">Signed off, fee not paid</div><div className="v">{money2(feeSum(fees.data.filter((f) => f.status === 'done' && !f.fee_paid_at)))}</div></div>
            <div className="kpi"><div className="k">Scheduled, not walked yet</div><div className="v">{money2(feeSum(fees.data.filter((f) => f.status !== 'done')))}</div></div></div>
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Inspection</th><th>Job</th><th>Walked by</th><th>Status</th><th className="num">Fee</th><th /></tr></thead>
            <tbody>{fees.data.map((f) => <tr key={f.id}><td>{f.kind === 'pre' ? 'Pre-work' : 'Post-work'}{f.work_order && <> · <Link to={`/work-orders/${f.work_order_id}`}>{f.work_order}</Link></>}</td><td><Link to={`/jobs/${f.job_id}`}>{f.job}</Link></td>
              <td>{f.who}{f.crew && <div className="small muted">{f.crew}</div>}</td>
              <td>{f.fee_paid_at ? <Pill color="#16803C">Paid {fmtDate(f.fee_paid_at)}</Pill> : f.payment_run_id ? <Pill color="#1D4ED8">In payment run {f.run}</Pill> : f.status === 'done' ? <Pill color="#B45309">Signed off {fmtDate(f.signed_at)}, to pay</Pill> : <Pill>Scheduled {fmtDate(f.scheduled_for)}</Pill>}</td>
              <td className="num">{money2(f.fee)}</td>
              <td className="num">{canPay && f.status === 'done' && !f.fee_paid_at && !f.payment_run_id && <button className="btn small" onClick={async () => { try { await rpc('work_inspection_fee_paid', { p_id: f.id }); toast('Fee marked paid'); fees.reload() } catch (e) { toast(e.message, 'bad') } }}>Mark paid</button>}</td></tr>)}</tbody></table></div>
          <p className="small muted" style={{ margin: 0 }}>A signed-off fee goes into the next payment run with the crew invoices. One paid another way can be marked paid here instead. Paid fees count in the 1099 totals.</p>
        </div>))}
      {tab === '1099' && <div className="stack">
        <div className="row"><label className="row">Year <select className="input" style={{ width: 110 }} value={year} onChange={(e) => setYear(Number(e.target.value))}>{[0, 1, 2, 3].map((n) => <option key={n}>{new Date().getFullYear() - n}</option>)}</select></label>
          <span className="muted small">Reporting threshold: {money2(s.company.ten99_threshold)} (Settings › Crew pay). Confirm the current threshold and filing rules with your CPA.</span></div>
        {ten99.loading ? <Loading /> : <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Crew</th><th>Legal name</th><th className="num">Invoices paid</th><th className="num">Total paid, with inspection fees</th><th>1099</th></tr></thead>
          <tbody>{(ten99.data || []).map((r) => <tr key={r.crew_id}><td><Link to={`/crews/${r.crew_id}`}>{r.crew_name}</Link></td><td>{r.legal_name}</td><td className="num">{r.invoices}</td><td className="num">{money2(r.total_paid)}</td><td>{r.reportable ? <Pill color="#B45309">At or over threshold</Pill> : <span className="muted">Under threshold</span>}</td></tr>)}</tbody></table></div>}
      </div>}

      {dlg?.create && <FormModal title="New payment run" saveLabel="Create run" onClose={() => setDlg(null)} onSave={createRun} fields={[{ key: 'pay_date', label: 'Pay date', type: 'date', required: true, default: todayISO() }]}>
        <p className="muted small" style={{ margin: 0 }}>{ready.length} confirmed invoice{ready.length === 1 ? '' : 's'} totaling {money2(sum(ready))}{feesReady.length > 0 && ` and ${feesReady.length} inspection fee${feesReady.length === 1 ? '' : 's'} totaling ${money2(feeSum(feesReady))}`}. Invoices and fees from a crew whose insurance, license or paperwork has lapsed are held back until it’s renewed.</p></FormModal>}
      {dlg?.invoice && <Modal title={`Crew invoice ${dlg.invoice.number}`} onClose={() => setDlg(null)}>
        <p style={{ margin: 0 }}><strong>{crew[dlg.invoice.crew_id]}</strong> · <Link to={`/work-orders/${dlg.invoice.work_order_id}`}>WO-{dlg.invoice.detail?.work_order}</Link> · <Status map={CREW_INV_STATUS} value={dlg.invoice.status} /></p>
        <InvoiceDetail i={dlg.invoice} />
        {dlg.invoice.waiver_signed_at && <div className="callout good small">Lien waiver signed by {dlg.invoice.waiver_name} on {fmtDateTime(dlg.invoice.waiver_signed_at)}.<div className="muted" style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{dlg.invoice.waiver_text}</div></div>}
        {dlg.invoice.status === 'pending_confirm' && <p className="muted small">The crew lead confirms this in the crew portal. It can’t be paid until then.</p>}
      </Modal>}
      {run && <Modal wide title={`Payment run ${run.number}, ${fmtDate(run.pay_date)}`} onClose={() => setDlg(null)}
        footer={run.status === 'open' && canPay ? <button className="btn primary" disabled={!runItems.length && !runFees.length} onClick={() => setDlg({ pay: run })}>Mark the run paid</button> : null}>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Paid to</th><th>For</th><th>Work order</th><th className="num">Amount</th><th /></tr></thead>
          <tbody>{runItems.map((i) => <tr key={i.id}><td>{crew[i.crew_id]}</td><td>Invoice {i.number}{i.kind === 'holdback' && ' · holdback'}</td><td>WO-{i.detail?.work_order} · {i.detail?.address}</td><td className="num">{money2(i.amount)}</td>
            <td className="acts">{run.status === 'open' && <button className="btn small ghost" onClick={() => act(toast, () => rpc('payment_run_remove', { p_invoice: i.id }), 'Taken out of the run').then((ok) => ok && again())}>Take out</button>}</td></tr>)}
            {runFees.map((f) => <tr key={f.id}><td>{f.who}{f.crew && <span className="small muted"> · {f.crew}</span>}</td><td>{f.kind === 'pre' ? 'Pre-work' : 'Post-work'} inspection fee</td><td>{f.work_order ? `${f.work_order} · ` : ''}{f.job}</td><td className="num">{money2(f.fee)}</td>
              <td className="acts">{run.status === 'open' && <button className="btn small ghost" onClick={() => act(toast, () => rpc('payment_run_remove_fee', { p_fee: f.id }), 'Taken out of the run').then((ok) => ok && again())}>Take out</button>}</td></tr>)}</tbody>
          <tfoot><tr><td colSpan={3}>Total</td><td className="num">{money2(sum(runItems) + feeSum(runFees))}</td><td /></tr></tfoot></table></div>
        {Object.entries(runItems.reduce((a, i) => ({ ...a, [i.crew_id]: (a[i.crew_id] || 0) + Number(i.amount) }), {})).map(([cid, amt]) => <div key={cid} className="row between small"><span>{crew[cid]}</span><strong>{money2(amt)}</strong></div>)}
      </Modal>}
      {dlg?.pay && <FormModal title={`Mark run ${dlg.pay.number} paid`} saveLabel="Mark paid" onClose={() => setDlg(null)} fields={[{ key: 'method', label: 'How it was paid', placeholder: 'ACH, check…' }, { key: 'reference', label: 'Reference', placeholder: 'Batch or check numbers' }]}
        onSave={async (v) => { await rpc('payment_run_pay', { p_run: dlg.pay.id, p_method: v.method, p_reference: v.reference }); toast('Run paid. Each crew and inspector is notified.'); again() }}>
        <p className="muted small" style={{ margin: 0 }}>This records that the money went out. It doesn’t move money; pay the crews from your bank or accounting system.</p></FormModal>}
    </div>
  )
}
