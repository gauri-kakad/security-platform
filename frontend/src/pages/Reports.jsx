import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuth } from '../context/AuthContext'
import { errorText, download } from '../utils/api'
import { useFetch, Async, Badge, Chart, DataTable, PageHead, Tabs, when } from '../components/ui'

const save = (path, name) => download(path, name).catch(e => toast.error(errorText(e)))
const entries = o => ({ labels: Object.keys(o), data: Object.values(o) })

export default function Reports() {
  const { role, labels } = useAuth()
  const tabs = [...(role !== 'analyst' ? [['attendance', 'Attendance']] : []), ...(role !== 'creator' ? [['security', 'Security and trust']] : []), ['research', 'Research']]
  const [tab, setTab] = useState(tabs[0][0])
  return (
    <>
      <PageHead title="Analytics and reports" />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'attendance' ? <AttendanceReport labels={labels} /> : tab === 'security' ? <SecurityReport /> : <ResearchReport />}
    </>
  )
}

function AttendanceReport({ labels }) {
  const [f, setF] = useState({ groupBy: 'session', startDate: '', endDate: '', subject: '', class: '' })
  const query = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString()
  const q = useFetch(`/reports/attendance?${query}`)
  const set = k => e => setF({ ...f, [k]: e.target.value })
  return (
    <>
      <div className="row wrap filters">
        <select className="input" aria-label="Group by" value={f.groupBy} onChange={set('groupBy')}><option value="session">By session</option><option value="participant">By {labels.participant?.toLowerCase()}</option><option value="unit">By {labels.unit?.toLowerCase()}</option></select>
        <input className="input" type="date" aria-label="From" value={f.startDate} onChange={set('startDate')} />
        <input className="input" type="date" aria-label="To" value={f.endDate} onChange={set('endDate')} />
        <input className="input" placeholder={labels.topic} value={f.subject} onChange={set('subject')} />
        <input className="input" placeholder={labels.unit} value={f.class} onChange={set('class')} />
        <button className="btn ghost sm" onClick={() => save(`/reports/attendance?${query}&format=csv`, `attendance-${f.groupBy}.csv`)}>Summary CSV</button>
        <button className="btn ghost sm" onClick={() => save(`/attendance/export?${query}`, 'attendance-records.csv')}>All records CSV</button>
      </div>
      <Async q={q}>{d => <>
        <p>{d.overall.present} present of {d.overall.total} records ({d.overall.percentage}%)</p>
        <Chart max={100} labels={d.rows.slice(0, 15).map(r => r.name)} series={[{ name: 'Attendance %', data: d.rows.slice(0, 15).map(r => r.percentage) }]} />
        <DataTable rows={d.rows} rowKey="id" empty="No records match these filters." columns={[{ key: 'name', label: 'Name' }, { key: 'detail', label: 'Detail' }, { key: 'total', label: 'Records' }, { key: 'present', label: 'Present' }, { key: 'percentage', label: '%' }]} />
      </>}</Async>
    </>
  )
}

function SecurityReport() {
  const [data, setData] = useState('real')
  const q = useFetch(`/reports/security?data=${data}`)
  const csv = table => save(`/reports/security?data=${data}&format=csv&table=${table}`, `${table}-${data}.csv`)
  const json = () => q.data && (() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(q.data, null, 2)], { type: 'application/json' })); a.download = `security-${data}.json`; a.click() })()
  return (
    <>
      <div className="row wrap filters">
        <select className="input" aria-label="Data" value={data} onChange={e => setData(e.target.value)}><option value="real">Real events</option><option value="simulated">Simulated events</option></select>
        <button className="btn ghost sm" onClick={() => csv('incidents')}>Incidents CSV</button><button className="btn ghost sm" onClick={() => csv('devices')}>Device trust CSV</button><button className="btn ghost sm" onClick={json}>JSON</button>
      </div>
      <Async q={q}>{d => <>
        <dl className="readings">
          <div><dt>Events</dt><dd>{d.eventCount}</dd></div><div><dt>Affected accounts</dt><dd>{d.affectedAccounts}</dd></div><div><dt>Affected devices</dt><dd>{d.affectedDevices}</dd></div>
          <div><dt>Mean first response</dt><dd>{d.meanResponseMinutes === null ? '—' : `${d.meanResponseMinutes} min`}</dd></div><div><dt>False positives</dt><dd>{d.falsePositives} of {d.closedIncidents} closed</dd></div>
        </dl>
        <div className="grid2">
          <div><h3>Severity</h3><Chart labels={entries(d.severity).labels} series={[{ name: 'Events', data: entries(d.severity).data }]} /></div>
          <div><h3>Alert types</h3><Chart labels={entries(d.alertTypes).labels} series={[{ name: 'Alerts', data: entries(d.alertTypes).data }]} /></div>
        </div>
        <h3>Events per day</h3><Chart labels={Object.keys(d.eventsByDay).sort()} series={[{ name: 'Events', data: Object.keys(d.eventsByDay).sort().map(k => d.eventsByDay[k]) }]} />
        <h3>Incident history</h3>
        <DataTable rows={d.incidents} rowKey="number" columns={[{ key: 'number', label: '#' }, { key: 'title', label: 'Title' }, { key: 'severity', label: 'Severity', render: r => <Badge>{r.severity}</Badge> }, { key: 'status', label: 'Status' }, { key: 'openedAt', label: 'Opened', render: r => when(r.openedAt) }]} />
        <h3>Device trust</h3>
        <DataTable rows={d.devices} columns={[{ key: 'user', label: 'Account' }, { key: 'label', label: 'Device' }, { key: 'trust', label: 'Trust' }, { key: 'level', label: 'Level' }]} />
      </>}</Async>
    </>
  )
}

function ResearchReport() {
  const q = useFetch('/research/runs')
  return <Async q={q}>{d => <DataTable rows={d.runs} rowKey="id" empty="No experiments run yet." columns={[
    { key: 'experiment', label: 'Experiment', render: r => <Link to={`/research?exp=${r.experiment}`}>{r.experiment}</Link> }, { key: 'headline', label: 'Result' }, { key: 'evidenceType', label: 'Evidence' }, { key: 'createdAt', label: 'Run', render: r => when(r.createdAt) },
    { key: 'x', label: '', render: r => r.status === 'complete' && <div className="row"><button className="btn ghost sm" onClick={() => save(`/research/runs/${r.id}/export?format=csv`, `experiment-${r.experiment}.csv`)}>CSV</button><button className="btn ghost sm" onClick={() => save(`/research/runs/${r.id}/export?format=json`, `experiment-${r.experiment}.json`)}>JSON</button></div> },
  ]} />}</Async>
}
