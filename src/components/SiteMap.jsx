// A map of street addresses. Each address is looked up once (OpenStreetMap's free search, one a second, as its
// rules ask) and remembered on this device; the map itself is OpenStreetMap drawn with Leaflet, loaded only when
// there is something to show. Addresses that can't be found are listed under the map instead of being guessed.
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

const keyOf = (a) => `ciq-addr:${a.toLowerCase().replace(/\s+/g, ' ').trim()}`
const cached = (a) => { try { return JSON.parse(localStorage.getItem(keyOf(a)) || 'null') } catch { return null } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

async function ask(q) {
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&q=${encodeURIComponent(q)}`, { headers: { Accept: 'application/json' } })
  if (!r.ok) throw new Error(String(r.status))
  const [hit] = await r.json()
  return hit ? { lat: Number(hit.lat), lng: Number(hit.lon) } : null
}
// A street that isn't in the map data yet (a new subdivision, a lot with no number) is placed at its city instead,
// nudged a little so several in one city don't sit on top of each other, and marked as approximate.
const nudge = (a) => { let h = 0; for (const ch of a) h = (h * 31 + ch.charCodeAt(0)) | 0; return [((h & 1023) / 1023 - 0.5) * 0.03, (((h >> 10) & 1023) / 1023 - 0.5) * 0.03] }
async function lookup(a) {
  let out = await ask(a)
  if (!out && a.includes(',')) {
    const city = a.slice(a.indexOf(',') + 1).trim(), had = cached(`city:${city}`)
    let c = had && !had.none ? had : null
    if (!had) { await wait(1100); c = await ask(city); try { localStorage.setItem(keyOf(`city:${city}`), JSON.stringify(c || { none: true })) } catch { /* storage off */ } }
    if (c) { const [dy, dx] = nudge(a); out = { lat: c.lat + dy, lng: c.lng + dx, approx: true } }
  }
  out = out || { none: true }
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
        // one refusal (the free search turns away anything faster than one a second from an office) isn't the end: wait and try once more
        try { found[a] = await lookup(a) } catch { await wait(4000); if (!live) return; try { found[a] = await lookup(a) } catch { if (live) setState('offline'); return } }
        if (live) setPts({ ...found })
        await wait(1100)
      }
      if (live) setState('done')
    })()
    return () => { live = false }
  }, [sig])   // eslint-disable-line react-hooks/exhaustive-deps
  const on = list.filter((p) => pts[p.address] && !pts[p.address].none), off = list.filter((p) => pts[p.address]?.none)
  const onSig = on.map((p) => `${p.key}@${pts[p.address].lat},${pts[p.address].lng}`).join('|')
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
        const m = L.circleMarker([c.lat, c.lng], { radius: 9, color: '#fff', weight: 2, fillColor: p.color || '#1F6FEB', fillOpacity: c.approx ? 0.55 : 1, dashArray: c.approx ? '3 3' : null }).addTo(layer.current)
        const box = document.createElement('div'); const b = document.createElement('strong'); b.textContent = p.label; const d = document.createElement('div'); d.textContent = [p.sub, p.address, c.approx ? 'placed at the city: the street isn’t on the map' : ''].filter(Boolean).join(' · ')
        box.append(b, d)
        if (p.to) { const go = document.createElement('a'); go.href = p.to; go.textContent = 'Open'; go.addEventListener('click', (e) => { e.preventDefault(); nav(p.to) }); box.append(go) }
        m.bindPopup(box); m.bindTooltip(p.label)
      }
      const b = L.latLngBounds(on.map((p) => [pts[p.address].lat, pts[p.address].lng]))
      map.current.invalidateSize(); map.current.fitBounds(b.pad(0.25), { maxZoom: 15 })
      setTimeout(() => { if (live && map.current) { map.current.invalidateSize(); map.current.fitBounds(b.pad(0.25), { maxZoom: 15 }) } }, 250)   // once the page has laid the box out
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
      {on.length > 0 && state === 'offline' && <p className="muted small" style={{ margin: 0 }}>Some addresses couldn’t be looked up just now. They’ll be tried again the next time this page opens.</p>}
      {on.some((p) => pts[p.address].approx) && <p className="small muted" style={{ margin: 0 }}>Fainter pins are placed at the city only, because the street isn’t in the map’s data: {[...new Set(on.filter((p) => pts[p.address].approx).map((p) => p.address))].slice(0, 6).join('; ')}{new Set(on.filter((p) => pts[p.address].approx).map((p) => p.address)).size > 6 ? ' and more' : ''}.</p>}
      {off.length > 0 && <p className="small muted" style={{ margin: 0 }}>Not found on the map: {off.map((p) => p.address).join('; ')}. Check the street and city on those.</p>}
    </div>
  )
}
