// A map of street addresses. Each address is looked up once (OpenStreetMap's free search, one a second, as its
// rules ask) and remembered on this device; the map itself is OpenStreetMap drawn with Leaflet, loaded only when
// there is something to show. Addresses that can't be found are listed under the map instead of being guessed.
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

const keyOf = (a) => `ciq-addr:${a.toLowerCase().replace(/\s+/g, ' ').trim()}`
const cached = (a) => { try { return JSON.parse(localStorage.getItem(keyOf(a)) || 'null') } catch { return null } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function lookup(a) {
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&q=${encodeURIComponent(a)}`, { headers: { Accept: 'application/json' } })
  if (!r.ok) throw new Error(String(r.status))
  const [hit] = await r.json()
  const out = hit ? { lat: Number(hit.lat), lng: Number(hit.lon) } : { none: true }
  try { localStorage.setItem(keyOf(a), JSON.stringify(out)) } catch { /* storage off */ }
  return out
}

// places: [{ key, address, label, sub, to, color }]
export function SiteMap({ places, height = 320, label = 'Map of this customer’s addresses', empty = 'No addresses yet. Put an address on a job or a lead and it shows up here.', offline = 'The map couldn’t be reached just now. The addresses are in the list below.' }) {
  const nav = useNavigate(); const el = useRef(null); const map = useRef(null); const layer = useRef(null)
  const [pts, setPts] = useState({}); const [state, setState] = useState('idle')
  const list = places.filter((p) => p.address); const sig = list.map((p) => p.address).join('|')
  useEffect(() => {
    let live = true; const found = {}; const todo = []
    for (const a of new Set(list.map((p) => p.address))) { const c = cached(a); if (c) found[a] = c; else todo.push(a) }
    setPts(found); setState(todo.length ? 'looking' : 'done')
    ;(async () => {
      for (const a of todo) {
        if (!live) return
        try { found[a] = await lookup(a); if (live) setPts({ ...found }) } catch { if (live) setState('offline'); return }
        await wait(1100)
      }
      if (live) setState('done')
    })()
    return () => { live = false }
  }, [sig])   // eslint-disable-line react-hooks/exhaustive-deps
  const on = list.filter((p) => pts[p.address] && !pts[p.address].none), off = list.filter((p) => pts[p.address]?.none)
  const onSig = on.map((p) => p.key).join('|')
  useEffect(() => {
    if (!on.length || !el.current) return undefined
    let live = true
    Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]).then(([{ default: L }]) => {
      if (!live || !el.current) return
      if (!map.current) {
        map.current = L.map(el.current, { scrollWheelZoom: false })
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map.current)
        layer.current = L.layerGroup().addTo(map.current)
      }
      layer.current.clearLayers()
      for (const p of on) {
        const c = pts[p.address]
        const m = L.circleMarker([c.lat, c.lng], { radius: 9, color: '#fff', weight: 2, fillColor: p.color || '#1F6FEB', fillOpacity: 1 }).addTo(layer.current)
        const box = document.createElement('div'); const b = document.createElement('strong'); b.textContent = p.label; const d = document.createElement('div'); d.textContent = [p.sub, p.address].filter(Boolean).join(' · ')
        box.append(b, d)
        if (p.to) { const go = document.createElement('a'); go.href = p.to; go.textContent = 'Open'; go.addEventListener('click', (e) => { e.preventDefault(); nav(p.to) }); box.append(go) }
        m.bindPopup(box); m.bindTooltip(p.label)
      }
      const b = L.latLngBounds(on.map((p) => [pts[p.address].lat, pts[p.address].lng]))
      map.current.fitBounds(b.pad(0.25), { maxZoom: 15 })
    }).catch(() => setState('offline'))
    return () => { live = false }
  }, [onSig])   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { map.current?.remove(); map.current = null }, [])
  if (!list.length) return <p className="muted small" style={{ margin: 0 }}>{empty}</p>
  return (
    <div className="stack gap-s">
      <div ref={el} className="sitemap" style={{ height, display: on.length ? 'block' : 'none' }} role="application" aria-label={label} />
      {!on.length && <p className="muted small" style={{ margin: 0 }}>{state === 'offline' ? offline : state === 'looking' ? 'Finding the addresses…' : 'None of the addresses could be placed on the map.'}</p>}
      {on.length > 0 && state === 'looking' && <p className="muted small" style={{ margin: 0 }}>Finding the rest of the addresses…</p>}
      {off.length > 0 && <p className="small muted" style={{ margin: 0 }}>Not found on the map: {off.map((p) => p.address).join('; ')}. Check the street and city on those.</p>}
    </div>
  )
}
