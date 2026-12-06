import { createClient } from '@supabase/supabase-js'

// Which Supabase project the app talks to comes from the build's environment (.env.local in development, the site's
// environment variables on Netlify). Both values are publishable; row-level security in the database protects the data.
const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_KEY
export const configured = Boolean(url && key)
export const supabase = configured ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }) : null
