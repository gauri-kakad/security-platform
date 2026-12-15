/**
 * Link alerts that may belong to one incident (pure). A link is an investigative lead,
 * not proof of a coordinated attack.
 */
const CORRELATION_WINDOW_MS = 30 * 60e3;
const WEIGHTS = { user: 3, device: 3, ipHash: 2, resource: 2, rule: 1 };
const LINK_THRESHOLD = 3;

function linkScore(a, b, { windowMs = CORRELATION_WINDOW_MS, threshold = LINK_THRESHOLD } = {}) {
  const gap = Math.abs(new Date(a.detectedAt) - new Date(b.detectedAt));
  const reasons = [];
  let score = 0;
  const same = (key, weight, text) => {
    if (a[key] && b[key] && String(a[key]) === String(b[key])) { score += weight; reasons.push(text); }
  };
  if (gap > windowMs) return { linked: false, score: 0, reasons };
  same('userId', WEIGHTS.user, 'same account');
  same('deviceId', WEIGHTS.device, 'same device');
  same('ipHash', WEIGHTS.ipHash, 'same network address (hashed)');
  same('resource', WEIGHTS.resource, 'same target resource');
  same('sessionRef', WEIGHTS.resource, 'same attendance session');
  same('ruleId', WEIGHTS.rule, 'same behaviour pattern');
  if (reasons.length) reasons.push(`${Math.round(gap / 60000)} min apart`);
  return { linked: score >= threshold, score, reasons };
}

/** Union-find grouping over all pairs. Returns { groups: [[index]], links: [] }. */
function correlate(alerts, opts) {
  const parent = alerts.map((_, i) => i);
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const links = [];
  for (let i = 0; i < alerts.length; i++) {
    for (let j = i + 1; j < alerts.length; j++) {
      const r = linkScore(alerts[i], alerts[j], opts);
      if (r.linked) { links.push({ a: i, b: j, score: r.score, reasons: r.reasons }); parent[find(i)] = find(j); }
    }
  }
  const groups = {};
  alerts.forEach((_, i) => (groups[find(i)] ||= []).push(i));
  return { groups: Object.values(groups), links };
}

module.exports = { correlate, linkScore, CORRELATION_WINDOW_MS, LINK_THRESHOLD, WEIGHTS };
