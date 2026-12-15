import React, { useState, useEffect } from 'react'
import toast from 'react-hot-toast'
import api, { errorText } from '../utils/api'
import { useAuth } from '../context/AuthContext'
import { useFetch, Async, Badge, DataTable, Field, PageHead, Pager, Sim, Tabs, when } from '../components/ui'

const call = async (fn, ok, after) => { try { const r = await fn(); if (ok) toast.success(ok); after?.(); return r } catch (e) { toast.error(errorText(e)) } }

export default function Admin() {
  const [tab, setTab] = useState('org')
  const org = useFetch('/orgs/current')
  const tabs = [['org', 'Organization'], ['people', 'Users and roles'], ['units', 'Classes / teams'], ['security', 'Sessions and security'], ['integrations', 'Integrations'], ['audit', 'Audit log']]
  return (
    <>
      <PageHead title="Administration" />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <Async q={org}>{o => tab === 'org' ? <OrgSettings o={o} reload={org.reload} /> : tab === 'people' ? <People o={o} /> : tab === 'units' ? <Units o={o} /> : tab === 'security' ? <SecuritySettings o={o} reload={org.reload} /> : tab === 'integrations' ? <Integrations /> : <Audit />}</Async>
    </>
  )
}

function OrgSettings({ o, reload }) {
  const { refresh } = useAuth()
  const [name, setName] = useState(o.name)
  const [labels, setLabels] = useState(o.customLabels || {})
  const submit = e => { e.preventDefault(); call(() => api.patch('/orgs/current', { name, labels }), 'Saved', () => { reload(); refresh() }) }
  return (
    <form className="stack narrow-form" onSubmit={submit}>
      <p>Type: <b>{o.type}</b> · Organization code (grants the {o.labels.participant} role): <code>{o.joinCode}</code></p>
      <Field label="Name"><input className="input" value={name} onChange={e => setName(e.target.value)} required /></Field>
      <h3>Terminology</h3><p className="muted">Leave blank to use the default for your organization type.</p>
      <div className="grid2">{Object.entries(o.defaultLabels).map(([k, v]) => <Field key={k} label={k}><input className="input" placeholder={v} value={labels[k] || ''} onChange={e => setLabels({ ...labels, [k]: e.target.value })} /></Field>)}</div>
      <button className="btn">Save</button>
    </form>
  )
}

function People({ o }) {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const members = useFetch(`/orgs/members?q=${encodeURIComponent(q)}&page=${page}&limit=20`)
  const units = useFetch('/orgs/units')
  const invites = useFetch('/orgs/invitations')
  const [inv, setInv] = useState({ email: '', role: 'creator' })
  const update = (m, body) => call(() => api.patch(`/orgs/members/${m.id}`, body), 'Updated', members.reload)
  const invite = e => { e.preventDefault(); call(() => api.post('/orgs/invitations', inv), 'Invitation created. Share its code.', () => { invites.reload(); setInv({ ...inv, email: '' }) }) }
  return (
    <>
      <form className="row wrap filters" onSubmit={invite}>
        <input className="input" type="email" required placeholder="Invite by email" value={inv.email} onChange={e => setInv({ ...inv, email: e.target.value })} />
        <select className="input" aria-label="Role" value={inv.role} onChange={e => setInv({ ...inv, role: e.target.value })}>{['admin', 'creator', 'participant', 'analyst'].map(r => <option key={r} value={r}>{o.labels[r]}</option>)}</select>
        <button className="btn sm">Create invitation</button>
      </form>
      {invites.data?.invitations.filter(i => i.status === 'pending').map(i => <p key={i._id}>{i.email} — {o.labels[i.role]} — code <code>{i.code}</code> <button className="btn ghost sm" onClick={() => call(() => api.delete(`/orgs/invitations/${i._id}`), 'Revoked', invites.reload)}>Revoke</button></p>)}
      <input className="input search" placeholder="Search name, email or ID" value={q} onChange={e => { setQ(e.target.value); setPage(1) }} />
      <Async q={members}>{d => <>
        <DataTable search={false} pageSize={20} rows={d.members} rowKey="id" columns={[
          { key: 'name', label: 'Name', render: m => <>{m.name}<small className="muted block">{m.email}</small></> },
          { key: 'role', label: 'Role and permissions', render: m => <select className="input" aria-label="Role" value={m.role} onChange={e => update(m, { role: e.target.value })}>{['admin', 'creator', 'participant', 'analyst'].map(r => <option key={r} value={r}>{o.labels[r]}</option>)}</select> },
          { key: 'identifier', label: o.labels.identifier, render: m => <input className="input" aria-label={o.labels.identifier} defaultValue={m.identifier} onBlur={e => e.target.value !== m.identifier && update(m, { identifier: e.target.value })} /> },
          { key: 'unit', label: o.labels.unit, render: m => <select className="input" aria-label={o.labels.unit} value={m.unitId} onChange={e => update(m, { unitId: e.target.value })}><option value="">None</option>{units.data?.units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select> },
          { key: 'status', label: 'Status', render: m => <Badge tone={m.status === 'active' ? 'teal' : 'red'}>{m.status}</Badge> },
        ]} />
        <Pager total={d.total} page={d.page} limit={d.limit} onPage={setPage} />
      </>}</Async>
      <h3>What each role can do</h3>
      <ul><li>{o.labels.admin}: everything in this organization.</li><li>{o.labels.creator}: own sessions, participants, reports and research.</li><li>{o.labels.participant}: join sessions, verify attendance, see own records.</li><li>{o.labels.analyst}: devices, events, incidents and non-account-suspending responses.</li></ul>
    </>
  )
}

function Units({ o }) {
  const q = useFetch('/orgs/units')
  const [name, setName] = useState('')
  const [kind, setKind] = useState(o.labels.unit)
  return (
    <>
      <form className="row filters" onSubmit={e => { e.preventDefault(); call(() => api.post('/orgs/units', { name, kind }), 'Added', () => { setName(''); q.reload() }) }}>
        <input className="input" placeholder="Name" required value={name} onChange={e => setName(e.target.value)} />
        <input className="input" placeholder="Kind (class, department, team)" value={kind} onChange={e => setKind(e.target.value)} />
        <button className="btn sm">Add</button>
      </form>
      <Async q={q}>{d => <DataTable rows={d.units} rowKey="id" columns={[{ key: 'name', label: 'Name' }, { key: 'kind', label: 'Kind' }, { key: 'members', label: 'Members' },
        { key: 'x', label: '', render: u => <button className="btn ghost sm" onClick={() => window.confirm(`Delete ${u.name}?`) && call(() => api.delete(`/orgs/units/${u.id}`), 'Deleted', q.reload)}>Delete</button> }]} />}</Async>
    </>
  )
}

function SecuritySettings({ o, reload }) {
  const [s, setS] = useState(o.settings)
  useEffect(() => setS(o.settings), [o])
  const num = (k, label) => <Field label={label}><input className="input" type="number" value={s[k]} onChange={e => setS({ ...s, [k]: e.target.value })} /></Field>
  const check = (k, label) => <label className="check"><input type="checkbox" checked={s[k]} onChange={e => setS({ ...s, [k]: e.target.checked })} /> {label}</label>
  const accounts = useFetch('/security/accounts')
  const { user } = useAuth()
  return (
    <>
      <form className="stack narrow-form" onSubmit={e => { e.preventDefault(); call(() => api.patch('/orgs/current', { settings: s }), 'Saved', reload) }}>
        <h3>Session configuration</h3>
        {num('defaultDurationMinutes', 'Default duration (minutes)')}
        <Field label="Default joining policy"><select className="input" value={s.defaultJoinPolicy} onChange={e => setS({ ...s, defaultJoinPolicy: e.target.value })}><option value="auto">Automatic for members</option><option value="approval">Needs approval</option><option value="invite_only">Invitation only</option></select></Field>
        {check('markAbsentOnClose', 'Record unverified participants as absent when a session ends')}
        <h3>Security and privacy</h3>
        {num('maxPatternAttempts', 'Wrong option attempts per token (1–3)')}
        {check('collectTelemetry', 'Collect device and behaviour telemetry (disclosed to users)')}
        {num('retentionDays', 'Telemetry retention (days)')}
        {num('trustHalfLifeHours', 'Evidence half-life (hours)')}
        <h3>Trust weights</h3><p className="muted">Normalised to sum to 1. Equal weights are a neutral default, not a validated result.</p>
        <div className="grid2">{[['B', 'Behaviour'], ['S', 'Session'], ['A', 'Authentication'], ['I', 'Resource impact']].map(([k, l]) => <Field key={k} label={l}><input className="input" type="number" step="0.05" min="0" max="1" value={s.trustWeights[k]} onChange={e => setS({ ...s, trustWeights: { ...s.trustWeights, [k]: e.target.value } })} /></Field>)}</div>
        <button className="btn">Save settings</button>
      </form>
      <p><button className="btn ghost sm" onClick={async () => { const r = await call(() => api.post('/orgs/current/purge')); if (r) toast.success(`Removed ${r.data.removed.events} old events`) }}>Apply retention now</button></p>
      <h3>Restricted or suspended accounts</h3>
      <Async q={accounts}>{d => <DataTable rows={d.accounts} rowKey="userId" empty="None." columns={[{ key: 'name', label: 'Name' }, { key: 'status', label: 'Status' }, { key: 'restrictedUntil', label: 'Until', render: a => when(a.restrictedUntil) },
        { key: 'x', label: '', render: a => a.userId !== user.id && <button className="btn ghost sm" onClick={() => { const reason = window.prompt('Reason for restoring access'); if (reason) call(() => api.post('/security/actions', { type: 'restore_access', userId: a.userId, reason }), 'Restored', accounts.reload) }}>Restore</button> }]} />}</Async>
    </>
  )
}

function Integrations() {
  const q = useFetch('/orgs/integrations')
  const [f, setF] = useState({ name: '', kind: 'server-logs' })
  const [key, setKey] = useState('')
  const create = async e => { e.preventDefault(); const r = await call(() => api.post('/orgs/integrations', f)); if (r) { setKey(r.data.apiKey); q.reload() } }
  return (
    <>
      <p>Authorized sources can push events to <code>POST /api/integrations/events</code> with the header <code>X-Integration-Key</code>. Nothing is pulled or scanned.</p>
      <form className="row wrap filters" onSubmit={create}>
        <input className="input" placeholder="Integration name" required value={f.name} onChange={e => setF({ ...f, name: e.target.value })} />
        <select className="input" aria-label="Kind" value={f.kind} onChange={e => setF({ ...f, kind: e.target.value })}>{['server-logs', 'endpoint', 'siem', 'ids', 'api'].map(k => <option key={k}>{k}</option>)}</select>
        <button className="btn sm">Create key</button>
      </form>
      {key && <p className="notice">Copy this key now; it is not shown again: <code className="break">{key}</code></p>}
      <Async q={q}>{d => <DataTable rows={d.integrations} rowKey="_id" empty="No integrations configured." columns={[{ key: 'name', label: 'Name' }, { key: 'kind', label: 'Kind' }, { key: 'eventCount', label: 'Events' }, { key: 'lastEventAt', label: 'Last event', render: i => when(i.lastEventAt) },
        { key: 'enabled', label: 'Enabled', render: i => <input type="checkbox" aria-label="Enabled" checked={i.enabled} onChange={e => call(() => api.patch(`/orgs/integrations/${i._id}`, { enabled: e.target.checked }), 'Updated', q.reload)} /> }]} />}</Async>
    </>
  )
}

function Audit() {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const a = useFetch(`/orgs/audit?q=${encodeURIComponent(q)}&page=${page}&limit=25`)
  return (
    <>
      <input className="input search" placeholder="Filter by action" value={q} onChange={e => { setQ(e.target.value); setPage(1) }} />
      <Async q={a}>{d => <><DataTable search={false} pageSize={25} rows={d.entries} rowKey="id" columns={[{ key: 'at', label: 'Time', render: e => when(e.at) }, { key: 'actor', label: 'By' }, { key: 'action', label: 'Action' }, { key: 'target', label: 'Target' }, { key: 'details', label: 'Details', render: e => <small className="break">{JSON.stringify(e.details)}</small> }]} /><Pager total={d.total} page={d.page} limit={d.limit} onPage={setPage} /></>}</Async>
    </>
  )
}
