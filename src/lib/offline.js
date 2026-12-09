// Working with no signal, for the field app. Two parts:
//  - a queue: a clock-in, clock-out or report made offline is kept on the phone and sent, in order, when it is back online;
//  - a cache: the last copy of a screen's data, shown when it can't be loaded.
// Both live in the browser's storage, per signed-in person. Photos are not queued.
import { useEffect, useState } from 'react'
import { supabase } from './supabase'

const NET = /No connection|Failed to fetch|NetworkError|Load failed|network request failed/i
export const offlineNow = () => typeof navigator !== 'undefined' && navigator.onLine === false
export const isNetErr = (e) => offlineNow() || NET.test(e?.message || String(e))

let uid = 'anon'
export const setOfflineUser = (id) => { uid = id || 'anon' }
const store = { get: (k) => { try { return JSON.parse(localStorage.getItem(k)) } catch { return null } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true } catch { return false } } }
const QK = () => `ciq-outq-${uid}`
const tell = (name) => { try { window.dispatchEvent(new Event(name)) } catch { /* no window */ } }
export const pending = () => store.get(QK()) || []
const save = (list) => { store.set(QK(), list); tell('ciq-outq') }

export const cachePut = (key, data) => store.set(`ciq-cache-${uid}-${key}`, { at: new Date().toISOString(), data })
export const cacheGet = (key) => store.get(`ciq-cache-${uid}-${key}`)

const run = async (it) => { const r = it.kind === 'rpc' ? await supabase.rpc(it.name, it.args) : await supabase.from(it.name).insert(it.args); if (r.error) throw new Error(r.error.message || String(r.error)) }

// Try it now; with no signal (or with earlier actions still waiting, so the order holds) keep it for later.
export async function sendOrQueue(item, live) {
  if (!offlineNow() && !pending().some((x) => !x.error)) { try { await live(); return { queued: false } } catch (e) { if (!isNetErr(e)) throw e } }
  save([...pending(), { id: (crypto.randomUUID?.() || String(Math.random())), at: new Date().toISOString(), ...item }])
  if (!offlineNow()) flush()
  return { queued: true }
}

let busy = false
export async function flush() {
  if (busy) return 0
  busy = true; let sent = 0
  try {
    for (const it of pending()) {
      if (it.error) continue
      try { await run(it); save(pending().filter((x) => x.id !== it.id)); sent++ } catch (e) {
        if (isNetErr(e)) break
        save(pending().map((x) => (x.id === it.id ? { ...x, error: e.message || String(e) } : x)))   // refused by the server: keep it to show, and go on
      }
    }
  } finally { busy = false }
  if (sent) tell('ciq-outq-sent')
  return sent
}
export const dropQueued = (id) => save(pending().filter((x) => x.id !== id))

// What is waiting, whether there is signal, and a counter that goes up each time something was sent.
export function useOutbox() {
  const [, bump] = useState(0), [sent, setSent] = useState(0), [online, setOnline] = useState(!offlineNow())
  useEffect(() => {
    const re = () => bump((n) => n + 1), on = () => { setOnline(true); flush() }, off = () => setOnline(false), done = () => setSent((n) => n + 1)
    window.addEventListener('ciq-outq', re); window.addEventListener('ciq-outq-sent', done); window.addEventListener('online', on); window.addEventListener('offline', off)
    const t = setInterval(() => { if (!offlineNow() && pending().some((x) => !x.error)) flush() }, 45000)
    if (!offlineNow()) flush()
    return () => { window.removeEventListener('ciq-outq', re); window.removeEventListener('ciq-outq-sent', done); window.removeEventListener('online', on); window.removeEventListener('offline', off); clearInterval(t) }
  }, [])
  return { items: pending(), online, sent, flush, drop: dropQueued }
}
