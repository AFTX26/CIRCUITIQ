import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'

// __RELEASE__ tells which deploy the app came from (Netlify sets COMMIT_REF during builds).
export default defineConfig({
  plugins: [react()],
  // VISUAL=1 (qa/visual only): swap the Supabase client for one that talks to the local test database.
  resolve: process.env.VISUAL ? { alias: [{ find: /^(\.\.?\/)+(lib\/)?supabase$/, replacement: path.resolve('qa/visual/browserSupabase.js') }] } : {},
  define: { __RELEASE__: JSON.stringify((process.env.COMMIT_REF || 'dev').slice(0, 7)) },
})
