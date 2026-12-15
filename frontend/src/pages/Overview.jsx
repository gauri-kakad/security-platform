import React from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useFetch, useSocketEvent, Async, Badge, Chart, Empty, Sim, when } from '../components/ui'

export default function Overview() {
  const { labels, user } = useAuth()
  const q = useFetch('/reports/overview')
  useSocketEvent('security:event', () => {})
  useSocketEvent('incident:updated', () => q.reload())
  return (
    <Async q={q}>{d => {
      const dist = d.devices?.distribution || {}
      return (
        <>
          <section className="hero">
            <div>
              <p className="eyebrow">{d.org.type === 'college' ? 'Educational organization' : 'Company'}{d.org.isDemo && ' · demo data'}</p>
              <h1>{d.org.name}</h1>
              <p>Signed in as {[user.title, user.name].filter(Boolean).join(' ')}, {labels[d.role]}</p>
            </div>
            <dl>
              <div><dt>Live now</dt><dd>{d.sessions.live}</dd></div>
              <div><dt>Open to join</dt><dd>{d.sessions.open}</dd></div>
              <div><dt>Registered in open</dt><dd>{d.sessions.registeredInOpen}</dd></div>
              {d.devices && <div><dt>Devices connected</dt><dd>{d.devices.online}<small>/{d.devices.total}</small></dd></div>}
            </dl>
          </section>
          <div className="split">
            <section>
              <h2>{labels.record} activity, last 14 days</h2>
              {d.attendanceByDay.some(x => x.present || x.absent)
                ? <Chart stacked labels={d.attendanceByDay.map(x => x.day.slice(5))} series={[{ name: 'Present', data: d.attendanceByDay.map(x => x.present), color: '#2f7f79' }, { name: 'Absent', data: d.attendanceByDay.map(x => x.absent), color: '#d9c9a3' }]} />
                : <Empty>No attendance recorded in this period.</Empty>}
              <h2>Recent sessions</h2>
              {d.sessions.recent.length ? <ul className="lines">{d.sessions.recent.map(s => (
                <li key={s.sessionId}><Link to={d.role === 'participant' ? '/attendance' : `/attendance/${s.sessionId}`}>{s.title}</Link><span className="grow" /><small className="muted">{when(s.createdAt)}</small><Badge>{s.state}</Badge></li>
              ))}</ul> : <Empty>{d.role === 'participant' ? <>You have not joined a session. <Link to="/join">Join with a code</Link></> : <>No sessions yet. <Link to="/attendance">Create one</Link></>}</Empty>}
            </section>
            {d.devices ? (
              <aside>
                <h2>Trust distribution</h2>
                {d.devices.total ? <div className="distribution">{['Normal', 'Caution', 'Elevated Risk', 'High Risk'].map(l => <div key={l}><span>{l}</span><i style={{ width: `${((dist[l] || 0) / d.devices.total) * 100}%` }} data-level={l} /><b>{dist[l] || 0}</b></div>)}</div> : <Empty>No devices yet.</Empty>}
                {d.devices.simulated > 0 && <small className="muted">{d.devices.simulated} of these devices are simulated.</small>}
                <h2>Open incidents</h2>
                {d.incidents.length ? <ul className="lines">{d.incidents.map(i => <li key={i.id}><Badge>{i.severity}</Badge><Link to={`/incidents/${i.id}`}>#{i.number} {i.title}</Link><Sim on={i.synthetic} /></li>)}</ul> : <Empty>No open incidents.</Empty>}
                <h2>Event timeline</h2>
                {d.timeline.length ? <ol className="timeline">{d.timeline.map((e, i) => <li key={i} data-sev={e.severity}><b>{e.category}</b> {e.user} <Sim on={e.synthetic} /><small>{when(e.ts)}</small></li>)}</ol> : <Empty>No notable events.</Empty>}
                <h2>Research highlights</h2>
                {d.research.length ? <ul className="lines column">{d.research.map(r => <li key={r.id}><Link to={`/research?exp=${r.experiment}`}>{r.headline}</Link><small className="muted">{r.evidenceType}</small></li>)}</ul> : <Empty>No experiments run yet. <Link to="/research">Open the lab</Link></Empty>}
              </aside>
            ) : (
              <aside>
                <h2>Next step</h2>
                {d.role === 'participant' ? <><p>Join a session with its code, then verify when the signal is live.</p><div className="stack"><Link className="btn" to="/join">Join a session</Link><Link className="btn ghost" to="/attendance">My sessions</Link></div></>
                  : <><p>Create a {labels.session?.toLowerCase()}, share its code, and start the ultrasonic signal.</p><Link className="btn" to="/attendance">Open attendance workspace</Link></>}
              </aside>
            )}
          </div>
        </>
      )
    }}</Async>
  )
}
