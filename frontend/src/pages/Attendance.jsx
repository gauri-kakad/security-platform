import React, { useState, useEffect, useRef } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuth } from '../context/AuthContext'
import api, { errorText, download } from '../utils/api'
import { useUltrasonicEmitter } from '../hooks/useUltrasonic'
import { useFetch, useSocketEvent, Async, Badge, DataTable, Empty, Field, Modal, PageHead, Pager, TrustDial, Sim, when } from '../components/ui'

const act = async (fn, ok) => { try { const r = await fn(); if (ok) toast.success(ok); return r } catch (e) { toast.error(errorText(e)) } }

export function Attendance() {
  const { role } = useAuth()
  return role === 'participant' ? <MySessions /> : <CreatorWorkspace />
}

function MySessions() {
  const q = useFetch('/sessions/mine')
  useSocketEvent('session:new', q.reload)
  useSocketEvent('session:ended', q.reload)
  useSocketEvent('participant:status', q.reload)
  useSocketEvent('notification:new', q.reload)
  return (
    <>
      <PageHead title="My sessions" sub="Registration and attendance are tracked separately."><Link className="btn" to="/join">Join with a code</Link></PageHead>
      <Async q={q}>{({ sessions }) => sessions.length ? (
        <div className="tickets">{sessions.map(s => (
          <article key={s.sessionId} className={s.isActive ? 'live' : ''}>
            <div><h3>{s.title}</h3><p>{s.class} · {s.subject}</p><p className="muted">Created by {s.creator.name}{s.creator.roleLabel && `, ${s.creator.roleLabel}`}</p></div>
            <div className="stub">
              <span>Registration <Badge>{s.registrationStatus}</Badge></span>
              <span>Attendance <Badge>{s.attendanceStatus}</Badge></span>
              <Badge>{s.state}</Badge>
              {s.isActive && s.registrationStatus !== 'pending' && s.attendanceStatus !== 'present' && <Link className="btn" to={`/attendance/verify/${s.sessionId}`}>Verify attendance</Link>}
            </div>
          </article>
        ))}</div>
      ) : <Empty>You have not joined any session yet.</Empty>}</Async>
    </>
  )
}

function CreatorWorkspace() {
  const { labels } = useAuth()
  const [filter, setFilter] = useState({ q: '', state: '', sort: 'newest', page: 1 })
  const q = useFetch(`/sessions?limit=10&page=${filter.page}&sort=${filter.sort}&state=${filter.state}&q=${encodeURIComponent(filter.q)}`)
  const units = useFetch('/orgs/units')
  const known = useFetch('/teacher/classes')
  const [f, setF] = useState({ title: '', unitId: '', class: '', subject: '', durationMinutes: 60, joinPolicy: 'auto', enrollUnit: false })
  const set = k => e => setF(p => ({ ...p, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))
  const navigate = useNavigate()
  const patch = p => setFilter(x => ({ ...x, page: 1, ...p }))
  const create = async e => {
    e.preventDefault()
    const r = await act(() => api.post('/sessions', f), 'Session created. Share the code, then start the signal.')
    if (r) navigate(`/attendance/${r.data.session.sessionId}`)
  }
  return (
    <>
      <PageHead title="Attendance workspace" sub={`Create a ${labels.session?.toLowerCase()}; people who join with the code appear automatically.`} />
      <div className="split reverse">
        <aside className="panel">
          <h3>New session</h3>
          <form className="stack" onSubmit={create}>
            <Field label="Title (optional)"><input className="input" value={f.title} onChange={set('title')} /></Field>
            <Field label={labels.unit}>
              <select className="input" value={f.unitId} onChange={set('unitId')}><option value="">Type a name instead…</option>{units.data?.units.map(u => <option key={u.id} value={u.id}>{u.name} ({u.members})</option>)}</select>
              {!f.unitId && <input className="input" list="classes" placeholder={`${labels.unit} name`} required value={f.class} onChange={set('class')} />}
              <datalist id="classes">{known.data?.classes.map(c => <option key={c} value={c} />)}</datalist>
            </Field>
            <Field label={labels.topic}><input className="input" list="subjects" required value={f.subject} onChange={set('subject')} /><datalist id="subjects">{known.data?.subjects.map(c => <option key={c} value={c} />)}</datalist></Field>
            <div className="grid2">
              <Field label="Duration (min)"><input className="input" type="number" min="5" max="480" value={f.durationMinutes} onChange={set('durationMinutes')} /></Field>
              <Field label="Joining"><select className="input" value={f.joinPolicy} onChange={set('joinPolicy')}><option value="auto">Automatic for members</option><option value="approval">Needs my approval</option><option value="invite_only">Invitation only</option></select></Field>
            </div>
            {f.unitId && <label className="check"><input type="checkbox" checked={f.enrollUnit} onChange={set('enrollUnit')} /> Add everyone assigned to this {labels.unit?.toLowerCase()}</label>}
            <button className="btn">Create session</button>
          </form>
        </aside>
        <section>
          <div className="row filters">
            <input className="input" placeholder="Search title, code, subject" value={filter.q} onChange={e => patch({ q: e.target.value })} />
            <select className="input" value={filter.state} onChange={e => patch({ state: e.target.value })}><option value="">All states</option><option value="open">Open</option><option value="live">Live</option><option value="ended">Ended</option></select>
            <select className="input" value={filter.sort} onChange={e => patch({ sort: e.target.value })}><option value="newest">Newest</option><option value="oldest">Oldest</option><option value="title">Title</option></select>
          </div>
          <Async q={q}>{d => d.sessions.length ? (
            <>
              <ul className="lines big">{d.sessions.map(s => (
                <li key={s.sessionId}>
                  <code>{s.joinCode}</code>
                  <div><Link to={`/attendance/${s.sessionId}`}>{s.title}</Link><small className="muted">{s.class} · {s.subject} · {s.creator.name} · {when(s.createdAt)}</small></div>
                  <span className="grow" /><span className="muted">{s.present}/{s.registered} present</span><Badge>{s.state}</Badge><Sim on={s.synthetic} />
                </li>
              ))}</ul>
              <Pager total={d.total} page={d.page} limit={d.limit} onPage={page => setFilter(x => ({ ...x, page }))} />
            </>
          ) : <Empty>No sessions match.</Empty>}</Async>
        </section>
      </div>
    </>
  )
}

export function SessionRoom() {
  const { sessionId } = useParams()
  const { labels, socket } = useAuth()
  const q = useFetch(`/sessions/${sessionId}`)
  const { isEmitting, currentFrequency, startEmitting, stopEmitting } = useUltrasonicEmitter()
  const [live, setLive] = useState(null)
  const [now, setNow] = useState(Date.now())
  const [adding, setAdding] = useState(false)
  const emitting = useRef(false)
  const s = q.data && { ...q.data.session, ...live }
  emitting.current = isEmitting

  useEffect(() => { setLive(null) }, [q.data])
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  useEffect(() => () => stopEmitting(), [stopEmitting])
  useEffect(() => {
    if (!socket) return
    const join = () => socket.emit('teacher:join-session', { sessionId })
    join()
    socket.on('connect', join)
    return () => socket.off('connect', join)
  }, [socket, sessionId])

  const mine = fn => d => { if (!d?.sessionId || d.sessionId === sessionId) fn(d) }
  useSocketEvent('participants:changed', mine(() => q.reload()))
  useSocketEvent('session:attendance-update', d => { toast.success(`${d.name} marked present`); q.reload() })
  useSocketEvent('session:token-refresh', mine(d => {
    setLive({ tokenFrequency: d.tokenFrequency, pattern: d.pattern, expiresAt: d.expiresAt })
    if (emitting.current) startEmitting(d.tokenFrequency)
  }))
  useSocketEvent('session:retransmit-request', mine(d => {
    toast(`${d.name} reported ${d.quality} signal`)
    if (emitting.current && s) startEmitting(s.tokenFrequency)
  }))
  useSocketEvent('session:ended', mine(() => { stopEmitting(); q.reload() }))

  const start = async () => {
    const r = await act(() => api.post(`/sessions/${sessionId}/start`), 'Signal transmitting')
    if (r) { startEmitting(r.data.session.tokenFrequency); q.reload() }
  }
  const end = async () => {
    if (!window.confirm('End the session? Anyone not verified will be recorded as absent.')) return
    if (await act(() => api.put(`/sessions/${sessionId}/end`), 'Session ended')) { stopEmitting(); q.reload() }
  }
  const link = `${window.location.origin}/join/${s?.joinCode}`
  const copy = text => navigator.clipboard?.writeText(text).then(() => toast.success('Copied')).catch(() => toast.error('Copy failed'))

  return (
    <Async q={q}>{d => {
      const enrolled = d.participants.filter(p => ['joined', 'active'].includes(p.status))
      const present = enrolled.filter(p => p.attendanceStatus === 'present').length
      return (
        <>
          <PageHead title={s.title} sub={`${labels.unit}: ${s.class} · ${labels.topic}: ${s.subject} · Created by ${s.creator.name} (${s.creator.roleLabel})`} crumbs={<><Link to="/attendance">Attendance</Link> / {s.joinCode}</>}>
            <Badge>{s.state}</Badge>
            {s.state !== 'ended' && !s.isActive && <button className="btn" onClick={start}>Start attendance</button>}
            {s.state !== 'ended' && <button className="btn danger" onClick={end}>End session</button>}
          </PageHead>

          <div className="console">
            <section className="panel join-card">
              <p className="eyebrow">Join code</p>
              <div className="big-code">{s.joinCode}</div>
              <div className="row"><button className="btn ghost sm" onClick={() => copy(s.joinCode)}>Copy code</button><button className="btn ghost sm" onClick={() => copy(link)}>Copy link</button></div>
              <small className="muted break">{link}</small>
              <small className="muted">{s.joinPolicy.replace('_', ' ')} joining · closes {when(s.closesAt)}</small>
            </section>
            <section className={`panel transmitter ${isEmitting ? 'on' : ''}`}>
              <p className="eyebrow">Ultrasonic transmitter</p>
              {s.isActive ? (
                <>
                  <div className="freq">{(currentFrequency || s.tokenFrequency).toLocaleString()} <small>Hz</small></div>
                  <p>Token rotates in about {Math.max(0, Math.round((new Date(s.expiresAt) - now) / 1000) - 15)} s · {isEmitting ? 'emitting from this device' : 'not emitting from this tab'}</p>
                  <button className="btn" onClick={() => startEmitting(s.tokenFrequency)}>{isEmitting ? 'Retransmit' : 'Emit signal here'}</button>
                  <small className="muted">Keep this page open and the speaker volume up.</small>
                </>
              ) : <p className="muted">{s.state === 'ended' ? 'This session has ended.' : 'Press “Start attendance” when people are ready.'}</p>}
            </section>
            <section className="panel">
              <p className="eyebrow">Smart board — participants must select</p>
              {s.isActive ? <div className="options">{s.pattern.options.map(o => <div key={o.id} className={o.id === s.pattern.correctId ? 'correct' : ''}><span>{o.icon}</span><b>{o.id}</b><small>{o.label}</small></div>)}</div> : <p className="muted">Options appear while the session is live.</p>}
              <div className="meter"><i style={{ width: `${enrolled.length ? (present / enrolled.length) * 100 : 0}%` }} /></div>
              <p><b>{present}</b> present of <b>{enrolled.length}</b> registered</p>
            </section>
          </div>

          <div className="row between"><h2>Participants</h2><div className="row">
            {s.state !== 'ended' && <button className="btn sm" onClick={() => setAdding(true)}>Add or invite</button>}
            <button className="btn ghost sm" onClick={() => act(() => download(`/sessions/${sessionId}/export`, `participants-${s.joinCode}.csv`))}>Export CSV</button>
          </div></div>
          <Participants rows={d.participants} sessionId={sessionId} reload={q.reload} labels={labels} />

          {d.invitations.length > 0 && <>
            <h2>Invitations</h2>
            <p className="muted">No email is sent. Copy the code or link and share it yourself.</p>
            <DataTable rows={d.invitations} rowKey="_id" columns={[
              { key: 'to', label: 'Invited', value: i => i.email || i.identifier },
              { key: 'code', label: 'Code', render: i => <code>{i.code}</code> },
              { key: 'status', label: 'Status', render: i => <Badge>{i.status}</Badge> },
              { key: 'expiresAt', label: 'Expires', render: i => when(i.expiresAt) },
              { key: 'x', label: '', render: i => i.status !== 'accepted' && <div className="row">
                <button className="btn ghost sm" onClick={() => copy(`${window.location.origin}/join/${i.code}`)}>Copy link</button>
                <button className="btn ghost sm" onClick={async () => { await act(() => api.post(`/sessions/${sessionId}/invitations/${i._id}/resend`), 'Invitation renewed'); q.reload() }}>Renew</button>
                {i.status === 'pending' && <button className="btn ghost sm" onClick={async () => { await act(() => api.post(`/sessions/${sessionId}/invitations/${i._id}/revoke`), 'Revoked'); q.reload() }}>Revoke</button>}
              </div> },
            ]} />
          </>}

          {d.alerts.length > 0 && <><h2>Security alerts for this session</h2><ul className="lines">{d.alerts.map(a => <li key={a.id}><Badge>{a.severity}</Badge><span>{a.title} — {a.basis}</span><Sim on={a.synthetic} /><span className="grow" /><small className="muted">{when(a.detectedAt)}</small></li>)}</ul></>}
          {adding && <AddPeople sessionId={sessionId} labels={labels} onClose={() => { setAdding(false); q.reload() }} />}
        </>
      )
    }}</Async>
  )
}

function Participants({ rows, sessionId, reload, labels }) {
  const [edit, setEdit] = useState(null)
  const others = useFetch(edit ? '/sessions?limit=100' : null)
  const [target, setTarget] = useState('')
  const [identifier, setIdentifier] = useState('')
  const status = async (p, value) => {
    const reason = ['removed', 'rejected', 'invalid'].includes(value) ? window.prompt('Reason (recorded in the audit log)') : ''
    if (reason === null) return
    await act(() => api.patch(`/sessions/${sessionId}/participants/${p.id}`, { status: value, reason }), 'Registration updated')
    setEdit(null); reload()
  }
  const open = p => { setEdit(p); setIdentifier(p.identifier); setTarget('') }
  return (
    <>
      <DataTable rows={rows} rowKey="id" empty="Nobody has joined yet. Share the join code." columns={[
        { key: 'name', label: 'Name', render: p => <><b>{p.name}</b><small className="muted block">{p.email}</small></> },
        { key: 'identifier', label: labels.identifier },
        { key: 'registeredAt', label: 'Registered', render: p => <>{when(p.registeredAt)}<small className="muted block">via {p.source}</small></> },
        { key: 'status', label: 'Registration', render: p => <Badge>{p.status}</Badge> },
        { key: 'attendanceStatus', label: 'Attendance', render: p => <Badge>{p.attendanceStatus}</Badge> },
        { key: 'verification', label: 'Verification', value: p => p.verification.lastResult || '', render: p => <>
          {(p.verification.lastResult || '—').replaceAll('_', ' ')}
          {p.verification.signal && <small className="muted block">{p.verification.signal.quality} · peak {p.verification.signal.dominantFrequency} Hz · {Number(p.verification.signal.prominenceDb).toFixed(1)} dB prominence</small>}
        </> },
        { key: 'device', label: 'Device', value: p => p.device?.trust ?? '', render: p => p.device ? <span className="device-cell"><TrustDial value={p.device.trust} level={p.device.level} size={34} /><small>{p.device.label}{p.device.reauthRequired && ' · re-auth needed'}</small></span> : '—' },
        { key: 'x', label: '', render: p => <div className="row">
          {p.status === 'pending' && <><button className="btn sm" onClick={() => status(p, 'joined')}>Approve</button><button className="btn ghost sm" onClick={() => status(p, 'rejected')}>Reject</button></>}
          <button className="btn ghost sm" onClick={() => open(p)}>Manage</button>
        </div> },
      ]} />
      {edit && (
        <Modal title={`Manage ${edit.name}`} onClose={() => setEdit(null)}>
          <div className="stack">
            <Field label={`Correct ${labels.identifier}`}><div className="row"><input className="input" value={identifier} onChange={e => setIdentifier(e.target.value)} />
              <button className="btn sm" onClick={async () => { await act(() => api.patch(`/sessions/${sessionId}/participants/${edit.id}`, { identifier }), 'Corrected'); setEdit(null); reload() }}>Save</button></div></Field>
            <Field label="Move to another session"><div className="row"><select className="input" value={target} onChange={e => setTarget(e.target.value)}><option value="">Choose…</option>{others.data?.sessions.filter(x => x.sessionId !== sessionId && x.state !== 'ended').map(x => <option key={x.sessionId} value={x.sessionId}>{x.title} ({x.joinCode})</option>)}</select>
              <button className="btn sm" disabled={!target} onClick={async () => { await act(() => api.post(`/sessions/${sessionId}/participants/${edit.id}/reassign`, { targetSessionId: target }), 'Moved'); setEdit(null); reload() }}>Move</button></div></Field>
            <div className="row">
              {['removed', 'rejected', 'invalid'].includes(edit.status)
                ? <button className="btn" onClick={() => status(edit, 'joined')}>Restore</button>
                : <><button className="btn danger" onClick={() => status(edit, 'removed')}>Remove</button><button className="btn ghost" onClick={() => status(edit, 'invalid')}>Mark invalid (duplicate or mistake)</button></>}
            </div>
            <small className="muted">Removing someone also withdraws their attendance record for this session. Every change is audited.</small>
          </div>
        </Modal>
      )}
    </>
  )
}

function AddPeople({ sessionId, labels, onClose }) {
  const [text, setText] = useState('')
  const [results, setResults] = useState([])
  const units = useFetch('/orgs/units')
  const roster = useFetch('/teacher/classes')
  const [unitId, setUnit] = useState('')
  const [rosterClass, setRoster] = useState('')
  const post = async body => {
    const r = await act(() => api.post(`/sessions/${sessionId}/participants`, body))
    if (!r) return
    if (r.data.results) setResults(r.data.results)
    else toast.success(`${r.data.added} added of ${r.data.total}`)
  }
  return (
    <Modal title="Add or invite participants" onClose={onClose}>
      <div className="stack">
        <Field label={`Emails or ${labels.identifier}s, one per line`} hint="Registered members are added; unknown people get an invitation code."><textarea className="input" rows="4" value={text} onChange={e => setText(e.target.value)} /></Field>
        <button className="btn" disabled={!text.trim()} onClick={() => post({ references: text.split(/[\n,;]+/).map(x => x.trim()).filter(Boolean) })}>Add</button>
        {results.length > 0 && <ul className="lines">{results.map((r, i) => <li key={i}><span>{r.reference}</span><span className="grow" /><b>{r.result.replace('_', ' ')}</b>{r.code && <code>{r.code}</code>}</li>)}</ul>}
        <div className="row"><select className="input" value={unitId} onChange={e => setUnit(e.target.value)}><option value="">Whole {labels.unit?.toLowerCase()}…</option>{units.data?.units.map(u => <option key={u.id} value={u.id}>{u.name} ({u.members})</option>)}</select><button className="btn ghost sm" disabled={!unitId} onClick={() => post({ unitId })}>Add all</button></div>
        {roster.data?.rosterClasses.length > 0 && <div className="row"><select className="input" value={rosterClass} onChange={e => setRoster(e.target.value)}><option value="">From my saved roster…</option>{roster.data.rosterClasses.map(c => <option key={c}>{c}</option>)}</select><button className="btn ghost sm" disabled={!rosterClass} onClick={() => post({ rosterClass })}>Add roster</button></div>}
      </div>
    </Modal>
  )
}
