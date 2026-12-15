/** Security event pipeline: ingest -> rule detection -> alert -> correlation -> incident -> trust. */
const { v4: uuid } = require('uuid');
const { SecurityEvent, Alert, Incident, DeviceProfile, TrustHistory, Observation, Organization, Membership } = require('../models/platform');
const { detect, WINDOW_MS } = require('../intelligence/detection');
const { linkScore, CORRELATION_WINDOW_MS } = require('../intelligence/correlation');
const { computeTrust, behaviourDeviation, SEVERITIES } = require('../intelligence/scoring');
const sockets = require('../sockets/socketManager');
const { notify } = require('./audit');

const WINDOW = 10 * 60e3;
const windowStart = (t = Date.now()) => new Date(Math.floor(t / WINDOW) * WINDOW);
const CLOSED = ['Resolved', 'False Positive'];
const maxSeverity = (a, b) => (SEVERITIES.indexOf(a) >= SEVERITIES.indexOf(b) ? a : b);

// Serialize pipeline work per account so dedupe, numbering and trust stay consistent.
const queues = new Map();
function serial(key, task) {
  const next = (queues.get(key) || Promise.resolve()).then(task, task);
  queues.set(key, next.catch(() => {}));
  return next;
}

async function recordEvent(input) {
  if (!input.orgId) return null;
  const event = await SecurityEvent.create({ eventId: uuid(), severity: 'informational', ...input });
  sockets.emitSecurity(event.orgId, 'security:event', publicEvent(event));
  if (event.severity === 'informational' && event.category !== 'auth.login_success') return { event, alerts: [] };
  const alerts = await serial(String(event.orgId), () => analyse(event));
  if (event.deviceId) await updateTrust(event.deviceId, event.category);
  return { event, alerts };
}

const publicEvent = e => ({
  eventId: e.eventId, ts: e.ts, category: e.category, severity: e.severity, resource: e.resource, outcome: e.outcome,
  userId: e.userId, deviceId: e.deviceId, source: e.source, synthetic: e.synthetic,
});

async function analyse(event) {
  if (!event.userId && !event.deviceId) return [];
  const now = Math.max(Date.now(), +event.ts);
  const subject = event.userId ? { userId: event.userId } : { deviceId: event.deviceId };
  const recent = await SecurityEvent.find({ orgId: event.orgId, ...subject, synthetic: event.synthetic, ts: { $gte: new Date(now - WINDOW_MS) } }).lean();
  const matches = detect(recent, { now });
  const changed = [];

  for (const m of matches) {
    const ids = m.evidence.map(e => e.eventId);
    if (!ids.includes(event.eventId)) continue; // this event did not contribute
    const base = `${m.ruleId}:${event.userId || event.deviceId}:${event.synthetic ? 's' : 'r'}`;
    let alert = await Alert.findOne({ orgId: event.orgId, dedupeKey: new RegExp(`^${base}:`), lastEventAt: { $gte: new Date(now - WINDOW_MS) }, status: { $ne: 'closed' } });
    const resource = m.evidence.map(e => e.resource).filter(Boolean).pop() || '';
    if (alert) {
      const escalated = maxSeverity(m.severity, alert.severity) !== alert.severity;
      alert.eventIds = [...new Set([...alert.eventIds, ...ids])];
      alert.severity = maxSeverity(m.severity, alert.severity);
      alert.basis = m.basis;
      alert.lastEventAt = new Date(now);
      await alert.save();
      if (!alert.incidentId || escalated) await attachToIncident(alert);
    } else {
      alert = await Alert.create({
        orgId: event.orgId, ruleId: m.ruleId, title: m.title, description: `${m.title}. ${m.basis}.`,
        classification: m.classification, severity: m.severity, userId: event.userId, deviceId: event.deviceId,
        sessionRef: m.evidence.map(e => e.sessionRef).filter(Boolean).pop(), resource,
        ipHash: m.evidence.map(e => e.metadata?.ipHash).filter(Boolean).pop(),
        eventIds: ids, basis: m.basis, recommendation: m.recommendation, detectedAt: new Date(now), lastEventAt: new Date(now),
        dedupeKey: `${base}:${uuid()}`, synthetic: event.synthetic,
      });
      await attachToIncident(alert);
    }
    sockets.emitSecurity(event.orgId, 'security:alert', { id: alert._id, title: alert.title, severity: alert.severity, synthetic: alert.synthetic });
    changed.push(alert);
  }
  return changed;
}

async function attachToIncident(alert) {
  const since = new Date(+alert.detectedAt - CORRELATION_WINDOW_MS);
  const open = await Incident.find({ orgId: alert.orgId, synthetic: alert.synthetic, status: { $nin: CLOSED } });
  let incident = alert.incidentId ? open.find(i => i._id.equals(alert.incidentId)) : null;
  const links = [];
  for (const candidate of open) {
    const others = await Alert.find({ _id: { $in: candidate.alertIds, $ne: alert._id }, detectedAt: { $gte: since } }).lean();
    for (const o of others) {
      const r = linkScore(alert.toObject(), o);
      if (r.linked && (!incident || incident._id.equals(candidate._id))) {
        incident = candidate;
        links.push({ alertA: o._id, alertB: alert._id, score: r.score, reasons: r.reasons });
      }
    }
  }
  const serious = SEVERITIES.indexOf(alert.severity) >= SEVERITIES.indexOf('medium');
  if (!incident && !serious) return; // low alerts alone stay as alerts

  const created = !incident;
  if (created) {
    const last = await Incident.findOne({ orgId: alert.orgId }).sort({ number: -1 }).select('number').lean();
    incident = new Incident({ orgId: alert.orgId, number: (last?.number || 0) + 1, title: alert.title, severity: alert.severity, synthetic: alert.synthetic, openedAt: alert.detectedAt });
    incident.timeline.push({ at: alert.detectedAt, text: `Incident opened from alert: ${alert.title}` });
  }
  const isNew = !incident.alertIds.some(id => id.equals(alert._id));
  const escalated = maxSeverity(alert.severity, incident.severity) !== incident.severity;
  if (isNew) {
    incident.alertIds.push(alert._id);
    if (!created) incident.timeline.push({ at: alert.detectedAt, text: `Related alert added: ${alert.title}` });
    const have = new Set(incident.correlations.map(c => `${c.alertA}:${c.alertB}`));
    links.forEach(l => { if (!have.has(`${l.alertA}:${l.alertB}`)) incident.correlations.push(l); });
  }
  if (escalated) { incident.severity = alert.severity; incident.title = alert.title; }
  if (alert.userId && !incident.userIds.some(u => u.equals(alert.userId))) incident.userIds.push(alert.userId);
  if (alert.deviceId && !incident.deviceIds.some(d => d.equals(alert.deviceId))) incident.deviceIds.push(alert.deviceId);
  await incident.save();
  alert.status = 'in_incident';
  alert.incidentId = incident._id;
  await alert.save();
  sockets.emitSecurity(alert.orgId, 'incident:updated', { id: incident._id, number: incident.number, status: incident.status });

  if (created && !alert.synthetic && ['high', 'critical'].includes(incident.severity)) {
    const admins = await Membership.find({ orgId: alert.orgId, role: { $in: ['admin', 'analyst'] } }).lean();
    await Promise.all(admins.map(a => notify(a.userId, alert.orgId, `Incident #${incident.number}: ${incident.title}`, `/incidents/${incident._id}`)));
  }
}

/** Recompute and persist a device's trust score. */
async function updateTrust(deviceId, trigger = 'recalculation', at = Date.now()) {
  const device = await DeviceProfile.findById(deviceId);
  if (!device) return null;
  const org = await Organization.findById(device.orgId).lean();
  const halfLife = org?.settings?.trustHalfLifeHours || 24;
  const since = new Date(at - halfLife * 3600e3 * 7);
  const events = await SecurityEvent.find({ deviceId, ts: { $gte: since } }).lean();
  const alerts = await Alert.find({ orgId: device.orgId, deviceId }).populate('incidentId', 'status').lean();

  const disposition = {};
  let unresolved = null;
  for (const a of alerts) {
    const status = a.incidentId?.status;
    if (status === 'False Positive') a.eventIds.forEach(id => { disposition[id] = 'false_positive'; });
    else if (status === 'Resolved') a.eventIds.forEach(id => { disposition[id] ||= 'resolved'; });
    else if (a.status !== 'closed' && ['high', 'critical'].includes(a.severity)) unresolved = unresolved === 'critical' ? unresolved : a.severity;
  }
  const reauth = events.filter(e => e.category === 'auth.reauth_success').sort((a, b) => b.ts - a.ts)[0];

  const current = await Observation.findOne({ deviceId, windowStart: windowStart(at) }).lean();
  const history = await Observation.find({ deviceId, windowStart: { $lt: windowStart(at), $gte: new Date(at - 14 * 86400e3) } }).limit(2000).lean();
  const baseline = behaviourDeviation(history, current);

  const result = computeTrust({
    events: events.map(e => ({ ...e, disposition: disposition[e.eventId] })),
    baseline, weights: org?.settings?.trustWeights, now: at, halfLifeHours: halfLife, reauthAt: reauth?.ts, unresolved,
  });
  const changed = Math.abs(result.trust - device.trust) >= 0.5;
  device.trust = result.trust;
  device.level = result.level;
  device.breakdown = { ...result, baseline };
  await device.save();
  if (changed || trigger === 'seed') {
    await TrustHistory.create({ orgId: device.orgId, deviceId, userId: device.userId, ts: new Date(at), trust: result.trust, level: result.level, breakdown: { components: result.components, contributions: result.contributions, reasons: result.reasons }, trigger, synthetic: device.synthetic });
    sockets.emitSecurity(device.orgId, 'device:trust', { deviceId, trust: result.trust, level: result.level });
    sockets.emitToUser(device.userId, 'device:trust', { deviceId, trust: result.trust, level: result.level });
  }
  return device;
}

/** Count activity into the current behaviour window. */
async function observe({ orgId, userId, deviceId, synthetic = false }, inc, at = Date.now()) {
  if (!orgId || !deviceId) return;
  await Observation.updateOne({ orgId, deviceId, windowStart: windowStart(at) },
    { $inc: inc, $setOnInsert: { userId, synthetic } }, { upsert: true })
    .catch(e => { if (e.code !== 11000) throw e; });
}

module.exports = { recordEvent, updateTrust, observe, publicEvent, windowStart, WINDOW };

/** Raise one deviation event per device per window when activity is far above its baseline. */
async function checkDeviation(deviceId, at = Date.now()) {
  const device = await DeviceProfile.findById(deviceId).lean();
  if (!device) return false;
  const current = await Observation.findOne({ deviceId, windowStart: windowStart(at) }).lean();
  if (!current) return false;
  const history = await Observation.find({ deviceId, windowStart: { $lt: windowStart(at), $gte: new Date(at - 14 * 86400e3) } }).limit(2000).lean();
  const b = behaviourDeviation(history, current);
  if (!b.sufficient || b.maxZ < 3) return false;
  if (await SecurityEvent.exists({ deviceId, category: 'api.behaviour_deviation', ts: { $gte: windowStart(at) } })) return false;
  await recordEvent({
    orgId: device.orgId, userId: device.userId, deviceId, category: 'api.behaviour_deviation', severity: 'low', resource: 'activity rate',
    outcome: 'observed', metadata: { maxZ: Math.round(b.maxZ * 10) / 10 }, synthetic: device.synthetic,
  });
  return true;
}
module.exports.checkDeviation = checkDeviation;
