// Ask CircuitIQ: a question box that answers from this company's own figures. The answer is written by the server
// function "ai-ask", which only sees what the signed-in role may open and cannot change anything.
import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { rpc, useLoad } from '../lib/db'
import { useSession } from '../lib/session'
import { PageHead } from '../components/forms'
import { Icon } from '../components/ui'

const IDEAS = {
  money: ['Which jobs are at risk of going over budget?', 'Who owes us money, and how late is it?', 'Where did job costs go this year?', 'What should I look at first this week?'],
  ops: ['Which crews have room next week?', 'Which work orders are running past their target dates?', 'What is scheduled for the next 7 days?'],
  sales: ['Which leads need a follow-up?', 'What is the open pipeline worth?'],
}

async function ask(question, history) {
  const { data, error } = await supabase.functions.invoke('ai-ask', { body: { question, history } })
  if (error) {
    let msg = ''
    try { msg = (await error.context?.json?.())?.error || '' } catch { /* no body */ }
    throw new Error(msg || (/not found|404/i.test(error.message || '') ? 'The assistant isn’t set up on the server yet.' : 'The assistant couldn’t be reached. Check the connection and try again.'))
  }
  if (data?.error) throw new Error(data.error)
  return data?.answer || ''
}

export function Intelligence() {
  const s = useSession(); const [turns, setTurns] = useState([]); const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('')
  const end = useRef(null); const owner = s.is('owner')
  const usage = useLoad(() => (owner ? rpc('ai_usage_month') : Promise.resolve(null)), [turns.length])
  useEffect(() => { end.current?.scrollIntoView?.({ block: 'nearest' }) }, [turns.length, busy])
  const ideas = [...(s.is('owner', 'pm', 'accounting') ? IDEAS.money : []), ...(s.is('owner', 'pm', 'scheduler', 'accounting') ? IDEAS.ops : []), ...(s.is('owner', 'estimator', 'pm') ? IDEAS.sales : [])]
  const send = async (question) => {
    const qn = (question ?? text).trim(); if (qn.length < 3 || busy) return
    setErr(''); setBusy(true); setText(''); const before = turns; setTurns([...before, { role: 'user', content: qn }])
    try { const answer = await ask(qn, before); setTurns([...before, { role: 'user', content: qn }, { role: 'assistant', content: answer }]) }
    catch (e) { setErr(e.message); setTurns(before); setText(qn) }
    setBusy(false)
  }
  return (
    <div className="stack ask">
      <PageHead title="Ask CircuitIQ" sub="Answers from your own jobs, schedule and books. It reads only what your role can open, and it can’t change anything." />
      <div className="ask-hero">
        <form className="ask-box" onSubmit={(e) => { e.preventDefault(); send() }}>
          {Icon.search}<input value={text} onChange={(e) => setText(e.target.value)} placeholder="Which jobs are at risk of going over budget?" aria-label="Your question" maxLength={1000} disabled={busy} />
          <button className="btn primary" disabled={busy || text.trim().length < 3}>{Icon.send}{busy ? 'Working…' : 'Ask'}</button>
        </form>
        {!turns.length && <div className="ask-ideas" aria-label="Questions to try">{ideas.map((i) => <button key={i} type="button" className="btn small" disabled={busy} onClick={() => send(i)}>{i}</button>)}</div>}
      </div>
      {err && <div className="callout bad" role="alert">{err}</div>}
      {turns.length > 0 && (
        <div className="ask-thread" aria-live="polite">
          {turns.map((t, i) => <div key={i} className={`ask-turn ${t.role}`}><div className="ask-who">{t.role === 'user' ? 'You' : 'CircuitIQ'}</div><div className="ask-text">{t.content}</div></div>)}
          {busy && <div className="ask-turn assistant"><div className="ask-who">CircuitIQ</div><div className="ask-text muted">Reading your figures…</div></div>}
          <div ref={end} />
          {!busy && <div className="row"><button type="button" className="btn small ghost" onClick={() => { setTurns([]); setErr('') }}>Start over</button><span className="small muted">Check a figure against its page before acting on it.</span></div>}
        </div>)}
      {owner && usage.data && <p className="small muted" style={{ margin: 0 }}>This month: {usage.data.questions} of {usage.data.limit} questions used{usage.data.people?.length ? ` (${usage.data.people.map((p) => `${p.name} ${p.questions}`).join(', ')})` : ''}. Each question is charged to your Anthropic account.</p>}
    </div>
  )
}
