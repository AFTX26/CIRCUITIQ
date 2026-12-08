// A stand-in for supabase-js used only by the screen tests: it runs each call as real SQL against the throwaway test
// database, as the signed-in test user (role "authenticated" + JWT claims), so row-level security and the database
// functions behave exactly as they do behind Supabase. Supports the calls the app makes; nothing more.
import pg from 'pg'

pg.types.setTypeParser(1700, (v) => parseFloat(v))            // numeric -> number, as PostgREST returns it
pg.types.setTypeParser(20, (v) => parseInt(v, 10))
pg.types.setTypeParser(1082, (v) => v)                         // date stays "YYYY-MM-DD"
pg.types.setTypeParser(1184, (v) => new Date(v).toISOString())

const URL = (process.env.DATABASE_URL || 'postgres://postgres@127.0.0.1:55440/postgres').replace(/\/[^/]*$/, '/ecs_test')
export const pool = new pg.Pool({ connectionString: URL, max: 4 })
let current = null
export const signInAs = (user) => { current = user }
export const admin = (sql, params) => pool.query(sql, params).then((r) => r.rows)

async function run(sql, params = []) {
  const c = await pool.connect()
  try {
    await c.query('begin')
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(current ? { sub: current.id, email: current.email, role: 'authenticated' } : { role: 'anon' })])
    await c.query(`set local role ${current ? 'authenticated' : 'anon'}`)
    const r = await c.query(sql, params)
    await c.query('commit')
    return r
  } catch (e) { await c.query('rollback').catch(() => {}); throw e } finally { c.release() }
}
const id = (c) => { if (!/^[a-z_][a-z0-9_]*$/.test(c)) throw new Error(`bad identifier ${c}`); return `"${c}"` }
const colList = (cols) => (cols === '*' ? '*' : cols.split(',').map((c) => id(c.trim())).join(', '))

class Query {
  constructor(table) { this.table = table; this.w = []; this.p = []; this.ord = []; this.op = 'select'; this.cols = '*' }
  arg(v) { this.p.push(v); return `$${this.p.length}` }
  select(cols = '*') { if (this.op === 'select') this.cols = cols; else this.returning = cols; return this }
  insert(rows) { this.op = 'insert'; this.rows = Array.isArray(rows) ? rows : [rows]; return this }
  upsert(rows, o = {}) { this.op = 'upsert'; this.rows = Array.isArray(rows) ? rows : [rows]; this.conflict = o.onConflict || 'id'; return this }
  update(v) { this.op = 'update'; this.patch = v; return this }
  delete() { this.op = 'delete'; return this }
  eq(c, v) { this.w.push(`${id(c)} = ${this.arg(v)}`); return this }
  neq(c, v) { this.w.push(`${id(c)} <> ${this.arg(v)}`); return this }
  gte(c, v) { this.w.push(`${id(c)} >= ${this.arg(v)}`); return this }
  ilike(c, v) { this.w.push(`${id(c)} ilike ${this.arg(v)}`); return this }
  or(expr) { this.w.push('(' + expr.split(',').map((part) => { const [c, op, ...rest] = part.split('.'); if (op !== 'ilike') throw new Error(`or(): ${op} is not handled by the test stand-in`); return `${id(c)} ilike ${this.arg(rest.join('.'))}` }).join(' or ') + ')'); return this }
  lte(c, v) { this.w.push(`${id(c)} <= ${this.arg(v)}`); return this }
  in(c, list) { this.w.push(`${id(c)}::text = any(${this.arg(list.map(String))}::text[])`); return this }
  is(c, v) { this.w.push(`${id(c)} is ${v === null ? 'null' : v ? 'true' : 'false'}`); return this }
  not(c, op, v) {
    if (op === 'is' && v === null) this.w.push(`${id(c)} is not null`)
    else if (op === 'in') this.w.push(`${id(c)}::text <> all(${this.arg(String(v).replace(/^\(|\)$/g, '').split(','))}::text[])`)
    else throw new Error(`fake: not(${op}) isn't supported`)
    return this
  }
  order(c, o = {}) { this.ord.push(`${id(c)} ${o.ascending === false ? 'desc' : 'asc'}`); return this }
  limit(n) { this.lim = n; return this }
  maybeSingle() { this.one = true; return this }
  single() { this.one = true; return this }
  where() { return this.w.length ? ` where ${this.w.join(' and ')}` : '' }
  values(row) { const keys = Object.keys(row).filter((k) => row[k] !== undefined); return { keys, sql: keys.map((k) => this.arg(row[k] !== null && typeof row[k] === 'object' && !(row[k] instanceof Date) && !Array.isArray(row[k]) ? JSON.stringify(row[k]) : row[k])) } }
  async exec() {
    const t = `public.${id(this.table)}`; const ret = this.returning ? ` returning ${colList(this.returning)}` : ''
    let rows = []
    if (this.op === 'select') {
      rows = (await run(`select ${colList(this.cols)} from ${t}${this.where()}${this.ord.length ? ` order by ${this.ord.join(', ')}` : ''}${this.lim ? ` limit ${Number(this.lim)}` : ''}`, this.p)).rows
    } else if (this.op === 'insert' || this.op === 'upsert') {
      for (const row of this.rows) {
        this.p = []
        const v = this.values(row)
        const conflict = this.op === 'upsert' ? ` on conflict (${this.conflict.split(',').map((c) => id(c.trim())).join(', ')}) do update set ${v.keys.map((k) => `${id(k)} = excluded.${id(k)}`).join(', ')}` : ''
        rows.push(...(await run(`insert into ${t} (${v.keys.map(id).join(', ')}) values (${v.sql.join(', ')})${conflict}${ret}`, this.p)).rows)
      }
    } else if (this.op === 'update') {
      const whereP = this.p; const whereSql = this.w
      this.p = []; const v = this.values(this.patch)
      const shifted = whereSql.map((s) => s.replace(/\$(\d+)/g, (_, n) => `$${Number(n) + this.p.length}`))
      rows = (await run(`update ${t} set ${v.keys.map((k, i) => `${id(k)} = ${v.sql[i]}`).join(', ')}${shifted.length ? ` where ${shifted.join(' and ')}` : ''}${ret}`, [...this.p, ...whereP])).rows
    } else if (this.op === 'delete') {
      rows = (await run(`delete from ${t}${this.where()}${ret}`, this.p)).rows
    }
    return this.one ? (rows[0] ?? null) : rows
  }
  then(res, rej) { return this.exec().then((data) => ({ data, error: null }), (e) => ({ data: null, error: { message: e.message } })).then(res, rej) }
}

const fnInfo = {}
async function rpc(fn, args = {}) {
  try {
    if (!fnInfo[fn]) { const r = await pool.query("select proretset, prorettype::regtype::text as t from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and proname = $1", [fn]); if (!r.rows[0]) throw new Error(`fake: no function ${fn}`); fnInfo[fn] = r.rows[0] }
    const keys = Object.keys(args).filter((k) => args[k] !== undefined)
    // objects and arrays of objects are JSON arguments; arrays of plain values (ids) are SQL arrays
    const isJson = (v) => v !== null && typeof v === 'object' && (!Array.isArray(v) || v.some((x) => x !== null && typeof x === 'object'))
    const params = keys.map((k) => (isJson(args[k]) ? JSON.stringify(args[k]) : args[k]))
    const call = `public.${id(fn)}(${keys.map((k, i) => `${id(k)} => $${i + 1}`).join(', ')})`
    if (fnInfo[fn].proretset) return { data: (await run(`select * from ${call}`, params)).rows, error: null }
    const r = await run(`select ${call} as v`, params)
    return { data: r.rows[0].v, error: null }
  } catch (e) { return { data: null, error: { message: e.message } } }
}

export const supabase = {
  from: (t) => new Query(t),
  rpc,
  auth: {
    getSession: async () => ({ data: { session: current ? { user: current } : null } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => { current = null; return { error: null } },
  },
  // the server function, stood in for: it gathers the figures as the signed-in person (so the role rules are the real ones),
  // counts the question, and answers with what it was given instead of calling the outside service
  functions: { invoke: async (name, { body } = {}) => {
    if (name === 'ai-read-bill') {   // reads nothing: answers as if the file were a bill from the first vendor, so the form-filling is what gets tested
      const books = await rpc('fin_bills'); if (books.error || !books.data.can_write) return { data: { error: 'Your role can\u2019t enter bills.' }, error: null }
      await rpc('ai_log', { p_kind: 'read_bill', p_question: 'Read a bill or receipt', p_in: 900, p_out: 120 })
      const acct = books.data.accounts.find((a) => a.type === 'cogs'), v = books.data.vendors[0]
      return { data: { read: { vendor: body.type === 'image/png' ? 'Brand New Supply Co' : v?.name, vendor_id: body.type === 'image/png' ? null : v?.id, number: 'S-777', bill_date: '2026-11-30', due_date: '2026-12-30', total: 321.5,
        lines: [{ description: 'Wire and cable', amount: 300, account_code: acct?.code, job_number: books.data.jobs[0]?.number }, { description: 'Devices', amount: 20, account_code: 'nope', job_number: null }], notes: 'Stamped past due.' } }, error: null }
    }
    if (name !== 'ai-ask') return { data: null, error: { message: 'Function not found' } }
    const ctx = await rpc('ai_context'); if (ctx.error) return { data: { error: ctx.error.message }, error: null }
    await rpc('ai_log', { p_kind: 'ask', p_question: body.question, p_in: 100, p_out: 20 })
    return { data: { answer: `Stand-in answer for ${ctx.data.asked_by_role}: ${ctx.data.jobs.length} jobs; books ${ctx.data.balance_sheet ? 'included' : 'not included'}; earlier turns ${body.history.length}.` }, error: null }
  } },
  storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async () => ({ data: { signedUrl: 'about:blank' }, error: null }), remove: async () => ({ error: null }) }) },
}
export const configured = true
