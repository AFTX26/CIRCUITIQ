// Calendar-day helpers on ISO dates (YYYY-MM-DD), all in local noon so daylight saving never shifts a day.
export const D = (iso) => new Date(`${iso}T12:00:00`)
export const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const addDays = (s, n) => { const d = D(s); d.setDate(d.getDate() + n); return iso(d) }
export const daysBetween = (a, b) => Math.round((D(b) - D(a)) / 86400000)
export const weekStart = (s) => addDays(s, -D(s).getDay())
export const monthGrid = (s) => { const d = D(s); const first = iso(new Date(d.getFullYear(), d.getMonth(), 1, 12)), last = iso(new Date(d.getFullYear(), d.getMonth() + 1, 0, 12)); const a = weekStart(first), b = addDays(weekStart(last), 6); const out = []; for (let x = a; x <= b; x = addDays(x, 1)) out.push(x); return { first, last, days: out } }
export const fmt = (s, o) => D(s).toLocaleDateString('en-US', o)

// Bars that overlap in one row are stacked: each gets the first lane where it doesn't touch the bar before it.
export function lanes(bars) {
  const ends = []; const out = new Map()
  for (const b of [...bars].sort((x, y) => x.start.localeCompare(y.start) || x.end.localeCompare(y.end))) {
    let i = ends.findIndex((e) => e < b.start); if (i < 0) { i = ends.length; ends.push(b.end) } else ends[i] = b.end
    out.set(b.key, i)
  }
  return { of: out, count: Math.max(1, ends.length) }
}

// What is wrong with a schedule: a crew or an employee with two things on the same days, and work that starts
// before the work it follows is finished. links: [{before_id, after_id, lag_days}] between work orders; without a link,
// trim-out on a job is still taken to follow that job's rough-in.
export function conflicts(bars, links = []) {
  const out = []; const live = bars.filter((b) => b.counts)
  const byRow = {}; for (const b of live) (byRow[b.row] ||= []).push(b)
  for (const list of Object.values(byRow)) {
    list.sort((x, y) => x.start.localeCompare(y.start))
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length && list[j].start <= list[i].end; j++) {
      if (list[i].kind === 'service' || list[j].kind === 'service') continue   // a service call is a visit, not a whole day
      if (list[i].kind === 'schedule' && list[j].kind === 'schedule' && Number(list[i].hours || 0) + Number(list[j].hours || 0) <= 10) continue
      out.push({ type: 'double', row: list[i].row, who: list[i].rowName, a: list[i], b: list[j], from: list[j].start, to: list[i].end < list[j].end ? list[i].end : list[j].end })
    }
  }
  const wo = Object.fromEntries(bars.filter((b) => b.kind === 'work_order').map((b) => [b.id, b])); const linked = new Set()
  for (const l of links) { const a = wo[l.before_id], b = wo[l.after_id]; linked.add(`${l.before_id}|${l.after_id}`); if (a && b && b.counts && b.start <= addDays(a.end, Number(l.lag_days) || 0)) out.push({ type: 'order', a, b, from: b.start, to: a.end, lag: Number(l.lag_days) || 0, linked: true }) }
  const byJob = {}; for (const b of live) if (b.kind === 'work_order' && b.job_id) (byJob[b.job_id] ||= []).push(b)
  for (const list of Object.values(byJob)) { const rough = list.filter((b) => b.phase === 'rough'), trim = list.filter((b) => b.phase === 'trim')
    for (const t of trim) for (const r of rough) if (t.start <= r.end && !linked.has(`${r.id}|${t.id}`)) out.push({ type: 'order', a: r, b: t, from: t.start, to: r.end, lag: 0 }) }
  return out
}
