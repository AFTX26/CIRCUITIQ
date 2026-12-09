// Sign in, create an account, reset a password, and the first screen after sign-up (accept an invitation, or set up
// the company if you're the first one here).
import { OtherCompanies } from '../components/Companies'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession } from '../lib/session'
import { rpc, useLoad } from '../lib/db'
import { BrandHead, Field, useToast } from '../components/ui'
import { cleanEmail } from '../lib/format'
import { ROLES } from '../lib/constants'

export function AuthPage() {
  const [mode, setMode] = useState('in')
  const [email, setEmail] = useState(''); const [pw, setPw] = useState(''); const [busy, setBusy] = useState(false); const [note, setNote] = useState('')
  const toast = useToast()
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setNote('')
    try {
      const em = cleanEmail(email).toLowerCase()
      if (mode === 'in') {
        const { error } = await supabase.auth.signInWithPassword({ email: em, password: pw })
        if (error) throw new Error(/invalid login/i.test(error.message) ? 'That email and password don’t match.' : /not confirmed/i.test(error.message) ? 'Confirm your email first: open the link we emailed you.' : error.message)
      } else if (mode === 'up') {
        if (pw.length < 10) throw new Error('Use a password of at least 10 characters.')
        const { data, error } = await supabase.auth.signUp({ email: em, password: pw, options: { emailRedirectTo: window.location.origin } })
        if (error) throw new Error(error.message)
        if (!data.session) setNote(`Check ${em} for a confirmation link, then come back and sign in.`)
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(em, { redirectTo: `${window.location.origin}/reset` })
        if (error) throw new Error(error.message)
        setNote(`If ${em} has an account, a reset link is on its way.`)
      }
    } catch (err) { toast(err.message, 'bad') } finally { setBusy(false) }
  }
  return (
    <div className="auth">
      <BrandHead pitch />
      <form className="card" onSubmit={submit}>
        <div><h1>{mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create your account' : 'Reset your password'}</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>{mode === 'up' ? 'Use the email address your invitation was sent to.' : 'Run your electrical contracting company from one place.'}</p></div>
        {note && <div className="callout good">{note}</div>}
        <Field label="Email"><input className="input" type="text" inputMode="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
        {mode !== 'forgot' && <Field label="Password"><input className="input" type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} value={pw} onChange={(e) => setPw(e.target.value)} required /></Field>}
        <button className="btn primary" disabled={busy}>{mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : 'Send reset link'}</button>
        <div className="row between small">
          {mode === 'in' ? <button type="button" className="link-btn" onClick={() => setMode('up')}>Create an account</button> : <button type="button" className="link-btn" onClick={() => setMode('in')}>Back to sign in</button>}
          {mode === 'in' && <button type="button" className="link-btn" onClick={() => setMode('forgot')}>Forgot password?</button>}
        </div>
      </form>
    </div>
  )
}

export function ResetPassword() {
  const [pw, setPw] = useState(''); const [busy, setBusy] = useState(false); const [ready, setReady] = useState(false)
  const toast = useToast(); const nav = useNavigate()
  useEffect(() => {
    supabase?.auth.getSession().then(({ data }) => setReady(Boolean(data.session)))
    const sub = supabase?.auth.onAuthStateChange((ev, sess) => { if (sess) setReady(true) })
    return () => sub?.data.subscription.unsubscribe()
  }, [])
  const save = async (e) => {
    e.preventDefault()
    if (pw.length < 10) { toast('Use a password of at least 10 characters.', 'bad'); return }
    setBusy(true)
    const { error } = await supabase.auth.updateUser({ password: pw })
    setBusy(false)
    if (error) toast(error.message, 'bad'); else { toast('Password changed'); nav('/') }
  }
  return (
    <div className="auth"><BrandHead /><form className="card" onSubmit={save}>
      <h1>Choose a new password</h1>
      {!ready ? <p className="muted">Open this page from the reset link in your email.</p> : <>
        <Field label="New password"><input className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        <button className="btn primary" disabled={busy}>Save password</button></>}
    </form></div>
  )
}

export function Welcome() {
  const s = useSession()
  const toast = useToast()
  const { data: invite, loading } = useLoad(() => rpc('invite_waiting'), [])
  const [company, setCompany] = useState(''); const [name, setName] = useState(''); const [busy, setBusy] = useState(false)
  const run = async (fn) => { setBusy(true); try { await fn(); await s.reload() } catch (e) { toast(e.message, 'bad') } finally { setBusy(false) } }
  if (loading) return <div className="auth"><p className="muted">Loading…</p></div>
  return (
    <div className="auth"><BrandHead /><div className="card">
      {s.inactive ? <><h1>Your login is turned off</h1><p className="muted">Ask your company’s owner to turn it back on.</p><OtherCompanies /></>
        : invite ? <>
          <h1>Join {invite.company}</h1>
          <p className="muted">You’ve been invited as {ROLES[invite.role] || invite.role}.</p>
          <button className="btn primary" disabled={busy} onClick={() => run(() => rpc('invite_accept'))}>Accept invitation</button></>
          : <>
            <h1>Set up your company</h1>
            <p className="muted">If you were invited by your company, sign in with the email the invitation was sent to instead. Signed in as {s.user.email}.</p>
            <Field label="Company name"><input className="input" value={company} onChange={(e) => setCompany(e.target.value)} /></Field>
            <Field label="Your name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <button className="btn primary" disabled={busy || !company.trim()} onClick={() => run(() => rpc('company_bootstrap', { p_company: company, p_name: name }))}>Create company</button></>}
      <button className="link-btn small" onClick={s.signOut}>Sign out</button>
    </div></div>
  )
}
