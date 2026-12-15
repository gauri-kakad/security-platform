const router = require('express').Router();
const P = require('../models/platform');
const { protect, orgContext, requireOrgRole } = require('../middleware/auth');
const { wrap, fail, str, page, escapeRegex, oneOf } = require('../utils/http');
const { audit } = require('../services/audit');
const events = require('../services/events');
const response = require('../services/response');
const simulator = require('../services/simulator');
const { COMPONENT_NAMES, SEVERITIES } = require('../intelligence/scoring');

router.use(protect, orgContext);
const analysts = requireOrgRole('admin', 'analyst');
const admin = requireOrgRole('admin');

// data=real (default) | simulated | all
const scope = (req, extra = {}) => {
  const data = oneOf(req.query.data, ['real', 'simulated', 'all'], 'all');
  return { orgId: req.org._id, ...(data === 'all' ? {} : { synthetic: data === 'simulated' }), ...extra };
};

router.use(analysts);

router.get('/devices', wrap(async (req, res) => {
  const filter = scope(req);
  if (str(req.query.level)) filter.level = str(req.query.level, 20);
  const sort = req.query.sort === 'recent' ? { lastSeen: -1 } : { trust: 1, lastSeen: -1 };
  const { skip, limit, page: p } = page(req.query);
  const [rows, total] = await Promise.all([
    P.DeviceProfile.find(filter).populate('userId', 'name email').sort(sort).skip(skip).limit(limit).lean(),
    P.DeviceProfile.countDocuments(filter),
  ]);
  res.json({ total, page: p, limit, componentNames: COMPONENT_NAMES, weights: req.org.settings.trustWeights, devices: rows.map(d => ({ id: d._id, label: d.label, user: d.userId?.name || 'Deleted account', userId: d.userId?._id, trust: d.trust, level: d.level, online: d.online, lastSeen: d.lastSeen, reauthRequired: d.reauthRequired, synthetic: d.synthetic })) });
}));

router.get('/devices/:id', wrap(async (req, res) => {
  const found = await P.DeviceProfile.findOne({ _id: req.params.id, orgId: req.org._id }).select('_id').lean();
  if (!found) fail(404, 'Device not found');
  await events.updateTrust(found._id, 'review');
  const d = await P.DeviceProfile.findById(found._id).populate('userId', 'name email').lean();
  const [history, observations, evs, alerts] = await Promise.all([
    P.TrustHistory.find({ deviceId: d._id }).sort({ ts: -1 }).limit(100).lean(),
    P.Observation.find({ deviceId: d._id }).sort({ windowStart: -1 }).limit(48).lean(),
    P.SecurityEvent.find({ deviceId: d._id }).sort({ ts: -1 }).limit(60).lean(),
    P.Alert.find({ orgId: req.org._id, deviceId: d._id }).sort({ detectedAt: -1 }).limit(20).lean(),
  ]);
  res.json({ device: { ...d, user: d.userId?.name, userId: d.userId?._id }, componentNames: COMPONENT_NAMES, history: history.reverse(), observations: observations.reverse(), events: evs.map(events.publicEvent), alerts });
}));

// Graph of devices linked by correlated alerts.
router.get('/relationships', wrap(async (req, res) => {
  const incidents = await P.Incident.find(scope(req)).sort({ openedAt: -1 }).limit(30).lean();
  const ids = incidents.flatMap(i => i.alertIds);
  const alerts = await P.Alert.find({ _id: { $in: ids } }).populate('userId', 'name').lean();
  const byId = new Map(alerts.map(a => [String(a._id), a]));
  const nodes = new Map();
  const edges = new Map();
  const key = a => String(a.deviceId || a.userId?._id || '');
  for (const a of alerts) if (key(a)) nodes.set(key(a), { id: key(a), label: a.userId?.name || 'Unknown', synthetic: a.synthetic });
  for (const i of incidents) {
    for (const c of i.correlations) {
      const x = byId.get(String(c.alertA)); const y = byId.get(String(c.alertB));
      if (!x || !y || key(x) === key(y) || !key(x) || !key(y)) continue;
      edges.set([key(x), key(y)].sort().join('|'), { from: key(x), to: key(y), reasons: c.reasons, incident: i.number, incidentId: i._id });
    }
  }
  res.json({ nodes: [...nodes.values()], edges: [...edges.values()] });
}));

router.get('/events', wrap(async (req, res) => {
  const filter = scope(req);
  if (SEVERITIES.includes(req.query.severity)) filter.severity = req.query.severity;
  if (str(req.query.category)) filter.category = new RegExp(`^${escapeRegex(str(req.query.category, 60))}`);
  if (str(req.query.q)) filter.$or = ['category', 'resource', 'outcome', 'source'].map(k => ({ [k]: new RegExp(escapeRegex(str(req.query.q, 60)), 'i') }));
  const { skip, limit, page: p } = page(req.query);
  const [rows, total] = await Promise.all([
    P.SecurityEvent.find(filter).populate('userId', 'name').populate('deviceId', 'label').sort({ ts: -1 }).skip(skip).limit(limit).lean(),
    P.SecurityEvent.countDocuments(filter),
  ]);
  res.json({ total, page: p, limit, events: rows.map(e => ({ ...events.publicEvent(e), userId: e.userId?._id, deviceId: e.deviceId?._id, user: e.userId?.name || '', device: e.deviceId?.label || '', sessionRef: e.sessionRef, metadata: e.metadata, detectionSource: e.detectionSource })) });
}));

router.get('/alerts', wrap(async (req, res) => {
  const filter = scope(req);
  if (SEVERITIES.includes(req.query.severity)) filter.severity = req.query.severity;
  const { skip, limit, page: p } = page(req.query);
  const [rows, total] = await Promise.all([
    P.Alert.find(filter).populate('userId', 'name').populate('deviceId', 'label').populate('incidentId', 'number status').sort({ detectedAt: -1 }).skip(skip).limit(limit).lean(),
    P.Alert.countDocuments(filter),
  ]);
  res.json({ total, page: p, limit, alerts: rows.map(a => ({ id: a._id, title: a.title, description: a.description, classification: a.classification, severity: a.severity, user: a.userId?.name, userId: a.userId?._id, device: a.deviceId?.label, resource: a.resource, detectedAt: a.detectedAt, basis: a.basis, recommendation: a.recommendation, status: a.incidentId?.status || a.status, incident: a.incidentId ? { id: a.incidentId._id, number: a.incidentId.number } : null, evidenceCount: a.eventIds.length, eventIds: a.eventIds, synthetic: a.synthetic })) });
}));

router.get('/incidents', wrap(async (req, res) => {
  const filter = scope(req);
  if (P.INCIDENT_STATES.includes(req.query.status)) filter.status = req.query.status;
  if (SEVERITIES.includes(req.query.severity)) filter.severity = req.query.severity;
  if (str(req.query.q)) filter.title = new RegExp(escapeRegex(str(req.query.q, 60)), 'i');
  const { skip, limit, page: p } = page(req.query);
  const [rows, total] = await Promise.all([
    P.Incident.find(filter).populate('assigneeId', 'name').sort({ openedAt: -1 }).skip(skip).limit(limit).lean(),
    P.Incident.countDocuments(filter),
  ]);
  res.json({ total, page: p, limit, states: P.INCIDENT_STATES, incidents: rows.map(i => ({ id: i._id, number: i.number, title: i.title, severity: i.severity, status: i.status, alerts: i.alertIds.length, accounts: i.userIds.length, openedAt: i.openedAt, assignee: i.assigneeId?.name, synthetic: i.synthetic })) });
}));

const loadIncident = async req => {
  const i = await P.Incident.findOne({ _id: req.params.id, orgId: req.org._id });
  if (!i) fail(404, 'Incident not found');
  return i;
};

router.get('/incidents/:id', wrap(async (req, res) => {
  const i = await (await loadIncident(req)).populate([{ path: 'userIds', select: 'name email' }, { path: 'deviceIds', select: 'label trust level' }, { path: 'assigneeId', select: 'name' }, { path: 'notes.by', select: 'name' }, { path: 'timeline.by', select: 'name' }]);
  const alerts = await P.Alert.find({ _id: { $in: i.alertIds } }).sort({ detectedAt: 1 }).lean();
  const [evs, actions, trust, team] = await Promise.all([
    P.SecurityEvent.find({ orgId: req.org._id, eventId: { $in: alerts.flatMap(a => a.eventIds) } }).sort({ ts: 1 }).lean(),
    P.ResponseAction.find({ orgId: req.org._id, incidentId: i._id }).populate('performedBy', 'name').sort({ createdAt: 1 }).lean(),
    P.TrustHistory.find({ deviceId: { $in: i.deviceIds } }).sort({ ts: -1 }).limit(60).lean(),
    P.Membership.find({ orgId: req.org._id, role: { $in: ['admin', 'analyst'] } }).populate('userId', 'name').lean(),
  ]);
  res.json({
    incident: i.toObject(), states: P.INCIDENT_STATES, alerts, events: evs.map(e => ({ ...events.publicEvent(e), metadata: e.metadata })), actions, trust: trust.reverse(),
    assignees: team.filter(m => m.userId).map(m => ({ id: m.userId._id, name: m.userId.name })),
  });
}));

router.patch('/incidents/:id', wrap(async (req, res) => {
  const i = await loadIncident(req);
  const { status, assigneeId, note, resolution } = req.body;
  if (resolution !== undefined) i.resolution = str(resolution, 1000);
  if (note) {
    i.notes.push({ by: req.user._id, text: str(note, 2000) });
    i.timeline.push({ by: req.user._id, text: 'Investigation note added' });
  }
  if (assigneeId !== undefined) {
    if (assigneeId && !(await P.Membership.exists({ orgId: req.org._id, userId: str(assigneeId, 24), role: { $in: ['admin', 'analyst'] } }))) fail(400, 'Assignee must be an administrator or analyst');
    i.assigneeId = assigneeId || undefined;
    i.timeline.push({ by: req.user._id, text: assigneeId ? 'Assignee changed' : 'Assignee cleared' });
  }
  if (status && status !== i.status) {
    if (!P.INCIDENT_STATES.includes(status)) fail(400, 'Unknown status');
    const closing = ['Resolved', 'False Positive'].includes(status);
    if (closing && !i.resolution) fail(400, 'Record resolution details before closing');
    i.timeline.push({ by: req.user._id, text: `Status: ${i.status} -> ${status}` });
    i.status = status;
    i.closedAt = closing ? new Date() : undefined;
    await P.Alert.updateMany({ _id: { $in: i.alertIds } }, { status: closing ? 'closed' : 'in_incident' });
  }
  i.firstResponseAt ||= new Date();
  await i.save();
  await audit(req.org._id, req.user._id, 'incident.update', i.number, { status, assigneeId, noted: !!note });
  for (const d of i.deviceIds) await events.updateTrust(d, `incident #${i.number}: ${i.status}`);
  require('../sockets/socketManager').emitSecurity(req.org._id, 'incident:updated', { id: i._id, number: i.number, status: i.status });
  res.json({ message: 'Incident updated' });
}));

router.post('/actions', wrap(async (req, res) => {
  const action = await response.perform({ orgId: req.org._id, actor: req.user, actorRole: req.membership.role, body: req.body });
  res.status(201).json({ action });
}));

router.get('/accounts', wrap(async (req, res) => {
  const rows = await P.Membership.find({ orgId: req.org._id, status: { $ne: 'active' } }).populate('userId', 'name email').lean();
  res.json({ accounts: rows.map(m => ({ userId: m.userId?._id, name: m.userId?.name, status: m.status, restrictedUntil: m.restrictedUntil })) });
}));

router.get('/scenarios', (req, res) => res.json({ scenarios: Object.entries(simulator.SCENARIOS).map(([id, s]) => ({ id, label: s.label })) }));
router.post('/simulate', wrap(async (req, res) => {
  await audit(req.org._id, req.user._id, 'simulate', str(req.body.scenario, 40));
  res.status(201).json(await simulator.run(req.org, req.user._id, str(req.body.scenario, 40)));
}));
router.post('/reset-demo', admin, wrap(async (req, res) => {
  if (req.body.confirm !== 'RESET') fail(400, 'Type RESET to confirm');
  const removed = await simulator.reset(req.org);
  await audit(req.org._id, req.user._id, 'simulate.reset', req.org._id, removed);
  res.json({ removed });
}));

module.exports = router;
