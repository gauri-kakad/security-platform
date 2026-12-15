// Authorized external sources push events here with a per-integration API key.
const router = require('express').Router();
const P = require('../models/platform');
const User = require('../models/User');
const events = require('../services/events');
const { wrap, fail, str, sha, oneOf } = require('../utils/http');
const { SEVERITIES } = require('../intelligence/scoring');

router.post('/events', wrap(async (req, res) => {
  const integration = await P.Integration.findOne({ keyHash: sha(req.headers['x-integration-key'] || ''), enabled: true });
  if (!integration) fail(401, 'Invalid or disabled integration key');
  const list = Array.isArray(req.body.events) ? req.body.events.slice(0, 50) : [];
  if (!list.length) fail(400, 'Send { "events": [ ... ] }');
  let accepted = 0;
  const rejected = [];
  for (const [i, e] of list.entries()) {
    const category = str(e?.category, 60);
    if (!/^(auth|access|session|api|device|policy|account|attendance)\.[a-z_]+$/.test(category)) { rejected.push({ index: i, reason: 'unsupported category' }); continue; }
    const email = str(e.userEmail, 160).toLowerCase();
    const user = email ? await User.findOne({ email }).select('_id') : null;
    const member = user && await P.Membership.exists({ orgId: integration.orgId, userId: user._id });
    const ts = new Date(e.timestamp || Date.now());
    if (Number.isNaN(+ts) || Math.abs(Date.now() - ts) > 86400e3) { rejected.push({ index: i, reason: 'timestamp outside 24 h' }); continue; }
    await events.recordEvent({
      orgId: integration.orgId, userId: member ? user._id : undefined, category, severity: oneOf(e.severity, SEVERITIES, 'informational'),
      resource: str(e.resource), outcome: str(e.outcome, 80), ts, source: `integration:${integration.name}`, detectionSource: integration.kind,
    });
    accepted++;
  }
  await P.Integration.updateOne({ _id: integration._id }, { lastEventAt: new Date(), $inc: { eventCount: accepted } });
  res.status(202).json({ accepted, rejected });
}));

module.exports = router;
