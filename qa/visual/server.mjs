// Serves the built app (dist-visual) and replays its database calls against the local test database through the
// same fake client the screen tests use. Start with: node qa/visual/server.mjs  (after qa/visual/build.sh)
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { admin, signInAs, supabase } from '../ui/fakeSupabase.js'

const root = path.resolve('dist-visual'); const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
let queue = Promise.resolve()          // the fake client has one "current user"; run calls one at a time
const replay = async ({ as, chain }) => {
  const [u] = as ? await admin('select id, email from auth.users where email = $1', [as]) : []
  signInAs(u || null)
  if (chain[0][0] === '__user') return { data: u || null, error: null }
  let x = supabase
  for (const [name, args] of chain) x = name === 'rpc' ? x.rpc(args[0], args[1] ?? {}) : x[name](...args)   // JSON turns a missing rpc argument into null
  return await x
}
http.createServer((req, res) => {
  if (req.url === '/__db') {
    let body = ''; req.on('data', (c) => { body += c }); req.on('end', () => {
      queue = queue.then(() => replay(JSON.parse(body))).then((r) => r, (e) => ({ data: null, error: { message: String(e.message || e) } }))
        .then((r) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(r ?? { data: null, error: null })) })
    })
    return
  }
  const file = path.join(root, decodeURIComponent(req.url.split('?')[0])); const real = fs.existsSync(file) && fs.statSync(file).isFile() ? file : path.join(root, 'index.html')
  res.writeHead(200, { 'Content-Type': types[path.extname(real)] || 'application/octet-stream' }); fs.createReadStream(real).pipe(res)
}).listen(Number(process.env.PORT || 4188), () => console.log('visual server on ' + (process.env.PORT || 4188)))
