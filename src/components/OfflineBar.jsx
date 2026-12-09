// A strip at the top of the field app: no signal, what is waiting to send, and anything the office's system refused.
import { useOutbox } from '../lib/offline'

const at = (iso) => new Date(iso).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
export function OfflineBar() {
  const o = useOutbox(); const waiting = o.items.filter((x) => !x.error), bad = o.items.filter((x) => x.error)
  if (o.online && !o.items.length) return null
  return (
    <div className="offbar" role="status">
      {!o.online && <div><b>No connection.</b> You can still clock in and out and send reports. {waiting.length ? '' : 'They go when you have signal. '}Photos need signal.</div>}
      {waiting.length > 0 && <div className="row between" style={{ gap: 8 }}><span>{waiting.length} waiting to send: {waiting.map((x) => `${x.label} (${at(x.at)})`).join(', ')}</span>{o.online && <button className="btn small" onClick={() => o.flush()}>Send now</button>}</div>}
      {bad.map((x) => <div key={x.id} className="row between" style={{ gap: 8 }}><span><b>{x.label} from {at(x.at)} wasn’t recorded:</b> {x.error} Tell the office.</span><button className="btn small" onClick={() => o.drop(x.id)}>Dismiss</button></div>)}
    </div>
  )
}
