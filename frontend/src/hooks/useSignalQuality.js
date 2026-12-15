// Advisory measurements on a separate microphone stream. The original detector is not touched,
// and nothing here decides attendance. Audio never leaves the browser.
import { useRef, useCallback } from 'react'

const GATE_DB = 15

export function useSignalQuality() {
  const ref = useRef(null)

  const stop = useCallback(() => {
    ref.current?.stream.getTracks().forEach(t => t.stop())
    ref.current?.ctx.close()
    ref.current = null
  }, [])

  const start = useCallback(async () => {
    stop()
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } })
      const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 })
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 8192
      analyser.smoothingTimeConstant = 0.4
      analyser.minDecibels = -100
      analyser.maxDecibels = -10
      ctx.createMediaStreamSource(stream).connect(analyser)
      ref.current = { stream, ctx, analyser }
    } catch { ref.current = null }
  }, [stop])

  /** One reading of the 17.5-22.5 kHz band, or null when unavailable. */
  const read = useCallback(expected => {
    if (!ref.current) return null
    const { analyser, ctx } = ref.current
    const data = new Uint8Array(analyser.frequencyBinCount)
    analyser.getByteFrequencyData(data)
    const res = ctx.sampleRate / analyser.fftSize
    const lo = Math.floor(17500 / res), hi = Math.min(Math.ceil(22500 / res), data.length - 1)
    let peak = lo
    for (let i = lo; i <= hi; i++) if (data[i] > data[peak]) peak = i
    const sorted = Array.from(data.slice(lo, hi + 1)).sort((a, b) => a - b)
    const toDb = v => -100 + (v / 255) * 90
    const peakDb = toDb(data[peak])
    const floorDb = toDb(sorted[Math.floor(sorted.length / 2)])
    const prominenceDb = peakDb - floorDb
    const dominantFrequency = Math.round(peak * res)
    const deviationHz = expected ? dominantFrequency - expected : undefined
    const off = expected && Math.abs(deviationHz) > 800
    const quality = prominenceDb < 8 ? 'no-signal' : off ? (prominenceDb >= GATE_DB ? 'mismatch' : 'noise') : prominenceDb >= GATE_DB ? 'good' : 'weak'
    return { dominantFrequency, expectedFrequency: expected, deviationHz, peakDb, floorDb, prominenceDb, amplitude: data[peak] / 255, quality }
  }, [])

  return { start, stop, read }
}
