import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// __RELEASE__ tells which deploy the app came from (Netlify sets COMMIT_REF during builds).
export default defineConfig({
  plugins: [react()],
  define: { __RELEASE__: JSON.stringify((process.env.COMMIT_REF || 'dev').slice(0, 7)) },
})
