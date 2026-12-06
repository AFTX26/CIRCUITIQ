// Screens load when they're first opened, not all up front (App.jsx). Each release renames these files, so a page
// opened before a release asks for a file that's gone: the browser then reloads once to pick up the new release
// (a second failure within a minute shows the screen's error message instead of reloading again).
import { lazy } from 'react'
import { isStaleChunk } from './chunks'

const KEY = 'ecs-stale-reload'
export function lazyPage(load, name = 'default') {
  return lazy(() => load().then((m) => ({ default: m[name] })).catch((e) => {
    let last = 0
    try { last = Number(sessionStorage.getItem(KEY)) || 0 } catch { /* storage off */ }
    if (isStaleChunk(e) && Date.now() - last > 60000) {
      try { sessionStorage.setItem(KEY, String(Date.now())) } catch { /* storage off */ }
      window.location.reload()
      return new Promise(() => {})
    }
    throw e
  }))
}
