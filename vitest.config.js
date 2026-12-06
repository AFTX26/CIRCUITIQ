import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Screen tests (qa/ui): every screen rendered for each role against the throwaway test database.
export default defineConfig({
  plugins: [react()],
  define: { __RELEASE__: JSON.stringify('test') },
  test: { environment: 'jsdom', include: ['qa/ui/**/*.test.jsx'], testTimeout: 30000, hookTimeout: 30000, fileParallelism: false },
})
