// When a screen throws while drawing, React would otherwise take the whole app off the page. This keeps the menu
// and shows a short message in place of the broken screen, reports the error (lib/report.js), and clears itself
// when the user goes to another screen.
import { Component } from 'react'
import { useLocation } from 'react-router-dom'
import { report } from '../lib/report'
import { isStaleChunk } from '../lib/chunks'

class Boundary extends Component {
  state = { error: null }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error, info) { report('render', error, info?.componentStack || '') }
  componentDidUpdate(prev) { if (this.state.error && prev.path !== this.props.path) this.setState({ error: null }) }
  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const updated = isStaleChunk(error) || error.stale
    return (
      <div className="page">
        <div className="empty" role="alert">
          <h2>{updated ? 'The app was just updated' : 'This screen hit a problem'}</h2>
          <p>{updated ? 'Reload to get the new version, then carry on.' : 'Reload to carry on. Anything you already saved is safe. If it keeps happening, tell the office what you were doing.'}</p>
          <p style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 14 }}>
            <button className="btn primary" onClick={() => window.location.reload()}>Reload</button>
            {!updated && <a className="btn" href="/">Go to the start</a>}
          </p>
        </div>
      </div>
    )
  }
}

export function ScreenBoundary({ children }) {
  const { pathname } = useLocation()
  return <Boundary path={pathname}>{children}</Boundary>
}
