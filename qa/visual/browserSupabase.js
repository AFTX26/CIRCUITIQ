/* global location, sessionStorage, fetch */
// Browser stand-in for src/lib/supabase.js, used only by qa/visual (never in a real build): every database call is
// recorded as a chain of method calls and replayed by qa/visual/server.mjs against the local test database, as the
// person named in ?as=<email> (kept in sessionStorage). Lets a real browser render every screen with real data.
const as = new URLSearchParams(location.search).get('as')
if (as) sessionStorage.setItem('visual-as', as)
const who = () => sessionStorage.getItem('visual-as') || ''
const call = async (chain) => {
  const r = await fetch('/__db', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ as: who(), chain }) })
  return r.json()
}
const recorder = (chain) => new Proxy(function () {}, {
  get: (_, name) => name === 'then' ? (ok, bad) => call(chain).then(ok, bad) : (...args) => recorder([...chain, [name, args]]),
})
let user = null
export const supabase = {
  from: (t) => recorder([['from', [t]]]),
  rpc: (fn, args) => recorder([['rpc', [fn, args]]]),
  auth: {
    getSession: async () => { if (!user && who()) user = (await call([['__user', []]])).data; return { data: { session: user ? { user } : null } } },
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => { user = null; sessionStorage.removeItem('visual-as'); return { error: null } },
  },
  storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async () => ({ data: { signedUrl: 'about:blank' }, error: null }), remove: async () => ({ error: null }) }) },
}
export const configured = true
