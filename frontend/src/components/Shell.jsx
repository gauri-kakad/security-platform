import React, { useState, useEffect } from 'react'
import { NavLink, Link, useNavigate, useLocation } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuth } from '../context/AuthContext'
import api, { errorText } from '../utils/api'
import { useFetch, useSocketEvent, Modal, when } from './ui'

export function modulesFor(role, labels) {
  const all = [
    ['/', 'Overview', ['admin', 'creator', 'participant', 'analyst']],
    ['/attendance', 'Attendance', ['admin', 'creator', 'participant']],
    ['/history', 'My records', ['participant']],
    ['/devices', 'Device observatory', ['admin', 'analyst']],
    ['/threats', 'Threat center', ['admin', 'analyst']],
    ['/incidents', 'Incidents', ['admin', 'analyst']],
    ['/research', 'Research lab', ['admin', 'analyst', 'creator']],
    ['/reports', 'Reports', ['admin', 'analyst', 'creator']],
    ['/roster', `${labels.participant || 'Participant'} roster`, ['creator']],
    ['/admin', 'Administration', ['admin']],
    ['/privacy', 'My security & privacy', ['participant', 'creator', 'analyst']],
  ]
  return all.filter(([, , roles]) => roles.includes(role)).map(([to, label]) => ({ to, label }))
}

function Palette({ items, onClose }) {
  const [q, setQ] = useState('')
  const [i, setI] = useState(0)
  const go = useNavigate()
  const list = items.filter(x => x.label.toLowerCase().includes(q.toLowerCase()))
  const pick = x => { if (x) { go(x.to); onClose() } }
  return (
    <Modal title="Go to" onClose={onClose}>
      <input autoFocus className="input" placeholder="Type a page or session name" value={q} onChange={e => { setQ(e.target.value); setI(0) }}
        onKeyDown={e => { if (e.key === 'ArrowDown') setI(v => Math.min(v + 1, list.length - 1)); if (e.key === 'ArrowUp') setI(v => Math.max(v - 1, 0)); if (e.key === 'Enter') pick(list[i]) }} />
      <ul className="palette">{list.slice(0, 12).map((x, n) => <li key={x.to}><button className={n === i ? 'on' : ''} onClick={() => pick(x)}>{x.label}</button></li>)}</ul>
    </Modal>
  )
}

export default function Shell({ children }) {
  const { user, membership, memberships, role, labels, switchOrg, logout, socket } = useAuth()
  const [menu, setMenu] = useState('')
  const [palette, setPalette] = useState(false)
  const [reauth, setReauth] = useState(false)
  const [password, setPassword] = useState('')
  const [online, setOnline] = useState(true)
  const location = useLocation()
  const navigate = useNavigate()
  const notes = useFetch('/me/notifications')
  const sessions = useFetch(membership && ['admin', 'creator'].includes(role) ? '/sessions?limit=20' : null)
  const modules = modulesFor(role, labels)

  useEffect(() => setMenu(''), [location.pathname])
  useEffect(() => {
    const key = e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true) } }
    const need = () => setReauth(true)
    window.addEventListener('keydown', key)
    window.addEventListener('reauth-required', need)
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('reauth-required', need) }
  }, [])
  useEffect(() => {
    if (!socket) return
    const up = () => { setOnline(true); if (membership && ['admin', 'analyst'].includes(role)) socket.emit('security:subscribe', { orgId: membership.orgId }) }
    const down = () => setOnline(false)
    if (socket.connected) up()
    socket.on('connect', up); socket.on('disconnect', down)
    return () => { socket.off('connect', up); socket.off('disconnect', down) }
  }, [socket, membership?.orgId, role])
  useSocketEvent('notification:new', n => { toast(n.text, { id: n.id }); notes.reload() })

  const confirm = async e => {
    e.preventDefault()
    try { await api.post('/auth/reauth', { password }); setReauth(false); setPassword(''); toast.success('Identity confirmed. Repeat your last action.') } catch (err) { toast.error(errorText(err)) }
  }
  const items = [...modules, ...(sessions.data?.sessions || []).map(s => ({ to: `/attendance/${s.sessionId}`, label: `Session: ${s.title}` }))]
  const unread = notes.data?.unread || 0

  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand"><span className="mark" />{membership?.name || 'Attendance & Trust'}</Link>
        {memberships.length > 1 && (
          <select className="input org-switch" aria-label="Organization" value={membership?.orgId || ''} onChange={e => { switchOrg(e.target.value); navigate('/') }}>
            {memberships.map(m => <option key={m.orgId} value={m.orgId}>{m.name}</option>)}
          </select>
        )}
        <span className="grow" />
        {!online && <span className="badge amber">reconnecting…</span>}
        <button className="btn ghost sm hide-sm" onClick={() => setPalette(true)}>Search <kbd>Ctrl K</kbd></button>
        <div className="pop">
          <button className="btn ghost sm" onClick={() => { setMenu(m => m === 'notes' ? '' : 'notes'); if (unread) api.post('/me/notifications/read').then(notes.reload) }}>Alerts{unread > 0 && <b className="dot">{unread}</b>}</button>
          {menu === 'notes' && <div className="menu wide">{notes.data?.notifications.length ? notes.data.notifications.map(n => <Link key={n._id} to={n.link || '/'}><span>{n.text}</span><small className="muted">{when(n.createdAt)}</small></Link>) : <span className="muted pad">No notifications</span>}</div>}
        </div>
        <div className="pop">
          <button className="btn ghost sm" onClick={() => setMenu(m => m === 'me' ? '' : 'me')}>{user.name.split(' ')[0]}</button>
          {menu === 'me' && <div className="menu"><span className="pad"><b>{[user.title, user.name].filter(Boolean).join(' ')}</b><br /><small className="muted">{labels[role]}</small></span><Link to="/join">Join with a code</Link><Link to="/privacy">My security & privacy</Link><button onClick={logout}>Sign out</button></div>}
        </div>
      </header>
      <nav className="modules" aria-label="Modules">{modules.map(m => <NavLink key={m.to} to={m.to} end={m.to === '/'}>{m.label}</NavLink>)}</nav>
      {membership?.status !== 'active' && membership && <div className="banner">Your access in this organization is {membership.status}. Contact an administrator.</div>}
      <main key={membership?.orgId}>{children}</main>
      {palette && <Palette items={items} onClose={() => setPalette(false)} />}
      {reauth && (
        <Modal title="Confirm it is you" onClose={() => setReauth(false)}>
          <p className="muted">An administrator or a security rule asked for additional authentication.</p>
          <form onSubmit={confirm} className="stack"><input autoFocus className="input" type="password" placeholder="Password" value={password} onChange={e => setPassword(e.target.value)} required /><button className="btn">Confirm</button></form>
        </Modal>
      )}
    </>
  )
}
