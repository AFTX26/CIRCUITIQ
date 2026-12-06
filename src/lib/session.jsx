// Who is signed in: the auth user, their profile (role, crew) and their company. Everything role-dependent in the
// app reads it from here; the database enforces the same rules whatever the app shows.
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { supabase, configured } from './supabase'
import { setAppTimeZone } from './format'
import { OFFICE } from './constants'

const Ctx = createContext(null)
export const useSession = () => useContext(Ctx)

export function SessionProvider({ children }) {
  const [s, setS] = useState({ loading: true, user: null, profile: null, company: null, error: null })
  const load = useCallback(async () => {
    if (!configured) { setS({ loading: false, user: null, profile: null, company: null, error: null }); return }
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const user = session?.user || null
      if (!user) { setS({ loading: false, user: null, profile: null, company: null, error: null }); return }
      const { data: profile, error } = await supabase.from('profiles').select('*').eq('id', user.id).maybeSingle()
      if (error) throw error
      let company = null
      if (profile) {
        const r = await supabase.from('companies').select('*').eq('id', profile.company_id).maybeSingle()
        if (r.error) throw r.error
        company = r.data
        setAppTimeZone(company?.timezone)
      }
      setS({ loading: false, user, profile: profile?.active ? profile : null, inactive: Boolean(profile && !profile.active), company, error: null })
    } catch (e) {
      setS((x) => ({ ...x, loading: false, error: e.message || String(e) }))
    }
  }, [])
  useEffect(() => {
    load()
    if (!configured) return undefined
    const { data } = supabase.auth.onAuthStateChange((ev) => { if (['SIGNED_IN', 'SIGNED_OUT', 'USER_UPDATED'].includes(ev)) load() })
    return () => data.subscription.unsubscribe()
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
