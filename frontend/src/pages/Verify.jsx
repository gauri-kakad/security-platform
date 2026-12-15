// The original student flow: listen (FFT) -> frequency within 800 Hz -> choose the board option -> server verifies.
import React, { useState, useEffect, useRef } from 'react'
import { Link, useParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { useAuth } from '../context/AuthContext'
import { useUltrasonicDetector } from '../hooks/useUltrasonic'
import { useSignalQuality } from '../hooks/useSignalQuality'
import api, { errorText } from '../utils/api'
import { useFetch, useSocketEvent, Async, Badge, PageHead, Empty } from '../components/ui'

const QUALITY_HELP = {
  good: 'Signal is clear.',
  weak: 'Weak reception: move closer to the speaker.',
  noise: 'Mostly noise: reduce nearby sound or ask for retransmission.',
  mismatch: 'A strong tone at a different frequency: it may be another room’s signal.',
  'no-signal': 'No ultrasonic peak: check the speaker is transmitting.',
}

export default function Verify() {
  const { sessionId } = useParams()
  const { socket } = useAuth()
  const q = useFetch('/sessions/mine')
  const [step, setStep] = useState('idle') // idle | mic | listening | select | verifying | success | error
  const [options, setOptions] = useState([])
  const [message, setMessage] = useState('')
  const [reading, setReading] = useState(null)
  const [freq, setFreq] = useState(null)
  const session = q.data?.sessions.find(s => s.sessionId === sessionId)
  const sessionRef = useRef(null)
  const nonceRef = useRef('')
  const signalRef = useRef(null)
  const timeout = useRef(null)
  const { signalStrength, status: detStatus, startListening, stopListening } = useUltrasonicDetector()
  const meter = useSignalQuality()
  if (session) sessionRef.current = session

  useEffect(() => {
    if (!socket) return
    const join = () => socket.emit('student:join-session', { sessionId })
    join()
    socket.on('connect', join)
    return () => socket.off('connect', join)
  }, [socket, sessionId])
  useSocketEvent('session:new', q.reload)
  useSocketEvent('session:token-refresh', d => {
    if (d.sessionId !== sessionId) return
    sessionRef.current = { ...sessionRef.current, tokenFrequency: d.tokenFrequency, expiresAt: d.expiresAt }
    q.reload()
    if (step === 'select') { halt(); setStep('error'); setMessage('The token rotated. Listen again.') }
  })
  useSocketEvent('session:ended', d => { if (d.sessionId === sessionId) { halt(); setStep('idle'); q.reload(); toast('The session has ended') } })

  const halt = () => { stopListening(); meter.stop(); clearTimeout(timeout.current) }
  useEffect(() => () => halt(), []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'listening') return
    const t = setInterval(() => setReading(meter.read(sessionRef.current?.tokenFrequency)), 500)
    return () => clearInterval(t)
  }, [step, meter.read])

  const handleDetection = async frequency => {
    const s = sessionRef.current
    if (!s || Math.abs(frequency - s.tokenFrequency) > 800) return // original client-side match
    signalRef.current = meter.read(s.tokenFrequency)
    halt()
    setFreq(frequency)
    try {
      const { data } = await api.post('/attendance/challenge', { sessionId })
      nonceRef.current = data.nonce
      setOptions(data.options)
      setStep('select')
    } catch (e) { setStep('error'); setMessage(errorText(e)) }
  }

  const listen = async () => {
    setMessage(''); setFreq(null); setReading(null)
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setStep('error')
      setMessage('The browser blocks the microphone on this address. Open the site over HTTPS (see TWO_DEVICE_LOCAL_TESTING.md). Attendance cannot be marked without real detection.')
      return
    }
    setStep('mic')
    try {
      await meter.start()
      await startListening(handleDetection)
      setStep('listening')
      timeout.current = setTimeout(() => { halt(); setStep('error'); setMessage('Signal not detected. Move closer to the speaker and try again.') }, 180000)
    } catch (e) {
      halt(); setStep('error')
      setMessage(e.name === 'NotAllowedError' ? 'Microphone permission was denied. In Chrome: Site settings → Microphone → Allow, then retry.' : `Could not open the microphone: ${e.message}`)
    }
  }

  const choose = async optionId => {
    setStep('verifying')
    try {
      await api.post('/attendance/verify', { sessionId, nonce: nonceRef.current, detectedFrequency: freq, selectedOptionId: optionId, signal: signalRef.current || undefined })
      setStep('success'); q.reload()
    } catch (e) { setStep('error'); setMessage(errorText(e)) }
  }

  const retransmit = () => api.post(`/sessions/${sessionId}/retransmit`, { quality: reading?.quality }).then(r => toast.success(r.data.message)).catch(e => toast.error(errorText(e)))

  return (
    <div className="narrow">
      <Async q={q}>{() => !session ? <Empty>You are not registered in this session. <Link to="/join">Join with its code</Link>.</Empty> : (
        <>
          <PageHead title={session.title} sub={`Created by ${session.creator.name} · ${session.class} · ${session.subject}`} crumbs={<Link to="/attendance">My sessions</Link>}>
            <Badge>{session.registrationStatus}</Badge><Badge>{session.attendanceStatus}</Badge>
          </PageHead>
          <section className="panel verify">
            {step === 'success' || session.attendanceStatus === 'present' ? (
              <><div className="orb done">✓</div><h2>Attendance marked</h2><p className="muted">Recorded as present.</p><Link className="btn ghost" to="/attendance">Done</Link></>
            ) : !session.isActive ? (
              <><div className="orb">…</div><h2>Waiting for the signal</h2><p className="muted">This page updates when the creator starts attendance.</p></>
            ) : step === 'select' ? (
              <><h2>Select the option shown on the board</h2><p className="muted">Signal detected at {freq?.toLocaleString()} Hz</p>
                <div className="options">{options.map(o => <button key={o.id} onClick={() => choose(o.id)}><span>{o.icon}</span><b>{o.id}</b><small>{o.label}</small></button>)}</div></>
            ) : step === 'listening' ? (
              <><div className="orb pulse">≋</div><h2>{detStatus === 'calibrating' ? 'Calibrating' : 'Listening for 18–22 kHz'}</h2>
                <div className="meter"><i style={{ width: `${Math.round(signalStrength * 100)}%` }} /></div>
                <p className="muted">Detector signal strength {Math.round(signalStrength * 100)}%</p>
                {reading && <dl className="readings">
                  <div><dt>Expected</dt><dd>{session.tokenFrequency} Hz</dd></div><div><dt>Dominant</dt><dd>{reading.dominantFrequency} Hz</dd></div>
                  <div><dt>Deviation</dt><dd>{reading.deviationHz} Hz</dd></div><div><dt>Amplitude</dt><dd>{reading.amplitude.toFixed(2)}</dd></div>
                  <div><dt>Prominence</dt><dd>{reading.prominenceDb.toFixed(1)} dB</dd></div><div><dt>Quality</dt><dd>{reading.quality}</dd></div>
                </dl>}
                {reading && <p>{QUALITY_HELP[reading.quality]}</p>}
                <small className="muted">Prominence is the peak above the median of the band. It is advisory and is not a calibrated SNR.</small>
                <div className="row center"><button className="btn ghost" onClick={retransmit}>Ask to retransmit</button><button className="btn ghost" onClick={() => { halt(); setStep('idle') }}>Cancel</button></div></>
            ) : step === 'mic' || step === 'verifying' ? (
              <><div className="orb pulse">…</div><h2>{step === 'mic' ? 'Allow the microphone' : 'Verifying'}</h2></>
            ) : (
              <>{step === 'error' ? <><div className="orb warn">!</div><h2>Not verified</h2><p>{message}</p></> : <><div className="orb">≋</div><h2>Ready to verify</h2><p className="muted">Hold the phone toward the speaker and allow the microphone. Audio stays on your device.</p></>}
                <button className="btn" onClick={listen}>{step === 'error' ? 'Try again' : 'Start detection'}</button></>
            )}
          </section>
        </>
      )}</Async>
    </div>
  )
}
