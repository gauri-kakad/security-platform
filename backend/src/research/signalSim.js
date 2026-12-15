/**
 * Runs the ORIGINAL useUltrasonic.js detector (byte-identical copy in ./vendor) in Node.
 * The microphone and AnalyserNode are software models following the Web Audio specification
 * (Blackman window, FFT, 1/N scaling, time smoothing, dB to byte mapping).
 * This is a SIMULATION: no speaker, microphone, room or phone is involved, and the original
 * 15 kHz high-pass pre-filter is not modelled.
 */
const fs = require('fs');
const path = require('path');

const SR = 48000;
const N = 8192;
const HOP = 800; // one animation frame at 60 fps
const FRAME_MS = 1000 / 60;

const hookSource = fs.readFileSync(path.join(__dirname, 'vendor/useUltrasonic.original.js'), 'utf8')
  .replace(/^import .*from 'react'.*$/m, '').replace(/export const /g, 'const ');
const loadHook = new Function('useRef', 'useState', 'useCallback', 'requestAnimationFrame', 'cancelAnimationFrame', 'navigator', 'window', 'console',
  `${hookSource}\nreturn useUltrasonicDetector;`);

const rng = seed => () => { // mulberry32
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const gaussian = r => () => Math.sqrt(-2 * Math.log(r() || 1e-12)) * Math.cos(2 * Math.PI * r());

const win = Float64Array.from({ length: N }, (_, n) => 0.42 - 0.5 * Math.cos(2 * Math.PI * n / N) + 0.08 * Math.cos(4 * Math.PI * n / N));
const cos = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos(-2 * Math.PI * i / N));
const sin = Float64Array.from({ length: N / 2 }, (_, i) => Math.sin(-2 * Math.PI * i / N));
function fft(re, im) {
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const step = N / len;
    for (let i = 0; i < N; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2, wr = cos[k * step], wi = sin[k * step];
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

function makeAnalyser({ toneHz, snrDb, noiseSigma, random }) {
  const noise = gaussian(random);
  const amp = toneHz ? noiseSigma * Math.sqrt(2 * 10 ** (snrDb / 10)) : 0;
  const ring = new Float64Array(N);
  let t = 0;
  const push = count => {
    ring.copyWithin(0, count);
    for (let i = N - count; i < N; i++, t++) ring[i] = amp * Math.sin(2 * Math.PI * toneHz * t / SR || 0) + noiseSigma * noise();
  };
  push(N);
  const smooth = new Float64Array(N / 2);
  const re = new Float64Array(N), im = new Float64Array(N);
  const a = {
    fftSize: N, smoothingTimeConstant: 0.8, minDecibels: -100, maxDecibels: -30, last: null,
    get frequencyBinCount() { return a.fftSize / 2; },
    getByteFrequencyData(out) {
      push(HOP);
      for (let i = 0; i < N; i++) { re[i] = ring[i] * win[i]; im[i] = 0; }
      fft(re, im);
      const tau = a.smoothingTimeConstant, range = a.maxDecibels - a.minDecibels;
      for (let k = 0; k < N / 2; k++) {
        smooth[k] = tau * smooth[k] + (1 - tau) * Math.hypot(re[k], im[k]) / N;
        const db = 20 * Math.log10(smooth[k] || 1e-12);
        out[k] = Math.max(0, Math.min(255, Math.floor(255 / range * (db - a.minDecibels))));
      }
      a.last = out.slice();
    },
  };
  return a;
}

/** Peak level above the median level of the 17.5-22.5 kHz band, in dB. Same definition as the UI meter. */
function prominenceDb(bytes, { minDecibels = -100, maxDecibels = -10 } = {}) {
  const res = SR / N;
  const band = Array.from(bytes.slice(Math.floor(17500 / res), Math.ceil(22500 / res) + 1)).sort((x, y) => x - y);
  return (band[band.length - 1] - band[Math.floor(band.length / 2)]) / 255 * (maxDecibels - minDecibels);
}

/**
 * One listening attempt. Returns the first detection each policy would accept, applying the
 * client's original rule |detected - expected| <= 800 Hz.
 */
async function listen({ toneHz, expectedHz, snrDb, noiseSigma = 0.003, frames = 90, gateDb = 15, seed = 1 }) {
  const analyser = makeAnalyser({ toneHz, snrDb, noiseSigma, random: rng(seed) });
  const queue = [];
  const quiet = { log() {}, error() {} };
  const AudioContext = function () {
    return {
      sampleRate: SR, close() {},
      createAnalyser: () => analyser,
      createMediaStreamSource: () => ({ connect() {} }),
      createBiquadFilter: () => ({ frequency: {}, Q: {}, connect() {} }),
    };
  };
  const useDetector = loadHook(v => ({ current: v }), v => [v, () => {}], f => f, cb => queue.push(cb), () => {},
    { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } }, { AudioContext }, quiet);
  const detector = useDetector();
  let frame = 1;
  let baseline = null;
  let gated = null;
  await detector.startListening(frequency => {
    if (Math.abs(frequency - expectedHz) > 800) return;
    const hit = { frame, frequency, prominence: prominenceDb(analyser.last) };
    baseline ||= hit;
    if (!gated && hit.prominence >= gateDb) gated = hit;
  });
  while (queue.length && frame < frames && !gated) { frame++; queue.shift()(); }
  detector.stopListening();
  return { baseline, gated, framesRun: frame };
}

module.exports = { listen, prominenceDb, rng, FRAME_MS, SR, N };
