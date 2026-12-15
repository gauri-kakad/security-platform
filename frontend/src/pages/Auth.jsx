import React, { useState, useEffect } from 'react'
import { Link, useNavigate, useParams, useLocation } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuth } from '../context/AuthContext'
import api, { errorText } from '../utils/api'
import { Field, Tabs } from '../components/ui'

const Frame = ({ title, sub, children }) => (
  <div className="auth">
    <section className="auth-art">
      <div className="rings"><i /><i /><i /></div>
      <h2>Presence you can verify.<br />Activity you can explain.</h2>
      <p>Ultrasonic attendance with device trust and security intelligence, for colleges and companies.</p>
    </section>
    <section className="auth-form"><div><h1>{title}</h1><p className="muted">{sub}</p>{children}</div></section>
  </div>
)

function useSubmit(fn) {
  const [busy, setBusy] = useState(false)
  return [busy, async e => { e.preventDefault(); setBusy(true); try { await fn() } catch (err) { toast.error(errorText(err)) } finally { setBusy(false) } }]
}

export function Login() {
  const { login } = useAuth()
  const [f, setF] = useState({ email: '', password: '' })
  const [busy, submit] = useSubmit(() => login(f.email, f.password))
  const location = useLocation()
  return (
    <Frame title="Sign in" sub="Use your platform account.">
      <form className="stack" onSubmit={submit}>
        <Field label="Email"><input className="input" type="email" required autoComplete="username" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Password"><input className="input" type="password" required autoComplete="current-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} /></Field>
        <button className="btn" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <p className="muted">New here? <Link to="/register" state={location.state}>Create an account</Link></p>
    </Frame>
  )
}

export function Register() {
  const { register } = useAuth()
  const [mode, setMode] = useState('join_org')
  const [f, setF] = useState({ name: '', title: '', email: '', password: '', orgName: '', orgType: 'college', orgCode: '', inviteCode: '', identifier: '' })
  const set = k => e => setF(p => ({ ...p, [k]: e.target.value }))
  const [busy, submit] = useSubmit(() => register({ ...f, mode }))
  const location = useLocation()
  const input = (k, label, props = {}) => <Field label={label}><input className="input" value={f[k]} onChange={set(k)} {...props} /></Field>
  return (
    <Frame title="Create account" sub="An account does not enrol you in any session. You join each session yourself.">
      <Tabs value={mode} onChange={setMode} tabs={[['join_org', 'Join organization'], ['invite', 'I have an invitation'], ['create_org', 'New organization']]} />
      <form className="stack" onSubmit={submit}>
        <div className="grid2">{input('name', 'Full name', { required: true })}{input('title', 'Title (optional)', { placeholder: 'Prof., Dr.' })}</div>
        {input('email', 'Email', { type: 'email', required: true })}
        {input('password', 'Password', { type: 'password', required: true, minLength: 6 })}
        {mode === 'join_org' && <div className="grid2">{input('orgCode', 'Organization code', { required: true })}{input('identifier', 'Student / employee ID')}</div>}
        {mode === 'invite' && <div className="grid2">{input('inviteCode', 'Invitation code', { required: true })}{input('identifier', 'Student / employee ID')}</div>}
        {mode === 'create_org' && <div className="grid2">{input('orgName', 'Organization name', { required: true })}
          <Field label="Type"><select className="input" value={f.orgType} onChange={set('orgType')}><option value="college">College / university</option><option value="company">Company</option></select></Field></div>}
        <button className="btn" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
      </form>
      <p className="muted">Already registered? <Link to="/login" state={location.state}>Sign in</Link></p>
    </Frame>
  )
}

/** Join a session (by code or link), or an organization. Also the first screen for accounts with no organization. */
export function Join() {
  const { code: fromLink } = useParams()
  const { membership, refresh, switchOrg, logout } = useAuth()
  const [code, setCode] = useState(fromLink || '')
  const [orgCode, setOrgCode] = useState('')
  const [identifier, setIdentifier] = useState('')
  const [result, setResult] = useState(null)
  const [org, setOrg] = useState({ name: '', type: 'college' })
  const navigate = useNavigate()
  useEffect(() => { if (fromLink) setCode(fromLink) }, [fromLink])

  const enter = async id => { localStorage.setItem('orgId', id); await refresh(); switchOrg(id) }
  const [busyS, joinSession] = useSubmit(async () => { const { data } = await api.post('/sessions/join', { code }); await enter(data.orgId); setResult(data) })
  const [busyO, joinOrg] = useSubmit(async () => { const { data } = await api.post('/orgs/join', { code: orgCode, identifier }); await enter(data.orgId); toast.success('Organization joined') })
  const [busyC, createOrg] = useSubmit(async () => { const { data } = await api.post('/orgs', org); await enter(data.orgId); navigate('/') })

  return (
    <div className="narrow">
      <div className="row between"><h1>Join</h1><div className="row">{membership && <Link className="btn ghost sm" to="/">Back to {membership.name}</Link>}<button className="btn ghost sm" onClick={logout}>Sign out</button></div></div>
      <section className="panel">
        <h3>Join a session</h3>
        <form className="row" onSubmit={joinSession}>
          <input className="input code-input" placeholder="SESSION CODE" required value={code} onChange={e => setCode(e.target.value.toUpperCase())} />
          <button className="btn" disabled={busyS}>Join session</button>
        </form>
        {result && (
          <div className="notice">
            <b>{result.session.title}</b><br />Created by {result.session.creator.name} ({result.session.creator.roleLabel})<br />
            Registration: <b>{result.registrationStatus}</b> · Attendance: <b>{result.attendanceStatus === 'present' ? 'present' : 'not verified'}</b>
            <p className="muted">{result.registrationStatus === 'pending' ? 'Waiting for the creator to approve you.' : 'Joining does not mark you present. Complete ultrasonic verification when the session is live.'}</p>
            <Link className="btn sm" to="/attendance">Go to my sessions</Link>
          </div>
        )}
      </section>
      <section className="panel">
        <h3>Join an organization</h3>
        <form className="stack" onSubmit={joinOrg}>
          <div className="grid2"><input className="input" placeholder="Organization or invitation code" required value={orgCode} onChange={e => setOrgCode(e.target.value)} />
            <input className="input" placeholder="Student / employee ID" value={identifier} onChange={e => setIdentifier(e.target.value)} /></div>
          <button className="btn ghost" disabled={busyO}>Join organization</button>
        </form>
      </section>
      <details className="panel"><summary>Create a new organization</summary>
        <form className="row" onSubmit={createOrg}>
          <input className="input" placeholder="Name" required value={org.name} onChange={e => setOrg({ ...org, name: e.target.value })} />
          <select className="input" value={org.type} onChange={e => setOrg({ ...org, type: e.target.value })}><option value="college">College</option><option value="company">Company</option></select>
          <button className="btn ghost" disabled={busyC}>Create</button>
        </form>
      </details>
    </div>
  )
}
