import React from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { SessionProvider } from './lib/session'
import { ToastProvider } from './components/ui'
import './styles.css'
import { watchTables } from './lib/phoneTables'
import { watchErrors } from './lib/report'

watchTables()
watchErrors()

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <SessionProvider>
          <App />
        </SessionProvider>
      </ToastProvider>
    </BrowserRouter>
  </React.StrictMode>,
)

// Keep the app's files on the device so the field app opens with no signal (not on a developer's machine).
if ('serviceWorker' in navigator && !/^(localhost|127\.0\.0\.1)$/.test(window.location.hostname)) window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}) })
