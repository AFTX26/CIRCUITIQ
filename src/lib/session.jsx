// Who is signed in: the auth user, their profile (role, crew) and their company. Everything role-dependent in the
// app reads it from here; the database enforces the same rules whatever the app shows.
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { supabase, configured } from './supabase'
import { setAppTimeZone } from './format'
import { OFFICE } from './constants'
import { isNetErr, offlineNow, setOfflineUser } from './offline'

// With no signal the sign-in can't be checked, so the app opens on what it last knew about this person on this device.
const keep = (id, v) => { try { localStorage.setItem(`ciq-session-${id}`, JSON.stringify(v)) } catch { /* storage full or off */ } }
const kept = (id) => { try { return JSON.parse(localStorage.getItem(`ciq-session-${id}`)) } catch { return null } }
const storedUser = () => { try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^sb-.+-auth-token$/.test(k)) { const u = JSON.parse(localStorage.getItem(k))?.user; if (u?.id) return u } } } catch { /* none */ } return null }

const Ctx = createContext(null)
export const useSession = () => useContext(Ctx)

export function SessionProvider({ children }) {
  const [s, setS] = useState({ loading: true, user: null, profile: null, company: null, error: null })
  const load = useCallback(async () => {
    if (!configured) { setS({ loading: false, user: null, profile: null, company: null, error: null }); return }
    let user = null
    try {
      const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }))
      user = session?.user || (offlineNow() ? storedUser() : null)
      if (!user) { setS({ loading: false, user: null, profile: null, company: null, error: null }); return }
      const { data: profile, error } = await supabase.from('profiles').select('*').eq('id', user.id).maybeSingle()
      if (error) throw error
      setOfflineUser(user.id)
      let company = null
      if (profile) {
        const r = await supabase.from('companies').select('*').eq('id', profile.company_id).maybeSingle()
        if (r.error) throw r.error
        company = r.data
        setAppTimeZone(company?.timezone)
      }
      if (profile?.active) keep(user.id, { profile, company })
      setS({ loading: false, user, profile: profile?.active ? profile : null, inactive: Boolean(profile && !profile.active), company, error: null })
    } catch (e) {
      const k = user && isNetErr(e) ? kept(user.id) : null
      if (k) { setOfflineUser(user.id); setAppTimeZone(k.company?.timezone); setS({ loading: false, user, profile: k.profile, company: k.company, error: null, offline: true }); return }
      setS((x) => ({ ...x, loading: false, error: e.message || String(e) }))
    }
  }, [])
  useEffect(() => {
    load()
    if (!configured) return undefined
    const back = () => load(); window.addEventListener('online', back)
    const { data } = supabase.auth.onAuthStateChange((ev) => { if (['SIGNED_IN', 'SIGNED_OUT', 'USER_UPDATED'].includes(ev)) load() })
    return () => { data.subscription.unsubscribe(); window.removeEventListener('online', back) }
  }, [load])
  const role = s.profile?.role || null
  const value = {
    ...s, role, reload: load,
    is: (...roles) => roles.includes(role),
    isOffice: OFFICE.includes(role),
    signOut: async () => { await supabase.auth.signOut(); setS({ loading: false, user: null, profile: null, company: null, error: null }) },
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
