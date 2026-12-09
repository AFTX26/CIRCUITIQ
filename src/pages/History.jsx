// Change history: who added, changed or removed what, with the before and after of every field. Read-only.
// BackupCard is the owner's download of all the company's data, as a workbook (a sheet per table) or as raw JSON.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { db, q, rpc, useLoad } from '../lib/db'
import { Loading, PageHead } from '../components/forms'
import { Empty, useToast } from '../components/ui'
import { fmtDateTime } from '../lib/format'

const NOUN = { customers: 'customer', contacts: 'contact', jobs: 'job', leads: 'lead', estimates: 'estimate', invoices: 'invoice', bills: 'bill', bill_payments: 'bill payment', vendors: 'vendor', crews: 'crew', crew_rates: 'crew rate', crew_rate_tiers: 'crew pay bracket',
  work_orders: 'work order', change_orders: 'change order', contracts: 'contract', purchase_orders: 'purchase order', service_calls: 'service call', price_items: 'price book item', materials: 'material', assemblies: 'assembly', company_renewals: 'license or policy',
  permits: 'permit', inspections: 'inspection', fin_accounts: 'account', pay_apps: 'pay application', billing_milestones: 'billing milestone', cost_codes: 'cost code', site_records: 'safety record', companies: 'company settings', profiles: 'person', time_entries: 'time entry', backup: 'backup' }
const ROUTE = { customers: '/customers/', jobs: '/jobs/', leads: '/leads/', estimates: '/estimates/', crews: '/crews/', work_orders: '/work-orders/', purchase_orders: '/purchasing/', service_calls: '/service/' }
const VERB = { added: 'added', changed: 'changed', removed: 'removed', export: 'downloaded' }
const words = (k) => { const s = k.replace(/_/g, ' ').replace(/\bpct\b/, 'percent').replace(/\bsqft\b/, 'sq ft').replace(/\bno\b/, 'number'); return s[0].toUpperCase() + s.slice(1) }
const show = (v) => (v === null || v === '' ? 'blank' : v === true ? 'yes' : v === false ? 'no' : /^\d{4}-\d{2}-\d{2}T/.test(v) ? fmtDateTime(v) : String(v))
const PAGE = 100

export function History() {
  const [tbl, setTbl] = useState(''), [who, setWho] = useState(''), [find, setFind] = useState(''), [pages, setPages] = useState(1)
  const { data, loading, error } = useLoad(async () => {
    let query = db('change_log').select('*').order('id', { ascending: false }).limit(PAGE * pages + 1)
    if (tbl) query = query.eq('tbl', tbl)
    if (who) query = query.eq('actor_name', who)
    if (find.trim()) query = query.ilike('label', `%${find.trim().replace(/[%_]/g, '')}%`)
    const [rows, people] = await Promise.all([q(query), q(db('profiles').select('full_name, email').order('full_name'))])
    return { rows, people: people.map((p) => p.full_name || p.email) }
  }, [tbl, who, find, pages])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const rows = data.rows.slice(0, PAGE * pages), more = data.rows.length > PAGE * pages
  return (
    <div className="stack">
      <PageHead title="Change history" sub="Every add, change and removal on customers, jobs, estimates, invoices, bills, crews, work orders, settings and more, with who did it and when. Nothing here can be edited." />
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <select className="input" style={{ width: 210 }} aria-label="Kind of record" value={tbl} onChange={(e) => { setTbl(e.target.value); setPages(1) }}><option value="">Every kind of record</option>{Object.entries(NOUN).sort((a, b) => a[1].localeCompare(b[1])).map(([k, l]) => <option key={k} value={k}>{l[0].toUpperCase() + l.slice(1)}</option>)}</select>
        <select className="input" style={{ width: 210 }} aria-label="Person" value={who} onChange={(e) => { setWho(e.target.value); setPages(1) }}><option value="">Everyone</option>{data.people.map((p) => <option key={p} value={p}>{p}</option>)}<option value="System">System</option></select>
        <input className="input" style={{ width: 240 }} type="search" aria-label="Find by name" placeholder="Find by name or number" value={find} onChange={(e) => { setFind(e.target.value); setPages(1) }} />
      </div>
      {!rows.length ? <Empty title="No changes found">{tbl || who || find ? 'Nothing matches those filters.' : 'Changes are recorded from now on; this fills in as people work.'}</Empty> : (
        <div className="card" style={{ padding: 0 }}><ul className="hist">{rows.map((r) => { const ch = Object.entries(r.changes || {}); return (
          <li key={r.id}>
            <div className="row between" style={{ gap: 10, flexWrap: 'wrap' }}><span><b>{r.actor_name || 'System'}</b> {VERB[r.op]} {r.op === 'export' ? 'a backup of all company data' : <>{NOUN[r.tbl] || r.tbl.replace(/_/g, ' ')} {r.op !== 'removed' && ROUTE[r.tbl] && r.row_id ? <Link to={ROUTE[r.tbl] + r.row_id}>{r.label || 'record'}</Link> : <b>{r.label}</b>}</>}</span><span className="small muted">{fmtDateTime(r.at)}</span></div>
            {ch.length > 0 && <dl className="hist-ch">{ch.map(([k, [a, b]]) => <div key={k}><dt>{words(k.replace(/_id$/, ''))}</dt><dd>{/_id$/.test(k) ? (b === null ? 'cleared' : a === null ? 'set' : 'changed') : <><s>{show(a)}</s> → <span>{show(b)}</span></>}</dd></div>)}</dl>}
          </li>) })}</ul></div>)}
      {more && <div><button className="btn" onClick={() => setPages(pages + 1)}>Show older</button></div>}
    </div>
  )
}

const cell = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v).slice(0, 32000) : typeof v === 'string' ? v.slice(0, 32000) : v)
function save(bytes, type, name) { const url = URL.createObjectURL(new Blob([bytes], { type })); const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000) }
export async function fetchBackup(onStep = () => {}) {
  const list = await rpc('backup_list'); const out = {}
  for (const [i, t] of list.entries()) { onStep(`${i + 1} of ${list.length}: ${t.table.replace(/_/g, ' ')}`); let rows = []
    for (let off = 0; off < t.rows || off === 0; off += 5000) { const part = await rpc('backup_table', { p_table: t.table, p_offset: off }); rows = rows.concat(part); if (part.length < 5000) break }
    out[t.table] = rows }
  return out
}
export async function backupWorkbook(data) {
  const mod = await import('exceljs'); const ExcelJS = mod.default || mod; const wb = new ExcelJS.Workbook(); wb.creator = 'CircuitIQ'; wb.created = new Date()
  const idx = wb.addWorksheet('Contents'); idx.columns = [{ header: 'Table', key: 't', width: 32 }, { header: 'Rows', key: 'n', width: 10 }]; idx.getRow(1).font = { bold: true }
  for (const [name, rows] of Object.entries(data)) { idx.addRow({ t: name, n: rows.length }); if (!rows.length) continue
    const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))]; const ws = wb.addWorksheet(name.slice(0, 31)); ws.columns = keys.map((k) => ({ header: k, key: k, width: Math.min(40, Math.max(12, k.length + 2)) })); ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }]
    for (const r of rows) ws.addRow(Object.fromEntries(keys.map((k) => [k, cell(r[k])]))) }
  return wb.xlsx.writeBuffer()
}

export function BackupCard() {
  const toast = useToast(); const [busy, setBusy] = useState('')
  const go = async (kind) => {
    setBusy('Starting…')
    try { const data = await fetchBackup(setBusy), day = new Date().toLocaleDateString('en-CA'), n = Object.values(data).reduce((t, r) => t + r.length, 0)
      if (kind === 'xlsx') { setBusy('Building the workbook…'); save(await backupWorkbook(data), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `CircuitIQ backup ${day}.xlsx`) }
      else save(JSON.stringify({ made: new Date().toISOString(), tables: data }), 'application/json', `CircuitIQ backup ${day}.json`)
      toast(`Backup downloaded: ${n.toLocaleString()} records in ${Object.keys(data).length} tables`) } catch (e) { toast(e.message || String(e), 'bad') }
    setBusy('')
  }
  return (
    <div className="stack" style={{ maxWidth: 720 }}>
      <div className="card stack">
        <h2 style={{ margin: 0 }}>Download a backup</h2>
        <p className="muted" style={{ margin: 0 }}>A copy of everything this company has entered: customers, jobs, estimates, work orders, crew pay, invoices, bills, the books and the rest, one table at a time. Keep it somewhere safe; it holds your customers’ details and your numbers.</p>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}><button className="btn primary" disabled={!!busy} onClick={() => go('xlsx')}>Download as a workbook (.xlsx)</button><button className="btn" disabled={!!busy} onClick={() => go('json')}>Download raw data (.json)</button>{busy && <span className="small muted" role="status">{busy}</span>}</div>
        <p className="small muted" style={{ margin: 0 }}>Not in the file: uploaded files (plans, photos, receipts, insurance certificates), working link keys, and queued emails and texts. Each download is noted in the change history.</p>
      </div>
      <div className="card stack">
        <h2 style={{ margin: 0 }}>Change history</h2>
        <p className="muted" style={{ margin: 0 }}>Who added, changed or removed what, and when, with the before and after of each field.</p>
        <div><Link className="btn" to="/history">Open the change history</Link></div>
      </div>
    </div>
  )
}
