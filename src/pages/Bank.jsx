// Bank and card statements (migration 0030). A statement downloaded from the bank is read here, its lines are saved
// once, and each is matched to what the books hold or put to an account. What matched by itself says so; anything
// less certain waits for a person.
import { useRef, useState } from 'react'
import { rpc, useLoad, act } from '../lib/db'
import { Filters, Loading } from '../components/forms'
import { Empty, Field, Icon, Modal, Pill, useToast } from '../components/ui'
import { fmtDate, money2 } from '../lib/format'
import { parseCsv, parseStatement } from '../lib/bankParse'

const TYPES = { cogs: 'Job cost', expense: 'Overhead expense', income: 'Income', equity: 'Owner’s equity and draws', liability: 'Loans and other liabilities', asset: 'Other assets', bank: 'Transfer to or from a bank account', credit_card: 'Card payment or transfer' }
const KIND = { bill_part: 'Part payment on a bill', bill: 'Bill', invoice: 'Customer invoice', run: 'Crew payment run', crew_invoice: 'Crew invoice', fee: 'Inspection fee' }
const COLS = [['date', 'Date'], ['description', 'Description'], ['amount', 'Amount (one signed column)'], ['debit', 'Money out column'], ['credit', 'Money in column'], ['check_no', 'Check number']]

export function Bank() {
  const toast = useToast(); const [acct, setAcct] = useState(null); const [tick, setTick] = useState(0)
  const { data, loading, error } = useLoad(() => rpc('bank_get', { p_account: acct }), [acct, tick])
  const [show, setShow] = useState('review'), [text, setText] = useState(''), [imp, setImp] = useState(null), [cat, setCat] = useState(null), [busy, setBusy] = useState(false)
  const fileIn = useRef(null); const [rec, setRec] = useState(false); const [split, setSplit] = useState(null)
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const reload = () => setTick((t) => t + 1), can = data.can_write, account = data.accounts.find((a) => a.id === data.account_id)
  const run = async (fn, msg) => { setBusy(true); const ok = await act(toast, fn, msg); setBusy(false); if (ok) reload(); return ok }
  const pick = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return
    try { const text0 = await f.text(); const p = parseStatement(f.name, text0); setImp({ name: f.name, text: text0, ...p, flip: p.format === 'csv' && account?.type === 'credit_card' && p.rows.filter((r) => r.amount > 0).length > p.rows.length / 2 }) } catch (err) { toast(err.message, 'bad') }
  }
  const rows = data.txns.filter((t) => (show === 'all' || t.status === show) && (!text.trim() || `${t.description} ${t.check_no} ${t.match_label}`.toLowerCase().includes(text.trim().toLowerCase())))
  const review = data.txns.filter((t) => t.status === 'review')
  if (!data.accounts.length) return <Empty title="No bank account yet">Add your bank accounts and cards under Chart of accounts (type Bank account or Credit card), then import their statements here.</Empty>
  return (
    <>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <select className="input" style={{ width: 280 }} aria-label="Account" value={data.account_id || ''} onChange={(e) => setAcct(e.target.value)}>{data.accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}{a.review ? ` (${a.review} to review)` : ''}</option>)}</select>
        {can && <><input ref={fileIn} type="file" accept=".csv,.ofx,.qfx,.qbo,.txt,text/csv" hidden onChange={pick} /><button className="btn primary" onClick={() => fileIn.current.click()}>{Icon.plus}Import a statement</button></>}
        {data.txns.length > 0 && <button className="btn" onClick={() => setRec(true)}>Reconcile to a statement</button>}
        <span className="small muted">{account?.last ? `Statement lines through ${fmtDate(account.last)}` : 'Nothing imported for this account yet'}</span>
      </div>
      {!data.txns.length ? <Empty title="Import this account’s statement">Download the statement or recent activity from the bank’s website as OFX, QFX (often called Quicken or Web Connect) or CSV, and import it here. Lines you have imported before are skipped, so overlapping date ranges are fine.</Empty> : <>
        <div className="grid4">
          <div className={`kpi ${review.length ? 'alert' : ''}`}><div className="k">To review</div><div className="v">{review.length}</div><div className="s">{review.length ? `${money2(review.filter((t) => t.amount < 0).reduce((n, t) => n - Number(t.amount), 0))} out · ${money2(review.filter((t) => t.amount > 0).reduce((n, t) => n + Number(t.amount), 0))} in` : 'every line is accounted for'}</div></div>
          <div className="kpi"><div className="k">Matched</div><div className="v">{data.txns.filter((t) => t.status === 'matched').length}</div><div className="s">{data.txns.filter((t) => t.auto).length} by themselves</div></div>
          <div className="kpi"><div className="k">Set aside</div><div className="v">{data.txns.filter((t) => t.status === 'ignored').length}</div></div>
          <div className={`kpi ${data.not_at_bank.length ? 'alert' : ''}`}><div className="k">Paid in the books, not at the bank</div><div className="v">{data.not_at_bank.length}</div><div className="s">{data.not_at_bank.length ? money2(data.not_at_bank.reduce((n, b) => n + Number(b.total), 0)) : ''}</div></div>
        </div>
        <Filters search={text} onSearch={setText} placeholder="Search the statement lines" count={`${rows.length} shown`}>
          <select className="input" aria-label="Show" value={show} onChange={(e) => setShow(e.target.value)}><option value="review">To review</option><option value="matched">Matched</option><option value="ignored">Set aside</option><option value="all">All</option></select>
        </Filters>
        {!rows.length ? <Empty title={show === 'review' ? 'Nothing left to review' : 'Nothing matches'}>{show === 'review' ? 'Every line on this account’s statements is matched or set aside.' : 'Change the search or what is shown.'}</Empty> : (
          <div className="tbl-wrap"><table className="tbl banklines">
            <thead><tr><th>Date</th><th>Statement line</th><th className="num">Out</th><th className="num">In</th><th>In the books</th></tr></thead>
            <tbody>{rows.map((t) => (
              <tr key={t.id}>
                <td>{fmtDate(t.txn_date)}</td><td>{t.description}{t.check_no && <span className="small muted"> · check {t.check_no}</span>}</td>
                <td className="num">{t.amount < 0 ? money2(-t.amount) : ''}</td><td className="num">{t.amount > 0 ? money2(t.amount) : ''}</td>
                <td>{t.status === 'matched' ? <div className="row between" style={{ gap: 8 }}><span><Pill color="#16803C">{t.auto ? 'Matched by itself' : 'Matched'}</Pill> {t.match_label}{t.note && <span className="small muted"> · {t.note}</span>}</span>{can && <button className="link-btn" disabled={busy} onClick={() => run(() => rpc('bank_unmatch', { p_txn: t.id }), 'Match taken back')}>Undo</button>}</div>
                  : t.status === 'ignored' ? <div className="row between"><Pill>Set aside</Pill>{can && <button className="link-btn" disabled={busy} onClick={() => run(() => rpc('bank_unmatch', { p_txn: t.id }))}>Bring back</button>}</div>
                  : <div className="stack gap-s">
                    {t.candidates.map((c) => <div key={c.kind + c.id} className="row between" style={{ gap: 8 }}><span className="small">{c.label} <span className="muted">· {c.paid ? 'paid' : c.kind === 'bill' || c.kind === 'invoice' ? 'not paid yet; matching marks it paid' : 'not paid yet'} {fmtDate(c.date)}</span></span>
                      {can && <button className="btn small good" disabled={busy} onClick={() => run(() => rpc('bank_match', { p_txn: t.id, p_kind: c.kind, p_id: c.id }), `Matched to ${KIND[c.kind].toLowerCase()}`)}>Match</button>}</div>)}
                    {!t.candidates.length && <span className="small muted">Nothing in the books for this amount.</span>}
                    {can && <div className="row" style={{ gap: 6 }}><button className="btn small" disabled={busy} onClick={() => setCat(t)}>{t.amount < 0 ? 'Enter what it was for' : 'Say what it was'}</button><button className="btn small" disabled={busy} onClick={() => setSplit(t)}>{t.amount < 0 ? 'Several bills' : 'Several invoices, or part of one'}</button><button className="btn small ghost" disabled={busy} onClick={() => run(() => rpc('bank_unmatch', { p_txn: t.id, p_ignore: true }))}>Set aside</button></div>}
                  </div>}</td>
              </tr>))}</tbody>
          </table></div>)}
        {data.not_at_bank.length > 0 && <div className="card stack gap-s"><h2>Paid in the books, not seen at the bank</h2>
          <p className="small muted" style={{ margin: 0 }}>These bills are marked paid from this account on or before the last statement line, but no statement line is matched to them. A check may not have cleared yet, or the payment was recorded against the wrong account or date.</p>
          <ul className="rows">{data.not_at_bank.map((b) => <li key={b.id}><span style={{ display: 'grid', gap: 1, padding: '6px 0' }}><b>{b.label}</b><span className="small muted">{money2(b.total)} · paid {fmtDate(b.paid_on)}{b.reference ? ` · ${b.reference}` : ''}</span></span></li>)}</ul></div>}
      </>}
      {imp && <ImportModal imp={imp} setImp={setImp} account={account} onClose={() => setImp(null)} onDone={(r) => { setImp(null); setShow('review'); toast(`${r.added} new line${r.added === 1 ? '' : 's'}${r.skipped ? `, ${r.skipped} already imported` : ''}. ${r.matched} matched by ${r.matched === 1 ? 'itself' : 'themselves'}.`); reload() }} />}
      {rec && <ReconcileModal account={account} can={can} onClose={() => setRec(false)} />}
      {split && <SplitModal t={split} onClose={() => setSplit(null)} onDone={() => { setSplit(null); reload() }} />}
      {cat && <CategorizeModal t={cat} data={data} onClose={() => setCat(null)} onDone={() => { setCat(null); reload() }} />}
    </>
  )
}

function ImportModal({ imp, setImp, account, onClose, onDone }) {
  const toast = useToast(); const [busy, setBusy] = useState(false)
  const reparse = (map, flip) => { const p = parseCsv(imp.text, map, flip); setImp({ ...imp, rows: p.rows, map: p.map || map, flip }) }
  const setCol = (k, v) => reparse({ ...(imp.map || { head: 0, headers: imp.headers, cols: { date: -1, description: -1, amount: -1, debit: -1, credit: -1, check_no: -1 } }), cols: { ...(imp.map?.cols || {}), [k]: Number(v) } }, imp.flip)
  const dates = imp.rows.map((r) => r.date).sort(), out = imp.rows.filter((r) => r.amount < 0), inn = imp.rows.filter((r) => r.amount > 0)
  const go = async () => { setBusy(true); try { onDone(await rpc('bank_import', { p_account: account.id, p_file: imp.name, p_format: imp.format, p_rows: imp.rows })) } catch (e) { toast(e.message, 'bad') } setBusy(false) }
  return (
    <Modal wide title={`Import into ${account.name}`} onClose={onClose} footer={<button className="btn primary" disabled={busy || !imp.rows.length} onClick={go}>{busy ? 'Importing…' : `Import ${imp.rows.length} line${imp.rows.length === 1 ? '' : 's'}`}</button>}>
      <p className="small muted" style={{ margin: 0 }}>{imp.name} · {imp.format === 'ofx' ? 'OFX / QFX' : 'CSV'}{imp.rows.length ? ` · ${fmtDate(dates[0])} to ${fmtDate(dates[dates.length - 1])} · ${money2(out.reduce((n, r) => n - r.amount, 0))} out in ${out.length}, ${money2(inn.reduce((n, r) => n + r.amount, 0))} in in ${inn.length}` : ''}</p>
      {!imp.rows.length && <div className="callout warn">{imp.format === 'csv' ? 'The columns couldn’t be worked out from this file. Say which column is which below.' : 'No transactions were found in this file.'}</div>}
      {imp.format === 'csv' && <>
        <div className="form">{COLS.map(([k, label]) => <Field key={k} label={label}><select className="input" value={imp.map?.cols?.[k] ?? -1} onChange={(e) => setCol(k, e.target.value)}><option value={-1}>None</option>{(imp.map?.headers || imp.headers || []).map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}</select></Field>)}</div>
        <label className="check"><input type="checkbox" checked={imp.flip} onChange={(e) => reparse(imp.map, e.target.checked)} />This file shows money out as a positive number (most card downloads do)</label>
      </>}
      {imp.rows.length > 0 && <div className="tbl-wrap" style={{ maxHeight: 260, overflow: 'auto' }}><table className="tbl compact"><thead><tr><th>Date</th><th>Line</th><th>Check</th><th className="num">Out</th><th className="num">In</th></tr></thead>
        <tbody>{imp.rows.slice(0, 40).map((r, i) => <tr key={i}><td>{fmtDate(r.date)}</td><td>{r.description}</td><td>{r.check_no}</td><td className="num">{r.amount < 0 ? money2(-r.amount) : ''}</td><td className="num">{r.amount > 0 ? money2(r.amount) : ''}</td></tr>)}</tbody></table></div>}
      {imp.rows.length > 40 && <p className="small muted" style={{ margin: 0 }}>Showing the first 40 of {imp.rows.length}.</p>}
      <p className="small muted" style={{ margin: 0 }}>Check that purchases and checks are under Out and deposits under In before importing. Lines already imported for this account are skipped.</p>
    </Modal>
  )
}

function CategorizeModal({ t, data, onClose, onDone }) {
  const toast = useToast(); const out = t.amount < 0
  const guess = out ? data.vendors.find((v) => t.description.toLowerCase().includes(v.name.toLowerCase().split(' ')[0])) : null
  const [f, setF] = useState({ account_id: guess?.default_account_id || '', vendor_id: guess?.id || '', vendor_name: '', job_id: '', phase: 'other', note: '' }); const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF((o) => ({ ...o, [k]: e.target.value }))
  const a = data.categories.find((x) => x.id === f.account_id), cost = out && a && ['cogs', 'expense'].includes(a.type)
  const order = out ? ['cogs', 'expense', 'equity', 'liability', 'asset', 'bank', 'credit_card'] : ['income', 'equity', 'liability', 'bank', 'credit_card', 'asset', 'expense', 'cogs']
  const ok = f.account_id && (!cost || f.vendor_id || f.vendor_name.trim())
  const save = async () => { setBusy(true); if (await act(toast, () => rpc('bank_categorize', { p_txn: t.id, p: f }), cost ? 'Entered as a receipt' : 'Put to the account')) onDone(); setBusy(false) }
  return (
    <Modal title={out ? 'What was this for?' : 'What was this deposit?'} onClose={onClose} footer={<button className="btn primary" disabled={busy || !ok} onClick={save}>Save</button>}>
      <p style={{ margin: 0 }}><strong>{money2(Math.abs(t.amount))} {out ? 'out' : 'in'}</strong> on {fmtDate(t.txn_date)} · {t.description}</p>
      <Field label="Account"><select className="input" value={f.account_id} onChange={set('account_id')}><option value="">Choose…</option>
        {order.map((ty) => { const list = data.categories.filter((x) => x.type === ty && x.id !== t.account_id); return list.length ? <optgroup key={ty} label={TYPES[ty]}>{list.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}</optgroup> : null })}</select></Field>
      {cost && <div className="form">
        <Field label="Paid to"><select className="input" value={f.vendor_id} onChange={set('vendor_id')}><option value="">A new vendor…</option>{data.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
        {!f.vendor_id && <Field label="New vendor’s name"><input className="input" value={f.vendor_name} onChange={set('vendor_name')} placeholder="QuikTrip" /></Field>}
        <Field label="Job" hint="blank = overhead"><select className="input" value={f.job_id} onChange={set('job_id')}><option value="">No job</option>{data.jobs.map((j) => <option key={j.id} value={j.id}>J-{j.number} {j.name}</option>)}</select></Field>
        {f.job_id && <Field label="Phase"><select className="input" value={f.phase} onChange={set('phase')}><option value="other">No phase</option><option value="rough">Rough-in</option><option value="trim">Trim</option><option value="service">Service</option></select></Field>}
      </div>}
      <Field label="Note" hint="optional"><input className="input" value={f.note} onChange={set('note')} /></Field>
      <p className="small muted" style={{ margin: 0 }}>{cost ? 'This is saved as a receipt paid from this account on the statement’s date, so it shows with the bills and, with a job chosen, in that job’s costs.' : out ? 'Use this for money that left without being a cost: an owner draw, a loan payment, a transfer to another account or a card payment.' : 'Use this for money that came in without being a customer’s invoice: interest, a refund, money the owner put in, or a transfer.'}</p>
    </Modal>
  )
}

// Reconciling: the opening balance plus every statement line through the statement's last day has to equal the ending
// balance the bank printed, with no line through that day still waiting for review.
function ReconcileModal({ account, can, onClose }) {
  const toast = useToast(); const [tick, setTick] = useState(0)
  const { data, loading, error } = useLoad(() => rpc('bank_recon_get', { p_account: account.id }), [tick])
  const [o, setO] = useState({ date: '', balance: '' }), [f, setF] = useState({ date: '', balance: '' }), [res, setRes] = useState(null), [busy, setBusy] = useState(false)
  const card = account.type === 'credit_card', word = card ? 'balance owed' : 'balance'
  const setOpening = async () => { setBusy(true); if (await act(toast, () => rpc('bank_opening_set', { p_account: account.id, p_date: o.date, p_balance: Number(o.balance) }), 'Opening balance set')) setTick((t) => t + 1); setBusy(false) }
  const go = async () => { setBusy(true); try { const r = await rpc('bank_reconcile', { p_account: account.id, p_date: f.date, p_balance: Number(f.balance) }); setRes(r); if (r.ok) { toast('Reconciled'); setTick((t) => t + 1) } } catch (e) { toast(e.message, 'bad') } setBusy(false) }
  return (
    <Modal title={`Reconcile ${account.code} ${account.name}`} onClose={onClose} wide footer={<button className="btn" onClick={onClose}>Close</button>}>
      {loading && !data ? <Loading /> : error ? <Loading error={error} /> : (
        <div className="stack">
          {!data.opening_date ? (can ? <div className="stack gap-s">
            <p style={{ margin: 0 }}>Start with the {word} on the day before the first line you imported: the ending balance of the statement before it. This is set once.</p>
            <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <Field label="As of the end of"><input className="input" type="date" value={o.date} onChange={(e) => setO({ ...o, date: e.target.value })} /></Field>
              <Field label={card ? 'Balance owed that day' : 'Balance that day'}><input className="input" inputMode="decimal" value={o.balance} onChange={(e) => setO({ ...o, balance: e.target.value })} placeholder="0.00" /></Field>
              <button className="btn primary" disabled={busy || !o.date || o.balance === '' || isNaN(Number(o.balance))} onClick={setOpening}>Set the opening balance</button>
            </div></div> : <p className="muted" style={{ margin: 0 }}>The opening balance hasn’t been set for this account yet.</p>) : <>
            <div className="grid4">
              <div className="kpi"><div className="k">Opening {word}</div><div className="v">{money2(data.opening_balance)}</div><div className="s">end of {fmtDate(data.opening_date)}</div></div>
              <div className="kpi"><div className="k">{card ? 'Owed by the books' : 'Balance by the books'}</div><div className="v">{money2(data.balance)}</div><div className="s">{data.through ? `through ${fmtDate(data.through)}` : ''}</div></div>
              <div className="kpi"><div className="k">Last reconciled</div><div className="v">{data.history[0] ? fmtDate(data.history[0].date) : '—'}</div><div className="s">{data.history[0] ? money2(data.history[0].balance) : 'not yet'}</div></div>
            </div>
            {can && <div className="stack gap-s">
              <p style={{ margin: 0 }}>Enter the ending date and ending {word} printed on the bank’s statement.</p>
              <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <Field label="Statement ends"><input className="input" type="date" value={f.date} onChange={(e) => { setF({ ...f, date: e.target.value }); setRes(null) }} /></Field>
                <Field label={card ? 'Ending balance owed' : 'Ending balance'}><input className="input" inputMode="decimal" value={f.balance} onChange={(e) => { setF({ ...f, balance: e.target.value }); setRes(null) }} placeholder="0.00" /></Field>
                <button className="btn primary" disabled={busy || !f.date || f.balance === '' || isNaN(Number(f.balance))} onClick={go}>Reconcile</button>
              </div>
              {res && (res.ok ? <div className="callout good">Reconciled. The {res.lines} statement line{res.lines === 1 ? '' : 's'} through {fmtDate(f.date)} add up to the statement’s ending {word}.</div>
                : Number(res.difference) !== 0 ? <div className="callout warn">Off by {money2(Math.abs(res.difference))}. The lines imported through {fmtDate(f.date)} come to {money2(res.computed)}, and the statement says {money2(Number(f.balance))}. A line is missing from the import, the opening balance is off, or the date is not the statement’s last day.{res.review > 0 ? ` ${res.review} line${res.review === 1 ? ' is' : 's are'} also waiting for review.` : ''}</div>
                  : <div className="callout warn">The balance agrees, but {res.review} line{res.review === 1 ? ' is' : 's are'} through {fmtDate(f.date)} still waiting for review. Match or set {res.review === 1 ? 'it' : 'them'} aside, then reconcile.</div>)}
            </div>}
            {data.history.length > 0 && <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>Statement ending</th><th className="num">Ending {word}</th><th className="num">Lines</th><th>Reconciled by</th></tr></thead>
              <tbody>{data.history.map((h) => <tr key={h.date}><td>{fmtDate(h.date)}</td><td className="num">{money2(h.balance)}</td><td className="num">{h.lines}</td><td>{h.by} · {fmtDate(h.at.slice(0, 10))}</td></tr>)}</tbody>
            </table></div>}
          </>}
        </div>)}
    </Modal>
  )
}

// One statement line for several bills or invoices, or for part of an invoice. What is ticked has to add up to the line.
function SplitModal({ t, onClose, onDone }) {
  const toast = useToast(); const out = t.amount < 0, line = Math.abs(Number(t.amount))
  const { data, loading, error } = useLoad(() => rpc('bank_open_docs', { p_txn: t.id }), [t.id])
  const [pick, setPick] = useState({}), [busy, setBusy] = useState(false), [text, setText] = useState('')
  const cents = (n) => Math.round(Number(n || 0) * 100)
  const chosen = (data || []).filter((d) => pick[d.id] !== undefined), sum = chosen.reduce((n, d) => n + cents(pick[d.id]), 0), left = cents(line) - sum
  const toggle = (d) => setPick((p) => { const n = { ...p }; if (n[d.id] !== undefined) delete n[d.id]; else n[d.id] = String(d.part_ok ? Math.min(Number(d.open), Math.max(left, 0) / 100 || Number(d.open)) : d.open); return n })
  const bad = chosen.some((d) => !(cents(pick[d.id]) > 0) || cents(pick[d.id]) > cents(d.open))
  const save = async () => { setBusy(true); if (await act(toast, () => rpc('bank_match_many', { p_txn: t.id, p_items: chosen.map((d) => ({ kind: d.kind, id: d.id, amount: Number(pick[d.id]) })) }), 'Matched')) onDone(); setBusy(false) }
  const rows = (data || []).filter((d) => !text.trim() || d.label.toLowerCase().includes(text.trim().toLowerCase()) || pick[d.id] !== undefined)
  return (
    <Modal wide title={out ? 'Which bills did this pay?' : 'Which invoices was this for?'} onClose={onClose} footer={<button className="btn primary" disabled={busy || !chosen.length || left !== 0 || bad} onClick={save}>Match</button>}>
      <p style={{ margin: 0 }}><strong>{money2(line)} {out ? 'out' : 'in'}</strong> on {fmtDate(t.txn_date)} · {t.description}{t.check_no && ` · check ${t.check_no}`}</p>
      {loading && !data ? <Loading /> : error ? <Loading error={error} /> : !data.length ? <p className="muted">{out ? 'There are no bills this could have paid. Add the bills first, or enter what the line was for.' : 'No invoice has anything left to collect.'}</p> : <>
        {data.length > 8 && <input className="input" placeholder={out ? 'Search by vendor or bill number' : 'Search by invoice, customer or job'} value={text} onChange={(e) => setText(e.target.value)} />}
        <div className="tbl-wrap"><table className="tbl">
          <thead><tr><th />{out ? <th>Bill</th> : <th>Invoice</th>}<th>Dated</th><th className="num">{out ? 'Amount' : 'Left to collect'}</th><th className="num">From this line</th></tr></thead>
          <tbody>{rows.map((d) => { const on = pick[d.id] !== undefined; return (
            <tr key={d.id}><td><input type="checkbox" aria-label={d.label} checked={on} onChange={() => toggle(d)} /></td><td>{d.label}{d.paid && <span className="small muted"> · marked paid, not seen at the bank yet</span>}</td><td>{fmtDate(d.date)}</td><td className="num">{money2(d.open)}</td>
              <td className="num">{on && (d.part_ok ? <input className="input" style={{ width: 120, textAlign: 'right' }} inputMode="decimal" aria-label={`Amount for ${d.label}`} value={pick[d.id]} onChange={(e) => setPick((p) => ({ ...p, [d.id]: e.target.value }))} /> : money2(d.open))}</td></tr>) })}</tbody>
        </table></div>
        <div className={`callout ${left === 0 && chosen.length && !bad ? 'good' : 'warn'}`}>{!chosen.length ? `Tick what this ${out ? 'payment' : 'deposit'} covered. The amounts have to add up to ${money2(line)}.` : bad ? 'An amount is more than is left on that invoice, or is not a number.' : left === 0 ? `${chosen.length} ${out ? 'bill' : 'invoice'}${chosen.length === 1 ? '' : 's'}, adding up to the line exactly.` : left > 0 ? `${money2(left / 100)} of the line is still unaccounted for.` : `${money2(-left / 100)} more than the line.`}</div>
        <p className="small muted" style={{ margin: 0 }}>{out ? 'Bills are paid whole. Each one still open is marked paid on this line’s date from this account.' : 'An invoice paid in part stays open for the rest, which can be matched to a later deposit.'}</p>
      </>}
    </Modal>
  )
}
