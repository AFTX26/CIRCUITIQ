// Checks every database call in src/ against the real schema (the throwaway test database built by qa/reset.sh):
// tables and views exist, selected / filtered / ordered columns exist, form fields of each <Crud> are columns of its
// table, and every rpc() names a real function with the right argument names. Catches typos the build can't.
import { execSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const URL = (process.env.DATABASE_URL || 'postgres://postgres@127.0.0.1:55440/postgres').replace(/\/[^/]*$/, '/ecs_test')
const sql = (q) => execSync(`psql "${URL}" -At -F '|' -c "${q}"`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
const cols = {}
for (const r of sql("select table_name, column_name from information_schema.columns where table_schema = 'public'")) { const [t, c] = r.split('|'); (cols[t] ||= new Set()).add(c) }
const fns = {}
for (const r of sql("select p.proname, coalesce(array_to_string(p.proargnames, ','), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'")) { const [f, a] = r.split('|'); fns[f] = new Set((a || '').split(',').filter(Boolean)) }

const files = []
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.jsx?$/.test(f)) files.push(p) } }
walk('src')
const bad = []; let checked = 0
const need = (file, table, col, what) => { checked++; if (!cols[table]) bad.push(`${file}: no table "${table}" (${what})`); else if (col !== '*' && !cols[table].has(col)) bad.push(`${file}: ${table}.${col} doesn't exist (${what})`) }

for (const file of files) {
  const src = readFileSync(file, 'utf8')
  // db('table') chains: everything up to the next db( / rpc( or the end of the statement
  for (const m of src.matchAll(/\bdb\('(\w+)'\)((?:(?!\bdb\(|\brpc\()[\s\S]){0,700})/g)) {
    const [, table, rest] = m
    const chain = rest.split(/\n\s*\n|;\s*\n/)[0]
    need(file, table, '*', 'from')
    for (const s of chain.matchAll(/\.select\('([^']*)'\)/g)) for (const c of s[1].split(',').map((x) => x.trim()).filter(Boolean)) need(file, table, c, 'select')
    for (const s of chain.matchAll(/\.(eq|neq|in|gte|lte|gt|lt|order|not)\('(\w+)'/g)) need(file, table, s[2], s[1])
    for (const s of chain.matchAll(/\.is\('(\w+)', (?:null|true|false)\)/g)) need(file, table, s[1], 'is')   // not session.is('owner', ...)
    for (const s of chain.matchAll(/\.(insert|update|upsert)\(\{([^{}]*)\}/g)) {
      for (const k of s[2].matchAll(/(?:^|,)\s*(\w+)\s*(?::|,|$)/g)) if (!/^\.\.\./.test(k[0].trim())) need(file, table, k[1], s[1])
    }
  }
  // <Crud table="x" ... fields / columns keys
  for (const m of src.matchAll(/<Crud\b([\s\S]*?)\/>/g)) {
    const t = m[1].match(/table="(\w+)"/); if (!t) continue
    for (const k of m[1].matchAll(/\bkey: '(\w+)'/g)) need(file, t[1], k[1], 'Crud field')
    for (const k of m[1].matchAll(/\border="(\w+)"/g)) need(file, t[1], k[1], 'Crud order')
    for (const k of m[1].matchAll(/cell\.(?:money|date|yes|pill)\('(\w+)'/g)) need(file, t[1], k[1], 'Crud cell')
  }
  // rpc('fn', { p_x: ..., p_y })
  for (const m of src.matchAll(/\brpc\('(\w+)'(?:,\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\})?/g)) {
    checked++
    const [, fn, args] = m
    if (!fns[fn]) { bad.push(`${file}: no function "${fn}"`); continue }
    for (const a of (args || '').matchAll(/(?:^|,)\s*(p_\w+)\s*(?::|,|$)/g)) if (!fns[fn].has(a[1])) bad.push(`${file}: ${fn}() has no argument "${a[1]}"`)
  }
}
if (bad.length) { console.error([...new Set(bad)].join('\n')); console.error(`\n${new Set(bad).size} problem(s)`); process.exit(1) }
console.log(`ok - ${checked} database references in src/ match the schema`)
