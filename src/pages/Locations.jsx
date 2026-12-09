// Who's where: everyone clocked in right now, on a map and in a list. A position is the phone's latest (if the owner
// has turned sharing on and the person has the field app open), or else the spot where they clocked in.
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { rpc, useLoad } from '../lib/db'
import { useSession } from '../lib/session'
import { Loading, PageHead } from '../components/forms'
import { Empty } from '../components/ui'

const ago = (t) => { const m = Math.max(0, Math.round((Date.now() - new Date(t).getTime()) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago` }
const stale = (p) => p.source === 'live' && Date.now() - new Date(p.at).getTime() > 15 * 60000
const mapsLink = (p) => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`

function LiveMap({ people }) {
  const el = useRef(null), map = useRef(null), layer = useRef(null); const [off, setOff] = useState(false)
  const sig = people.map((p) => `${p.user_id}@${p.lat},${p.lng},${p.source}`).join('|')
  useEffect(() => {
    if (!people.length || !el.current) return undefined
    let live = true
    Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]).then(([{ default: L }]) => {
      if (!live || !el.current) return
      if (!map.current) { map.current = L.map(el.current, { scrollWheelZoom: false }); L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map.current); layer.current = L.layerGroup().addTo(map.current) }
      layer.current.clearLayers()
      for (const p of people) {
        const m = L.circleMarker([p.lat, p.lng], { radius: 10, color: '#fff', weight: 2, fillColor: p.source === 'live' && !stale(p) ? '#16803C' : '#B45309', fillOpacity: 1 }).addTo(layer.current)
        const box = document.createElement('div'), b = document.createElement('strong'), d = document.createElement('div'); b.textContent = p.name; d.textContent = `${p.job} · ${p.source === 'live' ? ago(p.at) : 'where they clocked in'}`; box.append(b, d)
        m.bindPopup(box); m.bindTooltip(p.name, { permanent: people.length <= 12, direction: 'top', offset: [0, -8] })
      }
      const b = L.latLngBounds(people.map((p) => [p.lat, p.lng])); map.current.invalidateSize(); map.current.fitBounds(b.pad(0.3), { maxZoom: 15 })
      setTimeout(() => { if (live && map.current) { map.current.invalidateSize(); map.current.fitBounds(b.pad(0.3), { maxZoom: 15 }) } }, 250)
    }).catch(() => setOff(true))
    return () => { live = false }
  }, [sig]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { map.current?.remove(); map.current = null }, [])
  if (off) return <p className="muted small">The map couldn’t be loaded just now. The list below is current.</p>
  return <div ref={el} className="sitemap" style={{ height: 420, display: people.length ? 'block' : 'none' }} role="application" aria-label="Map of clocked-in employees" />
}

export function Locations() {
  const s = useSession(); const [tick, setTick] = useState(0)
  const { data, loading, error } = useLoad(() => rpc('locations_live'), [tick])
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 60000); return () => clearInterval(t) }, [])
  if (loading && !data) return <Loading />
  if (error) return <Loading error={error} />
  const placed = data.people.filter((p) => p.lat != null && p.lng != null)
  return (
    <div className="stack">
      <PageHead title="Who’s where" sub="Everyone clocked in right now. This page refreshes every minute.">
        <button className="btn" onClick={() => setTick((n) => n + 1)}>Refresh</button>
      </PageHead>
      {!data.sharing && <div className="callout"><strong>Live positions are off.</strong> You see where each person clocked in. To follow them through the day, {s.is('owner') ? <Link to="/settings">turn on “Show clocked-in employees on a map” under Settings, Company</Link> : 'ask an owner to turn on “Show clocked-in employees on a map” under Settings, Company'}. Employees are told on their phone when it is on.</div>}
      {!data.people.length ? <Empty title="Nobody is clocked in">People show here from the moment they clock in until they clock out.</Empty> : <>
        <div className="card" style={{ padding: 8 }}><LiveMap people={placed} />{!placed.length && <p className="muted small" style={{ margin: 8 }}>No positions yet: nobody’s phone has shared one.</p>}</div>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Person</th><th>Job</th><th>Clocked in</th><th>Position</th><th /></tr></thead>
          <tbody>{data.people.map((p) => <tr key={p.user_id}>
            <td data-label="Person"><b>{p.name}</b>{p.phone && <div className="small"><a href={`tel:${p.phone}`}>{p.phone}</a></div>}</td>
            <td data-label="Job"><Link to={`/jobs/${p.job_id}`}>{p.job}</Link><div className="small muted">{p.address}</div></td>
            <td data-label="Clocked in">{new Date(p.clock_in).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</td>
            <td data-label="Position">{p.source === 'live' ? <><span className={`delta ${stale(p) ? 'warn' : 'good'}`}>{stale(p) ? 'Last seen' : 'Live'}</span> {ago(p.at)}{p.accuracy_m != null && <span className="small muted"> · within {p.accuracy_m} m</span>}</> : p.source === 'clock_in' ? <span className="muted">Where they clocked in</span> : <span className="muted">None shared</span>}</td>
            <td className="acts">{p.lat != null && <a className="btn small" href={mapsLink(p)} target="_blank" rel="noreferrer">Open in Maps</a>}</td></tr>)}</tbody></table></div>
        <p className="small muted" style={{ margin: 0 }}>A phone shares its position only while its owner is clocked in with the field app open; one position per person is kept and it is erased at clock-out. Subcontract crews are not tracked.</p></>}
    </div>
  )
}
