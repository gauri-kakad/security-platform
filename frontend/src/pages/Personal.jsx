import React, { useState } from 'react'
import toast from 'react-hot-toast'
import { useAuth } from '../context/AuthContext'
import api, { errorText } from '../utils/api'
import { useFetch, Async, Badge, Chart, DataTable, Empty, Field, Modal, PageHead, TrustDial, when } from '../components/ui'

export function History() {
  const { labels } = useAuth()
  const [f, setF] = useState({ startDate: '', endDate: '' })
  const q = useFetch(`/attendance/my?startDate=${f.startDate}&endDate=${f.endDate}`)
  const date = k => <input className="input" type="date" aria-label={k} value={f[k]} onChange={e => setF({ ...f, [k]: e.target.value })} />
  return (
    <>
      <PageHead title={`My ${labels.record?.toLowerCase()}s`}>{date('startDate')}<span className="muted">to</span>{date('endDate')}</PageHead>
      <Async q={q}>{d => (
        <>
          <div className="split">
            <section><h2>By {labels.topic?.toLowerCase()}</h2>{d.subjectStats.length ? <Chart max={100} labels={d.subjectStats.map(s => s.subject)} series={[{ name: 'Attendance %', data: d.subjectStats.map(s => s.percentage) }]} /> : <Empty>No records in this range.</Empty>}</section>
            <aside><h2>Overall</h2><div className="big-number">{d.overall.percentage}%</div><p className="muted">{d.overall.present} present of {d.overall.total}</p></aside>
          </div>
          <DataTable rows={d.records} rowKey="_id" empty="No records yet." columns={[
            { key: 'date', label: 'Date', render: r => when(r.date) }, { key: 'subject', label: labels.topic }, { key: 'class', label: labels.unit },
            { key: 'status', label: 'Status', render: r => <Badge>{r.status}</Badge> },
          ]} />
        </>
      )}</Async>
    </>
  )
}

const empty = { name: '', rollNumber: '', class: '', subjects: '', email: '', phone: '' }
export function Roster() {
  const { labels } = useAuth()
  const q = useFetch('/teacher/students')
  const [form, setForm] = useState(null)
  const save = async e => {
    e.preventDefault()
    try {
      form._id ? await api.put(`/teacher/students/${form._id}`, form) : await api.post('/teacher/students', form)
      toast.success('Saved'); setForm(null); q.reload()
    } catch (err) { toast.error(errorText(err)) }
  }
  const remove = async s => { if (window.confirm(`Remove ${s.name} from your roster?`)) { await api.delete(`/teacher/students/${s._id}`).catch(e => toast.error(errorText(e))); q.reload() } }
  const names = { name: 'Name', rollNumber: labels.identifier, class: labels.unit, subjects: `${labels.topic}s (comma separated)`, email: 'Email', phone: 'Phone' }
  return (
    <>
      <PageHead title="Saved roster" sub="A reusable list you can add to a session in one step. Being on it does not enrol anyone."><button className="btn" onClick={() => setForm(empty)}>Add person</button></PageHead>
      <Async q={q}>{d => <DataTable rows={d.students} rowKey="_id" empty="Your roster is empty." columns={[
        { key: 'name', label: 'Name' }, { key: 'rollNumber', label: labels.identifier }, { key: 'class', label: labels.unit }, { key: 'email', label: 'Email' },
        { key: 'x', label: '', render: s => <div className="row"><button className="btn ghost sm" onClick={() => setForm({ ...empty, ...s, subjects: (s.subjects || []).join(', ') })}>Edit</button><button className="btn ghost sm" onClick={() => remove(s)}>Delete</button></div> },
      ]} />}</Async>
      {form && <Modal title={form._id ? 'Edit person' : 'Add person'} onClose={() => setForm(null)}>
        <form className="stack" onSubmit={save}>
          {Object.entries(names).map(([k, label]) => <Field key={k} label={label}><input className="input" required={['name', 'rollNumber', 'class'].includes(k)} value={form[k] || ''} onChange={e => setForm({ ...form, [k]: e.target.value })} /></Field>)}
          <button className="btn">Save</button>
        </form>
      </Modal>}
    </>
  )
}

export function Privacy() {
  const q = useFetch('/me/privacy')
  return (
    <>
      <PageHead title="My security & privacy" sub="Everything below is limited to what this application itself observes." />
      <Async q={q}>{d => (
        <>
          <div className="grid2">
            <section className="panel"><h3>Collected {d.telemetryEnabled ? '' : '(device telemetry is off)'}</h3><ul>{d.collected.map(x => <li key={x}>{x}</li>)}</ul><small className="muted">Security telemetry is deleted after {d.retentionDays} days.</small></section>
            <section className="panel"><h3>Not collected</h3><ul>{d.notCollected.map(x => <li key={x}>{x}</li>)}</ul></section>
          </div>
          <h2>My devices</h2>
          {d.devices.length ? <div className="cards">{d.devices.map(x => (
            <article className="panel" key={x.id}><div className="row"><TrustDial value={x.trust} level={x.level} size={64} /><div><b>{x.label}</b>{x.id === d.thisDeviceId && <small className="muted"> (this device)</small>}<br /><Badge>{x.level}</Badge></div></div>
              <small className="muted">Last seen {when(x.lastSeen)}</small>{x.reasons.length > 0 && <ul>{x.reasons.map(r => <li key={r}>{r}</li>)}</ul>}
              {x.reauthRequired && <button className="btn sm" onClick={() => window.dispatchEvent(new Event('reauth-required'))}>Confirm identity</button>}</article>
          ))}</div> : <Empty>No device profile yet.</Empty>}
          <h2>Recent events about my account</h2>
          <DataTable rows={d.events} rowKey="eventId" columns={[{ key: 'ts', label: 'Time', render: e => when(e.ts) }, { key: 'category', label: 'Event' }, { key: 'outcome', label: 'Outcome' }]} />
        </>
      )}</Async>
    </>
  )
}
