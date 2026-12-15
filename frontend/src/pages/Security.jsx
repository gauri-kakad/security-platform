import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuth } from '../context/AuthContext'
import api, { errorText } from '../utils/api'
import { useFetch, useSocketEvent, Async, Badge, Chart, DataTable, Empty, Modal, PageHead, Pager, Sim, TrustDial, when } from '../components/ui'

const DataFilter = ({ value, onChange }) => <select className="input" aria-label="Data source" value={value} onChange={e => onChange(e.target.value)}><option value="all">Real and simulated</option><option value="real">Real only</option><option value="simulated">Simulated only</option></select>

function Graph({ nodes, edges }) {
  const [pick, setPick] = useState(null)
  if (!edges.length) return <Empty>No cross-device relationships yet.</Empty>
  const used = nodes.filter(n => edges.some(e => e.from === n.id || e.to === n.id))
  const pos = new Map(used.map((n, i) => { const a = (2 * Math.PI * i) / used.length - Math.PI / 2; return [n.id, [300 + 190 * Math.cos(a), 150 + 105 * Math.sin(a)]] }))
  return (
    <div>
      <svg viewBox="0 0 600 300" className="graph" role="img" aria-label="Related devices">
        {edges.map((e, i) => { const a = pos.get(e.from), b = pos.get(e.to); return a && b && <line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className={pick === i ? 'on' : ''} onClick={() => setPick(i)} /> })}
        {used.map(n => { const [x, y] = pos.get(n.id); return <g key={n.id}><circle cx={x} cy={y} r="9" fill={n.synthetic ? '#b7791f' : '#3d6f9e'} /><text x={x} y={y + 24} textAnchor="middle">{n.label}</text></g> })}
      </svg>
      {pick !== null && edges[pick] ? <p>Linked in <Link to={`/incidents/${edges[pick].incidentId}`}>incident #{edges[pick].incident}</Link> because: {edges[pick].reasons.join(', ')}.</p> : <p className="muted">Select a line to see why two devices were linked. A link is not proof of coordination.</p>}
    </div>
  )
}

export function Observatory() {
  const [data, setData] = useState('all')
  const [level, setLevel] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState(null)
  const q = useFetch(`/security/devices?data=${data}&level=${encodeURIComponent(level)}&page=${page}&limit=12`)
  const graph = useFetch(`/security/relationships?data=${data}`)
  const id = selected || q.data?.devices[0]?.id
  const d = useFetch(id ? `/security/devices/${id}` : null)
  useSocketEvent('device:trust', () => { q.reload(); d.reload() })
  return (
    <>
      <PageHead title="Device intelligence observatory" sub="Application sessions and behaviour only; the browser cannot inspect the rest of a device.">
        <select className="input" aria-label="Trust level" value={level} onChange={e => { setLevel(e.target.value); setPage(1) }}><option value="">All levels</option>{['Normal', 'Caution', 'Elevated Risk', 'High Risk'].map(l => <option key={l}>{l}</option>)}</select>
        <DataFilter value={data} onChange={v => { setData(v); setSelected(null); setPage(1) }} />
      </PageHead>
      <div className="observatory">
        <section>
          <Async q={q}>{r => r.devices.length ? <>
            <ul className="device-list">{r.devices.map(x => <li key={x.id}><button className={x.id === id ? 'on' : ''} onClick={() => setSelected(x.id)}>
              <TrustDial value={x.trust} level={x.level} size={44} /><span><b>{x.user}</b><small>{x.label}{x.online ? ' · online' : ''}</small></span><Sim on={x.synthetic} />
            </button></li>)}</ul>
            <Pager total={r.total} page={r.page} limit={r.limit} onPage={setPage} />
          </> : <Empty>No devices match.</Empty>}</Async>
        </section>
        <section>
          {!id ? <Empty>Select a device.</Empty> : <Async q={d}>{r => {
            const b = r.device.breakdown || {}
            return (
              <div className="panel">
                <div className="row"><TrustDial value={r.device.trust} level={r.device.level} /><div><h2>{r.device.user}</h2><p>{r.device.label} <Badge>{r.device.level}</Badge> <Sim on={r.device.synthetic} /></p></div></div>
                <h3>Why this score</h3>
                {b.contributions ? <>
                  <table className="breakdown"><thead><tr><th>Component</th><th>Value (0–100)</th><th>Weight</th><th>Risk points</th></tr></thead>
                    <tbody>{Object.entries(r.componentNames).map(([k, n]) => <tr key={k}><td>{n}</td><td>{b.components[k].toFixed(1)}</td><td>{b.weights[k].toFixed(2)}</td><td>{b.contributions[k].toFixed(1)}</td></tr>)}</tbody></table>
                  <p>Trust = 100 − {b.risk.toFixed(1)}{b.cap < b.uncapped && <>, capped at {b.cap}</>} = <b>{b.trust}</b></p>
                  <ul>{b.reasons.length ? b.reasons.map(x => <li key={x}>{x}</li>) : <li>No risk evidence.</li>}</ul>
                </> : <Empty>Not scored yet.</Empty>}
                <h3>Baseline comparison (current 10-minute window)</h3>
                {b.baseline?.sufficient ? <Chart height={160} labels={b.baseline.metrics.map(m => m.name)} series={[{ name: 'Usual mean', data: b.baseline.metrics.map(m => +m.mean.toFixed(2)) }, { name: 'Now', data: b.baseline.metrics.map(m => m.value) }]} />
                  : <Empty>Learning the baseline ({b.baseline?.samples || 0} of 6 windows).</Empty>}
                <h3>Trust history</h3>
                <Chart type="line" height={160} max={100} labels={r.history.map(h => new Date(h.ts).toLocaleTimeString())} series={[{ name: 'Trust', data: r.history.map(h => h.trust) }]} />
                <h3>Activity per window</h3>
                <Chart height={140} labels={r.observations.map(o => new Date(o.windowStart).toLocaleString([], { day: 'numeric', hour: '2-digit', minute: '2-digit' }))} series={[{ name: 'Requests', data: r.observations.map(o => o.requests) }, { name: 'Refused', data: r.observations.map(o => o.denied) }]} />
                <h3>Behaviour timeline</h3>
                <ol className="timeline">{r.events.slice(0, 15).map(e => <li key={e.eventId} data-sev={e.severity}><b>{e.category}</b> {e.outcome}<small>{when(e.ts)}</small></li>)}</ol>
              </div>
            )
          }}</Async>}
        </section>
      </div>
      <h2>Cross-device relationships</h2>
      <Async q={graph}>{g => <Graph {...g} />}</Async>
    </>
  )
}

export function Threats() {
  const { role } = useAuth()
  const [f, setF] = useState({ data: 'all', severity: '', q: '' })
  const [page, setPage] = useState(1)
  const events = useFetch(`/security/events?data=${f.data}&severity=${f.severity}&q=${encodeURIComponent(f.q)}&page=${page}&limit=20`)
  const alerts = useFetch(`/security/alerts?data=${f.data}&severity=${f.severity}&limit=50`)
  const scenarios = useFetch('/security/scenarios')
  const [busy, setBusy] = useState('')
  const [outcome, setOutcome] = useState(null)
  const [alert, setAlert] = useState(null)
  const [reset, setReset] = useState(false)
  const [confirmText, setConfirm] = useState('')
  const reload = () => { events.reload(); alerts.reload() }
  useSocketEvent('security:event', () => { if (page === 1) events.reload() })
  useSocketEvent('security:alert', () => alerts.reload())
  const patch = p => { setF(x => ({ ...x, ...p })); setPage(1) }
  const simulate = async id => {
    setBusy(id)
    try { setOutcome((await api.post('/security/simulate', { scenario: id })).data); reload() } catch (e) { toast.error(errorText(e)) } finally { setBusy('') }
  }
  const doReset = async () => {
    try { await api.post('/security/reset-demo', { confirm: confirmText }); toast.success('Simulated data removed'); setReset(false); setConfirm(''); setOutcome(null); reload() } catch (e) { toast.error(errorText(e)) }
  }
  return (
    <>
      <PageHead title="Threat intelligence center" sub="Application-level events, plus any integration you authorize. This is not network monitoring.">
        <input className="input" placeholder="Search events" value={f.q} onChange={e => patch({ q: e.target.value })} />
        <select className="input" aria-label="Severity" value={f.severity} onChange={e => patch({ severity: e.target.value })}><option value="">All severities</option>{['informational', 'low', 'medium', 'high', 'critical'].map(s => <option key={s}>{s}</option>)}</select>
        <DataFilter value={f.data} onChange={v => patch({ data: v })} />
      </PageHead>
      <details className="panel sim-panel">
        <summary>Simulation console — sends real events through the backend using synthetic accounts</summary>
        <div className="row wrap">{scenarios.data?.scenarios.map(s => <button key={s.id} className="btn ghost sm" disabled={!!busy} onClick={() => simulate(s.id)}>{busy === s.id ? 'Running…' : s.label}</button>)}
          {role === 'admin' && <button className="btn danger sm" onClick={() => setReset(true)}>Reset simulated data</button>}</div>
        {outcome && <div className="notice"><b>{outcome.scenario}</b>: {outcome.eventsRecorded} events recorded, {outcome.alerts.length} alert(s) in {outcome.processingMs} ms.
          {outcome.detail && <> Service responses: {JSON.stringify(outcome.detail)}</>}
          <ul>{outcome.alerts.map((a, i) => <li key={i}><Badge>{a.severity}</Badge> {a.title} {a.incidentId && <Link to={`/incidents/${a.incidentId}`}>open incident</Link>}</li>)}</ul>
          {outcome.devices.map(d => <span key={d.id}>{d.label}: trust {d.trust} ({d.level}) </span>)}</div>}
      </details>
      <div className="threats">
        <section>
          <h2>Alerts</h2>
          <Async q={alerts}>{a => a.alerts.length ? <>
            <Chart height={130} labels={['low', 'medium', 'high', 'critical']} series={[{ name: 'Alerts', data: ['low', 'medium', 'high', 'critical'].map(s => a.alerts.filter(x => x.severity === s).length) }]} />
            <ul className="alert-list">{a.alerts.map(x => <li key={x.id} data-sev={x.severity}><button onClick={() => setAlert(x)}><span className="row"><Badge>{x.severity}</Badge><b>{x.title}</b><Sim on={x.synthetic} /></span><small>{x.classification} · {x.user || 'no account'} · {when(x.detectedAt)}</small><small className="muted">{x.basis}</small></button></li>)}</ul>
          </> : <Empty>No alerts.</Empty>}</Async>
        </section>
        <section>
          <h2>Live event stream</h2>
          <Async q={events}>{d => <>
            <DataTable search={false} pageSize={20} rows={d.events} rowKey="eventId" empty="No events." columns={[
              { key: 'ts', label: 'Time', render: e => when(e.ts) }, { key: 'severity', label: 'Severity', render: e => <Badge>{e.severity}</Badge> },
              { key: 'category', label: 'Category', render: e => <>{e.category} <Sim on={e.synthetic} /></> }, { key: 'user', label: 'Account' },
              { key: 'resource', label: 'Resource' }, { key: 'outcome', label: 'Outcome' }, { key: 'source', label: 'Source' },
            ]} />
            <Pager total={d.total} page={d.page} limit={d.limit} onPage={setPage} />
          </>}</Async>
        </section>
      </div>
      {alert && <Modal title={alert.title} onClose={() => setAlert(null)}>
        <dl className="detail">
          {[['Description', alert.description], ['Classification', alert.classification], ['Severity', alert.severity], ['Account', alert.user], ['Device', alert.device], ['Target resource', alert.resource], ['Detected', when(alert.detectedAt)], ['Evidence', `${alert.evidenceCount} event(s)`], ['Detection basis', alert.basis], ['Recommended action', alert.recommendation], ['Status', alert.status]].map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v || '—'}</dd></div>)}
        </dl>
        {alert.incident ? <Link className="btn" to={`/incidents/${alert.incident.id}`}>Investigate incident #{alert.incident.number}</Link> : <p className="muted">Low severity: kept as an alert until related evidence appears.</p>}
      </Modal>}
      {reset && <Modal title="Reset simulated data" onClose={() => setReset(false)}>
        <p>Deletes records flagged as simulated in this organization. Real records are kept.</p>
        <input className="input" placeholder="Type RESET" value={confirmText} onChange={e => setConfirm(e.target.value)} />
        <button className="btn danger" disabled={confirmText !== 'RESET'} onClick={doReset}>Delete simulated data</button>
      </Modal>}
    </>
  )
}
