// Thin helpers over supabase-js: every call either returns data or throws an Error with a message fit to show.
import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from './supabase'
import { safeFileName } from './format'
import { cacheGet, cachePut, isNetErr } from './offline'

const friendly = (e) => {
  const m = e?.message || String(e)
  if (/row-level security|permission denied/i.test(m)) return 'You don’t have permission to do that.'
  if (/duplicate key/i.test(m)) return 'That already exists.'
  if (/violates foreign key/i.test(m)) return 'This is used elsewhere and can’t be removed.'
  if (/Failed to fetch|NetworkError/i.test(m)) return 'No connection. Check your signal and try again.'
  return m
}
export async function q(builder) {
  const { data, error } = await builder
  if (error) throw new Error(friendly(error))
  return data
}
export const rpc = (fn, args) => q(supabase.rpc(fn, args))
export const db = (table) => supabase.from(table)

// Loads data for a screen. `load` runs on mount and whenever deps change; reload() runs it again.
// With { cache: 'key' } the last good copy is kept on the device and shown (stale: when it was saved) if there is no signal.
export function useLoad(load, deps = [], { cache } = {}) {
  const [state, setState] = useState({ data: null, loading: true, error: null })
  const seq = useRef(0)
  const run = useCallback(async () => {
    const mine = ++seq.current
    try {
      const data = await load()
      if (mine === seq.current) setState({ data, loading: false, error: null })
      if (cache) cachePut(cache, data)
    } catch (e) {
      const kept = cache && isNetErr(e) ? cacheGet(cache) : null
      if (kept) { if (mine === seq.current) setState({ data: kept.data, loading: false, error: null, stale: kept.at }); return }
      if (mine === seq.current) setState((s) => ({ data: s.data, loading: false, error: e.message || String(e) }))
    }
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { run() }, [run])
  return { ...state, reload: run }
}

// Runs an action, shows what went wrong (or `ok`) as a toast, and returns true on success.
export async function act(toast, fn, ok) {
  try { await fn(); if (ok) toast(ok); return true } catch (e) { toast(e.message || String(e), 'bad'); return false }
}

// ---------- files (one private bucket; see supabase/migrations/0009_storage.sql for the folder rules) ----------
const MAX = 25 * 1024 * 1024
const OK_TYPES = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/
export async function uploadFile(folder, file) {
  if (file.size > MAX) throw new Error('That file is over 25 MB.')
  if (!OK_TYPES.test(file.type)) throw new Error('Upload a PDF or a photo (JPG, PNG, WEBP or HEIC).')
  const path = `${folder}/${crypto.randomUUID().slice(0, 8)}-${safeFileName(file.name)}`
  const { error } = await supabase.storage.from('files').upload(path, file, { contentType: file.type, upsert: false })
  if (error) throw new Error(friendly(error))
  return { path, name: file.name, size: file.size }
}
export async function openFile(path) {
  if (/\/sample-[^/]+$/.test(path || '')) throw new Error('This is a sample document. There is no file behind it.')
  const { data, error } = await supabase.storage.from('files').createSignedUrl(path, 300)
  if (error) throw new Error(friendly(error))
  window.open(data.signedUrl, '_blank', 'noopener')
}
export const removeFile = (path) => supabase.storage.from('files').remove([path])
// A short-lived address for showing a stored file inside the app (a plan on the walkthrough screen, a photo).
export async function fileUrl(path, seconds = 3600) {
  const { data, error } = await supabase.storage.from('files').createSignedUrl(path, seconds)
  if (error) throw new Error(friendly(error))
  return data.signedUrl
}
