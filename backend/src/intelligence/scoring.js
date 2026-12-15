/**
 * Explainable device-trust model (pure functions, used live and by the research lab).
 *   R = wB*B + wS*S + wA*A + wI*I     (each component 0..100, weights sum to 1)
 *   T = 100 - R, then capped while serious evidence is unresolved.
 * Default equal weights are a neutral prior, not a validated result. See docs/RESEARCH_METHODOLOGY.md.
 */
const SEVERITY_POINTS = { informational: 0, low: 1, medium: 3, high: 6, critical: 10 };
const SEVERITIES = Object.keys(SEVERITY_POINTS);

const COMPONENT_OF = category => {
  if (category.startsWith('auth.')) return 'A';
  if (category.startsWith('session.')) return 'S';
  if (category.startsWith('access.') || category.startsWith('policy.') || category.startsWith('account.')) return 'I';
  return 'S'; // attendance.*, device.*, api.*
};
const COMPONENT_NAMES = { B: 'Behavioural deviation', S: 'Session irregularity', A: 'Authentication anomalies', I: 'Resource impact' };
const SCALE = 10; // severity points at which a component reaches ~63

const LEVELS = [[80, 'Normal'], [60, 'Caution'], [40, 'Elevated Risk'], [0, 'High Risk']];
const levelFor = t => LEVELS.find(([min]) => t >= min)[1];

const normalizeWeights = w => {
  const clean = Object.fromEntries(['B', 'S', 'A', 'I'].map(k => [k, Math.max(0, Number(w?.[k]) || 0)]));
  const sum = clean.B + clean.S + clean.A + clean.I;
  return sum > 0 ? Object.fromEntries(Object.entries(clean).map(([k, v]) => [k, v / sum])) : { B: 0.25, S: 0.25, A: 0.25, I: 0.25 };
};

/** Statistical deviation of the current window from historical windows. */
function behaviourDeviation(history, current, { minSamples = 6 } = {}) {
  const metrics = { requests: 5, denied: 1, logins: 1, connects: 1 }; // value = std floor
  if (!history || history.length < minSamples) {
    return { score: 0, maxZ: 0, samples: history?.length || 0, sufficient: false, metrics: [] };
  }
  const rows = Object.entries(metrics).map(([name, floor]) => {
    const xs = history.map(h => h[name] || 0);
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const std = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
    const value = current?.[name] || 0;
    const z = (value - mean) / Math.max(std, floor); // only increases are scored
    return { name, mean, std, value, z };
  });
  const maxZ = Math.max(0, ...rows.map(r => r.z));
  // z <= 2 scores 0; z >= 6 scores 100.
  return { score: Math.min(100, Math.max(0, (maxZ - 2) / 4) * 100), maxZ, samples: history.length, sufficient: true, metrics: rows };
}

/**
 * events: [{category, severity, ts, disposition?}] where disposition is
 * 'false_positive' (ignored) or 'resolved' (weight 0.25).
 */
function computeTrust({ events = [], baseline = null, weights, now = Date.now(), halfLifeHours = 24, reauthAt = null, unresolved = null }) {
  const w = normalizeWeights(weights);
  const points = { S: 0, A: 0, I: 0 };
  const counts = {};
  for (const e of events) {
    let p = SEVERITY_POINTS[e.severity] || 0;
    if (!p || e.disposition === 'false_positive') continue;
    const ts = new Date(e.ts).getTime();
    if (ts > now) continue;
    const comp = COMPONENT_OF(e.category);
    p *= 2 ** (-(now - ts) / (halfLifeHours * 3600e3));
    if (e.disposition === 'resolved') p *= 0.25;
    // Successful re-authentication discounts earlier authentication and session evidence.
    if (reauthAt && ts <= new Date(reauthAt).getTime() && comp !== 'I') p *= 0.25;
    points[comp] += p;
    counts[e.category] = (counts[e.category] || 0) + 1;
  }
  const components = {
    B: baseline?.score || 0,
    ...Object.fromEntries(Object.entries(points).map(([k, v]) => [k, 100 * (1 - Math.exp(-v / SCALE))])),
  };
  const contributions = Object.fromEntries(['B', 'S', 'A', 'I'].map(k => [k, w[k] * components[k]]));
  const risk = Object.values(contributions).reduce((a, b) => a + b, 0);
  const uncapped = 100 - risk;
  const cap = unresolved === 'critical' ? 39 : unresolved === 'high' ? 59 : 100;
  const trust = Math.round(Math.min(uncapped, cap) * 10) / 10;

  const reasons = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${n} x ${c}`);
  if (baseline?.sufficient && baseline.score > 0) {
    const top = [...baseline.metrics].sort((a, b) => b.z - a.z)[0];
    reasons.push(`${top.name} is ${top.z.toFixed(1)} standard deviations above this device's baseline`);
  }
  if (baseline && !baseline.sufficient) reasons.push(`Baseline still learning (${baseline.samples} activity windows)`);
  if (cap < uncapped) reasons.push(`Capped at ${cap}: unresolved ${unresolved} severity alert`);

  return { trust, level: levelFor(trust), risk, uncapped, cap, components, contributions, weights: w, reasons };
}

module.exports = { SEVERITY_POINTS, SEVERITIES, COMPONENT_NAMES, COMPONENT_OF, behaviourDeviation, computeTrust, levelFor, normalizeWeights };
