import React, { useState, useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import api, { errorText, download } from '../utils/api'
import { useFetch, useSocketEvent, Async, Badge, Chart, Empty, Field, PageHead, Tabs, when } from '../components/ui'

export default function Research() {
  const [params, setParams] = useSearchParams()
  const list = useFetch('/research/experiments')
  const id = params.get('exp') || 'signal'
  const runs = useFetch(`/research/runs?experiment=${id}`)
  const [runId, setRunId] = useState(null)
  const [config, setConfig] = useState({})
  const selected = runId || runs.data?.runs[0]?.id
  const status = runs.data?.runs.find(r => r.id === selected)?.status
  const detail = useFetch(selected ? `/research/runs/${selected}` : null)
  const running = runs.data?.runs.some(r => r.status === 'running')

  useEffect(() => { setRunId(null); setConfig({}) }, [id])
  useEffect(() => { if (!running) return; const t = setInterval(() => { runs.reload(); detail.reload() }, 1500); return () => clearInterval(t) }, [running, runs.reload, detail.reload])
  useSocketEvent('research:done', () => { runs.reload(); detail.reload() })

  const start = async () => {
    try { const { data } = await api.post(`/research/${id}/run`, { config }); setRunId(data.runId); runs.reload() } catch (e) { toast.error(errorText(e)) }
  }
  const exportAs = fmt => download(`/research/runs/${selected}/export?format=${fmt}`, `experiment-${id}.${fmt}`).catch(e => toast.error(errorText(e)))

  return (
    <>
      <PageHead title="Research laboratory" sub="Every result is computed on demand by the backend. Simulations are labelled; none of these are physical device tests." />
      <Async q={list}>{d => {
        const exp = d.experiments.find(e => e.id === id) || d.experiments[0]
        const run = detail.data?.run
        return (
          <>
            <Tabs value={exp.id} onChange={v => setParams({ exp: v })} tabs={d.experiments.map((e, i) => [e.id, `${i + 1}. ${e.title}`])} />
            <div className="split reverse">
              <aside className="panel notebook">
                <Badge tone="amber">{exp.evidence}</Badge>
                <h3>Objective</h3><p>{exp.objective}</p>
                <h3>Method</h3><p>{exp.method}</p>
                <h3>Configuration</h3>
                {exp.config.map(c => <Field key={c.key} label={c.label}><input className="input" type="number" min={c.min} max={c.max} value={config[c.key] ?? c.default} onChange={e => setConfig({ ...config, [c.key]: e.target.value })} /></Field>)}
                <button className="btn" onClick={start} disabled={running}>{running ? 'Running…' : 'Run experiment'}</button>
                <h3>History</h3>
                {runs.data?.runs.length ? <ul className="history">{runs.data.runs.map(r => <li key={r.id}><button className={r.id === selected ? 'on' : ''} onClick={() => setRunId(r.id)}>{when(r.createdAt)} <Badge>{r.status}</Badge></button></li>)}</ul> : <p className="muted">No runs yet.</p>}
              </aside>
              <section>
                {!selected ? <Empty>Run the experiment to see results.</Empty>
                  : status === 'running' || run?.status === 'running' ? <div className="state"><span className="spinner" /> Executing on the server…</div>
                  : run?.status === 'failed' ? <div className="state error">Run failed: {run.error}</div>
                  : run?.results ? (
                    <>
                      <div className="row between"><h2>{run.results.headline}</h2><div className="row"><button className="btn ghost sm" onClick={() => exportAs('csv')}>CSV</button><button className="btn ghost sm" onClick={() => exportAs('json')}>JSON</button></div></div>
                      <p className="muted">{run.evidenceType} · {when(run.createdAt)} · {run.durationMs} ms · {Object.entries(run.config).map(([k, v]) => `${k}=${v}`).join(', ')}</p>
                      {run.results.charts.map(c => <div key={c.title}><h3>{c.title}</h3><Chart type={c.type} labels={c.labels} series={c.series} /></div>)}
                      {run.results.tables.map(t => <div key={t.title}><h3>{t.title}</h3><div className="scroll"><table><thead><tr>{t.columns.map(c => <th key={c}>{c}</th>)}</tr></thead><tbody>{t.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j} data-label={t.columns[j]}>{v ?? '—'}</td>)}</tr>)}</tbody></table></div></div>)}
                      {run.results.calibration && <p className="notice">Calibrated weights from synthetic data: {Object.entries(run.results.calibration.weights).map(([k, v]) => `${k} ${v}`).join(', ')}. An administrator can enter them under Administration → Security.</p>}
                      <h3>Limitations</h3><ul>{run.results.notes.map(n => <li key={n}>{n}</li>)}</ul>
                    </>
                  ) : <div className="state">Loading…</div>}
              </section>
            </div>
          </>
        )
      }}</Async>
    </>
  )
}
