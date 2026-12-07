// Job-site weather for Home and the client Overview: now, the next 7 days, and a heads-up for the first rainy day.
// Forecasts come from Open-Meteo (free, no key). Only the site's rounded location (about a kilometer) is sent, never an
// address or a name. A forecast is kept on this device for 30 minutes so moving around the app doesn't refetch it.
import { useEffect, useState } from 'react'

const KEEP_MS = 30 * 60 * 1000
const round = (n) => Math.round(Number(n) * 100) / 100

// WMO weather codes → our five pictures and words.
export function wxKind(code) {
  const c = Number(code)
  if (c >= 95) return 'storm'
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'snow'
  if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) return 'rain'
  if (c === 0 || c === 1) return 'sun'
  return 'cloud'
}
const WORDS = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Cloudy', 45: 'Fog', 48: 'Fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Showers', 81: 'Showers', 82: 'Heavy showers',
  85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorms', 96: 'Thunderstorms, hail', 99: 'Thunderstorms, hail',
}
export const wxWords = (code) => WORDS[Number(code)] || 'Cloudy'

export function WxIcon({ kind, size = 20, label }) {
  const p = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round', ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }) }
  if (kind === 'sun') return <svg {...p}><circle cx="12" cy="12" r="4" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" /></svg>
  if (kind === 'rain') return <svg {...p}><path d="M7 14h10a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 14z" /><path d="M8 17l-1 3M12 17l-1 3M16 17l-1 3" /></svg>
  if (kind === 'storm') return <svg {...p}><path d="M7 14h10a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 14z" /><path d="m12.5 15-2 3.5h3l-2 3.5" /></svg>
  if (kind === 'snow') return <svg {...p}><path d="M7 14h10a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 14z" /><path d="M8 18h.01M12 20h.01M16 18h.01M10 22h.01M14 22h.01" /></svg>
  return <svg {...p}><path d="M7 18h10a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.6 1.6A3.2 3.2 0 0 0 7 18z" /></svg>
}

export function useForecast(lat, lng) {
  const [wx, setWx] = useState(null)
  const [err, setErr] = useState(false)
  useEffect(() => {
    if (lat == null || lng == null) { setWx(null); return }
    const la = round(lat), lo = round(lng)
    const key = `ciq-wx:${la},${lo}`
    try {
      const hit = JSON.parse(localStorage.getItem(key) || 'null')
      if (hit && Date.now() - hit.at < KEEP_MS) { setWx(hit.data); return }
    } catch { /* storage off: fetch */ }
    let live = true
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}`
      + '&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code,precipitation_probability'
      + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
      + '&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=7'
    fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then((j) => {
      const days = (j.daily?.time || []).map((d, i) => ({
        date: d, code: j.daily.weather_code[i], hi: Math.round(j.daily.temperature_2m_max[i]), lo: Math.round(j.daily.temperature_2m_min[i]),
        rain: j.daily.precipitation_probability_max?.[i] ?? null,
      }))
      const c = j.current || {}
      const data = { now: { temp: Math.round(c.temperature_2m), code: c.weather_code, wind: Math.round(c.wind_speed_10m), humidity: c.relative_humidity_2m, rain: c.precipitation_probability ?? days[0]?.rain ?? null }, days }
      try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), data })) } catch { /* storage off */ }
      if (live) { setWx(data); setErr(false) }
    }).catch(() => { if (live) setErr(true) })
    return () => { live = false }
  }, [lat, lng])
  return { wx, err }
}

const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' }

// "Celina, TX 75009" → { city: 'Celina', state: 'TX' }. Takes "City, ST", "City, ST ZIP" or "City ST ZIP".
export function parsePlace(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  if (!t) return null
  const m = t.match(/^(.*?)[,\s]+([A-Za-z]{2})(?:\s+\d{5}(?:-\d{4})?)?$/)
  if (m && STATES[m[2].toUpperCase()]) return { city: m[1].replace(/,$/, '').split(',').pop().trim(), state: m[2].toUpperCase() }
  return { city: t.replace(/\s+\d{5}(-\d{4})?$/, '').replace(/,$/, '').trim(), state: '' }
}

// Where a place is (the town is plenty for weather), from Open-Meteo's free place search. Kept on this device.
export function usePlaceCoords(text, skip = false) {
  const [c, setC] = useState(null)
  useEffect(() => {
    const p = skip ? null : parsePlace(text)
    if (!p?.city) { setC(null); return undefined }
    const key = `ciq-geo:${p.city.toLowerCase()},${p.state}`
    try { const hit = JSON.parse(localStorage.getItem(key) || 'null'); if (hit) { setC(hit); return undefined } } catch { /* storage off */ }
    let live = true
    fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(p.city)}&count=10&language=en&format=json&countryCode=US`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => {
        const list = j.results || []
        const hit = (p.state ? list.find((x) => x.admin1 === STATES[p.state]) : null) || list[0]
        if (!hit) { if (live) setC(null); return }
        const out = { lat: hit.latitude, lng: hit.longitude, place: `${hit.name}${p.state ? `, ${p.state}` : hit.admin1 ? `, ${hit.admin1}` : ''}` }
        try { localStorage.setItem(key, JSON.stringify(out)) } catch { /* storage off */ }
        if (live) setC(out)
      }).catch(() => { if (live) setC(null) })
    return () => { live = false }
  }, [text, skip])
  return c
}

const dayName = (iso, long) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: long ? 'long' : 'short' })

// place = "Celina, TX"; siteOn(dateISO) → what's happening on site that day (for the rain heads-up), or ''.
// lat/lng when the place is on the map; otherwise `where` (an address or "City, ST") is looked up by town.
export function WeatherCard({ lat, lng, place, where, siteOn, title = 'Weather', empty }) {
  const hasPin = lat != null && lng != null
  const found = usePlaceCoords(where, hasPin)
  const la = hasPin ? lat : found?.lat, lo = hasPin ? lng : found?.lng
  const { wx, err } = useForecast(la, lo)
  if (la == null || lo == null) {
    // An address is on file but the town couldn't be looked up (offline, or the lookup is still running).
    const town = !hasPin && parsePlace(where)?.city
    return town ? <section className="card wx"><h2 className="wx-h">{title} · {town}</h2><p className="small muted" style={{ marginTop: 10 }}>The forecast isn’t available right now.</p></section> : (empty || null)
  }
  if (!place && found) place = found.place
  const wet = wx?.days.find((d) => d.rain != null && d.rain >= 50)
  const wetIdx = wet ? wx.days.indexOf(wet) : -1
  const onSite = wet && siteOn ? siteOn(wet.date) : ''
  return (
    <section className="card wx" aria-labelledby="wx-h">
      <h2 id="wx-h" className="wx-h">{title}{place ? ` · ${place}` : ''}</h2>
      {err && !wx ? <p className="small muted" style={{ marginTop: 10 }}>The forecast couldn’t be loaded right now.</p> : !wx ? <p className="small faint" style={{ marginTop: 10 }}>Loading the forecast…</p> : (
        <>
          <div className="wx-now">
            <span className={`wx-big k-${wxKind(wx.now.code)}`}><WxIcon kind={wxKind(wx.now.code)} size={46} /></span>
            <div>
              <div className="wx-temp">{wx.now.temp}°</div>
              <div className="small" style={{ color: 'var(--ink-2)' }}>{wxWords(wx.now.code)} · High {wx.days[0]?.hi}° · Low {wx.days[0]?.lo}°</div>
            </div>
            <div className="wx-side small muted">Wind {wx.now.wind} mph<br />Humidity {wx.now.humidity}%<br />Rain {wx.days[0]?.rain ?? 0}%</div>
          </div>
          <ol className="wx-week" aria-label="Next 7 days">
            {wx.days.map((d, i) => {
              const k = wxKind(d.code)
              return (
                <li key={d.date} className={`k-${k} ${i === 0 ? 'today' : ''} ${i === wetIdx ? 'wet' : ''}`}>
                  <span className="dn">{i === 0 ? 'Today' : dayName(d.date)}</span>
                  <span className="ic"><WxIcon kind={k} label={`${wxWords(d.code)}${d.rain != null ? `, ${d.rain}% chance of rain` : ''}`} /></span>
                  <b>{d.hi}°</b>
                  <span className="lo">{d.lo}°</span>
                </li>
              )
            })}
          </ol>
          {wet && (
            <p className="wx-note">
              <b>{wetIdx === 0 ? 'Today' : wetIdx === 1 ? 'Tomorrow' : dayName(wet.date, true)}, {wet.rain}% rain</b>
              {onSite ? ` during ${onSite}.` : '.'}
            </p>
          )}
        </>
      )}
    </section>
  )
}
