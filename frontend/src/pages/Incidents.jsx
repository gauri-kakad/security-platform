import React, { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuth } from '../context/AuthContext'
import api, { errorText } from '../utils/api'
import { useFetch, useSocketEvent, Async, Badge, Chart, DataTable, Empty, Field, PageHead, Pager, Sim, when } from '../components/ui'

export function Incidents() {
  const [f, setF] = useState({ status: '', severity: '', q: '' })
  const [page, setPage] = useState(1)
  const q = useFetch(`/security/incidents?status=${encodeURIComponent(f.status)}&severity=${f.severity}&q=${encodeURIComponent(f.q)}&page=${page}&limit=15`)
  const navigate = useNavigate()
  useSocketEvent('incident:updated', q.reload)
  const patch = p => { setF(x => ({ ...x, ...p })); setPage(1) }
  return (
    <>
      <PageHead title="Incidents" sub="Related alerts grouped for investigation.">
        <input className="input" placeholder="Search title" value={f.q} onChange={e => patch({ q: e.target.value })} />
        <select className="input" aria-label="Status" value={f.status} onChange={e => patch({ status: e.target.value })}><option value="">All statuses</option>{['New', 'Under Investigation', 'Escalated', 'Contained', 'Resolved', 'False Positive'].map(s => <option key={s}>{s}</option>)}</select>
        <select className="input" aria-label="Severity" value={f.severity} onChange={e => patch({ severity: e.target.value })}><option value="">All severities</option>{['low', 'medium', 'high', 'critical'].map(s => <option key={s}>{s}</option>)}</select>
      </PageHead>
      <Async q={q}>{d => <>
        <DataTable search={false} pageSize={15} rows={d.incidents} rowKey="id" empty="No incidents match." onRow={r => navigate(`/incidents/${r.id}`)} columns={[
          { key: 'number', label: '#' }, { key: 'severity', label: 'Severity', render: r => <Badge>{r.severity}</Badge> },
          { key: 'title', label: 'Title', render: r => <><Link to={`/incidents/${r.id}`}>{r.title}</Link> <Sim on={r.synthetic} /></> },
          { key: 'status', label: 'Status', render: r => <Badge>{r.status}</Badge> }, { key: 'alerts', label: 'Alerts' }, { key: 'accounts', label: 'Accounts' },
          { key: 'assignee', label: 'Assignee' }, { key: 'openedAt', label: 'Opened', render: r => when(r.openedAt) },
        ]} />
        <Pager total={d.total} page={d.page} limit={d.limit} onPage={setPage} />
      </>}</Async>
    </>
  )
}

const ACTIONS = [['revoke_session', 'Revoke application session'], ['require_reauth', 'Require re-authentication'], ['restrict_access', 'Restrict access for 60 minutes'], ['suspend_account', 'Suspend account (administrator)'], ['restore_access', 'Restore access'], ['notify_admin', 'Notify administrators']]

export function Incident() {
  const { id } = useParams()
  const { role } = useAuth()
  const q = useFetch(`/security/incidents/${id}`)
  const [note, setNote] = useState('')
  const [resolution, setResolution] = useState(null)
  const [action, setAction] = useState({ type: 'require_reauth', userId: '', reason: '' })
  useSocketEvent('incident:updated', d => { if (d.id === id) q.reload() })
  const call = async (fn, ok) => { try { await fn(); toast.success(ok); q.reload(); return true } catch (e) { toast.error(errorText(e)) } }
  const update = body => call(() => api.patch(`/security/incidents/${id}`, body), 'Incident updated')

  return (
    <Async q={q}>{d => {
      const i = d.incident
      const userId = action.userId || i.userIds[0]?._id || ''
      const text = resolution ?? i.resolution
      return (
        <>
          <PageHead title={`#${i.number} ${i.title}`} sub={`Opened ${when(i.openedAt)}${i.closedAt ? ` · closed ${when(i.closedAt)}` : ''}`} crumbs={<Link to="/incidents">Incidents</Link>}>
            <Badge>{i.severity}</Badge><Sim on={i.synthetic} />
            <select className="input" aria-label="Status" value={i.status} onChange={e => update({ status: e.target.value, resolution: text })}>{d.states.map(s => <option key={s}>{s}</option>)}</select>
            <select className="input" aria-label="Assignee" value={i.assigneeId?._id || ''} onChange={e => update({ assigneeId: e.target.value })}><option value="">Unassigned</option>{d.assignees.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          </PageHead>
          <div className="split">
            <section>
              <h2>Timeline</h2>
              <ol className="timeline">{i.timeline.map(t => <li key={t._id}>{t.text}{t.by && <> — {t.by.name}</>}<small>{when(t.at)}</small></li>)}</ol>
              <h2>Alerts and recommendations</h2>
              <ul className="alert-list">{d.alerts.map(a => <li key={a._id} data-sev={a.severity}><span className="row"><Badge>{a.severity}</Badge><b>{a.title}</b></span><small>{a.classification} — {a.basis}</small><small className="muted">Recommended: {a.recommendation}</small></li>)}</ul>
              <h2>Why these were grouped</h2>
              {i.correlations.length ? <ul>{i.correlations.map((c, n) => <li key={n}>{d.alerts.find(a => a._id === c.alertA)?.title} ↔ {d.alerts.find(a => a._id === c.alertB)?.title}: {c.reasons.join(', ')}</li>)}</ul> : <Empty>Single alert; nothing to correlate.</Empty>}
              <h2>Evidence (event sequence)</h2>
              <DataTable rows={d.events} rowKey="eventId" columns={[{ key: 'ts', label: 'Time', render: e => when(e.ts) }, { key: 'category', label: 'Event' }, { key: 'resource', label: 'Resource' }, { key: 'outcome', label: 'Outcome' }, { key: 'source', label: 'Source' }]} />
              <h2>Trust score changes</h2>
              <Chart type="line" max={100} height={160} labels={d.trust.map(t => new Date(t.ts).toLocaleTimeString())} series={[{ name: 'Trust of related devices', data: d.trust.map(t => t.trust) }]} />
            </section>
            <aside>
              <h2>Accounts and devices</h2>
              <ul className="lines column">{i.userIds.map(u => <li key={u._id}><b>{u.name}</b><small className="muted">{u.email}</small></li>)}{i.deviceIds.map(x => <li key={x._id}>{x.label}<small className="muted">trust {x.trust} · {x.level}</small></li>)}</ul>
              <h2>Respond</h2>
              <form className="stack panel" onSubmit={async e => { e.preventDefault(); if (!window.confirm('Apply this action? It is recorded in the audit log.')) return; if (await call(() => api.post('/security/actions', { ...action, userId, incidentId: id }), 'Action applied')) setAction(a => ({ ...a, reason: '' })) }}>
                <select className="input" aria-label="Action" value={action.type} onChange={e => setAction({ ...action, type: e.target.value })}>{ACTIONS.filter(([k]) => role === 'admin' || !['suspend_account', 'restore_access'].includes(k)).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <select className="input" aria-label="Account" value={userId} onChange={e => setAction({ ...action, userId: e.target.value })}>{i.userIds.map(u => <option key={u._id} value={u._id}>{u.name}</option>)}</select>
                <input className="input" placeholder="Reason (required)" required minLength="5" value={action.reason} onChange={e => setAction({ ...action, reason: e.target.value })} />
                <button className="btn">Apply action</button>
              </form>
              <ul className="lines column">{d.actions.map(a => <li key={a._id}><b>{a.type.replaceAll('_', ' ')}</b><span>{a.detail}</span><small className="muted">{a.performedBy?.name}: {a.reason} · {when(a.createdAt)}{a.reversedAt && ' · reversed'}</small></li>)}</ul>
              <h2>Resolution</h2>
              <Field label="Required before Resolved or False Positive"><textarea className="input" rows="3" value={text} onChange={e => setResolution(e.target.value)} /></Field>
              <button className="btn ghost sm" onClick={() => update({ resolution: text })}>Save resolution</button>
              <h2>Investigation notes</h2>
              {i.notes.map(n => <p key={n._id} className="note">{n.text}<small className="muted">{n.by?.name} · {when(n.at)}</small></p>)}
              <textarea className="input" rows="3" placeholder="Add a note" value={note} onChange={e => setNote(e.target.value)} />
              <button className="btn ghost sm" disabled={!note.trim()} onClick={async () => { if (await call(() => api.patch(`/security/incidents/${id}`, { note }), 'Note added')) setNote('') }}>Add note</button>
            </aside>
          </div>
        </>
      )
    }}</Async>
  )
}
