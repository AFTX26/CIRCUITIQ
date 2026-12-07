// Form and list building blocks shared by every screen: a field-driven form dialog, and a table with add / edit /
// delete for simple records (customers, cost codes, permits...).
import { useState } from 'react'
import { Modal, CancelButton, Field, Icon, Empty, askConfirm, useToast, Pill } from './ui'
import { db, q, useLoad, act } from '../lib/db'
import { parseNum } from '../lib/money'
import { money2, fmtDate } from '../lib/format'

const opts = (o) => (Array.isArray(o) ? o : Object.entries(o || {}).map(([v, l]) => [v, Array.isArray(l) ? l[0] : l]))
const toText = (f, v) => (v == null ? '' : f.type === 'checkbox' ? Boolean(v) : String(v))

// fields: [{ key, label, type: text|textarea|number|money|date|select|checkbox|email|tel, options, required, hint, span2, placeholder, min }]
export function useForm(fields, initial) {
  const [v, setV] = useState(() => Object.fromEntries(fields.map((f) => [f.key, toText(f, initial?.[f.key] ?? f.default)])))
  const set = (k, val) => setV((x) => ({ ...x, [k]: val }))
  // Returns { values } with numbers and dates converted, or { error }.
  const read = () => {
    const out = {}
    for (const f of fields) {
      const raw = v[f.key]
      if (f.type === 'checkbox') { out[f.key] = Boolean(raw); continue }
      const s = String(raw ?? '').trim()
      if (f.required && s === '') return { error: `${f.label} is required.` }
      if (f.type === 'number' || f.type === 'money') {
        if (s === '') { out[f.key] = f.nullable ? null : 0; continue }
        const n = parseNum(s)
        if (!Number.isFinite(n)) return { error: `${f.label} must be a number.` }
        if (f.min != null && n < f.min) return { error: `${f.label} can’t be less than ${f.min}.` }
        out[f.key] = n
      } else if (f.type === 'date' || f.type === 'datetime' || f.type === 'select') out[f.key] = s === '' ? null : s
      else out[f.key] = s
    }
    return { values: out }
  }
  return { v, set, read }
}

export function FormFields({ fields, form }) {
  return (
    <div className="form">
      {fields.map((f) => {
        const val = form.v[f.key]
        const on = (e) => form.set(f.key, f.type === 'checkbox' ? e.target.checked : e.target.value)
        if (f.type === 'checkbox') return <label key={f.key} className={`check ${f.span2 ? 'span2' : ''}`}><input type="checkbox" checked={Boolean(val)} onChange={on} />{f.label}</label>
        return (
          <Field key={f.key} label={f.label} hint={f.hint} span2={f.span2 || f.type === 'textarea'}>
            {f.type === 'textarea' ? <textarea className="input" rows={f.rows || 3} value={val} onChange={on} placeholder={f.placeholder} />
              : f.type === 'select' ? <select className="input" value={val} onChange={on}>{!f.required && <option value="">{f.none || '—'}</option>}{f.required && val === '' && <option value="">Choose…</option>}{opts(f.options).map(([o, l]) => <option key={o} value={o}>{l}</option>)}</select>
              : <input className={`input ${f.type === 'number' || f.type === 'money' ? 'num' : ''}`} type={f.type === 'date' ? 'date' : f.type === 'datetime' ? 'datetime-local' : f.type === 'tel' ? 'tel' : 'text'}
                  inputMode={f.type === 'number' || f.type === 'money' ? 'decimal' : undefined} value={val} onChange={on} placeholder={f.placeholder} />}
          </Field>
        )
      })}
    </div>
  )
}

export function FormModal({ title, fields, initial, onSave, onClose, saveLabel = 'Save', wide, children, danger }) {
  const form = useForm(fields, initial)
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const r = form.read()
    if (r.error) { toast(r.error, 'bad'); return }
    setBusy(true)
    try { await onSave(r.values); onClose() } catch (e) { toast(e.message || String(e), 'bad') } finally { setBusy(false) }
  }
  return (
    <Modal title={title} onClose={onClose} wide={wide} footer={<><CancelButton /><button className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy} onClick={save}>{saveLabel}</button></>}>
      {children}
      <FormFields fields={fields} form={form} />
    </Modal>
  )
}

export const cell = {
  money: (k) => (r) => money2(r[k]),
  date: (k) => (r) => fmtDate(r[k]),
  pill: (k, map) => (r) => { const m = map[r[k]]; return m ? <Pill color={Array.isArray(m) ? m[1] : undefined}>{Array.isArray(m) ? m[0] : m}</Pill> : r[k] },
  yes: (k) => (r) => (r[k] ? 'Yes' : 'No'),
}

// A list of records from one table with add, edit and delete.
// columns: [{ key, label, render, num }]   fields: form fields   base: values added to every new row
export function Crud({ table, select = '*', where, order = 'created_at', asc = false, columns, fields, base, canWrite = true, canDelete = canWrite, title, addLabel = 'Add', noun = 'record',
  empty, onRowClick, rowActions, reloadKey, onChange, beforeSave, compact }) {
  const toast = useToast()
  const [edit, setEdit] = useState(null)
  const { data, loading, error, reload } = useLoad(async () => {
    let b = db(table).select(select)
    if (where) b = where(b)
    return q(b.order(order, { ascending: asc }))
  }, [table, reloadKey])
  const done = () => { reload(); onChange?.() }
  const save = async (values) => {
    const row = beforeSave ? beforeSave(values, edit) : values
    if (edit?.id) await q(db(table).update(row).eq('id', edit.id))
    else await q(db(table).insert({ ...(typeof base === 'function' ? base() : base), ...row }))
    done()
  }
  const del = async (r) => {
    if (!(await askConfirm({ title: `Delete this ${noun}?`, message: 'This can’t be undone.', confirmLabel: 'Delete', danger: true }))) return
    if (await act(toast, () => q(db(table).delete().eq('id', r.id)), 'Deleted')) done()
  }
  return (
    <div className={compact ? '' : 'stack'}>
      {(title || canWrite) && (
        <div className="row between" style={{ marginBottom: compact ? 8 : 0 }}>
          {title ? <h2>{title}</h2> : <span />}
          {canWrite && fields && <button className="btn small" onClick={() => setEdit({})}>{Icon.plus}{addLabel}</button>}
        </div>
      )}
      {error && <div className="callout bad">{error}</div>}
      {loading ? <p className="muted">Loading…</p> : !data?.length ? <Empty>{empty || `No ${noun}s yet.`}</Empty> : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr>{columns.map((c) => <th key={c.label} className={c.num ? 'num' : ''}>{c.label}</th>)}{(canWrite || rowActions) && <th />}</tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id} className={onRowClick ? 'click' : ''} onClick={onRowClick ? (e) => { if (!e.target.closest('button, a')) onRowClick(r) } : undefined}>
                  {columns.map((c) => <td key={c.label} className={c.num ? 'num' : ''}>{c.render ? c.render(r) : r[c.key]}</td>)}
                  {(canWrite || rowActions) && (
                    <td className="acts">
                      {rowActions?.(r, done)}
                      {canWrite && fields && <button className="icon-btn" aria-label="Edit" onClick={() => setEdit(r)}>{Icon.edit}</button>}
                      {canDelete && <button className="icon-btn" aria-label="Delete" onClick={() => del(r)}>{Icon.trash}</button>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <FormModal title={`${edit.id ? 'Edit' : 'Add'} ${noun}`} fields={fields} initial={edit} onSave={save} onClose={() => setEdit(null)} />}
    </div>
  )
}

export function Tabs({ tabs, value, onChange }) {
  return <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={k === value} className={k === value ? 'on' : ''} onClick={() => onChange(k)}>{l}</button>)}</div>
}
// The search-and-filter row above a list. Children are the pickers; `count` says how many rows are showing.
export function Filters({ search, onSearch, placeholder = 'Search', count, children }) {
  return (
    <div className="filters">
      <label className="search">{Icon.search}<input className="input" type="search" value={search} onChange={(e) => onSearch(e.target.value)} placeholder={placeholder} aria-label={placeholder} /></label>
      {children}{count != null && <span className="small muted count-note">{count}</span>}
    </div>
  )
}
export function Pick({ label, value, onChange, options, all }) {
  return <select className="input" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}><option value="">{all}</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
}
export const matches = (text, ...fields) => { const t = text.trim().toLowerCase(); return !t || fields.some((f) => String(f ?? '').toLowerCase().includes(t)) }
export function Loading({ error }) { return error ? <div className="callout bad">{error}</div> : <p className="muted">Loading…</p> }
export function Status({ map, value }) { const m = map[value]; return m ? <Pill color={m[1]}>{m[0]}</Pill> : <Pill>{value}</Pill> }
export function PageHead({ title, sub, children }) {
  return <div className="page-head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div><div className="row">{children}</div></div>
}

// Activity history for a record (work order timeline, job notes...).
export const WORDS = {
  created: 'Created', sent: 'Sent to the crew', accepted: 'Accepted by the crew', declined: 'Declined by the crew', expired: 'No answer in time', date_proposed: 'Crew proposed another date',
  date_confirmed: 'Proposed date confirmed', date_not_confirmed: 'Proposed date not confirmed', scheduled: 'Scheduled', reassigned: 'Reassigned to another crew', voided: 'Voided',
  completed: 'Finished; payment requested', materials_complete: 'Material order sheet completed', materials_reopened: 'Material order sheet reopened', work_offered: 'Work offered to crews', awarded: 'Awarded from an open work order', rework: 'Sent back for rework', approved: 'Approved', adder_added: 'Adder added', adder_requested: 'Extra requested by the crew',
  adder_approved: 'Extra approved', adder_rejected: 'Extra not approved', backcharged: 'Backcharge', revised: 'Revised for new square footage', invoice_confirmed: 'Invoice confirmed, lien waiver signed',
  paid: 'Paid', holdback_released: 'Holdback released', note: 'Note', sqft_revised: 'Square footage revised', pay_app_submitted: 'Pay application submitted',
  change_order_approved: 'Change order approved', change_order_declined: 'Change order declined', change_order_completed: 'Change order closed out', change_order_reopened: 'Change order reopened', call: 'Call', email: 'Email', text: 'Text message', meeting: 'Meeting',
  contract_sent: 'Contract sent for signature', contract_signed: 'Contract signed', contract_declined: 'Contract declined', contract_set: 'Signed estimate became the contract', proposal_sent: 'Proposal sent', proposal_accepted: 'Proposal accepted', proposal_declined: 'Proposal declined',
  agreement_signed: 'Agreement signed', joined: 'Joined',
}
const detailText = (d) => {
  if (!d) return ''
  const parts = []
  if (d.text) parts.push(d.text)
  if (d.reason) parts.push(d.reason)
  if (d.note) parts.push(d.note)
  if (d.name) parts.push(`${d.name}${d.qty ? ` × ${d.qty}` : ''}`)
  if (d.amount != null) parts.push(money2(d.amount))
  if (d.date) parts.push(fmtDate(d.date))
  if (d.start) parts.push(`Start ${fmtDate(d.start)}`)
  if (d.to) parts.push(`To ${d.to}`)
  if (d.sqft != null && d.sqft_was != null) parts.push(`${d.sqft_was} → ${d.sqft} sq ft`)
  if (d.was != null && d.now != null) parts.push(`${d.was} → ${d.now} sq ft`)
  if (d.signer) parts.push(`Signed by ${d.signer}`)
  if (d.waiver_signed_by) parts.push(`Waiver signed by ${d.waiver_signed_by}`)
  return parts.join(' · ')
}
export function History({ entity, id, reloadKey }) {
  const { data, loading } = useLoad(() => q(db('activity').select('*').eq('entity', entity).eq('entity_id', id).order('at', { ascending: false }).limit(100)), [entity, id, reloadKey])
  if (loading) return <p className="muted">Loading…</p>
  if (!data?.length) return <p className="muted">Nothing yet.</p>
  return (
    <div className="timeline">
      {data.map((a) => (
        <div className="ev" key={a.id}>
          <div><strong>{WORDS[a.action] || a.action.replace(/_/g, ' ')}</strong>{detailText(a.detail) && <div>{detailText(a.detail)}</div>}
            <div className="small faint">{a.actor_name || 'System'} · {new Date(a.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div></div>
        </div>
      ))}
    </div>
  )
}
